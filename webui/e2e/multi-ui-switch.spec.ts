// ui-cutover.md 7.3 row 12 -- multi-UI switch.
// Pass criterion: full load to the synthetic theme; `?chat=` preserved; other
// non-UI params/hash preserved; `window`/`tab` dropped; dirty sheet first.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { gotoChat, gotoReady } from "./lib/harness";

async function openGlobalMenu(page: Page): Promise<Locator> {
  const trigger = page
    .locator('[data-ui-surface="shell"] header')
    .getByRole("button", { name: /global menu|application menu|menu|chronicles decree/i });
  await expect(
    trigger,
    "the React shell exposes one global/brand menu trigger",
  ).toHaveCount(1, { timeout: 3000 });
  await trigger.click();
  return page.getByRole("menu");
}

async function chooseUiSwitchTarget(page: Page, target: string): Promise<void> {
  const menu = await openGlobalMenu(page);
  const switchItem = menu.getByRole("menuitem", { name: /switch ui/i });
  await expect(switchItem).toHaveCount(1);
  await switchItem.click();
  const targetItem = page.getByRole("menuitem", { name: new RegExp(target, "i") });
  await expect(targetItem).toHaveCount(1);
  await targetItem.click();
}

test("dirty editor shows the leave sheet before a UI switch navigates", async ({
  page,
  server,
}) => {
  await gotoReady(page, server.uiUrl("settings/profile"));
  const nameField = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(nameField).toBeVisible();
  await nameField.fill("E2E dirty switch name");
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);
  const before = page.url();

  await chooseUiSwitchTarget(page, "theme-b");

  const stay = page.locator("[data-ui-dialog-stay]");
  await expect(stay).toBeVisible();
  await expect(page.locator("[data-ui-dialog-discard]")).toBeVisible();
  await stay.click();
  await expect(stay).toHaveCount(0);
  // Stay keeps the document on the current UI and keeps the draft dirty.
  expect(page.url()).toBe(before);
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);
});

test("UI switch loads the synthetic theme with chat preserved and UI params dropped", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  // Add the non-UI param, UI-specific legacy params, and hash after boot so
  // host-boot's one-shot legacy rewrite does not consume them before the switch.
  const current = new URL(page.url());
  await page.evaluate(
    ({ pathname, search, hash }) => history.replaceState(null, "", `${pathname}${search}${hash}`),
    {
      pathname: current.pathname,
      search: "?keep=yes&window=chat-history&tab=regex",
      hash: "#notes",
    },
  );
  await expect(
    page.locator('[data-ui-surface="chat-stream"][data-ui-ready="surface"]'),
  ).toHaveCount(1);

  await chooseUiSwitchTarget(page, "theme-b");

  await expect(
    page.locator('[data-ui-surface="host"][data-ui-theme="theme-b"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
  const next = new URL(page.url());
  expect(next.pathname.startsWith("/theme-b/")).toBe(true);
  expect(next.searchParams.get("chat")).toBe(chatId);
  expect(next.searchParams.get("keep")).toBe("yes");
  expect(next.searchParams.get("window")).toBeNull();
  expect(next.searchParams.get("tab")).toBeNull();
  expect(next.hash).toBe("#notes");
});
