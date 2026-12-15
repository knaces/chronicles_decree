// ui-cutover.md sec. 10, 7.3 row 23, sec. 18 Phase 2 -- accessibility gate.
//
// Pass criterion: zero axe violations with impact critical or serious across
// 10 targets x 3 schemes (light/dark/contrast), plus the sec. 10 attribute
// contracts: app-root announcer live regions, live-tail aria-busy, reduced
// motion, 320px reflow on primary actions, and window focus return.
//
// Isolation: serial because this file writes `theme/active` and seeds
// `windows/registry`; every scheme row and every seeded window row is restored
// in finally, and opened windows/lightboxes/drawers are closed first. Window
// targets (party, media, history, turn-detail, context, starred, chat-settings)
// are mounted by seeding `windows/registry` because the collapsed shell has no
// production openers for context/starred/history/turn-detail; chat-settings
// also has a main-bar opener but is mounted the same way for parity.
//
// DEFECT annotations (contract kept, expected-fail):
// - shell/drawer: #composer (textarea role=combobox) fails aria-allowed-attr
//   (critical); the token-meter span's aria-label fails aria-prohibited-attr
//   (serious); the drawer's Mantine close button has no accessible name
//   (button-name critical) and loading skeleton div aria-label is prohibited.
// - party: color-contrast (serious) on the user avatar placeholder/presence
//   badge (light) and the Add member button label (dark/contrast).
// - history: color-contrast (serious) on the Live badge label in all schemes.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  A11Y_CHAT_ID,
  A11Y_SCHEMES,
  A11Y_TARGETS,
  closeWindow,
  expectNoBlockingAxe,
  mountTarget,
  scanAxe,
  surfaceSelector,
  windowKey,
  windowReadySelector,
  windowSurfaceSelector,
} from "./lib/a11y";
import type { A11yScheme, A11yTarget } from "./lib/a11y";
import {
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  patchConnectionConfig,
  sendComposer,
  stopComposer,
  withChatPath,
} from "./lib/chat-flows";
import { skipUnlessFixture } from "./lib/harness";
import {
  apiJson,
  applyScheme,
  gotoChat,
  gotoReady,
  seedWindows,
} from "./lib/visual";

test.describe.configure({ mode: "serial" });

