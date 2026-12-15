// settings-pages.spec.ts -- P6 Phase 2 parity spec for the `settings` surface
// (ui-cutover.md 6.5, 7.3; amended 2026-12-14: page host `/settings/<tab>` only;
// the `settings` kind's window/popout body remains the accepted placeholder).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { settingsNavLabels } from "./lib/app-flows";
import { apiJson, gotoReady, skipUnlessFixture, writeUIState } from "./lib/harness";
import { restoreRow, saveRow } from "./lib/panels";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

// The authoritative visible set for the single-mode admin fixture: the
// 19-row SETTINGS_TAB_MAP minus the two `gate` rows (compression-server,
// companion). Order is tab-map order (host processing, profile, data, account,
// admin).
const VISIBLE_TABS = [
  "chat-config",
  "defaults",
  "compression",
  "scroll",
  "connections",
  "connection-roles",
  "queue",
  "images",
  "quick-replies",
  "regex",
  "shared",
  "profile",
  "about",
  "debug",
  "system",
  "backup",
  "users",
] as const;

const GATED_TABS = ["compression-server", "companion"] as const;

const COLLECTION_TABS = new Set(["connections", "quick-replies", "regex", "users"]);

// The tab-map labels in the same order; the two gated labels never render.
const VISIBLE_LABELS = [
  "Chat Config",
  "Defaults",
  "Compression (browser)",
  "Scroll & context",
  "Connections",
  "Connection roles",
  "Global queue",
  "Image defaults",
  "Quick replies",
  "Regex rules",
  "Shared folders",
  "Profile & account",
  "About",
  "Debug",
  "Server",
  "Backup",
  "Users",
];

// P4A A-13: the shell renders the footer ActionRegion only for a draft surface
// or a command surface with a destructive action. Command/readonly pages whose
// modules declare no destructive action render no action bar (see
// editor-shell.test.tsx "omits the footer track for a command surface ...").
const COMMAND_OR_READONLY = new Set(["shared", "about", "backup"]);

test("settings tab map exposes the 17 visible tabs and rejects the 2 gated tabs", async ({
  page,
  server,
}) => {
  const auth = await apiJson<{ user?: { role?: string } | null }>(
    server,
    "GET",
    "/auth/status",
  );
  expect(auth.user?.role).toBe("admin");

  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-page="profile"]')).toBeVisible();
  // The single expanded grouped nav surface is present at desktop widths.
  await expect(page.locator('[data-ui-surface="settings-nav"]')).toHaveCount(1);

  const labels = await settingsNavLabels(page);
  for (const label of VISIBLE_LABELS) expect(labels, label).toContain(label);
  expect(labels).not.toContain("Compression (server)");
  expect(labels).not.toContain("Companion");

  for (const tab of VISIBLE_TABS) {
    await gotoReady(page, server.uiUrl(`settings/${tab}`));
    await expect(page.locator('[data-ui-surface="settings-page"]')).toHaveCount(1);
    await expect(page).toHaveURL(server.uiUrl(`settings/${tab}`));
    await expect(
      page.locator('[data-ui-surface="editor"][data-ui-editor-host="page"]'),
    ).toHaveCount(1);
    await expect(page.locator('[data-ui-surface="editor"]')).toHaveCount(1);

    const isCollection = COLLECTION_TABS.has(tab);
    if (isCollection) {
      await expect(page.locator("[data-ui-collection-workspace]")).toHaveCount(1);
    } else {
      // Every page module carries its tab id on the page root.
      await expect(page.locator(`[data-ui-page="${tab}"]`)).toHaveCount(1);
    }
    if (tab === "defaults") {
      await expect(page.locator("[data-ui-editor-content]")).toContainText("Party behaviour");
    }

    const regions = page.locator("[data-ui-action-region]");
    const regionCount = await regions.count();
    const saves = await page.locator("[data-ui-save]").count();
    // Never two action regions on one mounted surface (ui-cutover.md 6.7).
    expect(regionCount, `${tab}: action regions`).toBeLessThanOrEqual(1);
    if (isCollection) {
      // Base fixture collections open with no selection: Add primary, no Save.
      expect(regionCount, `${tab}: unselected collection`).toBe(0);
      expect(saves, `${tab}: unselected collection Save`).toBe(0);
    } else if (COMMAND_OR_READONLY.has(tab)) {
      expect(regionCount, `${tab}: command/readonly footer`).toBe(0);
      expect(saves, `${tab}: command/readonly Save`).toBe(0);
    } else {
      expect(regionCount, `${tab}: draft action region`).toBe(1);
      await expect(regions.first()).toHaveAttribute("data-ui-action-mode", "draft");
      expect(saves, `${tab}: draft Save`).toBe(1);
    }
  }

  for (const tab of GATED_TABS) {
    await gotoReady(page, server.uiUrl(`settings/${tab}`));
    // Gated rows are absent and redirect to the first visible page with no
    // copy, so the route never renders a gated page.
    await expect(page).toHaveURL(server.uiUrl("settings/chat-config"));
    await expect(page.locator(`[data-ui-page="${tab}"]`)).toHaveCount(0);
    await expect(page.locator('[data-ui-page="chat-config"]')).toHaveCount(1);
  }
});

