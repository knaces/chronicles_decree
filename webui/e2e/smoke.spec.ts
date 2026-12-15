// Phase 0 smoke (ui-foundation.md 15 Phase 0): the assembled React build boots
// at /react/, a fixture chat opens, and each worker reads back its own seeded
// row. Selectors are only #root and the F-21 `data-ui-*` hooks.
import { expect, test } from "./fixtures";
import { uiIdFromBase } from "./fixtures/config";

test("@smoke boots the React host at /react/", async ({ page, server, request }) => {
  await page.goto(server.uiUrl(""));

  await expect(page.locator("#root")).toHaveAttribute("data-ui-surface", "host");
  await expect(page.locator("#root")).toBeVisible();
  await expect(page.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
  await expect(page.locator("#ui-tokens")).toHaveCount(1);

  const uiId = uiIdFromBase(server.uiBase);
  const res = await request.get(`${server.url}/ui-state/${uiId}/layout/shell`);
  expect(res.status()).toBe(200);
  const row = (await res.json()) as { value?: { wide?: { left?: number } } };
  expect(row.value?.wide?.left).toBe(server.expectedLayoutLeft);
});

test("@smoke opens a fixture chat", async ({ page, server, chatId }) => {
  await page.goto(server.uiUrl(`chat/${chatId}`));

  expect(new URL(page.url()).pathname).toBe(`/react/chat/${chatId}`);
  await expect(page.locator("#root")).toHaveAttribute("data-ui-surface", "host");
  await expect(page.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
});

// Guards the regression where the lowercase-only key grammar 400'd the boot
// batch read of the catalog's camelCase `prefs` keys (`ui-state-catalog.ts`).
test("@smoke prefs camelCase keys pass validation", async ({ server, request }) => {
  const uiId = uiIdFromBase(server.uiBase);
  const res = await request.post(`${server.url}/ui-state/read`, {
    data: { ui: uiId, scopes: ["ui"], select: { prefs: ["safeMode", "lastChatId"] } },
  });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as {
    rows?: Array<{ namespace?: string; key?: string; value?: unknown }>;
  };
  const row = (body.rows ?? []).find((r) => r.namespace === "prefs" && r.key === "safeMode");
  expect(row?.value).toBe(false);
});
