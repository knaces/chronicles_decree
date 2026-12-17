import type { JsonObject, JsonValue } from '../contracts/common';
import type { SseFrame } from './sse';
import { UI_NAMESPACES, UI_OWNER_ID } from '../contracts/uistate';
import { UIStateEventResponseSchema, UIStateRowSchema } from '../contracts/wire.generated';
import type {
  UIStateEventResponse,
  UIStateReadResponse,
  UIStateRow,
} from '../contracts/wire.generated';
import { routePath } from '../contracts/endpoints';
import { ApiError, ContractError, requestRoute } from './transport';
import { META_UI_STATE_CURSOR, db, getMeta, setMeta } from './db';
import type { UiStateDoc } from './db';
import { enqueueIntentWithin } from './outbox';
import type { OutboxRow } from './outbox';
import { uiStateFrameSeq } from './worker-core';

// Generic UI-state client logic: RFC 7396 merge patch, known addresses,
// optimistic local writes + outbox intents, 409 conflict retry, feed handler.
// Wire rows omit `ui`; the local mirror injects UI_OWNER_ID locally.

export const UI_STATE_SCHEMA_VERSION = 1;

export interface UiStateAddress {
  namespace: string;
  key: string;
  scope?: string;
}

export interface UiStateSelector {
  namespace: string;
  keys?: string[];
}

export const KNOWN_UI_NAMESPACES: readonly string[] = [
  UI_NAMESPACES.layout,
  UI_NAMESPACES.prefs,
  UI_NAMESPACES.editor,
  UI_NAMESPACES.surfaces,
  UI_NAMESPACES.windows,
];

export const DEFAULT_UI_STATE_SCOPES: readonly string[] = ['ui'];

export function knownUiStateSelectors(): UiStateSelector[] {
  return KNOWN_UI_NAMESPACES.map((namespace) => ({ namespace }));
}

// Server address grammar (server/internal/uistate/uistate.go).
const NAMESPACE_RE = /^[a-z][a-z0-9._-]{0,47}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCOPE_RE = /^[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidUiNamespace(namespace: string): boolean {
  return NAMESPACE_RE.test(namespace);
}

export function isValidUiKey(key: string): boolean {
  return KEY_RE.test(key);
}

export function isValidUiScope(scope: string): boolean {
  return scope === 'ui' || SCOPE_RE.test(scope);
}

// --- RFC 7396 merge patch ---------------------------------------------------

export function isPlainJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJson<T extends JsonValue>(value: T): T {
  return structuredClone(value);
}

/**
 * RFC 7396 merge patch with object guard: objects merge recursively, null
 * deletes a key, arrays and scalars replace. Non-object targets become `{}`.
 * Returns a fresh JSON object (never mutates target or patch).
 */
export function applyMergePatch(target: JsonValue | undefined, patch: JsonObject): JsonValue {
  const result: JsonObject = isPlainJsonObject(target) ? cloneJson(target) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete result[key];
    } else if (isPlainJsonObject(value)) {
      result[key] = applyMergePatch(result[key], value);
    } else {
      result[key] = cloneJson(value);
    }
  }
  return result;
}

/** Compose two merge patches (applying first then second). */
export function composeMergePatches(first: JsonObject, second: JsonObject): JsonObject {
  const composed = applyMergePatch(first, second);
  return isPlainJsonObject(composed) ? composed : {};
}

// --- Address + path helpers -------------------------------------------------

function normalizeAddress(address: UiStateAddress): {
  namespace: string;
  key: string;
  scope: string;
} {
  if (!isValidUiNamespace(address.namespace)) {
    throw new ContractError('params', `Invalid UI-state namespace "${address.namespace}"`);
  }
  if (!isValidUiKey(address.key)) {
    throw new ContractError('params', `Invalid UI-state key "${address.key}"`);
  }
  const scopeRaw = address.scope ?? 'ui';
  if (!isValidUiScope(scopeRaw)) {
    throw new ContractError('params', `Invalid UI-state scope "${scopeRaw}"`);
  }
  return { namespace: address.namespace, key: address.key, scope: scopeRaw };
}

