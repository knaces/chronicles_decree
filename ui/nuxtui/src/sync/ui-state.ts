import type { JsonObject, JsonValue } from '../contracts/common';
import type { SseFrame } from './sse';
import { UI_NAMESPACES } from '../contracts/uistate';
import { UI_ID } from '../shared/ui-id';
import {
  UI_DEFAULT_SCOPE,
  isValidUiKey,
  isValidUiNamespace,
  isValidUiScope,
  normalizeUiScope,
} from '../contracts/ui-state-grammar';
import { cloneValue, isPlainJsonObject } from '../shared/json';
import { errorMessage } from '../shared/errors';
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
import { MAX_UI_STATE_CONFLICT_RETRIES, enqueueIntentWithin } from './outbox';
import type { ConflictResolution, OutboxRow, OutboxSettledEvent } from './outbox';
import { uiStateFrameSeq } from './worker-core';

// Generic UI-state client logic: RFC 7396 merge patch, known addresses,
// optimistic local writes + outbox intents, 409 conflict retry, feed handler.
// Wire rows omit `ui`; the local mirror injects UI_ID locally.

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

export const DEFAULT_UI_STATE_SCOPES: readonly string[] = [UI_DEFAULT_SCOPE];

export function knownUiStateSelectors(): UiStateSelector[] {
  return KNOWN_UI_NAMESPACES.map((namespace) => ({ namespace }));
}

// --- RFC 7396 merge patch ---------------------------------------------------

/**
 * RFC 7396 merge patch with object guard: objects merge recursively, null
 * deletes a key, arrays and scalars replace. Non-object targets become `{}`.
 * Returns a fresh JSON object (never mutates target or patch).
 */
export function applyMergePatch(target: JsonValue | undefined, patch: JsonObject): JsonValue {
  const result: JsonObject = isPlainJsonObject(target) ? cloneValue(target) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete result[key];
    } else if (isPlainJsonObject(value)) {
      result[key] = applyMergePatch(result[key], value);
    } else {
      result[key] = cloneValue(value);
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
  const scopeRaw = normalizeUiScope(address.scope);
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
      ui: UI_ID,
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
      ui: UI_ID,
      namespace: normalized.namespace,
      key: normalized.key,
    }),
    normalized.scope,
  );
}

export interface ParsedUiStatePath {
  ui: string;
  namespace: string;
  key: string;
  scope: string;
}

/** Parse an outbox UI-state row path (`/ui-state/<ui>/<ns>/<key>?scope=...`). */
export function parseUiStatePath(path: string | undefined): ParsedUiStatePath | null {
  if (!path) return null;
  const qIndex = path.indexOf('?');
  const pathname = qIndex >= 0 ? path.slice(0, qIndex) : path;
  const search = qIndex >= 0 ? path.slice(qIndex + 1) : '';
  const match = /^\/ui-state\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  const uiRaw = match[1];
  const namespaceRaw = match[2];
  const keyRaw = match[3];
  if (!uiRaw || !namespaceRaw || !keyRaw) return null;
  const scope = new URLSearchParams(search).get('scope') ?? UI_DEFAULT_SCOPE;
  try {
    return {
      ui: decodeURIComponent(uiRaw),
      namespace: decodeURIComponent(namespaceRaw),
      key: decodeURIComponent(keyRaw),
      scope,
    };
  } catch {
    return null;
  }
}

// --- Row <-> doc conversion + batch read ------------------------------------

