// ui-cutover.md 7.3 row 10 -- settings dirty guard.
// Pass criterion: Save/Discard/Stay on close, Esc, route, reload, UI switch.
// Phase 2 parity, plus the 6.5 `chat-settings` row: six tabs, one draft + one
// Save over six channels, no immediate PATCH, dirty guard on every close path,
// and Pop out blocked while dirty.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  apiJson,
  gotoChat,
  gotoReady,
  readUIState,
  skipUnlessFixture,
  writeUIState,
} from "./lib/harness";
import { selectSettingsNav } from "./lib/app-flows";
import { restoreRow, saveRow } from "./lib/panels";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const CHAT_KEY = "chat-settings@chat:1";
const CHAT_SETTINGS_PATH = "/chats/1";

interface PatchLogger {
  bodies: unknown[];
}

/** Fulfils PATCH /user in the page so the fixture profile is never mutated. */
async function interceptUserPatch(page: Page): Promise<PatchLogger> {
  const bodies: unknown[] = [];
  await page.route(/\/user(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") {
      await route.continue();
      return;
    }
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
    bodies.push(body);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        name: typeof body.name === "string" ? body.name : "E2E",
        note: typeof body.note === "string" ? body.note : "",
        updated_at: "2026-12-14T00:00:00Z",
        config: {},
      }),
    });
  });
  return { bodies };
}

/** Fulfils PATCH /chats/1 in the page so the fixture chat is never mutated. */
async function interceptChatPatch(page: Page): Promise<PatchLogger> {
  const bodies: unknown[] = [];
  await page.route(/\/chats\/1(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") {
      await route.continue();
      return;
    }
    bodies.push(request.postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  return { bodies };
}

async function gotoProfile(page: Page, server: E2EServer): Promise<Locator> {
  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-page="profile"]')).toBeVisible();
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(name).toBeVisible();
  await expect(name).not.toHaveValue("");
  return name;
}

async function editProfileName(page: Page, value: string): Promise<void> {
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await name.click();
  await name.fill(value);
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);
  await expect(page.locator("[data-ui-save]")).toBeEnabled();
}

async function expectGuardSheet(page: Page): Promise<void> {
  await expect(page.locator("[data-ui-dialog-stay]")).toBeVisible();
  await expect(page.locator("[data-ui-dialog-save]")).toBeVisible();
  await expect(page.locator("[data-ui-dialog-discard]")).toBeVisible();
}

function inputIn(root: Locator, selector: string): Locator {
  return root.locator(`${selector}:is(input,textarea), ${selector} :is(input,textarea)`).first();
}

/**
 * The base fixture has no windows/registry row yet (the catalog default is
 * virtual). The window manager writes the row with a merge patch, so a row
 * created by the app needs an existing empty row to patch; seed `{open:[],host:{}}`
 * when absent (the caller restores the prior row in its finally block).
 */
async function ensureRegistryRow(server: E2EServer): Promise<void> {
  if ((await readUIState(server, "windows", "registry")) === null) {
    await writeUIState(server, "windows", "registry", { open: [], host: {} });
  }
}

async function openChatSettings(page: Page, server: E2EServer): Promise<Locator> {
  const toolbar = page.locator('[role="toolbar"][aria-label="Main bar"]');
  const direct = toolbar.getByRole("button", { name: "Chat settings" });
  if ((await direct.count()) > 0) {
    await direct.first().click();
  } else {
    const more = toolbar.getByRole("button", { name: "More actions" });
    await expect(more).toBeVisible();
    await more.click();
    await page.getByRole("menuitem", { name: "Chat settings" }).click();
  }
  const frame = page.locator(`[data-ui-surface="window:${CHAT_KEY}"]`);
  await expect(frame).toHaveCount(1, { timeout: 10_000 });
  await expect(frame).toHaveAttribute("data-ui-ready", "surface");
  await expect(
    frame.locator('[data-ui-surface="chat-settings"][data-ui-ready="surface"]'),
  ).toHaveCount(1, { timeout: 15_000 });
  await expect
    .poll(async () => {
      const row = await readUIState(server, "windows", "registry");
      const value = row?.value as { open?: unknown } | undefined;
      return Array.isArray(value?.open) ? value.open.includes(CHAT_KEY) : false;
    })
    .toBe(true);
  return frame;
}