export function uiStateMessageKey(address: UiStateAddress): string {
  const normalized = normalizeAddress(address);
  return `ui:${normalized.namespace}:${normalized.key}:${normalized.scope}`;
}

export function uiStateDeleteMessageKey(address: UiStateAddress): string {
  const normalized = normalizeAddress(address);
  return `ui:${normalized.namespace}:${normalized.key}:${normalized.scope}:delete`;
}

export function uiStateNamespaceDeleteMessageKey(namespace: string, scope: string): string {
  return `ui:${namespace}:namespace:${scope}:delete`;
}

export function uiStateGroup(namespace: string): string {
  return `ui:${namespace}`;
}

function withScope(path: string, scope: string): string {
  return `${path}?scope=${encodeURIComponent(scope)}`;
}

export function uiStateRowPath(address: UiStateAddress): string {
  const normalized = normalizeAddress(address);
  return withScope(
    routePath('uiState.rowPut', {
      ui: UI_OWNER_ID,
      namespace: normalized.namespace,
      key: normalized.key,
    }),
    normalized.scope,
  );
}

export function uiStateRowDeletePath(address: UiStateAddress): string {
  const normalized = normalizeAddress(address);
  return withScope(
    routePath('uiState.rowDelete', {
      ui: UI_OWNER_ID,
      namespace: normalized.namespace,
      key: normalized.key,
    }),
    normalized.scope,
  );
}

export function uiStateNamespaceDeletePath(namespace: string, scope: string): string {
  return withScope(
    routePath('uiState.namespaceDelete', { ui: UI_OWNER_ID, namespace }),
    scope,
  );
}

// --- Row <-> doc conversion + batch read ------------------------------------

function docFromRow(row: UIStateRow, existing?: UiStateDoc): UiStateDoc {
  const now = Date.now();
  return {
    ui: UI_OWNER_ID,
    namespace: row.namespace,
    key: row.key,
    scope: row.scope,
    value: row.value as JsonValue,
    revision: row.revision,
    schemaVersion: row.schema_version,
    updatedAt: row.updated_at,
    pending: false,
    localUpdatedAt: now,
    bytes: row.bytes ?? existing?.bytes,
  };
}

export interface UiStateReadOptions {
  scopes?: readonly string[];
  selectors?: UiStateSelector[];
  /** Drop local mirror rows for our UI that are not in the response (never pending rows). */
  replace?: boolean;
}

function buildSelect(selectors: readonly UiStateSelector[]): Record<string, string[]> {
  const select: Record<string, string[]> = {};
  for (const selector of selectors) {
    select[selector.namespace] = selector.keys ? [...selector.keys] : [];
  }
  return select;
}

export async function fetchUiStateRead(
  options: UiStateReadOptions = {},
): Promise<UIStateReadResponse> {
  const scopes = options.scopes ? [...options.scopes] : [...DEFAULT_UI_STATE_SCOPES];
  const selectors = options.selectors ?? knownUiStateSelectors();
  const select = buildSelect(selectors);
  return requestRoute<UIStateReadResponse>('uiState.read', {
    body: { ui: UI_OWNER_ID, scopes, select },
  });
}

export interface UiStateApplyReadOptions {
  replace?: boolean;
  /** Scopes covered by the read (default `['ui']`); other scopes are preserved. */
  scopes?: readonly string[];
  /** Namespace/key selection covered by the read (default all known namespaces). */
  selectors?: UiStateSelector[];
}

function selectorCoversRow(
  selectors: readonly UiStateSelector[],
  namespace: string,
  key: string,
): boolean {
  for (const selector of selectors) {
    if (selector.namespace !== namespace) continue;
    if (!selector.keys || selector.keys.length === 0) return true;
    if (selector.keys.includes(key)) return true;
  }
  return false;
}

