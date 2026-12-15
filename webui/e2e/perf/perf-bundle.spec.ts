// perf-bundle.spec.ts -- P6 Phase 2 P-5 (ui-cutover.md 9.1, 9.2, 18).
//
// This is the P-5 spec of record; scripts/check-bundle.mjs remains the
// measurement owner. It resolves the emitted React build's entry script and
// gzips every emitted .js, printing the table and enforcing the caps of record:
// entry <= 380 KB gzip, each lazy chunk <= 250 KB gzip, all JS <= 900 KB gzip,
// folder <= 45 MB raw. This spec only executes that script with the `react`
// target and asserts exit code 0; it neither re-implements nor changes caps.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "../fixtures";
import { acquirePerfLock, releasePerfLock } from "./perf-helpers";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({}, testInfo) => {
  testInfo.setTimeout(600_000);
  await acquirePerfLock();
});

test.afterEach(async () => {
  await releasePerfLock();
});

const WEBUI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("@perf P-5 bundle budgets: scripts/check-bundle.mjs react exits 0", async () => {
  const result = spawnSync(process.execPath, ["scripts/check-bundle.mjs", "react"], {
    cwd: WEBUI_ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  console.log(`[perf:P-5] check-bundle output:\n${stdout}${stderr ? `\n${stderr}` : ""}`);
  expect(
    result.error,
    `P-5 check-bundle failed to start: ${result.error?.message ?? "unknown error"}`,
  ).toBeUndefined();
  expect(
    result.status,
    `P-5 check-bundle.mjs react exited with status ${String(result.status)} ` +
      `(the script owns the 380/250/900 KB gzip and 45 MB caps)\n${stdout}\n${stderr}`,
  ).toBe(0);
});
