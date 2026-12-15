// Shared helpers for the @a11y accessibility-gate spec (ui-cutover.md sec. 10,
// 7.3 row 23). No app-react source is imported here; selectors are `data-ui-*`
// hooks and ARIA roles only. Every seeded `windows/registry` row has a restore
// function, and every UI window/overlay is closed before the row is restored.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import type { AxeResults, Result } from "axe-core";
import { expect } from "../fixtures";
import type { E2EServer } from "../fixtures";
import { apiJson, gotoChat, seedWindows } from "./visual";

export const A11Y_CHAT_ID = "1";

export const A11Y_SCHEMES = ["light", "dark", "contrast"] as const;
export type A11yScheme = (typeof A11Y_SCHEMES)[number];

export const A11Y_TARGETS = [
  "shell",
  "chat stream",
  "party",
  "media+lightbox",
  "history",
  "turn details",
  "context",
  "starred",
  "chat settings",
  "drawer mode",
] as const;
export type A11yTarget = (typeof A11Y_TARGETS)[number];

export function windowKey(kind: string, chatId: string | number = A11Y_CHAT_ID): string {
  return `${kind}@chat:${chatId}`;
}

export function turnDetailKey(turnId: number, chatId: string | number = A11Y_CHAT_ID): string {
  return `turn-detail@chat:${chatId}#turn:${turnId}`;
}

export function windowSurfaceSelector(key: string): string {
  return `[data-ui-surface="window:${key}"]`;
}

export function windowReadySelector(key: string): string {
  return `[data-ui-surface="window:${key}"][data-ui-ready="surface"]`;
}

export function surfaceSelector(kind: string): string {
  return `[data-ui-surface="${kind}"]`;
}

export interface MountedTarget {
  /** Selectors passed to AxeBuilder.include; empty scans the whole page. */
  includes: string[];
  /** Closes overlays/windows and restores every seeded UI-state row. */
  close(): Promise<void>;
}

async function blurActive(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
}

/** Closes one in-app window via the real Escape stack, best effort. */
export async function closeWindow(page: Page, key: string): Promise<void> {
  try {
    if ((await page.locator(windowSurfaceSelector(key)).count()) === 0) return;
    await blurActive(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(windowSurfaceSelector(key))).toHaveCount(0, { timeout: 5_000 });
  } catch {
    // Cleanup must not mask the test result; the fixture restore still runs.
  }
}

async function mountWindow(
  page: Page,
  server: E2EServer,
  key: string,
  includes: string[],
  readyInside?: string,
): Promise<MountedTarget> {
  const restore = await seedWindows(server, [key], "window");
  try {
    await gotoChat(page, server, A11Y_CHAT_ID);
    await expect(page.locator(windowReadySelector(key))).toHaveCount(1, { timeout: 15_000 });
    if (readyInside !== undefined) {
      await expect(page.locator(readyInside)).toHaveCount(1, { timeout: 15_000 });
    }
  } catch (error) {
    await restore();
    throw error;
  }
  let closed = false;
  return {
    includes,
    async close() {
      if (closed) return;
      closed = true;
      try {
        await closeWindow(page, key);
      } finally {
        // Drop the app document before restoring so a late registry write
        // cannot race the next seed/assertion.
        await page.goto("about:blank").catch(() => {});
        await restore();
      }
    },
  };
}

async function firstTurnId(server: E2EServer): Promise<number> {
  const body = await apiJson<{ turns?: Array<{ id?: number }> }>(
    server,
    "GET",
    `/chats/${A11Y_CHAT_ID}/turns?limit=20`,
  );
  const id = body.turns?.[0]?.id;
  if (typeof id !== "number" || !Number.isFinite(id) || id <= 0) {
    throw new Error(`a11y: chat ${A11Y_CHAT_ID} has no turn rows`);
  }
  return id;
}

async function mountMedia(page: Page, server: E2EServer): Promise<MountedTarget> {
  const key = windowKey("media");
  const restore = await seedWindows(server, [key], "window");
  const scope = `${windowSurfaceSelector(key)} ${surfaceSelector("media")}`;
  const lightbox = page.locator('[role="dialog"][aria-modal="true"]');
  try {
    await gotoChat(page, server, A11Y_CHAT_ID);
    await expect(page.locator(windowReadySelector(key))).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator(`${scope}[data-ui-ready="surface"]`)).toHaveCount(1, {
      timeout: 15_000,
    });
    const open = page.locator("[data-ui-media-open]").first();
    await expect(open).toBeVisible({ timeout: 15_000 });
    await open.click();
    await expect(lightbox).toHaveCount(1, { timeout: 10_000 });
    await expect(lightbox).toBeVisible();
    // Hover inside the viewer so the toolbar/counter settle in their shown
    // state instead of racing an auto-hide transition during the scan.
    const box = await lightbox.boundingBox();
    if (box !== null) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    }
  } catch (error) {
    await restore();
    throw error;
  }
  let closed = false;
  return {
    includes: [surfaceSelector("media"), '[role="dialog"][aria-modal="true"]'],
    async close() {
      if (closed) return;
      closed = true;
      try {
        if ((await lightbox.count()) > 0) {
          await page.keyboard.press("Escape");
          await expect(lightbox).toHaveCount(0, { timeout: 5_000 }).catch(() => {});
        }
      } finally {
        try {
          await closeWindow(page, key);
        } finally {
          await page.goto("about:blank").catch(() => {});
          await restore();
        }
      }
    },
  };
}