test("settings nav renders the 17 grouped items and omits the gated rows", async ({
  page,
  server,
}) => {
  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-page="profile"]')).toBeVisible();

  expect(await page.locator("[data-ui-nav-item]").count()).toBe(17);
  const ids = await page
    .locator("[data-ui-nav-item]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-ui-nav-item")));
  expect(ids).toEqual([...VISIBLE_TABS]);
  const groups = await page.locator("[data-ui-nav-group]").allTextContents();
  expect(groups.map((text) => text.trim())).toEqual([
    "Profile",
    "Generation",
    "Data",
    "Account",
    "Admin",
  ]);
  await expect(page.locator('[data-ui-nav-item="compression-server"]')).toHaveCount(0);
  await expect(page.locator('[data-ui-nav-item="companion"]')).toHaveCount(0);
});

test("debug and about render as tabs and admin system/backup remain reachable", async ({
  page,
  server,
}) => {
  await gotoReady(page, server.uiUrl("settings/profile"));
  const labels = await settingsNavLabels(page);
  expect(labels).toContain("Debug");
  expect(labels).toContain("About");
  expect(labels).toContain("Server");
  expect(labels).toContain("Backup");

  await gotoReady(page, server.uiUrl("settings/debug"));
  await expect(page.locator('[data-ui-page="debug"]')).toBeVisible();
  await gotoReady(page, server.uiUrl("settings/about"));
  await expect(page.locator('[data-ui-page="about"]')).toBeVisible();
  await gotoReady(page, server.uiUrl("settings/system"));
  await expect(page.locator('[data-ui-page="system"]')).toBeVisible();
  await gotoReady(page, server.uiUrl("settings/backup"));
  await expect(page.locator('[data-ui-page="backup"]')).toBeVisible();
});

