// Shared E2E helpers for the Phase 2 spec packages. No app-react source is
// imported here (only the fixtures API and its config re-export).
//
// Exports:
// - fixtureIs(...names): true when E2E_FIXTURE names one of `names`.
// - skipUnlessFixture(...names): calls test.skip when the fixture differs.
// - apiJson(server, method, path, body?): JSON fetch against server.url; throws
//   with status + body text on failure; undefined for 204/empty.
// - readUIState(server, namespace, key, scope?): one UI-state row or null.
// - writeUIState(server, namespace, key, value, scope?): upsert (create/update).
// - deleteUIState(server, namespace, key, scope?): remove one row.
// - setThemeConfig(server, patch): patch theme/active for the current UI and
//   return a restore() that writes the previous row back (or deletes it when it
//   was absent).
// - gotoReady(page, url): goto then wait for root ready and, for non-popout
//   routes under the UI base, the shell ready boundary.
// - gotoChat(page, server, chatId?): open the fixture chat and wait for root,
//   shell, chat-stream, and composer ready boundaries.
import type { Page } from "@playwright/test";
import { expect, fixtureName, loadFixtureMeta, test } from "../fixtures";
import type { E2EServer } from "../fixtures";
import { uiIdFromBase } from "../fixtures/config";

export type ColorScheme = "light" | "dark" | "contrast";
export type SizePreset = "compact" | "comfortable" | "spacious";

export interface ThemePatch {
  colorScheme?: ColorScheme;
  sizePreset?: SizePreset;
}

export interface UIStateRowValue {
  revision: number;
  value: unknown;
}

const JSON_HEADERS = { "content-type": "application/json" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function rowPath(server: E2EServer, namespace: string, key: string, scope: string): string {
  const ui = uiIdFromBase(server.uiBase);
  return (
    `/ui-state/${encodeURIComponent(ui)}/${encodeURIComponent(namespace)}/` +
    `${encodeURIComponent(key)}?scope=${encodeURIComponent(scope)}`
  );
}

export function fixtureIs(...names: string[]): boolean {
  return names.includes(fixtureName());
}

export function skipUnlessFixture(...names: string[]): void {
  test.skip(!fixtureIs(...names), `requires E2E_FIXTURE=${names.join(",")}`);
}

export async function apiJson<T = unknown>(
  server: E2EServer,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const url = `${server.url}${path.startsWith("/") ? path : `/${path}`}`;
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = JSON_HEADERS;
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`e2e api: ${method} ${path}: HTTP ${res.status} ${text}`);
  }
  if (res.status === 204 || text.trim() === "") return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`e2e api: ${method} ${path}: response is not JSON: ${text.slice(0, 200)}`);
  }
}

export async function readUIState(
  server: E2EServer,
  namespace: string,
  key: string,
  scope = "ui",
): Promise<UIStateRowValue | null> {
  const path = rowPath(server, namespace, key, scope);
  const res = await fetch(`${server.url}${path}`);
  if (res.status === 404) return null;
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`e2e api: GET ${path}: HTTP ${res.status} ${text}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`e2e api: GET ${path}: response is not JSON: ${text.slice(0, 200)}`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`e2e api: GET ${path}: response is not a row object`);
  }
  return {
    revision: typeof parsed.revision === "number" ? parsed.revision : 0,
    value: parsed.value,
  };
}

export async function writeUIState(
  server: E2EServer,
  namespace: string,
  key: string,
  value: unknown,
  scope = "ui",
): Promise<void> {
  // Overwrite skips the revision token, so one write path works for both the
  // create case and the update case (revision still advances server-side).
  await apiJson(server, "PUT", rowPath(server, namespace, key, scope), {
    revision: 0,
    value,
    overwrite: true,
  });
}

export async function deleteUIState(
  server: E2EServer,
  namespace: string,
  key: string,
  scope = "ui",
): Promise<void> {
  await apiJson(server, "DELETE", rowPath(server, namespace, key, scope));
}

function fallbackThemeEnvelope(): Record<string, unknown> {
  return {
    activeId: "default",
    themes: [
      {
        id: "default",
        name: "Default",
        config: { colorScheme: "dark", sizePreset: "comfortable" },
      },
    ],
  };
}

function patchedThemeEnvelope(raw: unknown, patch: ThemePatch): Record<string, unknown> {
  const envelope = isRecord(raw) && Array.isArray(raw.themes) && raw.themes.length > 0
    ? cloneJson(raw)
    : fallbackThemeEnvelope();
  const themes = envelope.themes as unknown[];
  const activeId = typeof envelope.activeId === "string" ? envelope.activeId : "";
  let active = themes.find(
    (item): item is Record<string, unknown> => isRecord(item) && item.id === activeId,
  );
  if (!active) {
    active = themes.find((item): item is Record<string, unknown> => isRecord(item));
  }
  if (!active) {
    const fallback = fallbackThemeEnvelope();
    envelope.activeId = fallback.activeId;
    envelope.themes = fallback.themes;
    active = (fallback.themes as Record<string, unknown>[])[0];
  }
  const currentConfig = isRecord(active.config) ? active.config : {};
  active.config = { ...currentConfig, ...patch };
  return envelope;
}

export async function setThemeConfig(
  server: E2EServer,
  patch: ThemePatch,
): Promise<() => Promise<void>> {
  const original = await readUIState(server, "theme", "active", "ui");
  const next = patchedThemeEnvelope(original?.value, patch);
  await writeUIState(server, "theme", "active", next, "ui");
  return async () => {
    if (original === null) {
      await deleteUIState(server, "theme", "active", "ui");
    } else {
      await writeUIState(server, "theme", "active", cloneJson(original.value), "ui");
    }
  };
}

function isPopoutRoute(url: string): boolean {
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  // `/<ui>/window/<kind>` renders the popout layer without the shell.
  return segments.length >= 2 && segments[1] === "window";
}

export async function gotoReady(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
  if (!isPopoutRoute(page.url())) {
    await expect(
      page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
    ).toHaveCount(1);
  }
}

export async function gotoChat(page: Page, server: E2EServer, chatId?: string): Promise<void> {
  const id = chatId ?? loadFixtureMeta().chatId;
  await gotoReady(page, server.uiUrl(`chat/${encodeURIComponent(id)}`));
  await expect(
    page.locator('[data-ui-surface="chat-stream"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-ui-surface="composer"][data-ui-ready="surface"]'),
  ).toHaveCount(1);
}
