import { defineConfig } from "vite";

// The React UI source lives in app-react/; the build lands in react/ (served
// by the Go binary at /react/). vite.config.ts keeps the Lit build in
// default/; the two configs never share an outDir.
export default defineConfig({
  root: "app-react",
  base: "/react/",
  build: {
    outDir: "../react",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/ui-state": "http://127.0.0.1:8080",
      "/uis": "http://127.0.0.1:8080",
      "/ui-version": "http://127.0.0.1:8080",
      "/user": "http://127.0.0.1:8080",
      "/auth": "http://127.0.0.1:8080",
    },
  },
});
