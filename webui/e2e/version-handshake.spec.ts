// ui-cutover.md 7.3 row 20 -- version handshake.
// Pass criterion: mismatch renders the blocking gate with Reload + Open default
// UI; a matching apiVersion boots normally.
import { expect, test } from "./fixtures";
import { apiJson, gotoReady } from "./lib/harness";

interface VersionInfo {
  apiVersion: number;
  version: string;
}

async function routeUiJson(
  page: import("@playwright/test").Page,
  server: { uiBase: string },
  body: { name: string; version: string; apiVersion: number },
): Promise<void> {
  const path = `${server.uiBase}ui.json`;
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    },
  );
}

test("mismatched apiVersion renders the blocking gate and never mounts the shell", async ({
  page,
  server,
}) => {
  const serverInfo = await apiJson<VersionInfo>(server, "GET", "/ui-version");
  const targetApi = serverInfo.apiVersion + 1;
  await routeUiJson(page, server, {
    name: "Test UI",
    version: "9.9.9",
    apiVersion: targetApi,
  });

  await page.goto(server.uiUrl(""));

  const gate = page.locator('[data-ui-gate="version"]');
  await expect(gate).toHaveCount(1);
  await expect(gate).toHaveAttribute("data-ui-version", String(targetApi));
  await expect(gate).toContainText(`Test UI`);
  await expect(gate).toContainText(`This UI targets 9.9.9 (api ${targetApi})`);
  await expect(gate).toContainText(`the server speaks ${serverInfo.version}`);
  await expect(gate.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(gate.getByRole("link", { name: "Open default UI" })).toHaveAttribute(
    "href",
    "/",
  );
  await expect(page.locator('[data-ui-surface="shell"]')).toHaveCount(0);
  await expect(page.locator("#root")).not.toHaveAttribute("data-ui-ready", "surface");
});

test("matching apiVersion boots the app without a gate", async ({ page, server }) => {
  const serverInfo = await apiJson<VersionInfo>(server, "GET", "/ui-version");
  await routeUiJson(page, server, {
    name: "Test UI",
    version: "9.9.9",
    apiVersion: serverInfo.apiVersion,
  });

  await gotoReady(page, server.uiUrl(""));
  await expect(page.locator('[data-ui-gate="version"]')).toHaveCount(0);
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
});

test("a UI without ui.json skips the handshake and boots normally", async ({
  page,
  server,
}) => {
  await gotoReady(page, server.uiUrl(""));
  await expect(page.locator('[data-ui-gate="version"]')).toHaveCount(0);
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
});
