import { defineConfig } from "vite";

// The app source lives in app/; the build lands in default/ (served by
// the Go binary at /default/). webui/index.html is a static redirect.
export default defineConfig({
  root: "app",
  base: "/default/",
  build: {
    outDir: "../default",
    emptyOutDir: true,
  },
  // The compressor runs in a module worker (dynamic import of the
  // transformers runtime inside it).
  worker: {
    format: "es",
  },
  server: {
    proxy: {
      "/chats": "http://127.0.0.1:8080",
      "/apis": "http://127.0.0.1:8080",
      "/connections": "http://127.0.0.1:8080",
      "/secrets": "http://127.0.0.1:8080",
      "/user": "http://127.0.0.1:8080",
      "/universes": "http://127.0.0.1:8080",
      "/characters": "http://127.0.0.1:8080",
      "/promptbook": "http://127.0.0.1:8080",
      "/healthz": "http://127.0.0.1:8080",
    },
  },
});