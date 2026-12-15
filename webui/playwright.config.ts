// The one base runner (ui-foundation.md Phase 0, I-33/I-34): assemble
// webui/.serve/ once, start the real Go server per worker with a fresh copy of
// the selected committed fixture (ui-cutover.md 7.2), and boot the React build
// at /react/. Later phases add specs and projects here; none adds a second
// runner or webServer.
import { defineConfig, devices } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PORT_BASE, WORKERS, serverUrlFor } from "./e2e/workers/ports";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Stamp the run id before spawning webServer so the supervisor and the worker
// fixtures resolve the same temp root (their pids differ).
process.env.E2E_RUN_ID ??= String(process.pid);

// Fixture selection (`base` default) and auth storageState produced once by
// global-setup.ts per fixture.
const FIXTURE = (process.env.E2E_FIXTURE ?? "base").trim() || "base";
process.env.E2E_FIXTURE = FIXTURE;

// Server request logs are high-volume; keep the console quiet unless a
// verifier explicitly asks for them (AGENTS.md E2E hard rules).
const SERVER_STDOUT: "pipe" | "ignore" = process.env.E2E_SERVER_LOG === "1" ? "pipe" : "ignore";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  // Visual baselines (ui-cutover.md 8.1): names such as "dark/shell/xl.png"
  // land at e2e/__screenshots__/dark/shell/xl.png. `{ext}` is required because
  // Playwright strips the extension from `{arg}` (v1.66); nested paths require
  // the array name form, which e2e/lib/visual.ts `shot()` supplies.
  snapshotPathTemplate: "{testDir}/__screenshots__/{arg}{ext}",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  workers: WORKERS,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI
    ? [["github", {}], ["html", { open: "never" }]]
    : [["dot", {}]],
  use: {
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    storageState: join(__dirname, "e2e", ".auth", `${FIXTURE}.json`),
  },
  projects: [{ name: "react", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run serve:assemble && node e2e/workers/serve.mjs",
    url: `${serverUrlFor(0)}/healthz`,
    env: {
      E2E_PORT_BASE: String(PORT_BASE),
      E2E_WORKERS: String(WORKERS),
      E2E_FIXTURE: FIXTURE,
    },
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: SERVER_STDOUT,
    stderr: "pipe",
    cwd: __dirname,
  },
});
