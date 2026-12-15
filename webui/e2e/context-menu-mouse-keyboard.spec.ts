// ui-cutover.md 7.3 row 15 -- context menu mouse + Shift+F10.
// Pass criterion: same action set as the kebab.
//
// Every card's kebab, pointer context menu (right-click), and keyboard context
// menu (Shift+F10 on the focused card/kebab) render the one CardMenu action
// list (shell/menu.tsx `renderMenuItems`). Nothing destructive is clicked.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { gotoChat, skipUnlessFixture } from "./lib/harness";
import { expectWindowReady, historyKey, seedWindows, windowFrame } from "./lib/readers";
import { closeMenu, menuItemNames } from "./lib/app-flows";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

function surfaceCard(page: Page, kind: string): Locator {
  return page.locator(`[data-ui-surface="${kind}"]`).first();
}

function kebabOf(card: Locator): Locator {
  return card.getByRole("button", { name: "Message actions", exact: true });
}

async function openKebab(page: Page, card: Locator): Promise<string[]> {
  const kebab = kebabOf(card);
  await expect(kebab).toBeVisible();
  await kebab.click();
  const menu = page.getByRole("menu").last();
  await expect(menu).toBeVisible();
  const names = await menuItemNames(menu);
  await closeMenu(page);
  return names;
}

async function rightClickMenu(page: Page, card: Locator): Promise<string[]> {
  await card.click({ button: "right" });
  const menu = page.getByRole("menu").last();
  await expect(menu).toBeVisible();
  const names = await menuItemNames(menu);
  await closeMenu(page);
  return names;
}

async function shiftF10Menu(page: Page, card: Locator): Promise<string[]> {
  const kebab = kebabOf(card);
  await expect(kebab).toBeVisible();
  await kebab.focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu").last();
  await expect(menu).toBeVisible();
  const names = await menuItemNames(menu);
  await closeMenu(page);
  return names;
}

async function assertSameActionSet(page: Page, kind: string): Promise<void> {
  const card = surfaceCard(page, kind);
  await expect(card).toBeVisible();

  const kebab = await openKebab(page, card);
  expect(kebab.length, `${kind} kebab exposes actions`).toBeGreaterThan(0);

  const right = await rightClickMenu(page, card);
  expect(right, `${kind} right-click action set`).toEqual(kebab);

  const keyboard = await shiftF10Menu(page, card);
  expect(keyboard, `${kind} Shift+F10 action set`).toEqual(kebab);
}

test("a message card's kebab, right-click, and Shift+F10 expose the same actions", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  await assertSameActionSet(page, "chat-message");
});

test("a boundary card's kebab, right-click, and Shift+F10 expose the same actions", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  await assertSameActionSet(page, "chat-boundary");
});

test("a window frame's SurfaceMenu opens visibly from Shift+F10", async ({
  page,
  server,
  chatId,
}) => {
  const key = historyKey(chatId);
  const restore = await seedWindows(server, { [key]: "window" });
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    const frame = windowFrame(page, key);
    await frame.focus();
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu").last();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Pop out", exact: true })).toBeVisible();
  } finally {
    await restore();
  }
});