async function makeChatDirty(frame: Locator): Promise<void> {
  // General tab is the default active tab; Core is the base universe's one
  // default-on instruction toggle.
  const toggle = frame.getByRole("switch", { name: "Core", exact: true });
  await expect(toggle).toBeVisible({ timeout: 10_000 });
  await toggle.click();
  await expect(
    frame.locator('[data-ui-action-region][data-ui-dirty="true"]'),
  ).toHaveCount(1);
  await expect(frame.locator("[data-ui-save]")).toBeEnabled();
}

test("profile Save sends one PATCH /user and returns clean; fixture profile stays untouched", async ({
  page,
  server,
}) => {
  const log = await interceptUserPatch(page);
  const original = await apiJson<Record<string, unknown>>(server, "GET", "/user");
  const aside = String(original.note ?? "");
  await gotoProfile(page, server);
  await editProfileName(page, "E2E Guard Saved");

  await page.locator("[data-ui-save]").click();
  await expect.poll(() => log.bodies.length).toBe(1);
  expect(log.bodies[0]).toEqual({ name: "E2E Guard Saved", note: aside });

  const region = page.locator("[data-ui-action-region]");
  await expect(region).toHaveAttribute("data-ui-dirty", "false");
  await expect(region).toHaveAttribute("data-ui-save-state", /^(saved|clean)$/);
  await expect(page.locator("[data-ui-save]")).toBeDisabled();

  const after = await apiJson<Record<string, unknown>>(server, "GET", "/user");
  expect(after.name).toBe(original.name);
});

test("Close guard: Stay keeps the dirty draft; Discard leaves the page", async ({
  page,
  server,
}) => {
  const log = await interceptUserPatch(page);
  await gotoProfile(page, server);
  await editProfileName(page, "E2E Close Dirty");

  await page.locator('[data-ui-transfer="close"]').click();
  await expectGuardSheet(page);
  await page.locator("[data-ui-dialog-stay]").click();
  await expect(page.locator("[data-ui-dialog-stay]")).toHaveCount(0);
  await expect(page).toHaveURL(server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);

  await page.locator('[data-ui-transfer="close"]').click();
  await expectGuardSheet(page);
  await page.locator("[data-ui-dialog-discard]").click();
  await expect(page.locator('[data-ui-surface="settings-page"]')).toHaveCount(0, {
    timeout: 10_000,
  });
  expect(log.bodies).toHaveLength(0);
});

test("Close guard Save writes through the leave sheet and then leaves", async ({
  page,
  server,
}) => {
  const log = await interceptUserPatch(page);
  await gotoProfile(page, server);
  await editProfileName(page, "E2E Guard Sheet Save");

  await page.locator('[data-ui-transfer="close"]').click();
  await expectGuardSheet(page);
  await page.locator("[data-ui-dialog-save]").click();
  await expect.poll(() => log.bodies.length).toBe(1);
  expect(log.bodies[0]).toMatchObject({ name: "E2E Guard Sheet Save" });
  await expect(page.locator('[data-ui-surface="settings-page"]')).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect(page.locator("[data-ui-dialog-stay]")).toHaveCount(0);
});

test("Esc opens the close guard; Stay keeps the draft; Discard leaves", async ({
  page,
  server,
}) => {
  const log = await interceptUserPatch(page);
  await gotoProfile(page, server);
  await editProfileName(page, "E2E Esc Dirty");

  await page.keyboard.press("Escape");
  await expectGuardSheet(page);
  await page.locator("[data-ui-dialog-stay]").click();
  await expect(page.locator("[data-ui-dialog-stay]")).toHaveCount(0);
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);
  await expect(page).toHaveURL(server.uiUrl("settings/profile"));

  await page.keyboard.press("Escape");
  await expectGuardSheet(page);
  await page.locator("[data-ui-dialog-discard]").click();
  await expect(page.locator('[data-ui-surface="settings-page"]')).toHaveCount(0, {
    timeout: 10_000,
  });
  expect(log.bodies).toHaveLength(0);
});

test("settings nav route change shows the guard; Stay keeps it; Discard navigates", async ({
  page,
  server,
}) => {
  const log = await interceptUserPatch(page);
  await gotoProfile(page, server);
  await editProfileName(page, "E2E Route Dirty");

  await selectSettingsNav(page, "Defaults");
  await expectGuardSheet(page);
  await page.locator("[data-ui-dialog-stay]").click();
  await expect(page.locator("[data-ui-dialog-stay]")).toHaveCount(0);
  await expect(page).toHaveURL(server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);

  await selectSettingsNav(page, "Defaults");
  await expectGuardSheet(page);
  await page.locator("[data-ui-dialog-discard]").click();
  await expect(page).toHaveURL(server.uiUrl("settings/defaults"), { timeout: 10_000 });
  await expect(page.locator('[data-ui-surface="settings-page"]')).toHaveCount(1);
  await expect(page.locator('[data-ui-editor-heading]')).toContainText("Defaults");
  expect(log.bodies).toHaveLength(0);
});

