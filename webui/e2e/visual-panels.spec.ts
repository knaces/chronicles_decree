// Visual gate, panel family (ui-cutover.md 8.1, 8.2; ui-design-spec.md 3.6;
// P6 Phase 2). 17 baselines: the 8 panel states (header, rows, empty, loading,
// error, locked, stale, lazy-error) x dark/light, plus the sec. 8.2 canonical
// contrast baseline for the family (`contrast/panel/rows.png`: the canonical
// `rows` state in the contrast scheme).
//
// Fixed visual context (8.1): viewport 1280x900, DPR 1, en-US, UTC, reduced
// motion. Capture platform note matches lib/visual.ts: locally recorded on the
// host's installed Playwright 1.66 Chromium (Windows, Segoe UI); the pinned
// e2e/IMAGE digest remains the CI reference.
//
// Panel mounting: the known shell shrink-wrap defect (visual-shell.spec.ts)
// hides the rails, so each state is captured from a seeded in-app window in
// `windows/registry` (`party@chat:<id>`, or `starred@chat:1` for locked) on the
// real `/chat/<id>` route. The target is the surface root inside the window
// frame (`[data-ui-surface="window:<key>"] [data-ui-surface="party"]`) at a
// stable element size, never a full-page shot.
//
// Canonical representation per state:
// - rows: chat 1 party surface loaded (pinned user row + 1 member row).
// - header: the sticky party header chrome (`[data-ui-party-header]`: title,
//   count 1, filter, refresh, settings, overflow) from the loaded chat-1 party
//   window.
// - empty: chat 2 party surface ("No party members yet." + Add member; the base
//   fixture has no member on chat 2).
// - loading: GET /chats/1/party held open by a route gate; the party surface's
//   `[data-ui-state="loading"]` skeleton (`aria-label="Loading party"`) inside
//   the ready window/shell. The chat session loader reads `/chats/{id}` and
//   `/chats/{id}/party` together (loadChatSession) and the composer ready
//   boundary waits on that session, so this state opens the chat at the
//   shell-ready boundary (`gotoReady`) instead of `gotoChat`'s composer wait.
// - error: GET /chats/1/party fulfilled 500; the party surface "The party could
//   not be loaded" ErrorBlock with Retry.
// - locked: `/settings/users` now renders the users `Admin required` locked
//   surface in place for a non-admin (slice 2), but that is an editor-family
//   state (captured in visual-editor.spec.ts). The panel family keeps the
//   closest locked panel surface in production: the starred 24-item cap lock
//   (`data-ui-starred-cap`, count "24 / 24", New entry disabled), rendered in
//   the seeded `starred@chat:1` window with a route-mocked 24-item
//   GET /chats/1/favorites (no fixture mutation); captured root
//   `[data-ui-surface="starred"]`.
// - stale: chat 1 roster loaded normally, then GET /chats/1/party routed 500
//   and "Refresh Party" clicked; the party surface "The party is out of date"
//   ErrorBlock over the last known roster.
// - lazy-error: the party surface chunk (`**/assets/party-panel-*.js`) is
//   aborted before opening the seeded `party@chat:1` window; the `open.ts`
//   SurfaceBody lazy boundary renders ErrorBlock ("Party unavailable" + Retry).
//   The rejected chunk never mounts `[data-ui-surface="party"]`, so the
//   canonical capture root is the panel's window frame
//   `[data-ui-surface="window:party@chat:1"]` containing that ErrorBlock.
//   Chromium appends the deployment-specific origin + hashed chunk URL to the
//   dynamic-import TypeError; a `vite:preloadError` listener installed before
//   boot strips that URL suffix from the message so the baseline is stable
//   across worker ports and rebuilds. The request is still actually aborted and
//   the real ErrorBlock/Retry state renders.
//
// Isolation: every written UI-state row (`theme/active`, `windows/registry`) is
// restored in `finally`; routes are unrouted and the loading gate is released;
// no fixture rows are mutated.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { exactApiPath } from "./lib/readers";
import type { ApiFavorite } from "./lib/readers";
import {
  applyScheme,
  gotoChat,
  gotoReady,
  seedWindows,
  shot,
  skipUnlessFixture,
  waitForVisualReady,
} from "./lib/visual";
import type { ColorScheme } from "./lib/visual";

