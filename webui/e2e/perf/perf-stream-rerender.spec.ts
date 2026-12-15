// perf-stream-rerender.spec.ts -- P6 Phase 2 P-2 (ui-cutover.md 9.1, 9.2, 18).
//
// Budget of record: sealed turn components re-render 0 times during a 60-chunk
// stream; live tail >= 1. Two layers:
// 1. Production absence: the served production build at /react/ loading a chat
//    with turns must not install window.__uiPerf (the DEV-only profiler is
//    tree-shaken; 9.2).
// 2. DEV-only profiler assertion: spawn the dedicated Vite dev server with
//    e2e/perf/vite.dev.config.ts on a free loopback port proxying every API
//    prefix to this worker's server (E2E_PERF_API = server.url), open the chat,
//    wait for window.__uiPerf (installed only in import.meta.env.DEV after
//    ChatStream renders a turn), reset the counters, patch the fixture
//    connection's params.chat.path to /chat/completions?chunks=60&delay=20 via
//    REST, send a message on a scratch chat (so fixture chat 1 keeps its 12
//    turns untouched), wait for the stream to complete, then read
//    window.__uiPerf.turnCommits.
//
// Assertion split: every pre-existing sealed turn key captured before reset
// must have sealed === 0 AND live === 0; the new/live turn must record
// live >= 1. The live key's post-finalize sealed commits are not counted as a
// sealed regression (only pre-existing sealed keys are).
//
// DEFECT (expected-fail): the DEV profiler records sealed commits for every
// pre-existing sealed turn key during the 60-chunk stream (measured ~133-290
// sealed commits per turn), so the app contradicts the P-2 zero-rerender
// contract until sealed turns are memoized. The contract assertions stay below.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import {
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  patchConnectionConfig,
  seedTurns,
  sendComposer,
  waitForTurns,
  withChatPath,
} from "../lib/chat-flows";
import { gotoChat, skipUnlessFixture } from "../lib/harness";
import { acquirePerfLock, releasePerfLock } from "./perf-helpers";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({}, testInfo) => {
  testInfo.setTimeout(600_000);
  skipUnlessFixture("base");
  await acquirePerfLock();
});

test.afterEach(async () => {
  await releasePerfLock();
});

const WEBUI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VITE_BIN = join(WEBUI_ROOT, "node_modules", "vite", "bin", "vite.js");
const STREAM_URL_PATH = "/chat/completions?chunks=60&delay=20";

interface DevServer {
  baseUrl: string;
  logs: () => string;
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => {
        if (port > 0) resolvePort(port);
        else reject(new Error("perf P-2: could not allocate a free loopback port"));
      });
    });
  });
}

function killChild(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } else {
      child.kill("SIGTERM");
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
      }, 3000).unref();
    }
  } catch {
    // best effort cleanup
  }
}

async function startDevServer(apiUrl: string): Promise<DevServer> {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [
      VITE_BIN,
      "--config",
      "e2e/perf/vite.dev.config.ts",
      "--port",
      String(port),
      "--strictPort",
      "--host",
      "127.0.0.1",
    ],
    {
      cwd: WEBUI_ROOT,
      env: { ...process.env, E2E_PERF_API: apiUrl },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  let output = "";
  const append = (chunk: unknown): void => {
    output += String(chunk);
    if (output.length > 32_000) output = output.slice(-32_000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  let exited = false;
  let exitInfo = "";
  const exitPromise = new Promise<void>((resolveExit) => {
    child.once("exit", (code, signal) => {
      exited = true;
      exitInfo = `code=${code ?? "null"} signal=${signal ?? "null"}`;
      resolveExit();
    });
    child.once("error", (error) => {
      exited = true;
      exitInfo = `error=${error.message}`;
      resolveExit();
    });
  });

  const baseUrl = `http://127.0.0.1:${port}/react/`;
  const deadline = Date.now() + 90_000;
  let healthy = false;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`perf P-2: Vite dev server exited before ready (${exitInfo})\n${output}`);
    }
    try {
      const res = await fetch(baseUrl);
      if (res.ok) {
        await res.text();
        healthy = true;
        break;
      }
    } catch {
      // dev server still starting
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  if (!healthy) {
    killChild(child);
    throw new Error(`perf P-2: Vite dev server did not answer on ${baseUrl} within 90 s\n${output}`);
  }

  const stop = async (): Promise<void> => {
    if (exited) return;
    killChild(child);
    await Promise.race([
      exitPromise,
      new Promise<void>((resolveWait) => setTimeout(resolveWait, 5000)),
    ]);
    if (!exited) killChild(child);
  };
  return { baseUrl, logs: () => output, stop };
}

async function waitForUiPerf(
  page: Page,
  timeoutMs: number,
  logs: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const ready = await page.evaluate(
        () => Boolean((window as unknown as { __uiPerf?: unknown }).__uiPerf),
      );
      if (ready) return;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await page.waitForTimeout(150);
  }
  throw new Error(
    `perf P-2: window.__uiPerf did not install on the Vite dev server within ${timeoutMs} ms` +
      `${lastError === "" ? "" : ` (last evaluation error: ${lastError})`}\n${logs()}`,
  );
}

test("@perf P-2 production build does not install window.__uiPerf", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  await expect(page.locator("[data-stream-row], [data-stream-turn]").first()).toBeVisible();
  const installed = await page.evaluate(
    () => typeof (window as unknown as { __uiPerf?: unknown }).__uiPerf,
  );
  expect(
    installed,
    "production bundle must tree-shake the DEV-only stream profiler (window.__uiPerf must be undefined; 9.2)",
  ).toBe("undefined");
});

