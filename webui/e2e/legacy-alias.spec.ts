// ui-cutover.md 7.3 row 17 -- legacy alias sweep.
// Pass criterion: 14 cases from 6.6 (13 legacy `?window=` values + unknown),
// each normalized once to its destination with no route error screen, and the
// destination screen rendered.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { gotoReady } from "./lib/harness";

async function gotoLegacy(
  page: Page,
  server: E2EServer,
  legacyQuery: string,
  expectedRelative: string,
): Promise<void> {
  await gotoReady(page, server.uiUrl(`?${legacyQuery}`));
  await expect(page).toHaveURL(server.uiUrl(expectedRelative));
  await expect(page.locator('[data-ui-error="route"]')).toHaveCount(0);
}

/** Asserts the destination window surface renders inside the window layer. */
async function expectWindowSurface(page: Page, kind: string): Promise<void> {
  await expect(page.locator('[data-ui-surface="window-layer"]')).toHaveCount(1);
  await expect(page.locator(`[data-ui-surface="${kind}"]`)).toHaveCount(1);
}

// Phase 1 @smoke: the legacy query route normalizes once and resolves to the
// history window without an error screen.
test("@smoke legacy ?window=chat-history resolves to /window/history", async ({
  page,
  server,
  chatId,
}) => {
  await page.goto(server.uiUrl(`?window=chat-history&chat=${chatId}`));

  await expect(page.locator("#root")).toHaveAttribute("data-ui-surface", "host");
  await expect(page).toHaveURL(
    `${server.uiUrl("")}window/history?chat=${encodeURIComponent(chatId)}`,
  );
  await expect(page.locator('[data-ui-error="route"]')).toHaveCount(0);
});

test("legacy alias chat-history -> /window/history?chat=<id>", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=chat-history&chat=${chatId}`,
    `window/history?chat=${encodeURIComponent(chatId)}`,
  );
  await expectWindowSurface(page, "history");
});

test("legacy alias party-manager -> /window/party?chat=<id>", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=party-manager&chat=${chatId}`,
    `window/party?chat=${encodeURIComponent(chatId)}`,
  );
  await expectWindowSurface(page, "party");
});

test("legacy alias media-rail -> /window/media?chat=<id>", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=media-rail&chat=${chatId}`,
    `window/media?chat=${encodeURIComponent(chatId)}`,
  );
  await expectWindowSurface(page, "media");
});

test("legacy alias activity -> /window/notifications?chat=<id>", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=activity&chat=${chatId}`,
    `window/notifications?chat=${encodeURIComponent(chatId)}`,
  );
  await expectWindowSurface(page, "notifications");
});

test("legacy alias context -> /window/context?chat=<id>", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=context&chat=${chatId}`,
    `window/context?chat=${encodeURIComponent(chatId)}`,
  );
  await expectWindowSurface(page, "context");
});

test("legacy alias chat-starred -> /window/starred?chat=<id>", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=chat-starred&chat=${chatId}`,
    `window/starred?chat=${encodeURIComponent(chatId)}`,
  );
  await expectWindowSurface(page, "starred");
});