test.use({
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce",
});

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const VIEWPORT = { width: 1280, height: 900 };
const PARTY_PATH_1 = /\/chats\/1\/party(?:\?|$)/;
const FAVORITES_PATH_1 = exactApiPath("/chats/1/favorites");
const PARTY_CHUNK = "**/assets/party-panel-*.js";

const PARTY_UNAVAILABLE = {
  status: 500,
  contentType: "application/json",
  body: JSON.stringify({ error: "party unavailable", code: "boom" }),
} as const;

function windowFrame(page: Page, key: string) {
  return page.locator(`[data-ui-surface="window:${key}"]`);
}

function partySurface(page: Page, chatId: string) {
  return page.locator(
    `[data-ui-surface="window:party@chat:${chatId}"] [data-ui-surface="party"]`,
  );
}

async function expectPartyReady(page: Page, chatId: string): Promise<void> {
  await expect(
    page.locator(
      `[data-ui-surface="window:party@chat:${chatId}"] [data-ui-surface="party"][data-ui-ready="surface"]`,
    ),
  ).toHaveCount(1, { timeout: 10_000 });
}

function syntheticFavorites(count: number): ApiFavorite[] {
  return Array.from({ length: count }, (_, index) => {
    const position = (index + 1) * 10;
    return {
      id: index + 1,
      scope: "chat",
      book: "1",
      name: `note ${index + 1}`,
      position,
      spec: {
        description: `Note body ${index + 1}`,
        enabled: true,
        transient: false,
        ignore_budget: true,
        on_turn_count: 1,
        priority: 10000,
      },
    };
  });
}

interface PanelSession {
  restore(): Promise<void>;
}

/**
 * Applies the color scheme, seeds `windows/registry` with the given keys, and
 * opens the chat. Returns an idempotent restore that always puts the windows
 * row back before the theme row.
 */
async function openPanel(
  page: Page,
  server: E2EServer,
  scheme: ColorScheme,
  keys: string[],
  chatId: string,
  options: { wait?: "chat" | "ready" } = {},
): Promise<PanelSession> {
  let restoreTheme: (() => Promise<void>) | undefined;
  let restoreWindows: (() => Promise<void>) | undefined;
  let restored = false;
  const restore = async (): Promise<void> => {
    if (restored) return;
    restored = true;
    if (restoreWindows) await restoreWindows();
    if (restoreTheme) await restoreTheme();
  };
  try {
    await page.setViewportSize(VIEWPORT);
    restoreTheme = await applyScheme(server, scheme);
    restoreWindows = await seedWindows(server, keys, "window");
    // `loading` holds GET /chats/1/party open. The chat session loader reads
    // `/chats/{id}` and `/chats/{id}/party` together (loadChatSession), and the
    // composer's ready boundary waits for that session, so gotoChat's composer
    // wait would deadlock while the party read is gated. Use the shell-ready
    // boundary for that one state and keep gotoChat for every loaded state.
    if (options.wait === "ready") {
      await gotoReady(page, server.uiUrl(`chat/${encodeURIComponent(chatId)}`));
    } else {
      await gotoChat(page, server, chatId);
    }
  } catch (error) {
    await restore();
    throw error;
  }
  return { restore };
}

