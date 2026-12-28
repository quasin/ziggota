import {
  AutonomiClient,
  AutonomiError,
  getBrowserCapabilities,
  parseManifestLink,
} from "@withautonomi/ant-browser-sdk";

const $ = (sel) => document.querySelector(sel);
const els = {
  src: $("#src"),
  name: $("#name"),
  save: $("#save"),
  caps: $("#caps"),
  list: $("#list"),
  empty: $("#empty"),
  cancel: $("#cancel"),
  clear: $("#clear"),
  status: $("#status"),
  net: $("#net"),
};

/** @typedef {{ id: number, name: string, path: string, source: unknown, size?: number, status: string, completed: number, total: number, startedAt: number, endedAt: number, sample: {t: number, bytes: number, speed: number}, message: string }} Item */

/** @type {Item[]} */
const items = [];
let nextId = 1;
let client = null;
let connecting = null;
let runController = null;
let running = false;

const caps = getBrowserCapabilities();
const canPickFile = typeof window.showSaveFilePicker === "function";
// pipeTo's requirements (bounded streaming) are what writeInWindows needs; it does
// not call streamAndSave, whose default path also requires the save picker.
const canPipe = caps.operations.pipeTo.available;
// Browsers without the File System Access API (Firefox, older Safari) can still
// stream to disk: stage the file in the origin-private file system, then hand the
// browser a File-backed download, which stays out of page memory.
const canOpfs = canPipe && typeof navigator?.storage?.getDirectory === "function";

// ---------- formatting ----------

function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

function setStatus(text, kind = "") {
  els.status.textContent = text;
  els.status.dataset.kind = kind;
}

function setNet(state, text) {
  els.net.dataset.state = state;
  els.net.textContent = text;
}

// ---------- connection ----------

function connect() {
  if (client && !client.closed) return Promise.resolve(client);
  if (connecting) return connecting;
  setNet("busy", "mainnet · connecting…");
  connecting = AutonomiClient.connect({
    onProgress: ({ phase, message }) => {
      setStatus(`[${phase}] ${message}`);
    },
  })
    .then((c) => {
      client = c;
      setNet("ready", `mainnet · chain ${c.connection.paymentNetwork.chainId}`);
      setStatus("Connected to Autonomi mainnet.");
      return c;
    })
    .catch((err) => {
      setNet("error", "mainnet · connection failed");
      setStatus(`Connection failed: ${describeError(err)}`, "error");
      throw err;
    })
    .finally(() => {
      connecting = null;
    });
  return connecting;
}

function describeError(err) {
  if (err instanceof AutonomiError) return `${err.code}: ${err.message}`;
  if (err?.name === "AbortError") return "cancelled";
  return err?.message || String(err);
}

// ---------- queue ----------

function makeItem({ name, path, source, size }) {
  return {
    id: nextId++,
    name: name || "download.bin",
    path: path || name || "",
    source,
    size,
    status: "queued",
    completed: 0,
    total: size || 0,
    startedAt: 0,
    endedAt: 0,
    sample: { t: 0, bytes: 0, speed: 0 },
    message: "",
  };
}

async function prepareSingle(text) {
  const line = text.trim();
  if (!line) {
    setStatus("Nothing to save.", "error");
    return null;
  }
  if (/\s/.test(line)) {
    setStatus("Enter one address or link only.", "error");
    return null;
  }

  let parsed;
  try {
    parsed = await parseManifestLink(line);
  } catch (err) {
    setStatus(`Rejected input: ${describeError(err)}`, "error");
    return null;
  }
  if (parsed.kind !== "file") {
    setStatus("Manifest links hold multiple files; paste a single file address instead.", "error");
    return null;
  }

  items.length = 0;
  const customName = els.name.value.trim();
  const item = makeItem({
    name: customName || line.slice(-16),
    path: customName || line,
    source: parsed.address,
  });
  items.push(item);
  els.src.value = "";
  els.name.value = "";
  render();
  return item;
}

