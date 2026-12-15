// Shared helpers for the P5.4 chat-reader specs (history, turn-detail, context,
// starred). No app-react source is imported here; API shapes are the wire JSON
// the server returns and every mutation has a snapshot/restore helper.
import type { Page, Request } from "@playwright/test";
import { expect } from "../fixtures";
import type { E2EServer } from "../fixtures";
import {
  apiJson,
  deleteUIState,
  gotoReady,
  readUIState,
  writeUIState,
} from "./harness";

export type WindowHostKind = "window" | "popout";

export function historyKey(chatId: string | number): string {
  return `history@chat:${chatId}`;
}

export function turnDetailKey(chatId: string | number, turnId: number): string {
  return `turn-detail@chat:${chatId}#turn:${turnId}`;
}

export function contextKey(chatId: string | number): string {
  return `context@chat:${chatId}`;
}

export function starredKey(chatId: string | number): string {
  return `starred@chat:${chatId}`;
}

export function chatSettingsKey(chatId: string | number): string {
  return `chat-settings@chat:${chatId}`;
}

export interface GeometryRowAddress {
  key: string;
  scope: string;
}

/**
 * Maps a surface instance key to its grammar-legal geometry row address.
 * Chat-scoped instances use the row key `<kind>` (or `<kind>.<segment>...` for
 * `#` fragments such as `#turn:7`) at scope `chat:<id>`; global instances use
 * the row key `<kind>` at scope `ui`. The server key grammar excludes `@` and
 * `:`, so the instance key itself is never a row key.
 */
export function geometryRowFor(instanceKey: string): GeometryRowAddress {
  const at = instanceKey.indexOf("@");
  if (at < 0) return { key: instanceKey, scope: "ui" };
  const kind = instanceKey.slice(0, at);
  const instanceScope = instanceKey.slice(at + 1);
  const hash = instanceScope.indexOf("#");
  const scopePart = hash < 0 ? instanceScope : instanceScope.slice(0, hash);
  const fragment = hash < 0 ? "" : instanceScope.slice(hash + 1);
  const scope = scopePart === "global" ? "ui" : scopePart;
  const key = fragment === "" ? kind : `${kind}.${fragment.replace(/[:#]/g, ".")}`;
  return { key, scope };
}

/**
 * Seeds the shared `windows/registry` row so an in-app window or popout document
 * mounts a surface that has no production UI opener. Returns a restore function
 * that writes the previous row back (or deletes it when it was absent).
 */
export async function seedWindows(
  server: E2EServer,
  entries: Record<string, WindowHostKind>,
): Promise<() => Promise<void>> {
  const original = await readUIState(server, "windows", "registry", "ui");
  // Restore reconciliation moves a window key out of its rail order (single
  // host), so the rails row must come back with the registry row.
  const originalRails = await readUIState(server, "tabs", "rails", "ui");
  const value = { open: Object.keys(entries), host: { ...entries } };
  await writeUIState(server, "windows", "registry", value, "ui");
  let restored = false;
  return async () => {
    if (restored) return;
    restored = true;
    if (original === null) {
      try {
        await deleteUIState(server, "windows", "registry", "ui");
      } catch {
        // The row may already be absent when the surface closed it.
      }
    } else {
      await writeUIState(server, "windows", "registry", original.value, "ui");
    }
    if (originalRails === null) {
      try {
        await deleteUIState(server, "tabs", "rails", "ui");
      } catch {
        // The row may already be absent.
      }
    } else {
      await writeUIState(server, "tabs", "rails", originalRails.value, "ui");
    }
  };
}

export function windowFrame(page: Page, key: string) {
  return page.locator(`[data-ui-surface="window:${key}"]`);
}

export async function expectWindowReady(page: Page, key: string): Promise<void> {
  await expect(
    page.locator(`[data-ui-surface="window:${key}"][data-ui-ready="surface"]`),
  ).toHaveCount(1);
}

export function openPopoutPath(kind: string, query: string): string {
  return `window/${kind}${query === "" ? "" : `?${query}`}`;
}

export async function openPopout(
  page: Page,
  server: E2EServer,
  kind: string,
  key: string,
  query: string,
): Promise<void> {
  await gotoReady(page, server.uiUrl(openPopoutPath(kind, query)));
  await expectWindowReady(page, key);
}