async function mountDrawer(page: Page, server: E2EServer): Promise<MountedTarget> {
  await page.setViewportSize({ width: 900, height: 800 });
  await gotoChat(page, server, A11Y_CHAT_ID);
  const toggle = page.getByRole("button", { name: "Open left rail" });
  await expect(toggle).toBeVisible({ timeout: 10_000 });
  await toggle.click();
  const rail = page.locator(surfaceSelector("rail-left"));
  await expect(rail.first()).toBeVisible({ timeout: 10_000 });
  return {
    includes: [],
    async close() {
      try {
        await blurActive(page);
        if (await rail.first().isVisible().catch(() => false)) {
          await page.keyboard.press("Escape");
        }
        if (await rail.first().isVisible().catch(() => false)) {
          const closeToggle = page.getByRole("button", { name: "Close left rail" });
          if ((await closeToggle.count()) > 0) await closeToggle.first().click().catch(() => {});
        }
        await expect(rail.first()).toBeHidden({ timeout: 5_000 }).catch(() => {});
      } catch {
        // Cleanup must not mask the test result.
      }
    },
  };
}

/** Navigates/mounts one axe target on the fixture chat and returns its scan scope. */
export async function mountTarget(
  page: Page,
  server: E2EServer,
  target: A11yTarget,
): Promise<MountedTarget> {
  switch (target) {
    case "shell":
      await gotoChat(page, server, A11Y_CHAT_ID);
      return { includes: [], close: async () => {} };
    case "chat stream":
      await gotoChat(page, server, A11Y_CHAT_ID);
      return { includes: [surfaceSelector("chat-stream")], close: async () => {} };
    case "party": {
      const key = windowKey("party");
      return mountWindow(
        page,
        server,
        key,
        [surfaceSelector("party")],
        `${windowSurfaceSelector(key)} ${surfaceSelector("party")}[data-ui-ready="surface"]`,
      );
    }
    case "media+lightbox":
      return mountMedia(page, server);
    case "history": {
      const key = windowKey("history");
      return mountWindow(
        page,
        server,
        key,
        [surfaceSelector("history")],
        `${windowSurfaceSelector(key)} ${surfaceSelector("history")} [data-ui-ready="surface"]`,
      );
    }
    case "turn details": {
      const key = turnDetailKey(await firstTurnId(server));
      return mountWindow(
        page,
        server,
        key,
        [surfaceSelector("turn-detail")],
        `${windowSurfaceSelector(key)} ${surfaceSelector("turn-detail")} [data-ui-turn-content="true"]`,
      );
    }
    case "context": {
      const key = windowKey("context");
      return mountWindow(
        page,
        server,
        key,
        [surfaceSelector("context")],
        `${windowSurfaceSelector(key)} ${surfaceSelector("context")} [data-ui-ready="surface"]`,
      );
    }
    case "starred": {
      const key = windowKey("starred");
      return mountWindow(
        page,
        server,
        key,
        [surfaceSelector("starred")],
        `${windowSurfaceSelector(key)} ${surfaceSelector("starred")} [data-ui-ready="surface"]`,
      );
    }
    case "chat settings": {
      const key = windowKey("chat-settings");
      return mountWindow(
        page,
        server,
        key,
        [surfaceSelector("chat-settings")],
        `${windowSurfaceSelector(key)} ${surfaceSelector("chat-settings")}[data-ui-ready="surface"]`,
      );
    }
    case "drawer mode":
      return mountDrawer(page, server);
  }
}

export interface AxeScan {
  violations: Result[];
  blocking: Result[];
  summary: string;
}

export function describeViolations(violations: readonly Result[]): string {
  if (violations.length === 0) return "none";
  return violations
    .map((violation) => {
      const targets = violation.nodes
        .map((node) => node.target.map((entry) => String(entry)).join(" "))
        .join(" | ");
      const nodeWord = violation.nodes.length === 1 ? "node" : "nodes";
      return (
        `${violation.id} [${violation.impact ?? "none"}] ${violation.help} ` +
        `(${violation.nodes.length} ${nodeWord}): ${targets}`
      );
    })
    .join("\n");
}

/** Runs axe on the page (or the included selectors) and splits blocking findings. */
export async function scanAxe(page: Page, includes: readonly string[]): Promise<AxeScan> {
  // Wait for finite animations/transitions to finish plus two frames so color
  // contrast is sampled in the steady state (infinite animations are skipped).
  await page.evaluate(async () => {
    await document.fonts.ready;
    const animations =
      typeof document.getAnimations === "function" ? document.getAnimations() : [];
    await Promise.all(
      animations.map((animation) => {
        const timing = animation.effect?.getComputedTiming();
        const iterations = typeof timing?.iterations === "number" ? timing.iterations : 1;
        if (!Number.isFinite(iterations)) return Promise.resolve();
        return animation.finished.catch(() => {});
      }),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  let builder = new AxeBuilder({ page });
  for (const selector of includes) builder = builder.include(selector);
  const results: AxeResults = await builder.analyze();
  const blocking = results.violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious",
  );
  return { violations: results.violations, blocking, summary: describeViolations(blocking) };
}

export function expectNoBlockingAxe(scan: AxeScan, label: string): void {
  expect(
    scan.blocking,
    `${label}: critical/serious axe violations:\n${scan.summary}`,
  ).toEqual([]);
}
