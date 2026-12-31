import { defineConfig } from "vite";

// Cross-origin isolation enables SharedArrayBuffer, i.e. the multi-threaded engine. A production host must send
// the same two headers; without them the app still works, on one thread.
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  base: "./",
  appType: "mpa", // a missing model is a 404 (then loaded from the remote), not index.html
  server: { headers },
  preview: { headers },
  worker: { format: "es" },
  build: { target: "es2022" },
});