function render() {
  els.list.textContent = "";
  els.empty.hidden = items.length > 0;
  els.save.disabled = running;
  els.cancel.disabled = !running;

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "item";
    li.dataset.id = String(item.id);

    const name = document.createElement("div");
    name.className = "item-name";
    name.textContent = item.path || item.name;

    const meta = document.createElement("div");
    meta.className = "item-meta";
    meta.textContent = item.size ? fmtBytes(item.size) : "";

    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("i");
    bar.append(fill);

    const state = document.createElement("div");
    state.className = "state";
    state.dataset.id = `${item.id}-state`;

    li.append(name, meta, bar, state);
    els.list.append(li);
    paint(item);
  }
}

function paint(item) {
  const li = els.list.querySelector(`li[data-id="${item.id}"]`);
  if (!li) return;
  const fill = li.querySelector(".bar > i");
  const state = li.querySelector(".state");

  const pct = item.total > 0 ? Math.min(100, (item.completed / item.total) * 100) : 0;
  fill.style.width = `${pct}%`;
  fill.style.background =
    item.status === "error" ? "var(--danger)" : item.status === "cancelled" ? "var(--dim)" : "var(--accent)";

  if (item.status === "running") {
    const elapsed = performance.now() - item.startedAt;
    const speed = item.sample.speed;
    const bits = [];
    if (item.total > 0) bits.push(`${Math.round(pct)}% of ${fmtBytes(item.total)}`);
    else bits.push(fmtBytes(item.completed));
    if (speed > 0) bits.push(`${fmtBytes(speed)}/s`);
    if (speed > 0 && item.total > item.completed) {
      bits.push(`${fmtDuration(((item.total - item.completed) / speed) * 1000)} left`);
    } else if (elapsed > 0) {
      bits.push(fmtDuration(elapsed));
    }
    state.dataset.kind = "";
    state.textContent = item.message || bits.join(" · ");
  } else if (item.status === "done") {
    const took = item.endedAt - item.startedAt;
    state.dataset.kind = "done";
    state.textContent = `Saved ${fmtBytes(item.completed || item.total)} in ${fmtDuration(took)}${
      took > 0 ? ` · ${fmtBytes(((item.completed || item.total) / took) * 1000)}/s avg` : ""
    }`;
  } else if (item.status === "error") {
    state.dataset.kind = "error";
    state.textContent = item.message;
  } else if (item.status === "cancelled") {
    state.dataset.kind = "";
    state.textContent = "Cancelled";
  } else {
    state.dataset.kind = "";
    state.textContent = "Queued";
  }
}

// ---------- download ----------

function trackProgress(item, event) {
  if (event.status === "failed" || event.status === "cancelled") return;
  const now = performance.now();
  if (event.unit === "bytes" && Number.isFinite(event.completed)) {
    item.completed = event.completed;
    if (Number.isFinite(event.total) && event.total > 0) item.total = event.total;
    const s = item.sample;
    if (now - s.t >= 400) {
      const instant = ((item.completed - s.bytes) / (now - s.t)) * 1000;
      s.speed = s.speed ? s.speed * 0.7 + instant * 0.3 : instant;
      s.bytes = item.completed;
      s.t = now;
      paint(item);
    }
  } else if (event.message) {
    item.message = `${event.phase}: ${event.message}`;
    paint(item);
  }
}

function safeSegment(segment) {
  return segment.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+$/, "_").slice(0, 180) || "file";
}

function safePath(item) {
  const raw = (item.path || item.name || "download.bin").replace(/^\/+/, "");
  const parts = raw.split("/").map(safeSegment).filter(Boolean);
  return parts.length ? parts : ["download.bin"];
}

// Bare addresses carry no filename; the SDK's default ("public-file-<addr>.bin")
// is fine but long, so suggest a short stem the user can rename in the dialog.
function suggestName(item) {
  const parts = safePath(item);
  const last = parts.at(-1);
  if (/^[0-9a-f]{64}$/i.test(last)) return `${last.slice(0, 12)}.bin`;
  return last;
}

