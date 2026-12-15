// Shared helpers for the Phase 2 chat-flow specs (ui-cutover.md 7.3 rows 1-9).
// No app-react source is imported here: only the fixtures API, the harness
// helpers, and plain HTTP calls against the per-worker server.
import { expect } from "../fixtures";
import type { Page, Locator, Request } from "@playwright/test";
import type { E2EServer, FixtureMeta } from "../fixtures";
import {
  apiJson,
  deleteUIState,
  gotoChat,
  readUIState,
  writeUIState,
} from "./harness";
import type { UIStateRowValue } from "./harness";

export interface TurnRow {
  id: number;
  ts: number;
  role: "user" | "assistant" | "system";
  member: number | null;
  text: string;
  position: number;
  origin?: string;
  meta?: {
    slot?: string;
    phase?: string;
    owner_kind?: string;
    owner_member?: number;
    system?: boolean;
    prompt?: { stale?: boolean };
    [key: string]: unknown;
  };
}

export interface SyncCandidate {
  id: string;
  text: string;
}

export interface SyncSlot {
  key: string;
  candidates: SyncCandidate[];
  index: number;
  committed: number;
  pending: boolean;
  member?: number;
  position?: number;
  [key: string]: unknown;
}

export interface SyncSnapshot {
  epoch: number;
  seq: number;
  history: TurnRow[];
  current_turn: {
    anchor_id: number;
    position?: number;
    slots: SyncSlot[];
  };
  jobs?: unknown[];
}

export interface ConnectionRow {
  id: number;
  type: string;
  name: string;
  api_id: number;
  config?: Record<string, unknown>;
  updated_at?: string;
  [key: string]: unknown;
}

export interface TrackedRequest {
  method: string;
  url: string;
  pathname: string;
  search: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// --- REST data shaping ------------------------------------------------------

export function scratchUniverse(meta: FixtureMeta): string {
  const fromChat = meta.chats[0]?.universe;
  if (fromChat) return fromChat;
  const ids = meta.ids;
  if (typeof ids.universe === "string") return ids.universe;
  const universes = ids.universes;
  if (Array.isArray(universes) && typeof universes[0] === "string") return universes[0];
  throw new Error("e2e chat helper: fixture meta carries no universe");
}

export function fixtureConnectionId(meta: FixtureMeta): number {
  const raw = meta.ids.connection;
  const id = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error(`e2e chat helper: fixture meta has no connection id (${String(raw)})`);
  }
  return id;
}

export function fixtureCharacterId(meta: FixtureMeta): number {
  const raw = meta.ids.characters;
  if (Array.isArray(raw) && typeof raw[0] === "number") return raw[0];
  if (Array.isArray(raw) && typeof raw[0] === "string" && Number(raw[0]) > 0) {
    return Number(raw[0]);
  }
  throw new Error("e2e chat helper: fixture meta has no character id");
}

// Scratch chats navigate the SPA to a non-fixture chat; the shell's D-17
// rebind then rewrites the persisted `tabs/rails` row to that chat's keys. The
// worker server is shared across tests, so snapshot the row before the first
// scratch chat and restore it once the last scratch chat is deleted.
interface ScratchRailsState {
  original: UIStateRowValue | null;
  captured: boolean;
  chats: Set<number>;
}

const scratchRails = new Map<string, ScratchRailsState>();

async function acquireScratchRails(server: E2EServer): Promise<ScratchRailsState> {
  const existing = scratchRails.get(server.url);
  if (existing) return existing;
  let original: UIStateRowValue | null = null;
  let captured = false;
  try {
    original = await readUIState(server, "tabs", "rails");
    captured = true;
  } catch {
    // Snapshot failure must not block the test; restoration is skipped below.
  }
  const raced = scratchRails.get(server.url);
  if (raced) return raced;
  const state: ScratchRailsState = { original, captured, chats: new Set() };
  scratchRails.set(server.url, state);
  return state;
}

async function restoreScratchRails(server: E2EServer, state: ScratchRailsState): Promise<void> {
  if (!state.captured) return;
  try {
    if (state.original === null) {
      await deleteUIState(server, "tabs", "rails");
    } else {
      await writeUIState(server, "tabs", "rails", cloneJson(state.original.value));
    }
  } catch {
    // Best-effort hygiene; never mask the test's own result.
  }
}

export async function createScratchChat(
  server: E2EServer,
  meta: FixtureMeta,
  name: string,
): Promise<number> {
  const rails = await acquireScratchRails(server);
  let created: { id: number };
  try {
    created = await apiJson<{ id: number }>(server, "POST", "/chats", {
      universe: scratchUniverse(meta),
      name,
      connection_id: fixtureConnectionId(meta),
    });
  } catch (error) {
    if (rails.chats.size === 0 && scratchRails.get(server.url) === rails) {
      scratchRails.delete(server.url);
    }
    throw error;
  }
  if (!created || !Number.isFinite(created.id) || created.id <= 0) {
    if (rails.chats.size === 0 && scratchRails.get(server.url) === rails) {
      scratchRails.delete(server.url);
    }
    throw new Error(`e2e chat helper: create chat returned ${JSON.stringify(created)}`);
  }
  rails.chats.add(created.id);
  return created.id;
}