test("collection tabs render one workspace action region once an entity is selected", async ({
  page,
  server,
}) => {
  const quickReplyName = "E2E Settings Quick Reply";
  await apiJson(server, "DELETE", `/quickreplies/${encodeURIComponent(quickReplyName)}`).catch(
    () => {},
  );
  await apiJson(server, "PUT", `/quickreplies/${encodeURIComponent(quickReplyName)}`, {
    text: "E2E settings quick reply.",
    shortcut: "",
    category: "General",
  });
  try {
    // connections: the base fixture has one connection.
    await gotoReady(page, server.uiUrl("settings/connections"));
    await expect(page.locator("[data-ui-collection-workspace]")).toHaveCount(1);
    const connectionRow = page.locator("[data-ui-connection-row]").first();
    await expect(connectionRow).toBeVisible({ timeout: 10000 });
    await connectionRow.click();
    await expect(page.locator("[data-ui-action-region]")).toHaveCount(1, { timeout: 10000 });
    await expect(page.locator("[data-ui-action-region]")).toHaveAttribute(
      "data-ui-action-mode",
      "draft",
    );
    await expect(page.locator("[data-ui-save]")).toHaveCount(1);

    // users: the base fixture has one admin account.
    await gotoReady(page, server.uiUrl("settings/users"));
    const userRow = page.locator("[data-ui-collection-row]").first();
    await expect(userRow).toBeVisible({ timeout: 10000 });
    await userRow.click();
    await expect(page.locator("[data-ui-action-region]")).toHaveCount(1, { timeout: 10000 });
    await expect(page.locator("[data-ui-save]")).toHaveCount(1);

    // regex: the shipped defaults provide rules, so a row is selectable.
    await gotoReady(page, server.uiUrl("settings/regex"));
    const ruleRow = page.locator("[data-ui-collection-row]").first();
    await expect(ruleRow).toBeVisible({ timeout: 10000 });
    await ruleRow.click();
    await expect(page.locator("[data-ui-action-region]")).toHaveCount(1, { timeout: 10000 });
    await expect(page.locator("[data-ui-save]")).toHaveCount(1);

    // quick-replies: one temporary row proves the same collection host path.
    await gotoReady(page, server.uiUrl("settings/quick-replies"));
    const quickRow = page
      .locator("[data-ui-collection-row]")
      .filter({ hasText: quickReplyName })
      .first();
    await expect(quickRow).toBeVisible({ timeout: 10000 });
    await quickRow.click();
    await expect(page.locator("[data-ui-action-region]")).toHaveCount(1, { timeout: 10000 });
    await expect(page.locator("[data-ui-save]")).toHaveCount(1);
  } finally {
    await apiJson(server, "DELETE", `/quickreplies/${encodeURIComponent(quickReplyName)}`).catch(
      () => {},
    );
  }
});

test("settings page host paints the skeleton while auth/defaults resolve", async ({
  page,
  server,
}) => {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pattern = /\/auth\/status(\?|$)/;
  await page.route(pattern, async (route) => {
    await gate;
    await route.continue();
  });
  try {
    const navigation = page.goto(server.uiUrl("settings/profile")).catch(() => null);
    await expect(page.locator('[data-ui-surface="settings-page"]')).toHaveCount(1);
    await expect(
      page.locator('[data-ui-surface="settings-skeleton"][aria-busy="true"]'),
    ).toBeVisible();
    await expect(page.locator('[data-ui-surface="editor"]')).toHaveCount(0);
    release?.();
    await navigation;
    await expect(page.locator('[data-ui-page="profile"]')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-ui-surface="settings-skeleton"]')).toHaveCount(0);
  } finally {
    release?.();
    await page.unroute(pattern).catch(() => {});
  }
});

test("settings kind window/popout body remains the accepted placeholder (6.5 amendment)", async ({
  page,
  server,
}) => {
  const savedWindows = await saveRow(server, "windows", "registry");
  await writeUIState(server, "windows", "registry", {
    open: ["settings@global"],
    host: { "settings@global": "popout" },
  });
  try {
    await gotoReady(page, server.uiUrl("window/settings?tab=profile"));
    await expect(page).toHaveURL(server.uiUrl("window/settings?tab=profile"));
    const frame = page.locator('[data-ui-surface="window:settings@global"]');
    await expect(frame).toHaveCount(1, { timeout: 10000 });
    await expect(frame).toHaveAttribute("data-ui-ready", "surface");
    const placeholder = frame.locator('[data-ui-surface="settings"][data-ui-state="loading"]');
    await expect(placeholder).toHaveCount(1);
    // The amendment: the real settings page host is NOT mounted in the window.
    await expect(frame.locator('[data-ui-page="profile"]')).toHaveCount(0);
    await expect(page.locator('[data-ui-surface="window-unavailable"]')).toHaveCount(0);
  } finally {
    await restoreRow(server, "windows", "registry", savedWindows);
  }
});