/** Validate a batch read and mirror rows into Dexie (reads never create rows server-side). */
export async function applyUiStateRead(
  response: UIStateReadResponse,
  options: UiStateApplyReadOptions = {},
): Promise<void> {
  await db.transaction('rw', db.uiState, async () => {
    const returned = new Set<string>();
    for (const row of response.rows) {
      const dbKey: [string, string, string, string] = [
        UI_OWNER_ID,
        row.namespace,
        row.key,
        row.scope,
      ];
      returned.add(dbKey.join('\u0000'));
      const existing = await db.uiState.get(dbKey);
      if (existing?.pending) continue; // keep optimistic local write pending
      await db.uiState.put(docFromRow(row, existing));
    }
    if (options.replace) {
      const scopes = options.scopes && options.scopes.length > 0
        ? options.scopes
        : DEFAULT_UI_STATE_SCOPES;
      const scopeSet = new Set(scopes);
      const selectors = options.selectors ?? knownUiStateSelectors();
      const existingRows = await db.uiState.filter((row) => row.ui === UI_OWNER_ID).toArray();
      for (const row of existingRows) {
        if (row.pending) continue;
        if (!scopeSet.has(row.scope)) continue;
        if (!selectorCoversRow(selectors, row.namespace, row.key)) continue;
        const key = [row.ui, row.namespace, row.key, row.scope].join('\u0000');
        if (!returned.has(key)) {
          await db.uiState.delete([row.ui, row.namespace, row.key, row.scope]);
        }
      }
    }
  });
}

/** Batch read UI-state and write mirror rows (used on boot and feed reset). */
export async function readUiState(
  options: UiStateReadOptions = {},
): Promise<UIStateReadResponse> {
  const response = await fetchUiStateRead(options);
  await applyUiStateRead(response, {
    replace: options.replace ?? true,
    scopes: options.scopes ?? DEFAULT_UI_STATE_SCOPES,
    selectors: options.selectors ?? knownUiStateSelectors(),
  });
  return response;
}

// --- Optimistic local writes + outbox intents -------------------------------

export interface UiStateWriteOptions {
  schemaVersion?: number;
  /** Bypass revision compare server-side (`overwrite: true`). */
  overwrite?: boolean;
}

export interface UiStateWriteResult {
  row: UiStateDoc;
  outbox: OutboxRow;
}

interface UiStatePutBody {
  value?: JsonValue;
  patch?: JsonObject;
  revision: number;
  schema_version: number;
  overwrite?: boolean;
}

function readOutboxWriteBody(row: OutboxRow | undefined): {
  patch?: JsonObject;
  value?: JsonValue;
  revision: number;
  schemaVersion: number;
  overwrite?: boolean;
} | null {
  if (!row || !isPlainJsonObject(row.body)) return null;
  const body = row.body;
  const revision = typeof body.revision === 'number' ? body.revision : 0;
  const schemaVersion =
    typeof body.schema_version === 'number'
      ? body.schema_version
      : typeof body.schemaVersion === 'number'
        ? body.schemaVersion
        : UI_STATE_SCHEMA_VERSION;
  const overwrite = body.overwrite === true ? true : undefined;
  if (isPlainJsonObject(body.patch)) {
    return { patch: body.patch, revision, schemaVersion, overwrite };
  }
  if ('value' in body) {
    return { value: body.value as JsonValue, revision, schemaVersion, overwrite };
  }
  return null;
}

async function writeOptimistic(
  address: UiStateAddress,
  build: (ctx: {
    existingRow: UiStateDoc | undefined;
    activeOutbox: OutboxRow | undefined;
    bodyInfo: ReturnType<typeof readOutboxWriteBody>;
    baseRevision: number;
    now: number;
  }) => {
    intentKind: 'uistate-patch' | 'uistate-put';
    body: UiStatePutBody;
    value: JsonValue;
  },
): Promise<UiStateWriteResult> {
  const normalized = normalizeAddress(address);
  const messageKey = uiStateMessageKey(address);
  const path = uiStateRowPath(address);
  const group = uiStateGroup(normalized.namespace);
  const addressKey: [string, string, string, string] = [
    UI_OWNER_ID,
    normalized.namespace,
    normalized.key,
    normalized.scope,
  ];

  return db.transaction('rw', [db.uiState, db.outbox], async () => {
    const now = Date.now();
    const existingRow = await db.uiState.get(addressKey);
    const existingOutbox = await db.outbox.where('messageKey').equals(messageKey).first();
    const activeOutbox =
      existingOutbox &&
      (existingOutbox.state === 'pending' || existingOutbox.state === 'inflight')
        ? existingOutbox
        : undefined;
    const bodyInfo = readOutboxWriteBody(activeOutbox);
    const baseRevision = bodyInfo?.revision ?? existingRow?.revision ?? 0;
    const built = build({ existingRow, activeOutbox, bodyInfo, baseRevision, now });
    const nextRow: UiStateDoc = {
      ui: UI_OWNER_ID,
      namespace: normalized.namespace,
      key: normalized.key,
      scope: normalized.scope,
      value: built.value,
      revision: baseRevision,
      schemaVersion:
        typeof built.body.schema_version === 'number'
          ? built.body.schema_version
          : normalizedSchemaVersion(bodyInfo?.schemaVersion),
      updatedAt: now,
      pending: true,
      localUpdatedAt: now,
    };
    await db.uiState.put(nextRow);
    const outbox = await enqueueIntentWithin({
      messageKey,
      group,
      intentKind: built.intentKind,
      method: 'PUT',
      path,
      body: built.body,
    });
    return { row: nextRow, outbox };
  });
}