async function opfsDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("ziggota-tmp", { create: true });
}

async function opfsTempHandle(item) {
  const dir = await opfsDir();
  return dir.getFileHandle(`${item.id}-${Date.now()}-${safePath(item).at(-1)}`, { create: true });
}

async function dropOpfsEntry(handle) {
  try {
    const dir = await opfsDir();
    await dir.removeEntry(handle.name);
  } catch {
    // Already gone or OPFS unavailable.
  }
}

// OPFS entries cannot be removed while the browser is still reading the File
// handed to the download manager (Chrome fails the read with NotFoundError), so
// temp files live for the run. Every page load and every new download run clears
// the whole temp folder so leftovers never eat into the storage quota.
async function purgeOpfs() {
  try {
    const dir = await opfsDir();
    for await (const handle of dir.values()) {
      if (handle.kind === "file") await dir.removeEntry(handle.name).catch(() => {});
    }
  } catch {
    // OPFS may be unavailable or evicted; nothing to clean.
  }
}

async function anchorSave(blob, name, revokeMs = 60_000) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), revokeMs);
}

// The SDK's pipeTo()/streamAndSave() is a single pass: one chunk the browser's
// WebRTC peers cannot serve aborts the whole transfer, however much is already
// written. Reading fixed windows instead lets a window be retried on its own,
// so a bad chunk costs seconds rather than the entire file.
const WINDOW_BYTES = 4 * 1024 * 1024; // protocol range limit
const WINDOW_ATTEMPTS = 5;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function readWindow(reader, offset, length, signal, item) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const bytes = await reader.read(offset, length, { signal });
      item.message = "";
      return bytes;
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError" || attempt >= WINDOW_ATTEMPTS) throw err;
      item.message = `Retrying at ${fmtBytes(offset)} (${attempt}/${WINDOW_ATTEMPTS}): ${describeError(err)}`;
      paint(item);
      await sleep(1000 * 2 ** (attempt - 1), signal);
    }
  }
}

async function writeInWindows(c, item, handle, signal) {
  const reader = await c.openFile(item.source, { signal });
  let writable = null;
  let finished = false;
  try {
    item.total = reader.size;
    writable = await handle.createWritable();
    let offset = 0;
    while (offset < reader.size) {
      const length = Math.min(WINDOW_BYTES, reader.size - offset);
      const bytes = await readWindow(reader, offset, length, signal, item);
      await writable.write(bytes);
      offset += bytes.byteLength;
      trackProgress(item, { unit: "bytes", completed: offset, total: reader.size });
    }
    await writable.close();
    finished = true;
    item.completed = offset;
  } finally {
    if (writable && !finished) await writable.abort().catch(() => {});
    reader.close();
  }
}

async function downloadOne(c, item, saveHandle, signal) {
  item.status = "running";
  item.startedAt = performance.now();
  item.sample = { t: performance.now(), bytes: 0, speed: 0 };
  item.message = "Opening…";
  paint(item);

  if (saveHandle || canOpfs) {
    let handle = saveHandle;
    let staged = false;
    if (!handle) {
      handle = await opfsTempHandle(item);
      staged = true;
    }
    let wrote = false;
    try {
      await writeInWindows(c, item, handle, signal);
      wrote = true;
    } finally {
      // A failed/cancelled stage is never handed to the browser, so remove it.
      if (staged && !wrote) await dropOpfsEntry(handle);
    }
    if (staged) {
      // Hand the browser a File backed by OPFS storage; it triggers its own
      // download/save without the whole file passing through page memory. The
      // OPFS entry stays alive: the browser reads the File after this click.
      anchorSave(await handle.getFile(), suggestName(item), 30 * 60_000);
    }
  } else {
    // No File System Access API: buffered download, still memory-capped by the SDK.
    const result = await c.download(item.source, {
      signal,
      onProgress: (event) => trackProgress(item, event),
    });
    item.completed = item.total = result.bytes.byteLength;
    await anchorSave(result.blob, suggestName(item));
  }

  item.status = "done";
  item.endedAt = performance.now();
  item.sample.speed = 0;
  if (!item.total) item.total = item.completed;
  paint(item);
}

