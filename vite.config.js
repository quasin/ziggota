import { readFileSync, copyFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";

// The SDK ships WASM and a worker referenced through `new URL(..., import.meta.url)`.
// Excluding it from dep pre-bundling lets Vite rewrite those asset URLs.
//
// ziggota-sw.js lives at the repo root so the single-file build (ziggota.html,
// served on GitHub Pages from the repo root) can register it. Vite serves and
// copies it for the regular build/dev.
function streamWorker() {
  const file = path.resolve(import.meta.dirname, "ziggota-sw.js");
  return {
    name: "ziggota-stream-worker",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || "").split("?")[0];
        if (url !== "/ziggota-sw.js") return next();
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        res.end(readFileSync(file));
      });
    },
    closeBundle() {
      copyFileSync(file, path.resolve(import.meta.dirname, "dist/ziggota-sw.js"));
    },
  };
}

export default defineConfig({
  plugins: [streamWorker()],
  optimizeDeps: {
    exclude: ["@withautonomi/ant-browser-sdk"],
  },
  build: {
    target: "esnext",
    assetsInlineLimit: 0,
  },
});