function normalizedSchemaVersion(candidate: number | undefined): number {
  return candidate ?? UI_STATE_SCHEMA_VERSION;
}

function putBody(
  fields: { value?: JsonValue; patch?: JsonObject },
  revision: number,
  schemaVersion: number,
  overwrite?: boolean,
): UiStatePutBody {
  const body: UiStatePutBody = {
    revision,
    schema_version: schemaVersion,
  };
  if (fields.patch !== undefined) body.patch = fields.patch;
  if ('value' in fields) body.value = fields.value;
  if (overwrite === true) body.overwrite = true;
  return body;
}

/** Optimistic RFC 7396 patch write; composes with a pending patch for the same row. */
export async function writeUiStatePatch(
  address: UiStateAddress,
  patch: JsonObject,
  options: UiStateWriteOptions = {},
): Promise<UiStateWriteResult> {
  const schemaVersion = options.schemaVersion ?? UI_STATE_SCHEMA_VERSION;
  return writeOptimistic(address, (ctx) => {
    const localValue = applyMergePatch(ctx.existingRow?.value, patch);
    if (ctx.activeOutbox?.intentKind === 'uistate-put' || ctx.bodyInfo?.value !== undefined) {
      const baseValue = ctx.bodyInfo?.value ?? ctx.existingRow?.value;
      const fullValue = applyMergePatch(baseValue, patch);
      return {
        intentKind: 'uistate-put',
        value: localValue,
        body: putBody({ value: fullValue }, ctx.baseRevision, schemaVersion, options.overwrite),
      };
    }
    const priorPatch =
      ctx.activeOutbox?.intentKind === 'uistate-patch' && ctx.bodyInfo?.patch
        ? ctx.bodyInfo.patch
        : undefined;
    const mergedPatch = priorPatch ? composeMergePatches(priorPatch, patch) : cloneJson(patch);
    return {
      intentKind: 'uistate-patch',
      value: localValue,
      body: putBody({ patch: mergedPatch }, ctx.baseRevision, schemaVersion, options.overwrite),
    };
  });
}

/** Optimistic full-value write. */
export async function writeUiStateValue(
  address: UiStateAddress,
  value: JsonValue,
  options: UiStateWriteOptions = {},
): Promise<UiStateWriteResult> {
  const schemaVersion = options.schemaVersion ?? UI_STATE_SCHEMA_VERSION;
  return writeOptimistic(address, (ctx) => ({
    intentKind: 'uistate-put',
    value: cloneJson(value),
    body: putBody({ value: cloneJson(value) }, ctx.baseRevision, schemaVersion, options.overwrite),
  }));
}