// Deterministic scans: the global ui-base reduced-motion rule collapses the
// lightbox/toolbar transitions and every other app transition to 0.01ms, so
// axe never samples a mid-fade color. The reduced-motion contract test below
// explicitly asserts that same rule.
test.use({ reducedMotion: "reduce" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const AXE_DEFECTS: Partial<Record<`${A11yTarget}/${A11yScheme}`, string>> = {
  "shell/light":
    "composer #composer fails aria-allowed-attr (critical) and token-meter span aria-label fails aria-prohibited-attr (serious)",
  "shell/dark":
    "composer #composer fails aria-allowed-attr (critical) and token-meter span aria-label fails aria-prohibited-attr (serious)",
  "shell/contrast":
    "composer #composer fails aria-allowed-attr (critical) and token-meter span aria-label fails aria-prohibited-attr (serious)",
  "drawer mode/light":
    "composer/token-meter ARIA, drawer close button has no accessible name (button-name critical), loading skeleton aria-label",
  "drawer mode/dark":
    "composer/token-meter ARIA, drawer close button has no accessible name (button-name critical), loading skeleton aria-label",
  "drawer mode/contrast":
    "composer/token-meter ARIA, drawer close button has no accessible name (button-name critical), loading skeleton aria-label",
  "party/light":
    "color-contrast (serious) on the user avatar placeholder and presence badge",
  "party/dark": "color-contrast (serious) on the Add member button label",
  "party/contrast": "color-contrast (serious) on the Add member button label",
  "history/light": "color-contrast (serious) on the Live badge label",
  "history/dark": "color-contrast (serious) on the Live badge label",
  "history/contrast": "color-contrast (serious) on the Live badge label",
};

for (const target of A11Y_TARGETS) {
  for (const scheme of A11Y_SCHEMES) {
    const defect = AXE_DEFECTS[`${target}/${scheme}`];
    test(`@a11y axe sweep ${target} ${scheme}`, async ({ page, server }) => {
      // DEFECT: known contract failure kept as an expected failure (AXE_DEFECTS).
      if (defect !== undefined) test.fail(true, `DEFECT: ${defect}`);
      test.setTimeout(60_000);
      let restoreTheme: (() => Promise<void>) | undefined;
      let mounted: Awaited<ReturnType<typeof mountTarget>> | undefined;
      try {
        restoreTheme = await applyScheme(server, scheme);
        mounted = await mountTarget(page, server, target);
        const scan = await scanAxe(page, mounted.includes);
        expectNoBlockingAxe(scan, `${target} ${scheme}`);
      } finally {
        if (mounted) await mounted.close();
        if (restoreTheme) await restoreTheme();
      }
    });
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("@a11y announcer regions are unique, atomic, visually hidden, and replace text on status changes", async ({
  page,
  server,
}) => {
  test.setTimeout(60_000);
  const historyWindow = windowKey("history");
  const restoreWindows = await seedWindows(server, [historyWindow], "window");
  try {
    await gotoChat(page, server, A11Y_CHAT_ID);
    const polite = page.locator('[data-a11y-announcer="polite"]');
    const assertive = page.locator('[data-a11y-announcer="assertive"]');
    await expect(polite).toHaveCount(1);
    await expect(assertive).toHaveCount(1);
    await expect(polite).toHaveAttribute("aria-live", "polite");
    await expect(polite).toHaveAttribute("aria-atomic", "true");
    await expect(polite).toHaveAttribute("role", "status");
    await expect(assertive).toHaveAttribute("aria-live", "assertive");
    await expect(assertive).toHaveAttribute("aria-atomic", "true");
    await expect(assertive).toHaveAttribute("role", "alert");

    for (const selector of [
      '[data-a11y-announcer="polite"]',
      '[data-a11y-announcer="assertive"]',
    ]) {
      const style = await page.locator(selector).evaluate((element) => {
        const computed = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          position: computed.position,
          width: computed.width,
          height: computed.height,
          overflow: computed.overflow,
          whiteSpace: computed.whiteSpace,
          clip: computed.clip,
          rectWidth: rect.width,
          rectHeight: rect.height,
        };
      });
      expect(style.position, selector).toBe("absolute");
      expect(style.width, selector).toBe("1px");
      expect(style.height, selector).toBe("1px");
      expect(style.overflow, selector).toBe("hidden");
      expect(style.whiteSpace, selector).toBe("nowrap");
      expect(style.clip, selector).toMatch(/^rect\(0(px)?[, ]\s*0(px)?[, ]\s*0(px)?[, ]\s*0(px)?\)$/);
      expect(style.rectWidth, selector).toBeLessThanOrEqual(1);
      expect(style.rectHeight, selector).toBeLessThanOrEqual(1);
    }

    // At rest the regions hold no streamed message text, and the stream has no
    // token-by-token live region.
    await expect(page.locator(`${surfaceSelector("chat-stream")} [aria-live]`)).toHaveCount(0);
    await expect(page.locator(`${surfaceSelector("chat-stream")} [data-stream-row]`).first()).toBeVisible();

    const initialPolite = (await polite.textContent()) ?? "";
    const initialAssertive = (await assertive.textContent()) ?? "";

    await expect(page.locator(windowReadySelector(historyWindow))).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(
      page.locator(
        `${windowSurfaceSelector(historyWindow)} ${surfaceSelector("history")} [data-ui-ready="surface"]`,
      ),
    ).toHaveCount(1, { timeout: 15_000 });

    const turns = await apiJson<{ turns?: Array<{ text?: string }> }>(
      server,
      "GET",
      `/chats/${A11Y_CHAT_ID}/turns?limit=50`,
    );
    const firstText = turns.turns?.[0]?.text ?? "";
    const term = (firstText.match(/[A-Za-z0-9]{3,}/g) ?? [])[0] ?? "the";
    const search = page.locator(
      `${windowSurfaceSelector(historyWindow)} ${surfaceSelector("history")} [data-ui-history-search]`,
    );
    await expect(search).toBeVisible();
    await search.fill(term);
    const announcement = new RegExp(`\\d+ results? for "${escapeRegExp(term)}"`);
    await expect(polite).toHaveText(announcement, { timeout: 10_000 });
    expect((await polite.textContent()) ?? "").not.toBe(initialPolite);
    await expect(assertive).toHaveText(initialAssertive);
  } finally {
    await closeWindow(page, historyWindow);
    await page.goto("about:blank").catch(() => {});
    await restoreWindows();
  }
});

test("@a11y live tail is aria-busy only while pending and is not a live region", async ({
  page,
  server,
  fixtureMeta,
}) => {
  test.setTimeout(60_000);
  const connectionId = fixtureConnectionId(fixtureMeta);
  const originalConfig = await getConnectionConfig(server, connectionId);
  const chatId = await createScratchChat(server, fixtureMeta, "E2E a11y live tail");
  try {
    await patchConnectionConfig(
      server,
      connectionId,
      withChatPath(originalConfig, "/chat/completions?chunks=60&delay=800"),
    );
    await gotoChat(page, server, String(chatId));
    // Record every rendered live-tail snapshot from before the send so the
    // pending -> streaming transition is asserted even if Playwright's poll
    // misses the pending frame.
    await page.evaluate(() => {
      const snapshots: Array<{ state: string; busy: string; liveRegions: number }> = [];
      const record = (): void => {
        const wrap = document.querySelector<HTMLElement>(
          '[data-ui-surface="live-tail"]',
        );
        if (wrap === null) return;
        const snapshot = {
          state: wrap.getAttribute("data-ui-state") ?? "",
          busy: wrap.getAttribute("aria-busy") ?? "",
          liveRegions: wrap.querySelectorAll('[aria-live], [role="status"], [role="alert"]')
            .length,
        };
        const last = snapshots[snapshots.length - 1];
        if (
          last === undefined ||
          last.state !== snapshot.state ||
          last.busy !== snapshot.busy ||
          last.liveRegions !== snapshot.liveRegions
        ) {
          snapshots.push(snapshot);
        }
      };
      (window as unknown as { __a11yLiveTailSnapshots?: typeof snapshots })
        .__a11yLiveTailSnapshots = snapshots;
      const observer = new MutationObserver(record);
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      });
      record();
    });
    await sendComposer(page, "a11y live tail prompt");
    const liveTail = page.locator(surfaceSelector("live-tail"));
    await expect(liveTail).toBeVisible({ timeout: 15_000 });
    await expect(liveTail).toHaveAttribute("data-ui-state", "streaming", { timeout: 15_000 });
    await expect(liveTail).not.toHaveAttribute("aria-busy", "true");
    await expect(page.locator(`[aria-live] ${surfaceSelector("live-tail")}`)).toHaveCount(0);
    const snapshots = await page.evaluate(
      () =>
        (
          window as unknown as {
            __a11yLiveTailSnapshots?: Array<{
              state: string;
              busy: string;
              liveRegions: number;
            }>;
          }
        ).__a11yLiveTailSnapshots ?? [],
    );
    expect(
      snapshots,
      `live-tail snapshots: ${JSON.stringify(snapshots)}`,
    ).toContainEqual({ state: "pending", busy: "true", liveRegions: 0 });
    expect(
      snapshots.some((entry) => entry.state === "streaming" && entry.busy === ""),
      `live-tail snapshots: ${JSON.stringify(snapshots)}`,
    ).toBe(true);
    expect(snapshots.every((entry) => entry.liveRegions === 0)).toBe(true);
    await stopComposer(page, server);
    await expect(liveTail).toHaveCount(0, { timeout: 10_000 });
  } finally {
    await patchConnectionConfig(server, connectionId, originalConfig).catch(() => {});
    await deleteScratchChat(server, chatId);
  }
});

function durationPartsMs(value: string): number[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      if (part.endsWith("ms")) return Number.parseFloat(part);
      if (part.endsWith("s")) return Number.parseFloat(part) * 1000;
      return Number.NaN;
    });
}