test("@perf P-2 DEV stream profiler: sealed turns re-render 0 times during a 60-chunk stream", async ({
  page,
  server,
  fixtureMeta,
}) => {
  // DEFECT: the chat stream re-renders every sealed turn on stream updates
  // instead of keeping sealed TurnCards memoized. Measured on this fixture:
  // every pre-existing sealed turn key accumulates ~289 sealed commits while a
  // 60-chunk reply streams (expected 0; contract kept below).
  test.fail(
    true,
    "DEFECT: chat stream re-renders sealed turns on each stream/projection update (sealed commits > 0 per pre-existing turn)",
  );
  const connectionId = fixtureConnectionId(fixtureMeta);
  let originalConfig: Record<string, unknown> | undefined;
  let chatId = 0;
  let dev: DevServer | undefined;
  try {
    originalConfig = await getConnectionConfig(server, connectionId);
    chatId = await createScratchChat(server, fixtureMeta, "E2E perf stream rerender");
    const seeded = [];
    for (let index = 1; index <= 12; index += 1) {
      seeded.push({ role: "user" as const, text: `Perf sealed prompt ${index}`, member: 0 });
      seeded.push({ role: "assistant" as const, text: `Perf sealed reply ${index}` });
    }
    await seedTurns(server, chatId, seeded);
    await patchConnectionConfig(
      server,
      connectionId,
      withChatPath(originalConfig, STREAM_URL_PATH),
    );

    dev = await startDevServer(server.url);
    await page.goto(`${dev.baseUrl}chat/${chatId}`, {
      waitUntil: "domcontentloaded",
      timeout: 90_000,
    });
    await waitForUiPerf(page, 120_000, dev.logs);
    await expect(
      page.locator('[data-ui-surface="chat-stream"] [data-stream-row], [data-ui-surface="chat-stream"] [data-stream-turn]').first(),
    ).toBeVisible({ timeout: 60_000 });
    await page.evaluate(
      () =>
        new Promise<void>((resolveFrame) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
        }),
    );

    const preexistingKeys = await page
      .locator("[data-stream-turn]")
      .evaluateAll((nodes) =>
        Array.from(
          new Set(
            nodes
              .map((node) => node.getAttribute("data-stream-turn") ?? "")
              .filter((key) => key.length > 0),
          ),
        ),
      );
    expect(
      preexistingKeys.length,
      "the seeded scratch chat must render at least one sealed turn before the stream",
    ).toBeGreaterThan(0);

    await page.evaluate(() => {
      (window as unknown as { __uiPerf?: { reset(): void } }).__uiPerf?.reset();
    });

    await sendComposer(page, "Perf live stream prompt");
    await waitForTurns(
      server,
      chatId,
      (rows) => rows.some((row) => row.role === "assistant" && row.text.includes("chunk-60")),
      45_000,
    );
    await expect(page.locator('[data-ui-surface="live-tail"]')).toHaveCount(0, {
      timeout: 30_000,
    });
    await expect(page.locator('[data-stream-live="true"]')).toHaveCount(0, { timeout: 30_000 });
    await expect(
      page.locator('[data-ui-surface="composer"] [data-composer-stop]'),
    ).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(200);

    const commits = await page.evaluate(() => {
      const perf = (
        window as unknown as {
          __uiPerf?: { turnCommits: Record<string, { sealed: number; live: number }> };
        }
      ).__uiPerf;
      return perf ? (JSON.parse(JSON.stringify(perf.turnCommits)) as Record<string, { sealed: number; live: number }>) : {};
    });
    console.log(
      `[perf:P-2] preexistingKeys=${JSON.stringify(preexistingKeys)} commits=${JSON.stringify(commits)}`,
    );

    for (const key of preexistingKeys) {
      const counts = commits[key] ?? { sealed: 0, live: 0 };
      expect(
        counts.sealed,
        `P-2 sealed turn ${key} re-rendered sealed=${counts.sealed} (expected 0; commits=${JSON.stringify(commits)})`,
      ).toBe(0);
      expect(
        counts.live,
        `P-2 sealed turn ${key} recorded live=${counts.live} (expected 0; commits=${JSON.stringify(commits)})`,
      ).toBe(0);
    }

    const liveKeys = Object.keys(commits).filter(
      (key) => !preexistingKeys.includes(key) && (commits[key]?.live ?? 0) >= 1,
    );
    expect(
      liveKeys.length,
      `P-2 the new/live turn must record live >= 1 (commits=${JSON.stringify(commits)}, preexisting=${JSON.stringify(preexistingKeys)})`,
    ).toBeGreaterThan(0);
  } finally {
    if (originalConfig !== undefined) {
      await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
    }
    await deleteScratchChat(server, chatId);
    if (dev) await dev.stop();
  }
});
