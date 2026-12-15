// ui-cutover.md 7.3 row 14 -- popout and reopen.
// Pass criterion: single instance, focus return, dirty close blocked.
//
// The history surface has no production shell opener, so the master window is
// seeded through the shared `windows/registry` row; the popout itself opens
// through the real window SurfaceMenu "Pop out" action (window.open).
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { gotoChat, readUIState, skipUnlessFixture } from "./lib/harness";
import {
  chatSettingsKey,
  expectWindowReady,
  historyKey,
  seedWindows,
  windowFrame,
} from "./lib/readers";
import {
  closeMenu,
  openWindowMenu,
  readRegistryHost,
  snapshotRows,
} from "./lib/app-flows";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

interface PopoutSession {
  key: string;
  restore: () => Promise<void>;
  popups: Page[];
}

async function mountInAppWindow(
  page: Page,
  server: E2EServer,
  chatId: string,
  key: string,
): Promise<PopoutSession> {
  const restoreRegistry = await seedWindows(server, { [key]: "window" });
  const restoreRows = await snapshotRows(server, [["windows", "popouts"]]);
  const restore = async (): Promise<void> => {
    await restoreRows();
    await restoreRegistry();
  };
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
  } catch (error) {
    await restore();
    throw error;
  }
  return { key, restore, popups: [] };
}

async function closePopups(
  popups: readonly Page[],
  server: E2EServer,
  key?: string,
): Promise<void> {
  for (const popup of popups) {
    if (!popup.isClosed()) await popup.close().catch(() => {});
  }
  if (key !== undefined) {
    await expect
      .poll(async () => readRegistryHost(server, key), { timeout: 1500 })
      .not.toBe("popout")
      .catch(() => {});
  }
}

async function closePopupLikeUser(popup: Page): Promise<void> {
  const closed = popup.waitForEvent("close", { timeout: 5000 });
  // runBeforeUnload fires the document lifecycle (beforeunload/pagehide), like
  // closing the OS popup window; the default close() skips both events.
  await popup.close({ runBeforeUnload: true }).catch(() => {});
  await closed;
}

async function popOutFromWindowMenu(
  page: Page,
  context: BrowserContext,
  key: string,
): Promise<Page> {
  const menu = await openWindowMenu(page, key);
  const item = menu.getByRole("menuitem", { name: "Pop out", exact: true });
  await expect(item).toBeVisible();
  await expect(item).not.toHaveAttribute("aria-disabled", "true");
  const opened = context.waitForEvent("page");
  await item.click();
  const popup = await opened;
  await popup.waitForLoadState("domcontentloaded").catch(() => {});
  return popup;
}