test("reload while dirty prompts beforeunload; dismissing keeps the draft", async ({
  page,
  server,
}) => {
  await interceptUserPatch(page);
  await gotoProfile(page, server);
  await editProfileName(page, "E2E Reload Dirty");

  const reloadAttempt = page
    .reload({ waitUntil: "commit", timeout: 5000 })
    .catch(() => null);
  const dialog = await page.waitForEvent("dialog", { timeout: 5000 });
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await Promise.race([reloadAttempt, page.waitForTimeout(1000)]);
  await page.waitForTimeout(150);
  // Dismissed beforeunload keeps the document and the dirty draft intact.
  expect(new URL(page.url()).pathname).toBe("/react/settings/profile");
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "E2E Reload Dirty",
  );
});

test("UI switch shows the leave sheet before navigating", async ({ page, server }) => {
  await interceptUserPatch(page);
  await gotoProfile(page, server);
  await editProfileName(page, "E2E UiSwitch Dirty");
  const trigger = page
    .locator('[data-ui-surface="shell"] header')
    .getByRole("button", { name: /global menu|application menu|menu|chronicles decree/i });
  expect(await trigger.count()).toBe(1);
  await trigger.click();
  await page.getByRole("menuitem", { name: /switch ui/i }).click();
  await page.getByRole("menuitem", { name: /theme-b/i }).click();
  await expectGuardSheet(page);
});

test("chat-settings opens from the main bar: six tabs and one action region", async ({
  page,
  server,
}) => {
  const savedWindows = await saveRow(server, "windows", "registry");
  await ensureRegistryRow(server);
  try {
    await gotoChat(page, server, "1");
    const frame = await openChatSettings(page, server);
    await expect(frame.locator('[data-ui-surface="chat-settings"]')).toHaveAttribute(
      "data-ui-chat-id",
      "1",
    );
    const tabs = frame.locator('[data-ui-editor-tabs] [role="tab"]');
    await expect(tabs).toHaveCount(6);
    expect((await tabs.allTextContents()).map((text) => text.trim())).toEqual([
      "General",
      "Party",
      "Images",
      "History",
      "Regex",
      "Compression",
    ]);
    await expect(frame.locator("[data-ui-action-region]")).toHaveCount(1);
    await expect(frame.locator('[data-ui-transfer="close"]')).toHaveCount(0);
  } finally {
    await restoreRow(server, "windows", "registry", savedWindows);
  }
});

test("chat-settings tab switches do not prompt or write; one Save patches changed channels", async ({
  page,
  server,
}) => {
  const savedWindows = await saveRow(server, "windows", "registry");
  await ensureRegistryRow(server);
  const patches = await interceptChatPatch(page);
  const originalChat = await apiJson<Record<string, unknown>>(server, "GET", CHAT_SETTINGS_PATH);
  try {
    await gotoChat(page, server, "1");
    const frame = await openChatSettings(page, server);

    // General: toggle the Core instruction off (draft edit, no PATCH).
    await makeChatDirty(frame);
    expect(patches.bodies).toHaveLength(0);

    // Images: a sparse override field.
    await frame.getByRole("tab", { name: "Images", exact: true }).click();
    await expect(frame.locator('[data-ui-chat-tab="images"]')).toBeVisible();
    await expect(frame.locator("[data-ui-dialog-stay]")).toHaveCount(0);
    const focusText = inputIn(frame, '[data-ui-chat-field="focus_text"]');
    await focusText.fill("E2E chat focus");
    await expect(frame.locator('[data-ui-chat-tab="images"]')).toBeVisible();
    await expect(
      frame.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);
    expect(patches.bodies).toHaveLength(0);

    // History: a bounded field.
    await frame.getByRole("tab", { name: "History", exact: true }).click();
    await expect(frame.locator('[data-ui-chat-tab="history"]')).toBeVisible();
    await expect(frame.locator("[data-ui-dialog-stay]")).toHaveCount(0);
    const mainTurns = inputIn(frame, '[data-ui-chat-field="main_turns"]');
    await mainTurns.fill("260");
    await mainTurns.press("Tab");
    await expect(
      frame.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);
    await expect(frame.locator("[data-ui-action-region]")).toHaveCount(1);
    expect(patches.bodies).toHaveLength(0);

    // One Save: one PATCH per dirty channel, in channel order.
    await frame.locator("[data-ui-action-region] [data-ui-save]").click();
    await expect.poll(() => patches.bodies.length).toBe(3);
    expect(patches.bodies).toEqual([
      { instructions: { Core: false } },
      { image: { focus_text: "E2E chat focus" } },
      { history: { main_turns: 260 } },
    ]);
    await expect(frame.locator("[data-ui-action-region]")).toHaveAttribute(
      "data-ui-dirty",
      "false",
    );
    await expect(frame.locator("[data-ui-action-region]")).toHaveAttribute(
      "data-ui-save-state",
      /^(saved|clean)$/,
    );
    await expect(frame.locator("[data-ui-save]")).toBeDisabled();

    const afterChat = await apiJson<Record<string, unknown>>(server, "GET", CHAT_SETTINGS_PATH);
    const pick = (value: Record<string, unknown>) => ({
      instructions: value.instructions,
      image_overrides: value.image_overrides,
      history_overrides: value.history_overrides,
    });
    expect(pick(afterChat)).toEqual(pick(originalChat));
  } finally {
    await restoreRow(server, "windows", "registry", savedWindows);
  }
});

