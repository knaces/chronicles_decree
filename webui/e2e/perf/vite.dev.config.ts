// Dedicated dev-server Vite config for the P-2 profiler spec
// (ui-cutover.md 9.1 P-2: the profiler runs in the dedicated dev-server job,
// not the production-build E2E job). Test tooling only; app-react source and
// the production React build config are untouched.
//
// Same shape as webui/vite.config.react.ts (root app-react, base /react/), but
// proxy every API prefix the app uses to the worker Go server URL supplied in
// E2E_PERF_API. The Go server's sameOrigin check compares the Origin (else
// Referer) host to r.Host, so each proxied request rewrites Host to the target
// (changeOrigin) and rewrites Origin/Referer to the target origin; otherwise
// POST/PATCH from the dev origin would be rejected 403.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import type { ProxyOptions } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "../../app-react");
const target = (process.env.E2E_PERF_API ?? "http://127.0.0.1:4930").replace(/\/+$/, "");

// Every top-level API prefix registered by server/src/httpapi (global + app).
const API_PREFIXES = [
  "/account",
  "/apis",
  "/auth",
  "/capabilities",
  "/characters",
  "/chats",
  "/client-info",
  "/connections",
  "/defaults",
  "/export",
  "/generation",
  "/guided",
  "/healthz",
  "/import",
  "/jobs",
  "/lorebook",
  "/lorebooks",
  "/profile",
  "/promptbook",
  "/providers",
  "/quickreplies",
  "/search",
  "/secrets",
  "/shared",
  "/system",
  "/tokens",
  "/uis",
  "/ui-state",
  "/ui-version",
  "/universes",
  "/user",
  "/users",
];

const proxy: Record<string, ProxyOptions> = {};
for (const prefix of API_PREFIXES) {
  proxy[prefix] = {
    target,
    changeOrigin: true,
    configure: (proxyServer) => {
      proxyServer.on("proxyReq", (proxyReq) => {
        proxyReq.setHeader("origin", target);
        proxyReq.setHeader("referer", `${target}/`);
      });
    },
  };
}

export default defineConfig({
  root: appRoot,
  base: "/react/",
  server: {
    host: "127.0.0.1",
    proxy,
  },
});
