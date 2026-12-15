// Shared helpers for the P6 Phase 2 app-flow specs (ui-cutover.md 7.3 rows 13,
// 14, 15, 21, 22). No app-react source is imported here: only the fixtures API,
// the harness helpers, and DOM/ARIA observations.
import type { Locator, Page } from "@playwright/test";
import { expect } from "../fixtures";
import type { E2EServer } from "../fixtures";
import { readUIState } from "./harness";
import { restoreRow, saveRow } from "./panels";
import { geometryRowFor, windowFrame } from "./readers";

export interface WindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Snapshot several UI-state rows in one pass; restore them in one idempotent call. */
export async function snapshotRows(
  server: E2EServer,
  entries: ReadonlyArray<readonly [namespace: string, key: string, scope?: string]>,
): Promise<() => Promise<void>> {
  const saved: Array<{
    namespace: string;
    key: string;
    scope: string;
    row: Awaited<ReturnType<typeof saveRow>>;
  }> = [];
  for (const [namespace, key, scope] of entries) {
    const resolvedScope = scope ?? "ui";
    saved.push({
      namespace,
      key,
      scope: resolvedScope,
      row: await saveRow(server, namespace, key, resolvedScope),
    });
  }
  let restored = false;
  return async () => {
    if (restored) return;
    restored = true;
    for (const item of saved) {
      await restoreRow(server, item.namespace, item.key, item.row, item.scope).catch(() => {});
    }
  };
}

/** Reads the persisted geometry row for `key`, or null when absent/junk. */
export async function readWindowGeometry(
  server: E2EServer,
  key: string,
): Promise<WindowGeometry | null> {
  const address = geometryRowFor(key);
  const row = await readUIState(server, "windows", address.key, address.scope);
  const value = row?.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { x, y, width, height } = record;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number"
  ) {
    return null;
  }
  return { x, y, width, height, collapsed: record.collapsed === true };
}

/** Reads `host[key]` from the shared `windows/registry` row. */
export async function readRegistryHost(
  server: E2EServer,
  key: string,
): Promise<string | undefined> {
  const row = await readUIState(server, "windows", "registry", "ui");
  const value = row?.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const host = (value as { host?: unknown }).host;
  if (typeof host !== "object" || host === null || Array.isArray(host)) return undefined;
  const kind = (host as Record<string, unknown>)[key];
  return typeof kind === "string" ? kind : undefined;
}

/** Bounding box of an open window frame, asserting it is rendered. */
export async function windowBox(page: Page, key: string): Promise<Box> {
  const box = await windowFrame(page, key).boundingBox();
  expect(box, `window frame ${key} has a bounding box`).not.toBeNull();
  return { x: box!.x, y: box!.y, width: box!.width, height: box!.height };
}

/** Opens a window's SurfaceMenu by right-clicking the frame's title bar area. */
export async function openWindowMenu(page: Page, key: string): Promise<Locator> {
  const frame = windowFrame(page, key);
  await expect(frame).toBeVisible();
  const box = await frame.boundingBox();
  expect(box, `window frame ${key} has a bounding box`).not.toBeNull();
  const x = box!.x + Math.min(box!.width - 24, 240);
  const y = box!.y + 20;
  await page.mouse.click(x, y, { button: "right" });
  const menu = page.getByRole("menu").last();
  await expect(menu).toBeVisible();
  return menu;
}

/** Visible menu entries' labels (role=menuitem) within `scope`. */
export async function menuItemNames(scope: Page | Locator): Promise<string[]> {
  return scope
    .locator('[role="menuitem"]:visible')
    .evaluateAll((nodes) =>
      nodes
        .map((node) => (node.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter((name) => name.length > 0),
    );
}

/** Closes one open menu and asserts it is gone. */
export async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="menu"]:visible')).toHaveCount(0);
}

/** Focuses a non-editable page target so document shortcuts are not suppressed. */
export async function focusNonEditable(page: Page): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
}

export interface SettingsNavEntry {
  id: string;
  label: string;
}

/** Expanded grouped settings nav entries; empty when the compact Select renders. */
export async function readExpandedSettingsNav(page: Page): Promise<SettingsNavEntry[]> {
  const items = page.locator("[data-ui-nav-item]");
  const combo = page.getByRole("combobox", { name: "Settings page" });
  await expect(items.first().or(combo)).toBeVisible({ timeout: 5000 });
  if ((await items.count()) === 0) return [];
  return items.evaluateAll((nodes) =>
    nodes.map((node) => {
      const clone = node.cloneNode(true) as HTMLElement;
      clone.querySelectorAll("[data-ui-nav-count], svg").forEach((child) => child.remove());
      return {
        id: node.getAttribute("data-ui-nav-item") ?? "",
        label: (clone.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    }),
  );
}

/** Visible settings nav labels, preferring the expanded nav over the compact Select. */
export async function settingsNavLabels(page: Page): Promise<string[]> {
  const entries = await readExpandedSettingsNav(page);
  if (entries.length > 0) return entries.map((entry) => entry.label);
  const combo = page.getByRole("combobox", { name: "Settings page" });
  await expect(combo).toBeVisible();
  await combo.click();
  const options = page.getByRole("option");
  await expect(options.first()).toBeVisible({ timeout: 5000 });
  const labels = (await options.allTextContents()).map((text) => text.trim());
  await page.keyboard.press("Escape");
  return labels.filter((label) => label !== "");
}

/** Selects a settings page by label, clicking the expanded nav item when present. */
export async function selectSettingsNav(page: Page, label: string): Promise<void> {
  const entries = await readExpandedSettingsNav(page);
  const entry = entries.find((candidate) => candidate.label === label);
  if (entry !== undefined) {
    await page.locator(`[data-ui-nav-item="${entry.id}"]`).click();
    return;
  }
  // Compact fallback for narrow widths.
  const combo = page.getByRole("combobox", { name: "Settings page" });
  await expect(combo).toBeVisible();
  await combo.click();
  const option = page.getByRole("option", { name: label, exact: true });
  await expect(option).toBeVisible();
  await option.click();
}