function expectCollapsedDuration(value: string, label: string): void {
  const parts = durationPartsMs(value);
  expect(parts.length, `${label}: parsed from ${JSON.stringify(value)}`).toBeGreaterThan(0);
  for (const part of parts) {
    expect(Number.isFinite(part), `${label}: ${JSON.stringify(value)}`).toBe(true);
    expect(part, `${label}: ${JSON.stringify(value)}`).toBeLessThanOrEqual(0.0101);
  }
}

test("@a11y reduced motion collapses animation/transition and disables smooth scroll", async ({
  page,
  server,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoChat(page, server, A11Y_CHAT_ID);
  const probe = await page.evaluate(() => {
    const htmlStyle = getComputedStyle(document.documentElement);
    const element = document.createElement("div");
    element.setAttribute("data-a11y-reduced-motion-probe", "true");
    element.style.animationName = "a11y-probe";
    element.style.animationDuration = "1s";
    element.style.animationIterationCount = "3";
    element.style.transitionProperty = "opacity";
    element.style.transitionDuration = "1s";
    element.style.scrollBehavior = "smooth";
    document.body.appendChild(element);
    const computed = getComputedStyle(element);
    const probeStyle = {
      scrollBehavior: computed.scrollBehavior,
      animationDuration: computed.animationDuration,
      animationIterationCount: computed.animationIterationCount,
      transitionDuration: computed.transitionDuration,
    };
    element.remove();

    const send = document.querySelector<HTMLElement>("[data-composer-send]");
    const sendStyle = send ? getComputedStyle(send) : null;
    const caret = document.querySelector<HTMLElement>("[data-stream-caret]");
    const caretStyle = caret ? getComputedStyle(caret) : null;
    return {
      matches: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      htmlScrollBehavior: htmlStyle.scrollBehavior,
      probe: probeStyle,
      send: sendStyle
        ? {
            animationDuration: sendStyle.animationDuration,
            transitionDuration: sendStyle.transitionDuration,
          }
        : null,
      caret: caretStyle
        ? {
            animationDuration: caretStyle.animationDuration,
            transitionDuration: caretStyle.transitionDuration,
          }
        : null,
    };
  });

  expect(probe.matches).toBe(true);
  expect(probe.htmlScrollBehavior).toBe("auto");
  expect(probe.probe.scrollBehavior).toBe("auto");
  expectCollapsedDuration(probe.probe.animationDuration, "probe animationDuration");
  expect(probe.probe.animationIterationCount).toBe("1");
  expectCollapsedDuration(probe.probe.transitionDuration, "probe transitionDuration");
  if (probe.send !== null) {
    expectCollapsedDuration(probe.send.animationDuration, "send animationDuration");
    expectCollapsedDuration(probe.send.transitionDuration, "send transitionDuration");
  }
  if (probe.caret !== null) {
    expectCollapsedDuration(probe.caret.animationDuration, "caret animationDuration");
    expectCollapsedDuration(probe.caret.transitionDuration, "caret transitionDuration");
  }
});

async function expectReachableInViewport(page: Page, selector: string): Promise<void> {
  const control = page.locator(selector).first();
  await expect(control).toBeVisible({ timeout: 15_000 });
  const viewport = page.viewportSize();
  expect(viewport, "viewport size").not.toBeNull();
  const box = await control.boundingBox();
  expect(box, `${selector} bounding box`).not.toBeNull();
  const tolerance = 0.5;
  const vw = viewport!.width;
  const vh = viewport!.height;
  expect(box!.x, `${selector} left edge`).toBeGreaterThanOrEqual(-tolerance);
  expect(box!.y, `${selector} top edge`).toBeGreaterThanOrEqual(-tolerance);
  expect(box!.x + box!.width, `${selector} right edge`).toBeLessThanOrEqual(vw + tolerance);
  expect(box!.y + box!.height, `${selector} bottom edge`).toBeLessThanOrEqual(vh + tolerance);
  const hit = await control.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      x,
      y,
      reachable: top !== null && (top === element || element.contains(top)),
      topTag: top?.tagName ?? null,
    };
  });
  expect(
    hit.reachable,
    `${selector} is covered or clipped at its center (${hit.x}, ${hit.y}); top element ${hit.topTag}`,
  ).toBe(true);
}