function docFromRow(row: UIStateRow, existing?: UiStateDoc): UiStateDoc {
  const now = Date.now();
  return {
    ui: UI_ID,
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
  /** Optional request deadline signal (worker boot/auth refresh). */
  signal?: AbortSignal;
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
    body: { ui: UI_ID, scopes, select },
    signal: options.signal,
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
        UI_ID,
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
      const existingRows = await db.uiState.filter((row) => row.ui === UI_ID).toArray();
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

export interface UiStateWriteBody {
  value?: JsonValue;
  patch?: JsonObject;
  revision: number;
  schema_version: number;
  overwrite?: boolean;
}

type OutboxWriteBody =
  | {
      mode: 'patch';
      patch: JsonObject;
      revision: number;
      schemaVersion: number;
      overwrite?: boolean;
    }
  | {
      mode: 'value';
      value: JsonValue;
      revision: number;
      schemaVersion: number;
      overwrite?: boolean;
    };

function readOutboxWriteBody(row: OutboxRow | undefined): OutboxWriteBody | null {
  if (!row || !isPlainJsonObject(row.body)) return null;
  const body = row.body;
  const revision = body.revision;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) return null;
  const schemaRaw = body.schema_version ?? body.schemaVersion;
  if (typeof schemaRaw !== 'number' || !Number.isInteger(schemaRaw) || schemaRaw < 0) {
    return null;
  }
  const overwrite = body.overwrite === true ? true : undefined;
  const hasPatch = 'patch' in body;
  const hasValue = 'value' in body;
  if (hasPatch === hasValue) return null;
  if (hasPatch) {
    if (!isPlainJsonObject(body.patch)) return null;
    return { mode: 'patch', patch: body.patch, revision, schemaVersion: schemaRaw, overwrite };
  }
  if (body.value === undefined) return null;
  return {
    mode: 'value',
    value: body.value as JsonValue,
    revision,
    schemaVersion: schemaRaw,
    overwrite,
  };
}

async function writeOptimistic(
  address: UiStateAddress,
  build: (ctx: {
    existingRow: UiStateDoc | undefined;
    activeOutbox: OutboxRow | undefined;
    bodyInfo: OutboxWriteBody | null;
    baseRevision: number;
    now: number;
  }) => {
    intentKind: 'uistate-patch' | 'uistate-put';
    body: UiStateWriteBody;
    value: JsonValue;
    sourcePatch?: JsonObject;
  },
): Promise<UiStateWriteResult> {
  const normalized = normalizeAddress(address);
  const messageKey = uiStateMessageKey(address);
  const path = uiStateRowPath(address);
  const group = uiStateGroup(normalized.namespace);
  const addressKey: [string, string, string, string] = [
    UI_ID,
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
      ui: UI_ID,
      namespace: normalized.namespace,
      key: normalized.key,
      scope: normalized.scope,
      value: built.value,
      revision: built.body.revision,
      schemaVersion: built.body.schema_version,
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
      sourcePatch: built.sourcePatch,
    });
    return { row: nextRow, outbox };
  });
}

function putBody(
  fields: { value: JsonValue } | { patch: JsonObject },
  revision: number,
  schemaVersion: number,
  overwrite?: boolean,
): UiStateWriteBody {
  const body: UiStateWriteBody = {
    revision,
    schema_version: schemaVersion,
  };
  if ('patch' in fields) body.patch = fields.patch;
  else body.value = fields.value;
  if (overwrite === true) body.overwrite = true;
  return body;
}

/**
 * Single optimistic patch writer: composes with the active outbox body for the
 * same row (active put -> merged put value; active patch -> composed patch),
 * patches existing rows at their revision, and creates absent rows as a
 * revision-0 put with persisted `sourcePatch` metadata (wire body stays value).
 */