/** Delete one UI-state row locally and enqueue the DELETE intent. */
export async function deleteUiStateRow(address: UiStateAddress): Promise<OutboxRow> {
  const normalized = normalizeAddress(address);
  const messageKey = uiStateMessageKey(address);
  const deleteKey = uiStateDeleteMessageKey(address);
  const addressKey: [string, string, string, string] = [
    UI_OWNER_ID,
    normalized.namespace,
    normalized.key,
    normalized.scope,
  ];
  return db.transaction('rw', [db.uiState, db.outbox], async () => {
    const putRow = await db.outbox.where('messageKey').equals(messageKey).first();
    if (putRow && putRow.state === 'pending' && putRow.seq !== undefined) {
      await db.outbox.delete(putRow.seq);
    }
    await db.uiState.delete(addressKey);
    return enqueueIntentWithin({
      messageKey: deleteKey,
      group: uiStateGroup(normalized.namespace),
      intentKind: 'request',
      method: 'DELETE',
      path: uiStateRowDeletePath(address),
      body: undefined,
    });
  });
}

/** Delete a namespace/scope locally and enqueue the namespace DELETE intent. */
export async function deleteUiStateNamespace(
  namespace: string,
  scope = 'ui',
): Promise<OutboxRow> {
  if (!isValidUiNamespace(namespace)) {
    throw new ContractError('params', `Invalid UI-state namespace "${namespace}"`);
  }
  if (!isValidUiScope(scope)) {
    throw new ContractError('params', `Invalid UI-state scope "${scope}"`);
  }
  const group = uiStateGroup(namespace);
  return db.transaction('rw', [db.uiState, db.outbox], async () => {
    const rows = await db.uiState
      .filter(
        (row) =>
          row.ui === UI_OWNER_ID && row.namespace === namespace && row.scope === scope,
      )
      .toArray();
    for (const row of rows) {
      await db.uiState.delete([row.ui, row.namespace, row.key, row.scope]);
    }
    const groupRows = await db.outbox.filter((row) => row.group === group).toArray();
    for (const row of groupRows) {
      if (row.state === 'pending' && row.seq !== undefined) await db.outbox.delete(row.seq);
    }
    return enqueueIntentWithin({
      messageKey: uiStateNamespaceDeleteMessageKey(namespace, scope),
      group,
      intentKind: 'request',
      method: 'DELETE',
      path: uiStateNamespaceDeletePath(namespace, scope),
      body: undefined,
    });
  });
}

// --- 409 conflict resolution (pure) ----------------------------------------

export interface UiStateConflictInput {
  /** Current server row from the 409 `current` field (or refetched GET). */
  current: UIStateRow;
  /** Patch originally sent by the outbox row. */
  patch: JsonObject;
  schemaVersion: number;
  /** Conflict retries already consumed by this outbox row. */
  attempts: number;
  maxRetries?: number;
}

export interface UiStateConflictResolution {
  retry: boolean;
  body?: { patch: JsonObject; revision: number; schema_version: number };
  /** Optimistic merged value after applying the patch to `current`. */
  value?: JsonValue;
  revision?: number;
}

/**
 * Reapply a pending merge patch onto the server's current row with the new
 * base revision; stops after `maxRetries` (default 3) conflict retries.
 */
export function resolveUiStateConflict(input: UiStateConflictInput): UiStateConflictResolution {
  const maxRetries = input.maxRetries ?? 3;
  if (input.attempts >= maxRetries) return { retry: false };
  const merged = applyMergePatch(input.current.value as JsonValue | undefined, input.patch);
  return {
    retry: true,
    body: {
      patch: input.patch,
      revision: input.current.revision,
      schema_version: input.schemaVersion,
    },
    value: merged,
    revision: input.current.revision,
  };
}

/** Extract the validated patch/revision from an outbox ui-state-patch row body. */
export function extractConflictPatch(
  row: OutboxRow,
): { patch: JsonObject; revision: number; schemaVersion: number } | null {
  const info = readOutboxWriteBody(row);
  if (!info?.patch) return null;
  return { patch: info.patch, revision: info.revision, schemaVersion: info.schemaVersion };
}

/** Fetch one UI-state row over REST; null when 404 (missing, never created). */
export async function fetchUiStateRow(
  address: UiStateAddress,
): Promise<UIStateRow | null> {
  const normalized = normalizeAddress(address);
  try {
    const row = await requestRoute<UIStateRow>('uiState.rowGet', {
      params: { ui: UI_OWNER_ID, namespace: normalized.namespace, key: normalized.key },
      query: { scope: normalized.scope },
    });
    return UIStateRowSchema.parse(row);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** True for the server's 409 ui_state_conflict error carrying `current`. */
export function isUiStateConflictError(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status === 409 &&
    (err.code === 'ui_state_conflict' || err.code === 'conflict')
  );
}

/** True for the server's 413 ui_state_too_large error carrying cap/bytes. */
export function isUiStateTooLargeError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 413 && err.code === 'ui_state_too_large';
}