export async function deleteScratchChat(server: E2EServer, chatId: number): Promise<void> {
  if (!Number.isFinite(chatId) || chatId <= 0) return;
  try {
    await apiJson(server, "POST", `/chats/${chatId}/jobs/cancel-active`);
  } catch {
    // best effort; deletion still removes the session
  }
  try {
    await apiJson(server, "DELETE", `/chats/${chatId}`);
  } catch {
    // cleanup must not mask a test failure
  }
  const state = scratchRails.get(server.url);
  if (!state || !state.chats.delete(chatId)) return;
  if (state.chats.size > 0) return;
  scratchRails.delete(server.url);
  await restoreScratchRails(server, state);
}

export async function appendTurn(
  server: E2EServer,
  chatId: number,
  role: "user" | "assistant" | "system",
  text: string,
  member?: number,
): Promise<void> {
  const body: Record<string, unknown> = { role, text };
  if (member !== undefined) body.member = member;
  await apiJson(server, "POST", `/chats/${chatId}/turns?limit=1`, body);
}

export async function seedTurns(
  server: E2EServer,
  chatId: number,
  turns: ReadonlyArray<{
    role: "user" | "assistant" | "system";
    text: string;
    member?: number;
  }>,
): Promise<TurnRow[]> {
  for (const turn of turns) {
    await appendTurn(server, chatId, turn.role, turn.text, turn.member);
  }
  return listTurns(server, chatId);
}

export async function listTurns(server: E2EServer, chatId: number): Promise<TurnRow[]> {
  const body = await apiJson<{ turns?: TurnRow[] }>(
    server,
    "GET",
    `/chats/${chatId}/turns?limit=200`,
  );
  const rows = Array.isArray(body.turns) ? body.turns : [];
  return [...rows].sort((a, b) => a.position - b.position || a.id - b.id);
}

export async function getSync(server: E2EServer, chatId: number): Promise<SyncSnapshot> {
  return apiJson<SyncSnapshot>(server, "GET", `/chats/${chatId}/sync`);
}

export async function waitForSync(
  server: E2EServer,
  chatId: number,
  predicate: (snapshot: SyncSnapshot) => boolean,
  timeoutMs = 15_000,
): Promise<SyncSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let last: SyncSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await getSync(server, chatId);
    if (predicate(last)) return last;
    await sleep(50);
  }
  throw new Error(`waitForSync timed out: ${JSON.stringify(last)}`);
}

export async function waitForTurns(
  server: E2EServer,
  chatId: number,
  predicate: (rows: TurnRow[]) => boolean,
  timeoutMs = 15_000,
): Promise<TurnRow[]> {
  const deadline = Date.now() + timeoutMs;
  let rows: TurnRow[] = [];
  while (Date.now() < deadline) {
    rows = await listTurns(server, chatId);
    if (predicate(rows)) return rows;
    await sleep(50);
  }
  throw new Error(`waitForTurns timed out: ${JSON.stringify(rows)}`);
}

export function slotOf(snapshot: SyncSnapshot, key: string): SyncSlot | null {
  return snapshot.current_turn?.slots?.find((slot) => slot.key === key) ?? null;
}

export async function addPartyMember(
  server: E2EServer,
  chatId: number,
  persona: number,
  config: Record<string, unknown> = {},
): Promise<number> {
  const created = await apiJson<{ id: number }>(server, "POST", `/chats/${chatId}/party`, {
    persona,
    config,
  });
  if (!created || !Number.isFinite(created.id)) {
    throw new Error(`e2e chat helper: add party member returned ${JSON.stringify(created)}`);
  }
  return created.id;
}

// --- Connection config snapshot / mutate / restore --------------------------

export async function getConnectionConfig(
  server: E2EServer,
  connectionId: number,
): Promise<Record<string, unknown>> {
  const body = await apiJson<{ connections?: ConnectionRow[] }>(
    server,
    "GET",
    "/connections",
  );
  const row = (body.connections ?? []).find((entry) => entry.id === connectionId);
  if (!row) throw new Error(`e2e chat helper: connection ${connectionId} not found`);
  return cloneJson(row.config ?? {});
}

export async function patchConnectionConfig(
  server: E2EServer,
  connectionId: number,
  config: Record<string, unknown>,
): Promise<void> {
  await apiJson(server, "PATCH", `/connections/${connectionId}`, { config });
}