for (const scheme of ["dark", "light"] as const satisfies readonly ColorScheme[]) {
  test(`@visual panel ${scheme} rows`, async ({ page, server }) => {
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["party@chat:1"], "1");
      const surface = partySurface(page, "1");
      await expectPartyReady(page, "1");
      await expect(surface.locator('[data-ui-party-row="user"]')).toBeVisible();
      const memberRows = surface.locator(
        '[data-ui-party-row]:not([data-ui-party-row="user"])',
      );
      await expect(memberRows).toHaveCount(1);
      await expect(surface.locator("[data-ui-party-roster]")).toHaveCount(1);
      await expect(
        surface.locator('[data-ui-party-header] [data-rail-header-count]'),
      ).toHaveText("1");
      await waitForVisualReady(page);
      await shot(surface, `${scheme}/panel/rows.png`);
    } finally {
      if (session) await session.restore();
    }
  });

  test(`@visual panel ${scheme} header`, async ({ page, server }) => {
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["party@chat:1"], "1");
      await expectPartyReady(page, "1");
      const header = page.locator(
        '[data-ui-surface="window:party@chat:1"] [data-ui-party-header="true"]',
      );
      await expect(header).toBeVisible();
      await expect(header.locator("[data-rail-header-title]")).toHaveText("Party");
      await expect(header.locator("[data-rail-header-count]")).toHaveText("1");
      await expect(header.locator("[data-ui-party-filter]")).toBeVisible();
      await expect(header.locator("[data-ui-party-overflow]")).toBeVisible();
      await expect(header.locator("[data-ui-party-settings]")).toBeVisible();
      await waitForVisualReady(page);
      await shot(header, `${scheme}/panel/header.png`);
    } finally {
      if (session) await session.restore();
    }
  });

  test(`@visual panel ${scheme} empty`, async ({ page, server }) => {
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["party@chat:2"], "2");
      await expectPartyReady(page, "2");
      const surface = partySurface(page, "2");
      const empty = surface.locator('[data-ui-state="empty"]');
      await expect(empty).toBeVisible();
      await expect(empty).toContainText("No party members yet.");
      await expect(surface.locator("[data-ui-party-add]")).toBeVisible();
      await waitForVisualReady(page);
      await shot(surface, `${scheme}/panel/empty.png`);
    } finally {
      if (session) await session.restore();
    }
  });

  test(`@visual panel ${scheme} loading`, async ({ page, server }) => {
    let releaseGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    await page.route(PARTY_PATH_1, async (route) => {
      await gate;
      await route.continue().catch(() => {});
    });
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["party@chat:1"], "1", {
        wait: "ready",
      });
      const surface = partySurface(page, "1");
      await expect(surface).toBeVisible({ timeout: 10_000 });
      const loading = surface.locator('[data-ui-state="loading"]');
      await expect(loading).toBeVisible();
      await expect(loading).toHaveAttribute("aria-label", "Loading party");
      await expect(surface.locator("[data-ui-party-header]")).toBeVisible();
      await waitForVisualReady(page);
      await shot(surface, `${scheme}/panel/loading.png`);
      releaseGate();
      await expectPartyReady(page, "1");
      await expect(loading).toHaveCount(0);
    } finally {
      releaseGate();
      await page.unroute(PARTY_PATH_1).catch(() => {});
      if (session) await session.restore();
    }
  });

  test(`@visual panel ${scheme} error`, async ({ page, server }) => {
    await page.route(PARTY_PATH_1, async (route) => {
      await route.fulfill(PARTY_UNAVAILABLE);
    });
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["party@chat:1"], "1");
      const surface = partySurface(page, "1");
      const error = surface.locator('[data-ui-state="error"]');
      await expect(error).toBeVisible({ timeout: 10_000 });
      await expect(error).toContainText("The party could not be loaded");
      await expect(error.getByRole("button", { name: "Retry" })).toBeVisible();
      await waitForVisualReady(page);
      await shot(surface, `${scheme}/panel/error.png`);
    } finally {
      await page.unroute(PARTY_PATH_1).catch(() => {});
      if (session) await session.restore();
    }
  });

  test(`@visual panel ${scheme} locked`, async ({ page, server }) => {
    const favorites = syntheticFavorites(24);
    await page.route(FAVORITES_PATH_1, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({ json: { favorites } });
    });
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["starred@chat:1"], "1");
      const frame = windowFrame(page, "starred@chat:1");
      await expect(frame).toHaveCount(1);
      await expect(frame).toHaveAttribute("data-ui-ready", "surface");
      const surface = page.locator(
        '[data-ui-surface="window:starred@chat:1"] [data-ui-surface="starred"]',
      );
      await expect(surface.locator('[data-ui-ready="surface"]')).toHaveCount(1, {
        timeout: 10_000,
      });
      await expect(surface.locator('[data-ui-starred-count="true"]')).toHaveText("24 / 24");
      await expect(surface.locator("[data-ui-starred-row]")).toHaveCount(24);
      await expect(surface.locator('[data-ui-starred-new="true"]')).toBeDisabled();
      await expect(surface.locator('[data-ui-starred-cap="true"]')).toContainText(
        "At most 24 starred entries",
      );
      await waitForVisualReady(page);
      await shot(surface, `${scheme}/panel/locked.png`);
    } finally {
      await page.unroute(FAVORITES_PATH_1).catch(() => {});
      if (session) await session.restore();
    }
  });

  test(`@visual panel ${scheme} stale`, async ({ page, server }) => {
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["party@chat:1"], "1");
      await expectPartyReady(page, "1");
      const surface = partySurface(page, "1");
      const userRow = surface.locator('[data-ui-party-row="user"]');
      await expect(userRow).toBeVisible();

      await page.route(PARTY_PATH_1, async (route) => {
        await route.fulfill(PARTY_UNAVAILABLE);
      });
      await surface.getByRole("button", { name: "Refresh Party" }).click();
      const stale = surface.locator('[data-ui-state="error"]');
      await expect(stale).toBeVisible({ timeout: 10_000 });
      await expect(stale).toContainText("The party is out of date");
      await expect(userRow).toBeVisible();
      await waitForVisualReady(page);
      await shot(surface, `${scheme}/panel/stale.png`);
    } finally {
      await page.unroute(PARTY_PATH_1).catch(() => {});
      if (session) await session.restore();
    }
  });

  test(`@visual panel ${scheme} lazy-error`, async ({ page, server }) => {
    await page.addInitScript(() => {
      window.addEventListener("vite:preloadError", (event) => {
        const payload = (event as Event & { payload?: { message?: unknown } }).payload;
        if (payload !== undefined && typeof payload.message === "string") {
          payload.message = payload.message.replace(/\s*https?:\/\/\S+$/, "");
        }
      });
    });
    await page.route(PARTY_CHUNK, (route) => route.abort());
    let session: PanelSession | undefined;
    try {
      session = await openPanel(page, server, scheme, ["party@chat:1"], "1");
      const frame = windowFrame(page, "party@chat:1");
      await expect(frame).toHaveCount(1);
      await expect(frame).toHaveAttribute("data-ui-ready", "surface");
      const error = frame.locator('[data-ui-state="error"]');
      await expect(error).toBeVisible({ timeout: 10_000 });
      await expect(error).toContainText("Party unavailable");
      await expect(error.getByRole("button", { name: "Retry" })).toBeVisible();
      await expect(frame.locator('[data-ui-surface="party"]')).toHaveCount(0);
      await waitForVisualReady(page);
      await shot(frame, `${scheme}/panel/lazy-error.png`);
    } finally {
      await page.unroute(PARTY_CHUNK).catch(() => {});
      if (session) await session.restore();
    }
  });
}

test("@visual panel contrast rows", async ({ page, server }) => {
  let session: PanelSession | undefined;
  try {
    session = await openPanel(page, server, "contrast", ["party@chat:1"], "1");
    const surface = partySurface(page, "1");
    await expectPartyReady(page, "1");
    await expect(surface.locator('[data-ui-party-row="user"]')).toBeVisible();
    const memberRows = surface.locator(
      '[data-ui-party-row]:not([data-ui-party-row="user"])',
    );
    await expect(memberRows).toHaveCount(1);
    await expect(surface.locator("[data-ui-party-roster]")).toHaveCount(1);
    await expect(
      surface.locator('[data-ui-party-header] [data-rail-header-count]'),
    ).toHaveText("1");
    await waitForVisualReady(page);
    await shot(surface, "contrast/panel/rows.png");
  } finally {
    if (session) await session.restore();
  }
});