/** Matches one API path with an optional query string; never a child path. */
export function exactApiPath(path: string): RegExp {
  const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}(\\?.*)?$`);
}

export function requestUrl(request: Request): URL {
  return new URL(request.url());
}

export function trackRequests(
  page: Page,
  predicate: (request: Request) => boolean,
): Request[] {
  const seen: Request[] = [];
  page.on("request", (request) => {
    if (predicate(request)) seen.push(request);
  });
  return seen;
}

export interface ApiTurnPromptMeta {
  stale?: boolean;
  total_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  model?: string;
  [key: string]: unknown;
}

export interface ApiTurn {
  id: number;
  ts: number;
  role: string;
  member: number | null;
  text: string;
  summary?: string;
  compressed: boolean;
  compressed_text?: string;
  origin?: string;
  meta?: {
    slot?: string;
    owner_kind?: string;
    system?: boolean;
    extra?: Record<string, unknown>;
    prompt?: ApiTurnPromptMeta;
    [key: string]: unknown;
  };
  position: number;
}

export interface TurnWindow {
  turns: ApiTurn[];
  has_more: boolean;
  next_before: number;
}

export interface ApiSearchHit {
  turn_id: number;
  role: string;
  snippet: string;
  [key: string]: unknown;
}

export interface ApiSearchResponse {
  hits: ApiSearchHit[];
  chats_searched: number;
  truncated: boolean;
}

export function isBoundaryRow(row: ApiTurn): boolean {
  return (
    row.role === "user" || row.origin === "greeting" || row.meta?.owner_kind === "greeting"
  );
}

export function sortTurns(turns: readonly ApiTurn[]): ApiTurn[] {
  return [...turns].sort((a, b) => a.position - b.position || a.id - b.id);
}

export async function listTurnRows(
  server: E2EServer,
  chatId: string | number,
): Promise<ApiTurn[]> {
  const page = await apiJson<TurnWindow>(server, "GET", `/chats/${chatId}/turns`);
  return sortTurns(page.turns);
}

export async function listOpeners(
  server: E2EServer,
  chatId: string | number,
): Promise<ApiTurn[]> {
  return (await listTurnRows(server, chatId)).filter(isBoundaryRow);
}

export function fetchTurnRow(
  server: E2EServer,
  chatId: string | number,
  turnId: number,
): Promise<ApiTurn> {
  return apiJson<ApiTurn>(server, "GET", `/chats/${chatId}/turns/${turnId}`);
}

export function searchTermFor(row: ApiTurn): string {
  const words = row.text.match(/[A-Za-z0-9]{3,}/g) ?? [];
  const longest = [...words].sort((a, b) => b.length - a.length)[0];
  return longest ?? row.text.trim().split(/\s+/)[0] ?? "a";
}

// --- Stream scroll helpers --------------------------------------------------

export async function streamScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => document.getElementById("chat-stream")?.scrollTop ?? -1);
}

export interface StreamTurnSample {
  scrollTop: number;
  visible: boolean;
}

export async function sampleStreamTurn(page: Page, openerId: number): Promise<StreamTurnSample> {
  return page.evaluate((id) => {
    const viewport = document.getElementById("chat-stream");
    const turn = document.querySelector<HTMLElement>(
      `[data-stream-turn="turn:${id}"]`,
    );
    if (!viewport || !turn) {
      return { scrollTop: viewport?.scrollTop ?? -1, visible: false };
    }
    const vp = viewport.getBoundingClientRect();
    const rect = turn.getBoundingClientRect();
    return {
      scrollTop: viewport.scrollTop,
      visible: rect.bottom > vp.top && rect.top < vp.bottom,
    };
  }, openerId);
}

/** Waits until the stream scroll position stops moving after its first paint. */
export async function waitStreamStable(page: Page): Promise<number> {
  let previous = await streamScrollTop(page);
  let stable = 0;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await page.waitForTimeout(120);
    const current = await streamScrollTop(page);
    if (current === previous) {
      stable += 1;
      if (stable >= 2) return current;
    } else {
      stable = 0;
      previous = current;
    }
  }
  return previous;
}

/**
 * Waits for a jump to reveal the target in the stream viewport: the turn
 * intersects the viewport and either the scroll position moved or it was
 * already visible (a short chat that cannot scroll).
 */
export async function waitForStreamTurnRevealed(
  page: Page,
  openerId: number,
  before: StreamTurnSample,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const now = await sampleStreamTurn(page, openerId);
        return now.visible && (now.scrollTop !== before.scrollTop || before.visible);
      },
      { timeout: 8000, message: `stream turn ${openerId} was not revealed` },
    )
    .toBe(true);
}

// --- Favorites / chat lorebook entry helpers --------------------------------

export interface ApiFavorite {
  id: number;
  scope: string;
  book: string;
  name: string;
  position: number;
  missing?: boolean;
  spec?: { description?: string; [key: string]: unknown };
}

export async function listFavorites(
  server: E2EServer,
  chatId: string | number,
): Promise<ApiFavorite[]> {
  const body = await apiJson<{ favorites: ApiFavorite[] }>(
    server,
    "GET",
    `/chats/${chatId}/favorites`,
  );
  return body.favorites ?? [];
}

export function createChatEntry(
  server: E2EServer,
  chatId: string | number,
  name: string,
  note: string,
): Promise<unknown> {
  return apiJson(
    server,
    "POST",
    `/lorebook/entry?scope=chat&chat=${encodeURIComponent(String(chatId))}` +
      `&entry=${encodeURIComponent(name)}`,
    {
      description: note,
      enabled: true,
      transient: true,
      ignore_budget: true,
      on_turn_count: 1,
      priority: 10000,
    },
  );
}

export async function deleteChatEntry(
  server: E2EServer,
  chatId: string | number,
  name: string,
): Promise<void> {
  try {
    await apiJson(
      server,
      "DELETE",
      `/lorebook/entry?scope=chat&chat=${encodeURIComponent(String(chatId))}` +
        `&entry=${encodeURIComponent(name)}`,
    );
  } catch {
    // The entry may not exist (cleanup path only).
  }
}

export function addFavorite(
  server: E2EServer,
  chatId: string | number,
  name: string,
): Promise<ApiFavorite> {
  return apiJson<ApiFavorite>(server, "POST", `/chats/${chatId}/favorites`, {
    scope: "chat",
    book: String(chatId),
    entry: name,
  });
}

export async function deleteFavoriteById(
  server: E2EServer,
  chatId: string | number,
  favoriteId: number,
): Promise<void> {
  try {
    await apiJson(server, "DELETE", `/chats/${chatId}/favorites/${favoriteId}`);
  } catch {
    // The favorite may already be gone (cleanup path only).
  }
}

export async function deleteFavoritesNamed(
  server: E2EServer,
  chatId: string | number,
  name: string,
): Promise<void> {
  for (const favorite of await listFavorites(server, chatId)) {
    if (favorite.name === name) {
      await deleteFavoriteById(server, chatId, favorite.id);
    }
  }
}

/**
 * Restores the chat's favorites to the snapshot taken before a mutating test:
 * deletes every added reference, re-adds any missing original reference, and
 * re-applies the original panel order when it changed.
 */
export async function restoreFavorites(
  server: E2EServer,
  chatId: string | number,
  original: readonly ApiFavorite[],
): Promise<void> {
  const originalIds = new Set(original.map((favorite) => favorite.id));
  for (const favorite of await listFavorites(server, chatId)) {
    if (!originalIds.has(favorite.id)) {
      await deleteFavoriteById(server, chatId, favorite.id);
    }
  }
  let current = await listFavorites(server, chatId);
  for (const favorite of original) {
    const present = current.some(
      (row) =>
        row.id === favorite.id ||
        (row.scope === favorite.scope && row.book === favorite.book && row.name === favorite.name),
    );
    if (!present) {
      try {
        await addFavorite(server, chatId, favorite.name);
      } catch {
        // The original entry is gone; nothing better can be restored.
      }
    }
  }
  current = await listFavorites(server, chatId);
  if (original.length === 0) return;
  const orderedIds: number[] = [];
  for (const favorite of original) {
    const match = current.find(
      (row) =>
        row.id === favorite.id ||
        (row.scope === favorite.scope && row.book === favorite.book && row.name === favorite.name),
    );
    if (match !== undefined) orderedIds.push(match.id);
  }
  if (orderedIds.length !== current.length) return;
  if (orderedIds.join(",") === current.map((row) => row.id).join(",")) return;
  try {
    await apiJson(server, "POST", `/chats/${chatId}/favorites/reorder`, {
      ids: orderedIds,
    });
  } catch {
    // Best-effort order restoration.
  }
}
