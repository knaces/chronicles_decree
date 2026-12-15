// perf-first-paint.spec.ts -- P6 Phase 2 P-1 (ui-cutover.md 9.1, 9.2, 18).
//
// Budget of record: app-ready <= 2000 ms and chat-ready <= 2500 ms, median of
// 3 cold runs. Method (9.1): 4x CPU throttle via CDP
// (Emulation.setCPUThrottlingRate rate 4), no network throttle, fresh browser
// context per run, pinned served build server.uiUrl("chat/1"), marks read via
// page.evaluate("performance.getEntriesByName").
//
// DEFECT (P5 open item O-7): native app-ready/chat-ready performance.mark
// instrumentation required by 9.1/9.2 is absent in app-react (bootstrapHost and
// the chat surface emit no marks). The budget test therefore injects a
// page.addInitScript observer BEFORE navigation that marks the app's real DOM
// readiness boundaries:
//   app-ready  = #root[data-ui-ready="surface"] AND
//                [data-ui-surface="shell"][data-ui-ready="surface"]
//   chat-ready = [data-ui-surface="chat-stream"][data-ui-ready="surface"]
//                AND first [data-stream-row] or [data-stream-turn] inside it,
//                marked one rAF later so the first row painted.
// The separate contract test below asserts the native marks WITHOUT injection
// and remains expected-fail until the instrumentation lands.
import { expect, test } from "../fixtures";
import { gotoChat, skipUnlessFixture } from "../lib/harness";
import {
  APP_READY_BUDGET_MS,
  CHAT_READY_BUDGET_MS,
  FIRST_PAINT_RUNS,
  acquirePerfLock,
  installFirstPaintMarks,
  median,
  readPerfMarks,
  releasePerfLock,
  waitForPerfMarks,
} from "./perf-helpers";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({}, testInfo) => {
  testInfo.setTimeout(600_000);
  skipUnlessFixture("base");
  await acquirePerfLock();
});

test.afterEach(async () => {
  await releasePerfLock();
});

interface ColdSample {
  run: number;
  appReady: number;
  chatReady: number;
}

test("@perf P-1 first paint: cold-run medians within app-ready 2000 ms and chat-ready 2500 ms", async ({
  browser,
  context,
  server,
}) => {
  const storageState = await context.storageState();
  const url = server.uiUrl("chat/1");
  const samples: ColdSample[] = [];

  for (let run = 1; run <= FIRST_PAINT_RUNS; run += 1) {
    const cold = await browser.newContext({ storageState });
    try {
      const page = await cold.newPage();
      const cdp = await cold.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await page.addInitScript(installFirstPaintMarks);
      await page.goto(url, { waitUntil: "load" });
      await waitForPerfMarks(page, ["app-ready", "chat-ready"], 45_000);
      const marks = await readPerfMarks(page, ["app-ready", "chat-ready"]);
      const appReady = marks["app-ready"];
      const chatReady = marks["chat-ready"];
      expect(appReady, `run ${run}: app-ready mark missing`).not.toBeNull();
      expect(chatReady, `run ${run}: chat-ready mark missing`).not.toBeNull();
      samples.push({ run, appReady: appReady!, chatReady: chatReady! });
    } finally {
      await cold.close();
    }
  }

  const appMedian = median(samples.map((sample) => sample.appReady));
  const chatMedian = median(samples.map((sample) => sample.chatReady));
  console.log(
    `[perf:P-1] samples=${JSON.stringify(samples.map((sample) => ({
      run: sample.run,
      appReady: Number(sample.appReady.toFixed(1)),
      chatReady: Number(sample.chatReady.toFixed(1)),
    })))} medians app-ready=${appMedian.toFixed(1)}ms chat-ready=${chatMedian.toFixed(1)}ms`,
  );
  expect(
    appMedian,
    `P-1 app-ready median ${appMedian.toFixed(1)} ms exceeds ${APP_READY_BUDGET_MS} ms budget ` +
      `(cold samples: ${samples.map((sample) => `${sample.appReady.toFixed(1)} ms`).join(", ")})`,
  ).toBeLessThanOrEqual(APP_READY_BUDGET_MS);
  expect(
    chatMedian,
    `P-1 chat-ready median ${chatMedian.toFixed(1)} ms exceeds ${CHAT_READY_BUDGET_MS} ms budget ` +
      `(cold samples: ${samples.map((sample) => `${sample.chatReady.toFixed(1)} ms`).join(", ")})`,
  ).toBeLessThanOrEqual(CHAT_READY_BUDGET_MS);
});

test("@perf P-1 native app-ready and chat-ready performance marks exist without injection", async ({
  page,
  server,
}) => {
  // DEFECT: app-react emits no app-ready/chat-ready performance.mark entries
  // (ui-cutover.md 9.1/9.2; P5 open item O-7).
  test.fail(
    true,
    "DEFECT: native app-ready/chat-ready performance.mark instrumentation is absent in app-react (bootstrapHost/chat surface emit no marks; open item O-7)",
  );
  await gotoChat(page, server, "1");
  await expect(page.locator("[data-stream-row], [data-stream-turn]").first()).toBeVisible();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  const marks = await readPerfMarks(page, ["app-ready", "chat-ready"]);
  expect(
    marks["app-ready"],
    "native app-ready mark must be emitted by bootstrapHost after theme applied + router mounted",
  ).not.toBeNull();
  expect(
    marks["chat-ready"],
    "native chat-ready mark must be emitted after the first stream row paints",
  ).not.toBeNull();
});