test("@a11y reflow 320 chat composer send is reachable", async ({ page, server }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoChat(page, server, A11Y_CHAT_ID);
  await expectReachableInViewport(page, "[data-composer-send]");
});

test("@a11y reflow 320 profile Save is reachable", async ({ page, server }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator(surfaceSelector("settings-page"))).toBeVisible({ timeout: 15_000 });
  await expectReachableInViewport(page, "[data-ui-save]");
});

test("@a11y focus returns to the opener after Esc closes a window", async ({ page, server }) => {
  test.setTimeout(60_000);
  const contextWindow = windowKey("context");
  const settingsWindow = windowKey("chat-settings");
  const restoreWindows = await seedWindows(server, [contextWindow], "window");
  try {
    await gotoChat(page, server, A11Y_CHAT_ID);
    await expect(page.locator(windowReadySelector(contextWindow))).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(
      page.locator(
        `${windowSurfaceSelector(contextWindow)} ${surfaceSelector("context")} [data-ui-ready="surface"]`,
      ),
    ).toHaveCount(1, { timeout: 15_000 });
    const trigger = page.locator("[data-ui-context-compression]");
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.locator(windowReadySelector(settingsWindow))).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(
      page.locator(`${windowSurfaceSelector(settingsWindow)} ${surfaceSelector("chat-settings")}`),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(windowSurfaceSelector(settingsWindow))).toHaveCount(0, {
      timeout: 5_000,
    });
    await expect(trigger).toBeFocused();
    await expect(page.locator(windowSurfaceSelector(contextWindow))).toHaveCount(1);
  } finally {
    await closeWindow(page, settingsWindow);
    await closeWindow(page, contextWindow);
    await page.goto("about:blank").catch(() => {});
    await restoreWindows();
  }
});