export function withChatPath(
  config: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const copy = cloneJson(config ?? {});
  const params = isRecord(copy.params) ? cloneJson(copy.params) : {};
  const chat = isRecord(params.chat) ? cloneJson(params.chat) : {};
  chat.path = path;
  params.chat = chat;
  copy.params = params;
  return copy;
}

export async function withConnectionChatPath<T>(
  server: E2EServer,
  connectionId: number,
  path: string,
  run: () => Promise<T>,
): Promise<T> {
  const original = await getConnectionConfig(server, connectionId);
  await patchConnectionConfig(server, connectionId, withChatPath(original, path));
  try {
    return await run();
  } finally {
    await patchConnectionConfig(server, connectionId, original);
  }
}

// --- UI helpers -------------------------------------------------------------

export async function openChat(
  page: Page,
  server: E2EServer,
  chatId: number,
): Promise<void> {
  await gotoChat(page, server, String(chatId));
}

export async function openMessageMenu(card: Locator): Promise<void> {
  await card.getByRole("button", { name: "Message actions", exact: true }).click();
}

export async function openTailMenu(turn: Locator): Promise<void> {
  await turn.getByRole("button", { name: "Tail actions", exact: true }).click();
}

export async function chooseMenuItem(page: Page, label: string): Promise<void> {
  const item = page.getByRole("menuitem", { name: label, exact: true });
  await expect(item).toBeVisible();
  await item.click();
}

export function dialog(page: Page): Locator {
  return page.getByRole("dialog").last();
}

export async function confirmDialog(page: Page, buttonLabel: string): Promise<void> {
  const box = dialog(page);
  await expect(box).toBeVisible();
  await box.getByRole("button", { name: buttonLabel, exact: true }).click();
  await expect(box).toHaveCount(0);
}

export async function cancelDialog(page: Page): Promise<void> {
  const box = dialog(page);
  await expect(box).toBeVisible();
  await box.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(box).toHaveCount(0);
}

export async function fillComposer(page: Page, text: string): Promise<void> {
  const input = page.locator('[data-ui-surface="composer"] [data-composer-input]');
  await input.fill(text);
}

export async function clickComposerSend(page: Page): Promise<void> {
  await page.locator('[data-ui-surface="composer"] [data-composer-send]').click();
}

export async function sendComposer(page: Page, text: string): Promise<void> {
  await fillComposer(page, text);
  await clickComposerSend(page);
}

export async function confirmCancelEnabled(server: E2EServer): Promise<boolean> {
  const user = await apiJson<{ config?: { composer?: { confirm_cancel?: boolean } } }>(
    server,
    "GET",
    "/user",
  );
  return user?.config?.composer?.confirm_cancel !== false;
}

/** Clicks the composer Stop control, confirming the modal when the profile asks. */
export async function stopComposer(page: Page, server: E2EServer): Promise<void> {
  const send = page.locator('[data-ui-surface="composer"] [data-composer-send]');
  await expect(send).toBeVisible();
  const label = (await send.innerText()).trim();
  if (label !== "Stop") {
    throw new Error(`e2e chat helper: composer commit control reads ${JSON.stringify(label)}, not Stop`);
  }
  await send.click();
  if (await confirmCancelEnabled(server)) {
    const box = dialog(page);
    await expect(box).toBeVisible();
    await expect(box).toContainText("Stop generation?");
    await box.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(box).toHaveCount(0);
  }
}

export async function editViaCardMenu(
  page: Page,
  card: Locator,
  nextText: string,
): Promise<void> {
  await openMessageMenu(card);
  await chooseMenuItem(page, "Edit");
  const box = dialog(page);
  await expect(box).toBeVisible();
  const input = page.locator("[data-ui-dialog-input]");
  await expect(input).toBeVisible();
  await input.fill(nextText);
  await page.locator("[data-ui-dialog-save]").click();
  await expect(box).toHaveCount(0);
}

// --- Request tracking -------------------------------------------------------

export interface RequestTracker {
  all: TrackedRequest[];
  count(pathname: string, method?: string): number;
  matching(pathname: string, method?: string): TrackedRequest[];
  dispose(): void;
}

export function trackRequests(page: Page): RequestTracker {
  const all: TrackedRequest[] = [];
  const onRequest = (request: Request): void => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    all.push({
      method: request.method(),
      url: request.url(),
      pathname: url.pathname,
      search: url.search,
    });
  };
  page.on("request", onRequest);
  return {
    all,
    count(pathname: string, method?: string): number {
      return all.filter(
        (entry) =>
          entry.pathname === pathname && (method === undefined || entry.method === method),
      ).length;
    },
    matching(pathname: string, method?: string): TrackedRequest[] {
      return all.filter(
        (entry) =>
          entry.pathname === pathname && (method === undefined || entry.method === method),
      );
    },
    dispose(): void {
      page.off("request", onRequest);
    },
  };
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 15_000,
  message = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() >= deadline) throw new Error(`e2e chat helper: timed out waiting for ${message}`);
    await sleep(50);
  }
}