export async function writeUiStatePatch(
  address: UiStateAddress,
  patch: JsonObject,
  options: UiStateWriteOptions = {},
): Promise<UiStateWriteResult> {
  return writeOptimistic(address, (ctx) => {
    const patchDelta = cloneValue(patch);
    const localValue = applyMergePatch(ctx.existingRow?.value, patchDelta);
    const active = ctx.activeOutbox;
    const bodyInfo = ctx.bodyInfo;
    if (active?.intentKind === 'uistate-put' && bodyInfo?.mode === 'value') {
      const mergedValue = applyMergePatch(bodyInfo.value, patchDelta);
      const priorSource =
        active.sourcePatch && isPlainJsonObject(active.sourcePatch)
          ? active.sourcePatch
          : undefined;
      const sourcePatch = priorSource
        ? composeMergePatches(priorSource, patchDelta)
        : undefined;
      return {
        intentKind: 'uistate-put',
        value: mergedValue,
        body: putBody(
          { value: mergedValue },
          bodyInfo.revision,
          options.schemaVersion ?? bodyInfo.schemaVersion,
          options.overwrite,
        ),
        sourcePatch,
      };
    }
    if (active?.intentKind === 'uistate-patch' && bodyInfo?.mode === 'patch') {
      const composed = composeMergePatches(bodyInfo.patch, patchDelta);
      return {
        intentKind: 'uistate-patch',
        value: localValue,
        body: putBody(
          { patch: composed },
          bodyInfo.revision,
          options.schemaVersion ?? bodyInfo.schemaVersion,
          options.overwrite,
        ),
        sourcePatch: undefined,
      };
    }
    if (ctx.existingRow) {
      return {
        intentKind: 'uistate-patch',
        value: localValue,
        body: putBody(
          { patch: patchDelta },
          ctx.existingRow.revision,
          options.schemaVersion ?? UI_STATE_SCHEMA_VERSION,
          options.overwrite,
        ),
        sourcePatch: undefined,
      };
    }
    const created = applyMergePatch(undefined, patchDelta);
    return {
      intentKind: 'uistate-put',
      value: created,
      body: putBody(
        { value: created },
        0,
        options.schemaVersion ?? UI_STATE_SCHEMA_VERSION,
        options.overwrite,
      ),
      sourcePatch: patchDelta,
    };
  });
}

/** Optimistic full-value write. */
export async function writeUiStateValue(
  address: UiStateAddress,
  value: JsonValue,
  options: UiStateWriteOptions = {},
): Promise<UiStateWriteResult> {
  const cloned = cloneValue(value);
  return writeOptimistic(address, (ctx) => ({
    intentKind: 'uistate-put',
    value: cloned,
    body: putBody(
      { value: cloned },
      ctx.baseRevision,
      options.schemaVersion ?? ctx.bodyInfo?.schemaVersion ?? UI_STATE_SCHEMA_VERSION,
      options.overwrite,
    ),
    sourcePatch: undefined,
  }));
}

