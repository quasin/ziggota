# Ziggota

You're got a Release.

A fast, gateway-free downloader for files on the [Autonomi](https://autonomi.com)
network. The browser talks to storage nodes directly over WebRTC using
[`@withautonomi/ant-browser-sdk`](https://github.com/WithAutonomi/ant-browser-sdk)
(WebAssembly client + direct protocol). No backend, no daemon, no wallet — reads of
public files are free.

## What it does

- Paste one public address or `ant://<address>` link and press **Save…**. The address
  can also be passed in the page URL (`?address=…`, `?file=…`, `?src=…`, `?url=…` or
  `#<address>`) and the save file name with `?name=…` / `?filename=…`; both are filled
  into the form on load, and the download starts immediately. The optional **File name
  for saving** field sets the suggested name and download filename.
- The file streams straight to disk with bounded memory (no 1 GB buffering); manifest
  links and `.ant` manifests are not accepted — only a single file at a time.
- The row shows progress, speed and ETA, and the download can be cancelled.
- Browsers without the File System Access API (Firefox, older Safari) stream through
  the origin-private file system (OPFS) and then trigger a normal browser download,
  so large files do not hit the 1 GB in-memory buffering cap. OPFS temp files are
  cleared on every page load and before every new download run.

## Run it

Requires Node.js 20.19+ (the SDK is ESM-only).

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/
npm run preview    # serve the built site
```

Serve over HTTPS in production: the File System Access API, WebCrypto and service
workers all require a secure context (`localhost` counts). Your host must serve
`.wasm` as `application/wasm` and ship `dist/assets/*.wasm` and `*-worker-*.js`
alongside the JS.

## Single-file build

```bash
npm run build:single   # writes ziggota.html (~8.0 MB)
```

`ziggota.html` embeds the CSS, the app bundle and the 6 MB WASM core as a data URL, so
it is the whole app in one file — drop it on any static host. Serve it over HTTP(S):
the file pickers and WebCrypto are unavailable on `file://`. Upload support is stripped
from this build (the SDK's upload worker would need a second copy of the WASM); every
download path is intact.

## Notes

The browser SDK is experimental and pinned to `0.2.0`; the pinned WASM must match the
node protocol version it was built against. Private files are not supported here —
they need a DataMap, which this UI does not take.