test("chat-settings dirty close guard: Escape -> Stay keeps window; Discard closes", async ({
  page,
  server,
}) => {
  const savedWindows = await saveRow(server, "windows", "registry");
  await ensureRegistryRow(server);
  const patches = await interceptChatPatch(page);
  try {
    await gotoChat(page, server, "1");
    const frame = await openChatSettings(page, server);
    await makeChatDirty(frame);

    const blurEditable = async (): Promise<void> => {
      await page.evaluate(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement) active.blur();
      });
    };
    await blurEditable();
    await page.keyboard.press("Escape");
    await expectGuardSheet(page);
    await page.locator("[data-ui-dialog-stay]").click();
    await expect(page.locator("[data-ui-dialog-stay]")).toHaveCount(0);
    await expect(frame).toBeVisible();
    await expect(
      frame.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);

    await blurEditable();
    await page.keyboard.press("Escape");
    await expectGuardSheet(page);
    await page.locator("[data-ui-dialog-discard]").click();
    await expect(frame).toHaveCount(0, { timeout: 10_000 });
    await expect
      .poll(async () => {
        const row = await readUIState(server, "windows", "registry");
        const value = row?.value as { open?: unknown } | undefined;
        return Array.isArray(value?.open) ? value.open.includes(CHAT_KEY) : false;
      })
      .toBe(false);
    expect(patches.bodies).toHaveLength(0);
  } finally {
    await restoreRow(server, "windows", "registry", savedWindows);
  }
});

test("chat-settings Pop out is disabled while dirty with the documented reason", async ({
  page,
  server,
}) => {
  const savedWindows = await saveRow(server, "windows", "registry");
  await ensureRegistryRow(server);
  try {
    await gotoChat(page, server, "1");
    const frame = await openChatSettings(page, server);
    await makeChatDirty(frame);

    // Open the window SurfaceMenu by right-clicking the title bar.
    const box = await frame.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + Math.min(box!.width - 24, 240), box!.y + 20, {
      button: "right",
    });
    const menu = page.getByRole("menu").last();
    await expect(menu).toBeVisible({ timeout: 5000 });
    const popout = menu.getByRole("menuitem", { name: "Pop out" });
    await expect(popout).toBeVisible();
    await expect(popout).toHaveAttribute(
      "title",
      "Save or discard the changes before popping out.",
    );
    const disabled = await popout.evaluate((element) => {
      const button = element as HTMLButtonElement;
      return (
        button.disabled ||
        element.getAttribute("aria-disabled") === "true" ||
        element.getAttribute("data-disabled") !== null
      );
    });
    expect(disabled).toBe(true);
    expect(page.context().pages()).toHaveLength(1);
    const row = await readUIState(server, "windows", "registry");
    const value = row?.value as { host?: Record<string, unknown> } | undefined;
    expect(value?.host?.[CHAT_KEY]).toBe("window");
  } finally {
    await restoreRow(server, "windows", "registry", savedWindows);
  }
});
