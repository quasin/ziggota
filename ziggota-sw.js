// Service worker that turns page-supplied chunks into a browser download.
//
// Browsers without the File System Access API (Firefox, older Safari) have no way
// to stream straight to a user-chosen file, and origin storage quotas are far too
// small for multi-GB downloads. This worker answers a hidden-iframe navigation
// with a streaming Response: the page registers a MessagePort, then the worker
// pulls 4 MiB chunks over it on demand. The browser's download manager consumes
// the stream directly, so neither page memory nor OPFS holds the whole file.

const pending = new Map();

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "ziggota-register" && event.ports && event.ports[0]) {
    pending.set(data.id, {
      port: event.ports[0],
      name: data.name || "download.bin",
      contentType: data.contentType || "application/octet-stream",
      size: data.size,
    });
    event.ports[0].postMessage({ type: "registered" });
  } else if (data.type === "ziggota-cancel") {
    pending.delete(data.id);
  }
});

self.addEventListener("fetch", (event) => {
  const scope = new URL(self.registration.scope);
  const url = new URL(event.request.url);
  const prefix = `${scope.pathname}__ziggota_download/`;
  if (url.origin !== scope.origin || !url.pathname.startsWith(prefix)) return;

  const id = url.pathname.slice(prefix.length);
  const entry = pending.get(id);
  pending.delete(id);
  if (!entry) {
    event.respondWith(new Response("Download session not found", { status: 404 }));
    return;
  }

  let controller;
  let resolvePull = null;
  let ended = false;

  const finish = () => {
    resolvePull?.();
    resolvePull = null;
  };

  const stream = new ReadableStream({
    start(c) {
      controller = c;
    },
    pull() {
      if (ended) return;
      entry.port.postMessage({ type: "pull" });
      return new Promise((resolve) => {
        resolvePull = resolve;
      });
    },
    cancel() {
      ended = true;
      entry.port.postMessage({ type: "cancel" });
      finish();
    },
  });

  entry.port.onmessage = (event) => {
    const msg = event.data;
    if (!msg || ended) return;
    if (msg.type === "chunk") {
      controller.enqueue(new Uint8Array(msg.buffer));
      finish();
    } else if (msg.type === "done") {
      ended = true;
      controller.close();
      entry.port.postMessage({ type: "done" });
      finish();
    } else if (msg.type === "error" || msg.type === "cancel") {
      ended = true;
      controller.error(new DOMException(msg.message || "Download cancelled", "AbortError"));
      entry.port.postMessage({ type: "error", message: msg.message || "Download cancelled" });
      finish();
    }
  };

  const safeAscii = entry.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(entry.name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const headers = {
    "Content-Type": entry.contentType,
    "Content-Disposition": `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`,
    "Cache-Control": "no-store",
  };
  if (Number.isSafeInteger(entry.size) && entry.size >= 0) {
    headers["Content-Length"] = String(entry.size);
  }
  event.respondWith(new Response(stream, { headers }));
});