// --- Feed -------------------------------------------------------------------

export interface ParsedUiStateFeedFrame {
  event: UIStateEventResponse;
  seq: number;
}

const FEED_OPS = new Set(['put', 'delete', 'scope_removed', 'reset']);

/**
 * Parse one UI-state feed SSE frame. Server frames are data-only (no `event:`
 * line); the op lives in the payload. Unknown frame event names are ignored.
 */
export function parseUiStateFeedFrame(frame: SseFrame): ParsedUiStateFeedFrame | null {
  const name = frame.event;
  if (name !== undefined && name !== '' && name !== 'message' && !FEED_OPS.has(name)) {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(frame.data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ContractError('frame', `Malformed UI-state feed frame JSON: ${message}`);
  }
  const parsed = UIStateEventResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new ContractError(
      'frame',
      `Invalid UI-state feed event: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  if (name && name !== 'message' && name !== parsed.data.op) {
    throw new ContractError(
      'frame',
      `UI-state feed frame event "${name}" does not match payload op "${parsed.data.op}"`,
    );
  }
  return { event: parsed.data, seq: parsed.data.seq };
}

export interface UiStateFeedResult {
  applied: boolean;
  cursor: number;
  resetPerformed?: boolean;
}

async function outboxActiveForAddress(address: UiStateAddress): Promise<boolean> {
  const messageKey = uiStateMessageKey(address);
  const row = await db.outbox.where('messageKey').equals(messageKey).first();
  return !!row && (row.state === 'pending' || row.state === 'inflight');
}

async function outboxDeletePendingForAddress(address: UiStateAddress): Promise<boolean> {
  const row = await db.outbox
    .where('messageKey')
    .equals(uiStateDeleteMessageKey(address))
    .first();
  return !!row && (row.state === 'pending' || row.state === 'inflight');
}

/**
 * Apply one ordered UI-state feed event to Dexie + cursor. Stale events
 * (seq <= stored cursor) are ignored. `put` carries no value: the row is
 * refetched from REST. `reset` performs a batch reread.
 */
export async function applyUiStateFeedEvent(
  event: UIStateEventResponse,
): Promise<UiStateFeedResult> {
  const stored = (await getMeta<number>(META_UI_STATE_CURSOR)) ?? 0;
  if (event.seq <= stored) {
    return { applied: false, cursor: stored };
  }
  const cursor = event.seq;

  if (event.op === 'reset') {
    await readUiState({ replace: true });
    await setMeta(META_UI_STATE_CURSOR, cursor);
    return { applied: true, cursor, resetPerformed: true };
  }

  if (event.op === 'put') {
    if (event.ui !== UI_OWNER_ID) {
      await setMeta(META_UI_STATE_CURSOR, cursor);
      return { applied: true, cursor };
    }
    const address: UiStateAddress = {
      namespace: event.namespace,
      key: event.key,
      scope: event.scope,
    };
    const addressKey: [string, string, string, string] = [
      UI_OWNER_ID,
      event.namespace,
      event.key,
      event.scope,
    ];
    const existing = await db.uiState.get(addressKey);
    const activeOutbox = await outboxActiveForAddress(address);
    const deletePending = await outboxDeletePendingForAddress(address);
    if (deletePending && !existing) {
      // Local delete queued; ignore the echo of a pre-delete put.
      await setMeta(META_UI_STATE_CURSOR, cursor);
      return { applied: true, cursor };
    }
    if (existing?.pending && activeOutbox) {
      // Optimistic local write still in outbox; keep pending value until echo.
      await setMeta(META_UI_STATE_CURSOR, cursor);
      return { applied: true, cursor };
    }
    // Feed `put` events carry no value: refetch the row from REST.
    const fetched = await fetchUiStateRow(address);
    if (!fetched) {
      await db.uiState.delete(addressKey);
    } else {
      await db.uiState.put(docFromRow(fetched, existing));
    }
    await setMeta(META_UI_STATE_CURSOR, cursor);
    return { applied: true, cursor };
  }

  if (event.op === 'delete') {
    if (event.ui === UI_OWNER_ID) {
      await db.uiState.delete([UI_OWNER_ID, event.namespace, event.key, event.scope]);
    }
    await setMeta(META_UI_STATE_CURSOR, cursor);
    return { applied: true, cursor };
  }

  if (event.op === 'scope_removed') {
    // scope_removed is scope-wide across UIs (event.ui is empty on the wire).
    if (event.ui !== '' && event.ui !== UI_OWNER_ID) {
      await setMeta(META_UI_STATE_CURSOR, cursor);
      return { applied: true, cursor };
    }
    await db.transaction('rw', [db.uiState, db.outbox], async () => {
      const rows = await db.uiState
        .filter((row) => row.ui === UI_OWNER_ID && row.scope === event.scope)
        .toArray();
      for (const row of rows) {
        await db.uiState.delete([row.ui, row.namespace, row.key, row.scope]);
      }
      const encodedScope = encodeURIComponent(event.scope);
      const pending = await db.outbox
        .filter(
          (row) =>
            row.state === 'pending' &&
            (row.intentKind === 'uistate-patch' || row.intentKind === 'uistate-put') &&
            typeof row.path === 'string' &&
            row.path.includes(`scope=${encodedScope}`),
        )
        .toArray();
      const seqs = pending
        .map((row) => row.seq)
        .filter((seq): seq is number => seq !== undefined);
      if (seqs.length > 0) await db.outbox.bulkDelete(seqs);
    });
    await setMeta(META_UI_STATE_CURSOR, cursor);
    return { applied: true, cursor };
  }

  // Unknown future op: advance the cursor without mutating local state.
  await setMeta(META_UI_STATE_CURSOR, cursor);
  return { applied: true, cursor };
}

export interface UiStateFeedProcessResult extends UiStateFeedResult {
  /** True when a malformed frame forced a full UI-state reread. */
  recovered?: boolean;
  /** True when an unknown/ignored frame was skipped after advancing its cursor. */
  skipped?: boolean;
}

async function advanceUiStateCursorAtLeast(seq: number | null): Promise<number> {
  const stored = (await getMeta<number>(META_UI_STATE_CURSOR)) ?? 0;
  if (seq === null || seq <= stored) return stored;
  await setMeta(META_UI_STATE_CURSOR, seq);
  return seq;
}

async function recoverUiStateFeedFrame(
  frame: SseFrame,
  fallbackSeq?: number,
): Promise<UiStateFeedProcessResult> {
  await readUiState({ replace: true });
  const current = (await getMeta<number>(META_UI_STATE_CURSOR)) ?? 0;
  const frameSeq = uiStateFrameSeq(frame);
  const candidate = Math.max(frameSeq ?? 0, fallbackSeq ?? 0);
  const cursor = await advanceUiStateCursorAtLeast(candidate > current ? candidate : null);
  return { applied: true, cursor, recovered: true };
}

/**
 * Process one UI-state feed frame: valid events apply normally; unknown event
 * names are skipped while advancing the stored cursor past their frame id;
 * malformed frames trigger a full batch reread and advance the cursor so the
 * same bad frame cannot replay forever.
 */
export async function processUiStateFeedFrame(
  frame: SseFrame,
): Promise<UiStateFeedProcessResult> {
  let parsed: ParsedUiStateFeedFrame | null;
  try {
    parsed = parseUiStateFeedFrame(frame);
  } catch (err) {
    if (err instanceof ContractError) return recoverUiStateFeedFrame(frame);
    throw err;
  }
  if (!parsed) {
    const cursor = await advanceUiStateCursorAtLeast(uiStateFrameSeq(frame));
    return { applied: false, cursor, skipped: true };
  }
  try {
    const result = await applyUiStateFeedEvent(parsed.event);
    return result;
  } catch (err) {
    if (err instanceof ContractError) return recoverUiStateFeedFrame(frame, parsed.seq);
    throw err;
  }
}