async function runItem(item, { auto = false } = {}) {
  if (running) return;
  running = true;
  runController = new AbortController();
  const signal = runController.signal;
  render();

  try {
    // Ask for the destination before awaiting anything else: the picker needs
    // the click's user activation, and connect() spends it. An automatic start
    // from URL parameters has no activation at all, so it skips the picker and
    // stages through OPFS (or the buffered fallback).
    let saveHandle = null;
    if (canPickFile && !auto) {
      try {
        saveHandle = await window.showSaveFilePicker({
          id: "ziggota-save",
          suggestedName: suggestName(item),
        });
      } catch (err) {
        if (err?.name === "AbortError") return setStatus("Save cancelled.");
        throw err;
      }
    }

    if (canOpfs) await purgeOpfs();
    setStatus("Connecting to Autonomi mainnet…");
    const c = await connect();

    try {
      await downloadOne(c, item, saveHandle, signal);
      setStatus("Done: file saved.");
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") {
        item.status = "cancelled";
        setStatus("Cancelled.");
      } else {
        item.status = "error";
        item.message = describeError(err);
        setStatus(`Failed: ${item.message}`, "error");
      }
      item.endedAt = performance.now();
      paint(item);
    }
  } catch (err) {
    if (!signal.aborted) setStatus(`Stopped: ${describeError(err)}`, "error");
  } finally {
    running = false;
    runController = null;
    render();
  }
}

// ---------- wiring ----------

els.save.addEventListener("click", () => {
  if (running) return;
  prepareSingle(els.src.value)
    .then((item) => {
      if (item) return runItem(item);
    })
    .catch((err) => setStatus(describeError(err), "error"));
});
els.src.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    els.save.click();
  }
});
els.cancel.addEventListener("click", () => {
  runController?.abort();
  setStatus("Cancelling…");
});
els.clear.addEventListener("click", () => {
  if (running) return;
  items.length = 0;
  els.src.value = "";
  els.name.value = "";
  render();
  setStatus("");
});

function paramFromUrl(...keys) {
  const params = new URLSearchParams(location.search);
  for (const key of keys) {
    const value = params.get(key);
    if (value && value.trim()) return value.trim();
  }
  return "";
}

function addressFromUrl() {
  const fromQuery = paramFromUrl("address", "file", "src", "url");
  if (fromQuery) return fromQuery;
  if (location.hash.length > 1) {
    const raw = location.hash.slice(1);
    try {
      return decodeURIComponent(raw).trim();
    } catch {
      return raw.trim();
    }
  }
  return "";
}

els.caps.textContent = canPipe && canPickFile
  ? "Streaming download · one save dialog"
  : canOpfs
    ? "Streaming download via browser storage (OPFS) · then the browser save dialog"
    : "No streaming support: file is buffered in memory (1 GB cap) then downloaded";

const fromUrl = addressFromUrl();
if (fromUrl) els.src.value = fromUrl;
const nameFromUrl = paramFromUrl("name", "filename");
if (nameFromUrl) els.name.value = nameFromUrl;

render();
if (canOpfs) purgeOpfs();

if (fromUrl) {
  // Opened with an address in the URL: start the download right away.
  setStatus("Starting download from URL…");
  prepareSingle(fromUrl)
    .then((item) => {
      if (item) return runItem(item, { auto: true });
    })
    .catch((err) => setStatus(describeError(err), "error"));
} else if (nameFromUrl) {
  setStatus("Details loaded from URL. Press Save….");
}
