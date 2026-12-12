// The one base runner (ui-foundation.md Phase 0, I-33/I-34): assemble
// webui/.serve/ once, start the real Go server per worker with a fresh data
// dir, and boot the React build at /react/. Later phases add specs and
// projects here; none adds a second runner or webServer.
import { defineConfig, devices } from "@playwright/test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PORT_BASE, WORKERS, serverUrlFor } from "./e2e/workers/ports";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Stamp the run id before spawning webServer so the supervisor and the worker
// fixtures resolve the same temp root (their pids differ).
process.env.E2E_RUN_ID ??= String(process.pid);

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  workers: WORKERS,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [
    ["list"],
    ...(process.env.CI ? ([["github"]] as const) : []),
    ["html", { open: "never" }],
  ],
  use: {
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "react", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run serve:assemble && node e2e/workers/serve.mjs",
    url: `${serverUrlFor(0)}/healthz`,
    env: {
      E2E_PORT_BASE: String(PORT_BASE),
      E2E_WORKERS: String(WORKERS),
    },
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
    cwd: __dirname,
  },
});
