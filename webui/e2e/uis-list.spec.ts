// ui-cutover.md 7.3 row 19 -- served-theme listing.
// Pass criterion: `default` present and first; the synthetic theme listed with
// `hasMetadata: false`; direct URL works for both and for the current UI base.
import { expect, test } from "./fixtures";
import { apiJson, gotoReady } from "./lib/harness";

interface UiInfo {
  id: string;
  name: string;
  version: string;
  apiVersion?: number;
  entry: string;
  hasMetadata: boolean;
}

test("GET /uis lists default first and theme-b without metadata", async ({ server }) => {
  const uis = await apiJson<UiInfo[]>(server, "GET", "/uis");
  expect(Array.isArray(uis)).toBe(true);
  expect(uis.length).toBeGreaterThanOrEqual(2);
  expect(uis[0]?.id).toBe("default");

  const themeB = uis.find((ui) => ui.id === "theme-b");
  expect(themeB).toBeDefined();
  expect(themeB?.hasMetadata).toBe(false);
  expect(themeB?.entry).toBe("index.html");
  expect(themeB?.apiVersion).toBeUndefined();
});

test("direct access serves default, theme-b, and the current UI base", async ({
  page,
  server,
  request,
}) => {
  // default is the shipped folder; before cutover it is the Lit build, after
  // cutover the React build. Either way its entry document is HTML with a root.
  const defaultRes = await request.get(`${server.url}/default/`);
  expect(defaultRes.status()).toBe(200);
  expect(defaultRes.headers()["content-type"] ?? "").toContain("text/html");
  const defaultHtml = await defaultRes.text();
  expect(defaultHtml).toMatch(/<div id="root"|<app-shell/);

  // Synthetic metadata-less theme: direct browser access renders its root.
  const themeRes = await page.goto(`${server.url}/theme-b/`);
  expect(themeRes?.status()).toBe(200);
  const themeRoot = page.locator(
    '[data-ui-surface="host"][data-ui-theme="theme-b"][data-ui-ready="surface"]',
  );
  await expect(themeRoot).toHaveCount(1);
  expect(new URL(page.url()).pathname).toBe("/theme-b/");

  // Current UI base (UI_BASE) boots the React host.
  await gotoReady(page, server.uiUrl(""));
  await expect(page.locator("#root")).toHaveAttribute("data-ui-surface", "host");
  await expect(
    page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
});