/** Delete one UI-state row locally and enqueue the DELETE intent. */
export async function deleteUiStateRow(address: UiStateAddress): Promise<OutboxRow> {
  const normalized = normalizeAddress(address);
  const messageKey = uiStateMessageKey(address);
  const deleteKey = uiStateDeleteMessageKey(address);
  const addressKey: [string, string, string, string] = [
    UI_ID,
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

// --- 409 conflict resolution + settle/retry convergence --------------------

export interface UiStatePatchIntent {
  mode: 'patch';
  patch: JsonObject;
  revision: number;
  schemaVersion: number;
  overwrite?: boolean;
}

export interface UiStateValueIntent {
  mode: 'value';
  value: JsonValue;
  /** Delta that produced a patch-derived create put (client-side metadata). */
  sourcePatch?: JsonObject;
  revision: number;
  schemaVersion: number;
  overwrite?: boolean;
}

export type UiStateConflictIntent = UiStatePatchIntent | UiStateValueIntent;

/**
 * Extract the validated wire intent (patch/value + revision/schema) and the
 * client-side source-patch metadata from a ui-state outbox row.
 */
export function extractConflictIntent(row: OutboxRow): UiStateConflictIntent | null {
  const info = readOutboxWriteBody(row);
  if (!info) return null;
  const base = {
    revision: info.revision,
    schemaVersion: info.schemaVersion,
    ...(info.overwrite === true ? { overwrite: true } : {}),
  };
  if (info.mode === 'patch') {
    return { mode: 'patch', patch: cloneValue(info.patch), ...base };
  }
  const sourcePatch =
    row.sourcePatch && isPlainJsonObject(row.sourcePatch)
      ? cloneValue(row.sourcePatch)
      : undefined;
  return {
    mode: 'value',
    value: cloneValue(info.value),
    ...(sourcePatch ? { sourcePatch } : {}),
    ...base,
  };
}

interface RebasedWrite {
  body: UiStateWriteBody;
  intentKind: 'uistate-patch' | 'uistate-put';
  value: JsonValue;
  revision: number;
  /** Client-side source patch metadata: null clears, object sets. */
  sourcePatch: JsonObject | null;
}

/**
 * Re-base one pending write onto the server's current row: patch (or a
 * patch-derived create's sourcePatch) reapplies as a patch at current.revision;
 * a true full-value put is last-writer-wins and re-puts its local value at
 * current.revision.
 */
function rebaseIntentOnCurrent(current: UIStateRow, intent: UiStateConflictIntent): RebasedWrite {
  const delta = intent.mode === 'patch' ? intent.patch : intent.sourcePatch;
  if (delta !== undefined) {
    const merged = applyMergePatch(current.value as JsonValue | undefined, delta);
    return {
      body: putBody(
        { patch: cloneValue(delta) },
        current.revision,
        intent.schemaVersion,
        intent.overwrite,
      ),
      intentKind: 'uistate-patch',
      value: merged,
      revision: current.revision,
      sourcePatch: null,
    };
  }
  if (intent.mode === 'value') {
    const value = cloneValue(intent.value);
    return {
      body: putBody(
        { value },
        current.revision,
        intent.schemaVersion,
        intent.overwrite,
      ),
      intentKind: 'uistate-put',
      value,
      revision: current.revision,
      sourcePatch: null,
    };
  }
  throw new ContractError('params', 'UI-state patch intent is missing its patch');
}

/**
 * Convert a pending write into a revision-0 create when the server row is
 * absent: patches become a create value plus sourcePatch metadata so a race
 * create still converts back to a patch on 409.
 */
function createIntentForMissingRow(intent: UiStateConflictIntent): RebasedWrite {
  if (intent.mode === 'patch') {
    const value = applyMergePatch(undefined, intent.patch);
    return {
      body: putBody({ value }, 0, intent.schemaVersion, intent.overwrite),
      intentKind: 'uistate-put',
      value,
      revision: 0,
      sourcePatch: cloneValue(intent.patch),
    };
  }
  const value = cloneValue(intent.value);
  return {
    body: putBody({ value }, 0, intent.schemaVersion, intent.overwrite),
    intentKind: 'uistate-put',
    value,
    revision: 0,
    sourcePatch:
      intent.sourcePatch !== undefined ? cloneValue(intent.sourcePatch) : null,
  };
}

export interface UiStateConflictInput {
  /** Current server row from the 409 `current` field (or refetched GET). */
  current: UIStateRow;
  /** Pending write intent extracted from the outbox row. */
  intent: UiStateConflictIntent;
  /** Conflict attempts already consumed by this outbox row. */
  conflictAttempts: number;
  maxRetries?: number;
}

export interface UiStateConflictResolution {
  retry: boolean;
  body?: UiStateWriteBody;
  /** Replacement intent kind (patch-derived create put converts to patch). */
  intentKind?: 'uistate-patch' | 'uistate-put';
  /** Optimistic mirror value after rebasing onto `current`. */
  value?: JsonValue;
  revision?: number;
  /** Client-side source patch metadata: null clears, object sets. */
  sourcePatch?: JsonObject | null;
}

/**
 * Resolve one UI-state CAS conflict at the server's current revision; stops
 * after `maxRetries` (default 3) conflict attempts.
 */
export function resolveUiStateConflict(input: UiStateConflictInput): UiStateConflictResolution {
  const maxRetries = input.maxRetries ?? MAX_UI_STATE_CONFLICT_RETRIES;
  if (input.conflictAttempts >= maxRetries) return { retry: false };
  const rebased = rebaseIntentOnCurrent(input.current, input.intent);
  return {
    retry: true,
    body: rebased.body,
    intentKind: rebased.intentKind,
    value: rebased.value,
    revision: rebased.revision,
    sourcePatch: rebased.sourcePatch,
  };
}

/** Fetch one UI-state row over REST; null when 404 (missing, never created). */
export async function fetchUiStateRow(
  address: UiStateAddress,
): Promise<UIStateRow | null> {
  const normalized = normalizeAddress(address);
  try {
    const row = await requestRoute<UIStateRow>('uiState.rowGet', {
      params: { ui: UI_ID, namespace: normalized.namespace, key: normalized.key },
      query: { scope: normalized.scope },
    });
    return UIStateRowSchema.parse(row);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

function parseUiStateRow(value: unknown): UIStateRow | null {
  const parsed = UIStateRowSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseCurrentFromError(error: OutboxRow['error']): UIStateRow | null {
  if (!error || error.name !== 'ApiError' || error.current === undefined) return null;
  return parseUiStateRow(error.current);
}

function mirrorDocFromRebased(
  existing: UiStateDoc | undefined,
  address: ParsedUiStatePath,
  rebased: RebasedWrite,
  updatedAt: number,
  now: number,
): UiStateDoc {
  return {
    ui: existing?.ui ?? UI_ID,
    namespace: address.namespace,
    key: address.key,
    scope: address.scope,
    value: rebased.value,
    revision: rebased.revision,
    schemaVersion: rebased.body.schema_version,
    updatedAt,
    pending: true,
    localUpdatedAt: now,
    bytes: existing?.bytes,
  };
}

function mirrorDocFromServerRow(
  existing: UiStateDoc | undefined,
  row: UIStateRow,
  pending: boolean,
  now: number,
): UiStateDoc {
  return {
    ui: existing?.ui ?? UI_ID,
    namespace: row.namespace,
    key: row.key,
    scope: row.scope,
    value: row.value as JsonValue,
    revision: row.revision,
    schemaVersion: row.schema_version,
    updatedAt: row.updated_at,
    pending,
    localUpdatedAt: now,
    bytes: row.bytes ?? existing?.bytes,
  };
}

/**
 * Worker conflict handler for ui-state patch/put rows: obtains the server
 * current row (409 `current` or REST fetch), resolves the intent, and mirrors
 * the rebased optimistic value unless a local write changed the outbox body
 * while the conflict was resolving (bodyVersion guard).
 */
export async function resolveUiStateConflictRow(
  row: OutboxRow,
  error: ApiError,
  maxRetries: number = MAX_UI_STATE_CONFLICT_RETRIES,
): Promise<ConflictResolution> {
  const intent = extractConflictIntent(row);
  const address = parseUiStatePath(row.path);
  if (!intent || !address) return { retry: false };
  const conflictAttempts = row.conflictAttempts ?? 0;
  if (conflictAttempts >= maxRetries) return { retry: false };
  let current: UIStateRow | null = null;
  if (error.current !== undefined) {
    const parsed = UIStateRowSchema.safeParse(error.current);
    if (parsed.success) current = parsed.data;
  }
  if (!current) current = await fetchUiStateRow(address);

  const rebased = current
    ? rebaseIntentOnCurrent(current, intent)
    : createIntentForMissingRow(intent);

  const dbKey: [string, string, string, string] = [
    address.ui,
    address.namespace,
    address.key,
    address.scope,
  ];
  const conflictBodyVersion = row.bodyVersion ?? 1;
  const now = Date.now();
  await db.transaction('rw', [db.uiState, db.outbox], async () => {
    if (row.seq !== undefined) {
      const currentRow = await db.outbox.get(row.seq);
      if (!currentRow || (currentRow.bodyVersion ?? 1) !== conflictBodyVersion) {
        return;
      }
    }
    const existing = await db.uiState.get(dbKey);
    await db.uiState.put(
      mirrorDocFromRebased(
        existing,
        address,
        rebased,
        current?.updated_at ?? existing?.updatedAt ?? now,
        now,
      ),
    );
  });

  return {
    retry: true,
    body: rebased.body,
    intentKind: rebased.intentKind,
    sourcePatch: rebased.sourcePatch,
  };
}

async function convergeUiStateRequeued(
  row: OutboxRow,
  address: ParsedUiStatePath,
  dbKey: [string, string, string, string],
  result: unknown,
  now: number,
): Promise<void> {
  const existing = await db.uiState.get(dbKey);
  const resultRow = parseUiStateRow(result);
  const currentRow = parseCurrentFromError(row.error);
  const localSchemaVersion = extractConflictIntent(row)?.schemaVersion;
  if (existing) {
    const next: UiStateDoc = { ...existing, pending: true, localUpdatedAt: now };
    let refresh: UIStateRow | null = resultRow ?? currentRow;
    if (!refresh) refresh = await fetchUiStateRow(address);
    if (refresh) {
      next.revision = refresh.revision;
      // The queued local intent owns the pending mirror's target schema.
      next.schemaVersion = localSchemaVersion ?? refresh.schema_version;
      next.updatedAt = refresh.updated_at;
      next.bytes = refresh.bytes ?? existing.bytes;
    }
    await db.uiState.put(next);
    return;
  }
  let source: UIStateRow | null = resultRow ?? currentRow;
  if (!source) source = await fetchUiStateRow(address);
  if (!source) return;
  const doc = mirrorDocFromServerRow(undefined, source, true, now);
  if (localSchemaVersion !== undefined) doc.schemaVersion = localSchemaVersion;
  await db.uiState.put(doc);
}

async function convergeUiStateFailed(
  row: OutboxRow,
  address: ParsedUiStatePath,
  dbKey: [string, string, string, string],
  now: number,
): Promise<void> {
  const server = parseCurrentFromError(row.error) ?? (await fetchUiStateRow(address));
  await db.transaction('rw', [db.uiState, db.outbox], async () => {
    // A value written while the server was asked is newer than its answer.
    const queued = row.seq === undefined ? undefined : await db.outbox.get(row.seq);
    if (queued && (queued.bodyVersion ?? 1) !== (row.bodyVersion ?? 1)) return;
    const existing = await db.uiState.get(dbKey);
    if (server) await db.uiState.put(mirrorDocFromServerRow(existing, server, false, now));
    else if (existing) await db.uiState.delete(dbKey);
  });
}

/**
 * Settle convergence for ui-state outbox rows: done mirrors the validated
 * echo pending:false; requeued refreshes revision/schema (result, error
 * `current`, or fetch) while keeping the optimistic local value and marking
 * pending:true; failed mirrors the server row (error `current` or fetch) with
 * pending:false, or deletes the local row when the server row is absent --
 * a rejected local value is never marked clean.
 */
export async function convergeUiStateSettled(event: OutboxSettledEvent): Promise<void> {
  const row = event.row;
  if (row.intentKind !== 'uistate-patch' && row.intentKind !== 'uistate-put') return;
  const address = parseUiStatePath(row.path);
  if (!address) return;
  const dbKey: [string, string, string, string] = [
    address.ui,
    address.namespace,
    address.key,
    address.scope,
  ];
  const now = Date.now();
  if (event.outcome === 'done') {
    const parsed = UIStateRowSchema.safeParse(event.result);
    if (!parsed.success) {
      throw new ContractError('response', 'UI-state echo failed validation', {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
          code: issue.code,
        })),
      });
    }
    const existing = await db.uiState.get(dbKey);
    await db.uiState.put(mirrorDocFromServerRow(existing, parsed.data, false, now));
    return;
  }
  if (event.outcome === 'requeued') {
    await convergeUiStateRequeued(row, address, dbKey, event.result, now);
    return;
  }
  if (event.outcome === 'failed') {
    await convergeUiStateFailed(row, address, dbKey, now);
  }
}

/**
 * Retry one failed ui-state row: fetch the authoritative current row, refresh
 * the wire body/revision (patch re-bases; missing rows become revision-0 puts;
 * patch-derived creates convert to patches when the row now exists), reset
 * network/conflict attempts, mark the mirror pending, and requeue. Fetch
 * failures propagate and leave the row failed.
 */
export async function retryFailedUiStateRow(seq: number): Promise<boolean> {
  const row = await db.outbox.get(seq);
  if (!row || row.state !== 'failed') return false;
  if (row.intentKind !== 'uistate-patch' && row.intentKind !== 'uistate-put') return false;
  const intent = extractConflictIntent(row);
  const address = parseUiStatePath(row.path);
  if (!intent || !address) return false;
  const current = await fetchUiStateRow(address);
  const rebased = current
    ? rebaseIntentOnCurrent(current, intent)
    : createIntentForMissingRow(intent);
  const dbKey: [string, string, string, string] = [
    address.ui,
    address.namespace,
    address.key,
    address.scope,
  ];
  const now = Date.now();
  return db.transaction('rw', [db.outbox, db.uiState], async () => {
    const fresh = await db.outbox.get(seq);
    if (!fresh || fresh.state !== 'failed') return false;
    if (fresh.intentKind !== 'uistate-patch' && fresh.intentKind !== 'uistate-put') return false;
    const existing = await db.uiState.get(dbKey);
    await db.uiState.put(
      mirrorDocFromRebased(
        existing,
        address,
        rebased,
        current?.updated_at ?? existing?.updatedAt ?? now,
        now,
      ),
    );
    await db.outbox.put({
      ...fresh,
      intentKind: rebased.intentKind,
      body: rebased.body,
      sourcePatch: rebased.sourcePatch === null ? undefined : rebased.sourcePatch,
      bodyVersion: (fresh.bodyVersion ?? 1) + 1,
      state: 'pending',
      attempts: 0,
      conflictAttempts: 0,
      retryAt: undefined,
      error: undefined,
      leaseToken: undefined,
      leaseAt: undefined,
      updatedAt: now,
    });
    return true;
  });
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
    const message = errorMessage(err);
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
  /** Scope removed by a `scope_removed` feed event (worker consumes chat scopes). */
  scopeRemoved?: string;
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
    if (event.ui !== UI_ID) {
      await setMeta(META_UI_STATE_CURSOR, cursor);
      return { applied: true, cursor };
    }
    const address: UiStateAddress = {
      namespace: event.namespace,
      key: event.key,
      scope: event.scope,
    };
    const addressKey: [string, string, string, string] = [
      UI_ID,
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
    await db.transaction('rw', [db.uiState, db.outbox], async () => {
      // Written here while the older value was read: the write keeps its place.
      const now = await db.uiState.get(addressKey);
      if (now?.pending && (await outboxActiveForAddress(address))) return;
      if (await outboxDeletePendingForAddress(address)) return;
      if (fetched) await db.uiState.put(docFromRow(fetched, now ?? existing));
      else await db.uiState.delete(addressKey);
    });
    await setMeta(META_UI_STATE_CURSOR, cursor);
    return { applied: true, cursor };
  }

  if (event.op === 'delete') {
    if (event.ui === UI_ID) {
      await db.uiState.delete([UI_ID, event.namespace, event.key, event.scope]);
    }
    await setMeta(META_UI_STATE_CURSOR, cursor);
    return { applied: true, cursor };
  }

  if (event.op === 'scope_removed') {
    // scope_removed is scope-wide across UIs (event.ui is empty on the wire).
    if (event.ui !== '' && event.ui !== UI_ID) {
      await setMeta(META_UI_STATE_CURSOR, cursor);
      return { applied: true, cursor };
    }
    await db.transaction('rw', [db.uiState, db.outbox], async () => {
      const rows = await db.uiState
        .filter((row) => row.ui === UI_ID && row.scope === event.scope)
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
    return { applied: true, cursor, scopeRemoved: event.scope };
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