async function expectPopupSurface(popup: Page, key: string, kind: string): Promise<void> {
  await expect(popup.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
  await expectWindowReady(popup, key);
  await expect(popup.locator(`[data-ui-surface="${kind}"]`)).toHaveCount(1);
}

test("Pop out opens the popout URL and renders the surface in the child document", async ({
  page,
  context,
  server,
  chatId,
}) => {
  const key = historyKey(chatId);
  const session = await mountInAppWindow(page, server, chatId, key);
  try {
    const popup = await popOutFromWindowMenu(page, context, key);
    session.popups.push(popup);

    const expected = new URL(server.uiUrl(`window/history?chat=${chatId}`));
    await expect
      .poll(() => {
        const actual = new URL(popup.url());
        return `${actual.pathname}${actual.search}`;
      })
      .toBe(`${expected.pathname}${expected.search}`);

    await expectPopupSurface(popup, key, "history");
    await expect.poll(async () => readRegistryHost(server, key)).toBe("popout");
    const popoutsRow = await readUIState(server, "windows", "popouts", "ui");
    const byKey = (popoutsRow?.value as { byKey?: Record<string, unknown> } | undefined)?.byKey;
    expect(byKey).toBeDefined();
    expect(byKey?.["history:1"]).toBeDefined();
  } finally {
    await closePopups(session.popups, server, key);
    await session.restore();
  }
});

test("the same surface is not hosted in two hosts at once (single instance)", async ({
  page,
  context,
  server,
  chatId,
}) => {
  const key = historyKey(chatId);
  const session = await mountInAppWindow(page, server, chatId, key);
  try {
    const popup = await popOutFromWindowMenu(page, context, key);
    session.popups.push(popup);
    await expectPopupSurface(popup, key, "history");
    await expect.poll(async () => readRegistryHost(server, key)).toBe("popout");

    // The master must hand the surface to the popout: no in-app frame/body.
    await expect(windowFrame(page, key)).toHaveCount(0);
    await expect(page.locator('[data-ui-surface="history"]')).toHaveCount(0);
  } finally {
    await closePopups(session.popups, server, key);
    await session.restore();
  }
});

test("closing the popup restores the in-app window and returns focus to the frame", async ({
  page,
  context,
  server,
  chatId,
}) => {
  const key = historyKey(chatId);
  const session = await mountInAppWindow(page, server, chatId, key);
  try {
    const popup = await popOutFromWindowMenu(page, context, key);
    session.popups.push(popup);
    await expectPopupSurface(popup, key, "history");
    await expect.poll(async () => readRegistryHost(server, key)).toBe("popout");

    await closePopupLikeUser(popup);
    await expect.poll(async () => readRegistryHost(server, key), { timeout: 8000 }).toBe("window");
    await expectWindowReady(page, key);
    await expect(
      page.locator(`[data-ui-surface="window:${key}"] [data-ui-surface="history"]`),
    ).toHaveCount(1);

    const focus = await page.evaluate((selector) => {
      const frame = document.querySelector<HTMLElement>(selector);
      const active = document.activeElement;
      return {
        tag: active?.tagName ?? null,
        role: active?.getAttribute("role") ?? null,
        surface: active?.getAttribute("data-ui-surface") ?? null,
        inFrame: frame !== null && active !== null && (frame === active || frame.contains(active)),
      };
    }, `[data-ui-surface="window:${key}"]`);
    expect(focus.inFrame, `focus after popout close: ${JSON.stringify(focus)}`).toBe(true);
  } finally {
    await closePopups(session.popups, server, key);
    await session.restore();
  }
});

test("a dirty chat-settings window disables Pop out with its reason", async ({
  page,
  server,
  chatId,
}) => {
  const key = chatSettingsKey(chatId);
  const session = await mountInAppWindow(page, server, chatId, key);
  try {
    await expect(
      page.locator(`[data-ui-surface="window:${key}"] [data-ui-surface="chat-settings"]`),
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(
      page.locator(`[data-ui-surface="window:${key}"] [data-ui-general-name]`),
    ).toBeVisible();

    // Clean: Pop out is enabled.
    let menu = await openWindowMenu(page, key);
    let item = menu.getByRole("menuitem", { name: "Pop out", exact: true });
    await expect(item).toBeVisible();
    await expect(item).not.toHaveAttribute("aria-disabled", "true");
    await closeMenu(page);

    const nameField = page.locator(`[data-ui-surface="window:${key}"] [data-ui-general-name]`);
    await nameField.fill("E2E dirty settings");
    await expect(
      page.locator(`[data-ui-surface="window:${key}"] [data-ui-action-region][data-ui-dirty="true"]`),
    ).toHaveCount(1);

    menu = await openWindowMenu(page, key);
    item = menu.getByRole("menuitem", { name: "Pop out", exact: true });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAttribute("title", "Save or discard the changes before popping out.");
    await closeMenu(page);
  } finally {
    await closePopups(session.popups, server, key);
    await session.restore();
  }
});

test("a dirty popout's Close action opens the leave guard instead of closing", async ({
  page,
  context,
  server,
  chatId,
}) => {
  const key = chatSettingsKey(chatId);
  const session = await mountInAppWindow(page, server, chatId, key);
  try {
    await expect(
      page.locator(`[data-ui-surface="window:${key}"] [data-ui-surface="chat-settings"]`),
    ).toHaveCount(1, { timeout: 10_000 });
    const popup = await popOutFromWindowMenu(page, context, key);
    session.popups.push(popup);
    await expectPopupSurface(popup, key, "chat-settings");
    await expect(popup.locator('[data-ui-editor-host="popout"]')).toHaveCount(1);
    const closeButton = popup.locator('[data-ui-transfer="close"]');
    await expect(closeButton).toBeVisible();

    await expect(popup.locator("[data-ui-general-name]")).toBeVisible();
    await popup.locator("[data-ui-general-name]").fill("E2E dirty popout");
    await expect(
      popup.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);

    await closeButton.click();
    const stay = popup.locator("[data-ui-dialog-stay]");
    await expect(stay).toBeVisible();
    await expect(popup.locator("[data-ui-dialog-discard]")).toBeVisible();
    const guardDialog = popup
      .getByRole("dialog")
      .filter({ has: popup.locator("[data-ui-dialog-stay]") });
    await expect(guardDialog).toHaveCount(1);
    await expect(guardDialog).toContainText("Unsaved changes");
    expect(popup.isClosed()).toBe(false);

    await stay.click();
    await expect(popup.locator("[data-ui-dialog-stay]")).toHaveCount(0);
    expect(popup.isClosed()).toBe(false);
    await expect(
      popup.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);
  } finally {
    await closePopups(session.popups, server, key);
    await session.restore();
  }
});