test("legacy alias chat-lorebook -> /window/lorebook?chat=<id>", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=chat-lorebook&chat=${chatId}`,
    `window/lorebook?chat=${encodeURIComponent(chatId)}`,
  );
  await expectWindowSurface(page, "lorebook");
});

test("legacy alias chat-settings -> /window/chat-settings?chat=<id>&tab=<tab> (bad/absent -> general)", async ({
  page,
  server,
  chatId,
}) => {
  const chat = encodeURIComponent(chatId);
  await gotoLegacy(
    page,
    server,
    `window=chat-settings&chat=${chatId}&tab=regex`,
    `window/chat-settings?chat=${chat}&tab=regex`,
  );
  await gotoLegacy(
    page,
    server,
    `window=chat-settings&chat=${chatId}&tab=bogus`,
    `window/chat-settings?chat=${chat}&tab=general`,
  );
  await gotoLegacy(
    page,
    server,
    `window=chat-settings&chat=${chatId}`,
    `window/chat-settings?chat=${chat}&tab=general`,
  );
  await expectWindowSurface(page, "chat-settings");
});

test("legacy alias turn-detail -> /window/turn-detail?chat=<id>&turn=<n>", async ({
  page,
  server,
  chatId,
}) => {
  const chat = encodeURIComponent(chatId);
  await gotoLegacy(
    page,
    server,
    `window=turn-detail&chat=${chatId}&turn=3`,
    `window/turn-detail?chat=${chat}&turn=3`,
  );
  await expectWindowSurface(page, "turn-detail");
});

test("legacy alias turn-detail without turn renders No turn selected", async ({
  page,
  server,
  chatId,
}) => {
  const chat = encodeURIComponent(chatId);
  await gotoLegacy(
    page,
    server,
    `window=turn-detail&chat=${chatId}`,
    `window/turn-detail?chat=${chat}`,
  );
  await expect(page.locator('[data-ui-surface="window-layer"]')).toHaveCount(1);
  const surface = page.locator('[data-ui-surface="turn-detail"]');
  await expect(surface).toHaveCount(1);
  await expect(surface).toContainText("No turn selected");
});

test("legacy alias settings maps ?tab= through the P4A table", async ({
  page,
  server,
}) => {
  const cases: Array<[string | null, string]> = [
    ["appearance", "chat-config"],
    ["history", "chat-config"],
    ["generation", "connections"],
    ["defaults", "connection-roles"],
    ["profile", "profile"],
    ["bogus", "chat-config"],
    [null, "chat-config"],
  ];
  for (const [legacyTab, expectedTab] of cases) {
    const query =
      legacyTab === null ? "window=settings" : `window=settings&tab=${legacyTab}`;
    await gotoLegacy(page, server, query, `window/settings?tab=${expectedTab}`);
  }
  // 2026-12-14 gate (ui-cutover.md 6.5): the settings window body is the shared
  // placeholder until the P5 follow-up lands.
  await expectWindowSurface(page, "settings");
  await expect(
    page.locator('[data-ui-surface="settings"][data-ui-state="loading"]'),
  ).toHaveCount(1);
});

test("legacy alias debug -> /window/settings?tab=debug (sub-tabs dropped)", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=debug&tab=overview&chat=${chatId}`,
    "window/settings?tab=debug",
  );
  await expectWindowSurface(page, "settings");
});

test("legacy alias global-lorebook -> /library/lorebook renders the library", async ({
  page,
  server,
}) => {
  await gotoLegacy(page, server, "window=global-lorebook", "library/lorebook");
  await expect(page.locator('[data-ui-surface="library-page"]')).toHaveCount(1);
  await expect(page.locator("[data-ui-lorebook-surface]")).toHaveCount(1);
});

test("legacy alias ui-kit is null in production and keeps the chat", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=ui-kit&chat=${chatId}`,
    `chat/${encodeURIComponent(chatId)}`,
  );
  expect(new URL(page.url()).pathname).not.toContain("kitchen-sink");
  await expect(page.locator('[data-ui-surface="kitchen-sink"]')).toHaveCount(0);
  await expect(page.locator('[data-ui-surface="dev"]')).toHaveCount(0);
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
});

test("legacy alias unknown -> null, chat preserved, no error screen", async ({
  page,
  server,
  chatId,
}) => {
  await gotoLegacy(
    page,
    server,
    `window=definitely-not-a-window&chat=${chatId}`,
    `chat/${encodeURIComponent(chatId)}`,
  );
  await expect(page.locator('[data-ui-surface="chat-page"]')).toHaveCount(1);

  // Without a chat the unmapped value is dropped and the UI lands at its root.
  await gotoLegacy(page, server, "window=definitely-not-a-window", "");
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
  await expect(page.locator('[data-ui-error="route"]')).toHaveCount(0);
});
