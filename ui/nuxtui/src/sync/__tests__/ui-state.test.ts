import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db, getMeta, setMeta, META_UI_STATE_CURSOR } from '../db';
import type { UiStateDoc } from '../db';
import {
  applyMergePatch,
  applyUiStateFeedEvent,
  composeMergePatches,
  convergeUiStateSettled,
  deleteUiStateRow,
  extractConflictIntent,
  fetchUiStateRead,
  isUiStateTooLargeError,
  parseUiStateFeedFrame,
  processUiStateFeedFrame,
  readUiState,
  resolveUiStateConflict,
  resolveUiStateConflictRow,
  retryFailedUiStateRow,
  writeUiStatePatch,
  writeUiStateValue,
} from '../ui-state';
import { enqueueIntent } from '../outbox';
import type { OutboxRow } from '../outbox';
import type { JsonObject } from '../../contracts/common';
import { ApiError } from '../transport';
import { UIStateReadResponseSchema } from '../../contracts/wire.generated';
import {
  jsonResponse,
  makeUiStateEvent,
  makeUiStateRow,
} from './fixtures';

function docRow(overrides: Partial<UiStateDoc> = {}): UiStateDoc {
  return {
    ui: 'nuxtui',
    namespace: 'ui.prefs',
    key: 'theme',
    scope: 'ui',
    value: { a: 1 },
    revision: 1,
    schemaVersion: 1,
    updatedAt: 1_700_000_000_000,
    pending: false,
    localUpdatedAt: 1,
    ...overrides,
  };
}

const limits = {
  rows_per_ui: 1024,
  bytes_per_ui: 1024,
  bytes_per_profile: 2048,
  row_bytes: 512,
};

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('applyMergePatch (RFC 7396)', () => {
  it('merges nested objects, deletes on null, replaces arrays/scalars and does not mutate inputs', () => {
    const target = { a: { b: 1, c: 2 }, arr: [1, 2], s: 'x', gone: true };
    const patch = { a: { c: null, d: 3 }, arr: [9], s: { nested: true }, gone: null };
    const result = applyMergePatch(target, patch);
    expect(result).toEqual({ a: { b: 1, d: 3 }, arr: [9], s: { nested: true } });
    expect(target).toEqual({ a: { b: 1, c: 2 }, arr: [1, 2], s: 'x', gone: true });
    expect(patch).toEqual({ a: { c: null, d: 3 }, arr: [9], s: { nested: true }, gone: null });
  });

  it('applies the object guard for non-object targets', () => {
    expect(applyMergePatch([1, 2], { a: 1 })).toEqual({ a: 1 });
    expect(applyMergePatch('scalar', { a: 1 })).toEqual({ a: 1 });
    expect(applyMergePatch(null, { a: 1 })).toEqual({ a: 1 });
    expect(applyMergePatch(undefined, { a: { b: null, c: 2 } })).toEqual({ a: { c: 2 } });
  });

  it('composes patches associatively for objects', () => {
    const p1 = { a: 1, b: { x: 1, y: 2 } };
    const p2 = { b: { y: null, z: 3 }, c: 4 };
    expect(composeMergePatches(p1, p2)).toEqual({ a: 1, b: { x: 1, z: 3 }, c: 4 });
  });
});

describe('batch read wire contract', () => {
  it('posts {ui, scopes, select} and injects the local ui owner id into mirror rows', async () => {
    const response = UIStateReadResponseSchema.parse({
      ui: 'nuxtui',
      limits,
      rows: [makeUiStateRow({ key: 'theme', value: { mode: 'dark' }, revision: 3 })],
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchUiStateRead();
    expect(result.ui).toBe('nuxtui');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/ui-state/read');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    const sent = JSON.parse(String(init.body)) as {
      ui: string;
      scopes: string[];
      select: Record<string, string[]>;
    };
    expect(sent.ui).toBe('nuxtui');
    expect(sent.scopes).toEqual(['ui']);
    expect(sent.select['ui.prefs']).toEqual([]);
    expect(sent.select['ui.layout']).toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('optimistic ui-state writes + outbox intents', () => {
  const themeAddr = { namespace: 'ui.prefs', key: 'theme', scope: 'ui' };
  const themeKey = ['nuxtui', 'ui.prefs', 'theme', 'ui'] as [string, string, string, string];

  it('creates a revision-0 put with sourcePatch metadata when the row is absent; later patches merge into the active put', async () => {
    const first = await writeUiStatePatch(themeAddr, { mode: 'dark' });
    expect(first.row.pending).toBe(true);
    expect(first.row.value).toEqual({ mode: 'dark' });
    expect(first.row.revision).toBe(0);
    expect(first.row.ui).toBe('nuxtui');
    expect(first.outbox.intentKind).toBe('uistate-put');
    expect(first.outbox.messageKey).toBe('ui:ui.prefs:theme:ui');
    expect(first.outbox.group).toBe('ui:ui.prefs');
    expect(first.outbox.path).toBe('/ui-state/nuxtui/ui.prefs/theme?scope=ui');
    expect(first.outbox.body).toEqual({
      value: { mode: 'dark' },
      revision: 0,
      schema_version: 1,
    });
    expect(first.outbox.sourcePatch).toEqual({ mode: 'dark' });

    const second = await writeUiStatePatch(themeAddr, { density: 'compact' });
    expect(second.outbox.seq).toBe(first.outbox.seq);
    expect(second.outbox.intentKind).toBe('uistate-put');
    expect(second.row.value).toEqual({ mode: 'dark', density: 'compact' });
    expect(second.row.revision).toBe(0);
    expect(second.outbox.body).toEqual({
      value: { mode: 'dark', density: 'compact' },
      revision: 0,
      schema_version: 1,
    });
    expect(second.outbox.sourcePatch).toEqual({ mode: 'dark', density: 'compact' });
    const outboxRows = await db.outbox.toArray();
    expect(outboxRows).toHaveLength(1);
  });

  it('patches an existing row at its revision and composes repeated patches before send', async () => {
    await db.uiState.put(
      docRow({ value: { mode: 'light', other: true }, revision: 3, pending: false }),
    );
    const first = await writeUiStatePatch(themeAddr, { mode: 'dark' });
    expect(first.outbox.intentKind).toBe('uistate-patch');
    expect(first.outbox.body).toEqual({
      patch: { mode: 'dark' },
      revision: 3,
      schema_version: 1,
    });
    expect(first.outbox.sourcePatch).toBeUndefined();
    expect(first.row.revision).toBe(3);
    expect(first.row.value).toEqual({ mode: 'dark', other: true });

    const second = await writeUiStatePatch(themeAddr, { density: 'compact' });
    expect(second.outbox.seq).toBe(first.outbox.seq);
    expect(second.outbox.intentKind).toBe('uistate-patch');
    expect(second.outbox.body).toEqual({
      patch: { mode: 'dark', density: 'compact' },
      revision: 3,
      schema_version: 1,
    });
    expect(second.row.value).toEqual({ mode: 'dark', other: true, density: 'compact' });
    expect(await db.outbox.count()).toBe(1);
  });

  it('merges a patch onto the active put body value, not a stale local mirror row', async () => {
    const addr = { namespace: 'ui.prefs', key: 'theme' };
    const value = await writeUiStateValue(addr, { mode: 'light', font: 14 });
    expect(value.outbox.intentKind).toBe('uistate-put');
    expect(value.outbox.body).toEqual({
      value: { mode: 'light', font: 14 },
      revision: 0,
      schema_version: 1,
    });
    expect(value.outbox.sourcePatch).toBeUndefined();
    // Stale mirror row missing `font` must not drop the active put's value.
    await db.uiState.put(docRow({ value: { mode: 'light' }, revision: 0, pending: true }));

    const merged = await writeUiStatePatch(addr, { density: 'compact' });
    expect(merged.outbox.intentKind).toBe('uistate-put');
    expect(merged.row.value).toEqual({ mode: 'light', font: 14, density: 'compact' });
    expect(merged.outbox.body).toEqual({
      value: { mode: 'light', font: 14, density: 'compact' },
      revision: 0,
      schema_version: 1,
    });
    expect(merged.outbox.sourcePatch).toBeUndefined();
  });

  it('promotes a pending patch to a value write and supports overwrite', async () => {
    const addr = { namespace: 'ui.prefs', key: 'theme' };
    await db.uiState.put(
      docRow({ value: { base: true }, revision: 4, pending: false }),
    );
    const patch = await writeUiStatePatch(addr, { mode: 'dark' });
    expect(patch.outbox.intentKind).toBe('uistate-patch');
    expect(patch.outbox.body).toEqual({
      patch: { mode: 'dark' },
      revision: 4,
      schema_version: 1,
    });
    const value = await writeUiStateValue(addr, { mode: 'light', font: 14 }, { overwrite: true });
    expect(value.outbox.seq).toBe(patch.outbox.seq);
    expect(value.outbox.intentKind).toBe('uistate-put');
    expect(value.row.value).toEqual({ mode: 'light', font: 14 });
    expect(value.row.revision).toBe(4);
    expect(value.outbox.body).toEqual({
      value: { mode: 'light', font: 14 },
      revision: 4,
      schema_version: 1,
      overwrite: true,
    });
    const merged = await writeUiStatePatch(addr, { font: 16 });
    expect(merged.outbox.intentKind).toBe('uistate-put');
    expect(merged.row.value).toEqual({ mode: 'light', font: 16 });
    expect(merged.outbox.body).toEqual({
      value: { mode: 'light', font: 16 },
      revision: 4,
      schema_version: 1,
    });
  });

  it('deletes a row locally and enqueues the DELETE intent', async () => {
    const addr = { namespace: 'ui.prefs', key: 'theme', scope: 'ui' };
    await writeUiStatePatch(addr, { mode: 'dark' });
    const outbox = await deleteUiStateRow(addr);
    expect(await db.uiState.get(themeKey)).toBeUndefined();
    expect(outbox.intentKind).toBe('request');
    expect(outbox.method).toBe('DELETE');
    expect(outbox.messageKey).toBe('ui:ui.prefs:theme:ui:delete');
    expect(outbox.path).toBe('/ui-state/nuxtui/ui.prefs/theme?scope=ui');
    expect(await db.outbox.count()).toBe(1);
  });
});

describe('resolveUiStateConflict + extractConflictIntent', () => {
  it('reapplies the patch intent onto the server current value with the new revision', () => {
    const current = makeUiStateRow({ value: { a: 1, c: 3 }, revision: 5 });
    const result = resolveUiStateConflict({
      current,
      intent: { mode: 'patch', patch: { b: 2, c: null }, revision: 1, schemaVersion: 1 },
      conflictAttempts: 0,
    });
    expect(result.retry).toBe(true);
    expect(result.revision).toBe(5);
    expect(result.value).toEqual({ a: 1, b: 2 });
    expect(result.intentKind).toBe('uistate-patch');
    expect(result.body).toEqual({
      patch: { b: 2, c: null },
      revision: 5,
      schema_version: 1,
    });
    expect(result.sourcePatch).toBeNull();
  });

  it('last-writer-wins re-puts a true put value at the server current revision', () => {
    const current = makeUiStateRow({ value: { a: 'server' }, revision: 6 });
    const result = resolveUiStateConflict({
      current,
      intent: { mode: 'value', value: { a: 'local', b: 2 }, revision: 0, schemaVersion: 1 },
      conflictAttempts: 0,
    });
    expect(result).toMatchObject({
      retry: true,
      intentKind: 'uistate-put',
      value: { a: 'local', b: 2 },
      revision: 6,
      sourcePatch: null,
    });
    expect(result.body).toEqual({
      value: { a: 'local', b: 2 },
      revision: 6,
      schema_version: 1,
    });
  });

  it('converts a patch-derived create put conflict into a patch of its sourcePatch', () => {
    const current = makeUiStateRow({ value: { z: 9, b: 2 }, revision: 4 });
    const result = resolveUiStateConflict({
      current,
      intent: {
        mode: 'value',
        value: { a: 1 },
        sourcePatch: { a: 1 },
        revision: 0,
        schemaVersion: 1,
      },
      conflictAttempts: 0,
    });
    expect(result).toMatchObject({
      retry: true,
      intentKind: 'uistate-patch',
      value: { z: 9, b: 2, a: 1 },
      revision: 4,
      sourcePatch: null,
    });
    expect(result.body).toEqual({
      patch: { a: 1 },
      revision: 4,
      schema_version: 1,
    });
  });

  it('stops after 3 conflict attempts', () => {
    const input = {
      current: makeUiStateRow({ revision: 2 }),
      intent: { mode: 'patch' as const, patch: { x: 1 }, revision: 1, schemaVersion: 1 },
    };
    expect(resolveUiStateConflict({ ...input, conflictAttempts: 2 }).retry).toBe(true);
    expect(resolveUiStateConflict({ ...input, conflictAttempts: 3 }).retry).toBe(false);
    expect(
      resolveUiStateConflict({
        current: input.current,
        intent: { mode: 'value', value: { x: 1 }, revision: 0, schemaVersion: 1 },
        conflictAttempts: 3,
      }).retry,
    ).toBe(false);
  });

  it('extracts patch/value intents and client sourcePatch metadata from outbox rows', () => {
    const base: OutboxRow = {
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-put',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { value: { a: 1 }, revision: 0, schema_version: 1 },
      sourcePatch: { a: 1 },
      state: 'pending',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    expect(extractConflictIntent(base)).toEqual({
      mode: 'value',
      value: { a: 1 },
      sourcePatch: { a: 1 },
      revision: 0,
      schemaVersion: 1,
    });
    expect(
      extractConflictIntent({
        ...base,
        intentKind: 'uistate-patch',
        body: { patch: { a: null }, revision: 3, schema_version: 1 },
        sourcePatch: undefined,
      }),
    ).toEqual({
      mode: 'patch',
      patch: { a: null },
      revision: 3,
      schemaVersion: 1,
    });
    expect(extractConflictIntent({ ...base, body: { revision: 0, schema_version: 1 } })).toBeNull();
  });

  it('classifies 413 ui_state_too_large with caps', () => {
    const err = new ApiError({
      status: 413,
      code: 'ui_state_too_large',
      message: 'too large',
      cap: 100,
      bytes: 200,
    });
    expect(isUiStateTooLargeError(err)).toBe(true);
    expect(err.cap).toBe(100);
    expect(err.bytes).toBe(200);
  });
});

describe('resolveUiStateConflictRow (worker conflict handler)', () => {
  function conflictRow(overrides: Partial<OutboxRow>): OutboxRow {
    return {
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      state: 'inflight',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    };
  }

  it('LWW re-puts a true put at the server current revision and updates the mirror', async () => {
    const row = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-put',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { value: { mode: 'dark', font: 14 }, revision: 0, schema_version: 1 },
    });
    await db.uiState.put(
      docRow({ value: { mode: 'dark', font: 14 }, revision: 0, pending: true }),
    );
    const error = new ApiError({
      status: 409,
      code: 'ui_state_conflict',
      message: 'exists',
      current: makeUiStateRow({ value: { mode: 'light' }, revision: 5 }),
    });
    const resolution = await resolveUiStateConflictRow(row, error);
    expect(resolution).toMatchObject({
      retry: true,
      intentKind: 'uistate-put',
      body: { value: { mode: 'dark', font: 14 }, revision: 5, schema_version: 1 },
      sourcePatch: null,
    });
    const mirror = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(mirror).toMatchObject({
      value: { mode: 'dark', font: 14 },
      revision: 5,
      schemaVersion: 1,
      pending: true,
    });
  });

  it('converts a patch-derived create 409 into a patch of sourcePatch onto current', async () => {
    const row = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-put',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { value: { a: 1 }, revision: 0, schema_version: 1 },
      sourcePatch: { a: 1 },
    });
    await db.uiState.put(docRow({ value: { a: 1 }, revision: 0, pending: true }));
    const error = new ApiError({
      status: 409,
      code: 'ui_state_conflict',
      message: 'exists',
      current: makeUiStateRow({ value: { z: 9, b: 2 }, revision: 6 }),
    });
    const resolution = await resolveUiStateConflictRow(row, error);
    expect(resolution).toMatchObject({
      retry: true,
      intentKind: 'uistate-patch',
      body: { patch: { a: 1 }, revision: 6, schema_version: 1 },
      sourcePatch: null,
    });
    const mirror = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(mirror).toMatchObject({
      value: { z: 9, b: 2, a: 1 },
      revision: 6,
      pending: true,
    });
  });

  it('fetches current over REST when the 409 carries no usable current', async () => {
    const row = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { b: 2 }, revision: 2, schema_version: 1 },
    });
    await db.uiState.put(
      docRow({ value: { a: 1, b: 2 }, revision: 2, pending: true }),
    );
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(makeUiStateRow({ value: { a: 1 }, revision: 4 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const error = new ApiError({ status: 409, code: 'ui_state_conflict', message: 'conflict' });
    const resolution = await resolveUiStateConflictRow(row, error);
    expect(resolution.retry).toBe(true);
    expect(resolution.body).toEqual({
      patch: { b: 2 },
      revision: 4,
      schema_version: 1,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      expect.objectContaining({ method: 'GET' }),
    );
    const mirror = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(mirror).toMatchObject({ value: { a: 1, b: 2 }, revision: 4, pending: true });
  });

  it('re-bases to a revision-0 create with sourcePatch when the server row is absent', async () => {
    const row = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1 }, revision: 3, schema_version: 1 },
    });
    await db.uiState.put(docRow({ value: { a: 1 }, revision: 3, pending: true }));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'missing', code: 'not_found' }, 404)),
    );
    const error = new ApiError({
      status: 409,
      code: 'ui_state_conflict',
      message: 'conflict',
      current: null,
    });
    const resolution = await resolveUiStateConflictRow(row, error);
    expect(resolution).toMatchObject({
      retry: true,
      intentKind: 'uistate-put',
      body: { value: { a: 1 }, revision: 0, schema_version: 1 },
      sourcePatch: { a: 1 },
    });
    const mirror = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(mirror).toMatchObject({ value: { a: 1 }, revision: 0, pending: true });
  });

  it('keeps the latest local body/mirror when a local write lands during conflict resolution', async () => {
    const row = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1 }, revision: 2, schema_version: 1 },
    });
    await db.uiState.put(docRow({ value: { a: 1 }, revision: 2, pending: true }));
    const updated = await enqueueIntent({
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { a: 1, b: 2 }, revision: 2, schema_version: 1 },
    });
    expect(updated.bodyVersion).toBe((row.bodyVersion ?? 1) + 1);
    await db.uiState.put(
      docRow({ value: { a: 1, b: 2 }, revision: 2, pending: true }),
    );
    const error = new ApiError({
      status: 409,
      code: 'ui_state_conflict',
      message: 'conflict',
      current: makeUiStateRow({ value: { z: 9 }, revision: 5 }),
    });
    const resolution = await resolveUiStateConflictRow(row, error);
    expect(resolution.retry).toBe(true);
    const mirror = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    // Mirror was not overwritten by the stale conflict resolution.
    expect(mirror).toMatchObject({ value: { a: 1, b: 2 }, revision: 2, pending: true });
    const persisted = await db.outbox.get(row.seq ?? 0);
    expect(persisted?.body).toEqual({
      patch: { a: 1, b: 2 },
      revision: 2,
      schema_version: 1,
    });
  });

  it('returns retry false when conflict attempts are exhausted or intent is unreadable', async () => {
    const row = conflictRow({
      intentKind: 'uistate-patch',
      body: { patch: { a: 1 }, revision: 2, schema_version: 1 },
      conflictAttempts: 3,
    });
    const error = new ApiError({
      status: 409,
      code: 'ui_state_conflict',
      message: 'conflict',
      current: makeUiStateRow({ revision: 4 }),
    });
    expect((await resolveUiStateConflictRow(row, error)).retry).toBe(false);
    expect(
      (await resolveUiStateConflictRow(conflictRow({ body: undefined }), error)).retry,
    ).toBe(false);
  });
});

describe('convergeUiStateSettled (worker settle convergence)', () => {
  function outboxRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
    return {
      messageKey: 'ui:ui.prefs:theme:ui',
      group: 'ui:ui.prefs',
      intentKind: 'uistate-patch',
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { mode: 'dark' }, revision: 2, schema_version: 1 },
      state: 'inflight',
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    };
  }
  const dbKey = ['nuxtui', 'ui.prefs', 'theme', 'ui'] as [string, string, string, string];

  it('done echo mirrors the validated server row pending false (upsert when absent)', async () => {
    const echo = makeUiStateRow({ value: { mode: 'dark', server: true }, revision: 3 });
    await convergeUiStateSettled({ row: outboxRow(), outcome: 'done', result: echo });
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'dark', server: true },
      revision: 3,
      schemaVersion: 1,
      pending: false,
      updatedAt: echo.updated_at,
    });
    await expect(
      convergeUiStateSettled({ row: outboxRow(), outcome: 'done', result: { bogus: true } }),
    ).rejects.toThrow('UI-state echo failed validation');
  });

  it('requeued without result marks pending true and refreshes revision from fetch while keeping the optimistic value', async () => {
    await db.uiState.put(
      docRow({ value: { mode: 'dark', local: true }, revision: 2, pending: false }),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(makeUiStateRow({ value: { mode: 'server' }, revision: 7 })));
    vi.stubGlobal('fetch', fetchMock);
    await convergeUiStateSettled({
      row: outboxRow({
        state: 'pending',
        error: {
          name: 'ApiError',
          status: 401,
          code: 'unauthorized',
          message: 'expired',
          retryable: false,
          network: false,
        },
      }),
      outcome: 'requeued',
    });
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'dark', local: true },
      revision: 7,
      pending: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('requeued with a result or conflict current refreshes revision without fetching and keeps local value', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await db.uiState.put(
      docRow({ value: { mode: 'dark', local: true }, revision: 2, pending: false }),
    );
    const result = makeUiStateRow({ revision: 4, value: { mode: 'old-echo' } });
    await convergeUiStateSettled({ row: outboxRow(), outcome: 'requeued', result });
    let mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'dark', local: true },
      revision: 4,
      pending: true,
    });

    const current = makeUiStateRow({ revision: 5, value: { mode: 'server' } });
    await convergeUiStateSettled({
      row: outboxRow({
        state: 'pending',
        error: {
          name: 'ApiError',
          status: 409,
          code: 'ui_state_conflict',
          message: 'conflict',
          current,
          retryable: false,
          network: false,
        },
      }),
      outcome: 'requeued',
    });
    mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'dark', local: true },
      revision: 5,
      pending: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('failed with a valid current mirrors the server row pending false (never the rejected local value)', async () => {
    await db.uiState.put(
      docRow({ value: { mode: 'rejected', local: true }, revision: 2, pending: true }),
    );
    const current = makeUiStateRow({ value: { mode: 'server' }, revision: 5 });
    await convergeUiStateSettled({
      row: outboxRow({
        state: 'failed',
        error: {
          name: 'ApiError',
          status: 409,
          code: 'ui_state_conflict',
          message: 'conflict',
          current,
          retryable: false,
          network: false,
        },
      }),
      outcome: 'failed',
    });
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'server' },
      revision: 5,
      pending: false,
    });
  });

  it('failed without current fetches truth: mirrors the server row or deletes the absent local row', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(makeUiStateRow({ value: { mode: 'server' }, revision: 8 })))
      .mockResolvedValueOnce(jsonResponse({ error: 'missing', code: 'not_found' }, 404));
    vi.stubGlobal('fetch', fetchMock);
    await db.uiState.put(
      docRow({ value: { mode: 'rejected', local: true }, revision: 2, pending: true }),
    );
    const error = {
      name: 'ApiError' as const,
      status: 403,
      code: 'step_up_required',
      message: 'verify',
      retryable: false,
      network: false,
    };
    await convergeUiStateSettled({
      row: outboxRow({ state: 'failed', error }),
      outcome: 'failed',
    });
    let mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'server' },
      revision: 8,
      pending: false,
    });

    await convergeUiStateSettled({
      row: outboxRow({ state: 'failed', error }),
      outcome: 'failed',
    });
    mirror = await db.uiState.get(dbKey);
    expect(mirror).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

it('a refused write does not replace a value written since', async () => {
  const dbKey = ['nuxtui', 'ui.prefs', 'theme', 'ui'] as [string, string, string, string];
  const mine = docRow({ value: { mode: 'dark', newer: true }, revision: 2, pending: true });
  await db.uiState.put(mine);
  const row = {
    messageKey: 'ui:ui.prefs:theme:ui', group: 'ui:ui.prefs', intentKind: 'uistate-patch', method: 'PUT',
    path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui', body: {}, state: 'failed', attempts: 0, createdAt: 1, updatedAt: 1,
    bodyVersion: 1,
    error: { name: 'ApiError', status: 400, code: 'validation', message: 'no', retryable: false, network: false },
  } as unknown as OutboxRow;
  const seq = await db.outbox.add({ ...row, state: 'pending', bodyVersion: 2 });
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(makeUiStateRow({ value: { mode: 'server' }, revision: 8 }))));
  await convergeUiStateSettled({ row: { ...row, seq }, outcome: 'failed' });
  expect(await db.uiState.get(dbKey)).toMatchObject({ value: { mode: 'dark', newer: true }, pending: true });
});

describe('retryFailedUiStateRow', () => {
  const themeKey = 'ui:ui.prefs:theme:ui';
  const dbKey = ['nuxtui', 'ui.prefs', 'theme', 'ui'] as [string, string, string, string];
  const failedError = {
    name: 'ApiError' as const,
    status: 403,
    code: 'step_up_required',
    message: 'verify',
    retryable: false,
    network: false,
  };

  async function seedFailedRow(
    intentKind: 'uistate-patch' | 'uistate-put',
    body: unknown,
    sourcePatch?: JsonObject,
  ): Promise<OutboxRow> {
    const created = await enqueueIntent({
      messageKey: themeKey,
      group: 'ui:ui.prefs',
      intentKind,
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body,
      sourcePatch,
    });
    await db.outbox.update(created.seq ?? 0, {
      state: 'failed',
      attempts: 2,
      conflictAttempts: 3,
      error: failedError,
    });
    return created;
  }

  it('refreshes a failed patch body revision and mirror at the server current revision', async () => {
    await db.uiState.put(docRow({ value: { mode: 'dark' }, revision: 2, pending: false }));
    const created = await seedFailedRow('uistate-patch', {
      patch: { mode: 'dark' },
      revision: 2,
      schema_version: 1,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        jsonResponse(makeUiStateRow({ value: { mode: 'light', other: 1 }, revision: 7 })),
      ),
    );
    expect(await retryFailedUiStateRow(created.seq ?? 0)).toBe(true);
    const row = await db.outbox.get(created.seq ?? 0);
    expect(row).toMatchObject({
      state: 'pending',
      intentKind: 'uistate-patch',
      body: { patch: { mode: 'dark' }, revision: 7, schema_version: 1 },
      attempts: 0,
      conflictAttempts: 0,
    });
    expect(row?.error).toBeUndefined();
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'dark', other: 1 },
      revision: 7,
      pending: true,
    });
  });

  it('refreshes a failed true put at current revision keeping the local value', async () => {
    await db.uiState.put(
      docRow({ value: { mode: 'local', font: 14 }, revision: 1, pending: false }),
    );
    const created = await seedFailedRow('uistate-put', {
      value: { mode: 'local', font: 14 },
      revision: 0,
      schema_version: 1,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        jsonResponse(makeUiStateRow({ value: { mode: 'server' }, revision: 8 })),
      ),
    );
    expect(await retryFailedUiStateRow(created.seq ?? 0)).toBe(true);
    const row = await db.outbox.get(created.seq ?? 0);
    expect(row).toMatchObject({
      state: 'pending',
      intentKind: 'uistate-put',
      body: { value: { mode: 'local', font: 14 }, revision: 8, schema_version: 1 },
    });
    expect(row?.sourcePatch).toBeUndefined();
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'local', font: 14 },
      revision: 8,
      pending: true,
    });
  });

  it('converts a failed patch-derived create put to a patch when the server row exists', async () => {
    await db.uiState.put(docRow({ value: { a: 1 }, revision: 0, pending: false }));
    const created = await seedFailedRow(
      'uistate-put',
      { value: { a: 1 }, revision: 0, schema_version: 1 },
      { a: 1 },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        jsonResponse(makeUiStateRow({ value: { z: 9 }, revision: 5 })),
      ),
    );
    expect(await retryFailedUiStateRow(created.seq ?? 0)).toBe(true);
    const row = await db.outbox.get(created.seq ?? 0);
    expect(row).toMatchObject({
      state: 'pending',
      intentKind: 'uistate-patch',
      body: { patch: { a: 1 }, revision: 5, schema_version: 1 },
    });
    expect(row?.sourcePatch).toBeUndefined();
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { z: 9, a: 1 },
      revision: 5,
      pending: true,
    });
  });

  it('converts a failed patch into a revision-0 create put with sourcePatch when the server row is absent', async () => {
    await db.uiState.put(docRow({ value: { a: 1, b: 2 }, revision: 4, pending: false }));
    const created = await seedFailedRow('uistate-patch', {
      patch: { a: 1, b: 2 },
      revision: 4,
      schema_version: 1,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'missing', code: 'not_found' }, 404)),
    );
    expect(await retryFailedUiStateRow(created.seq ?? 0)).toBe(true);
    const row = await db.outbox.get(created.seq ?? 0);
    expect(row).toMatchObject({
      state: 'pending',
      intentKind: 'uistate-put',
      body: { value: { a: 1, b: 2 }, revision: 0, schema_version: 1 },
      sourcePatch: { a: 1, b: 2 },
    });
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { a: 1, b: 2 },
      revision: 0,
      pending: true,
    });
  });

  it('keeps a failed put as a revision-0 create when the server row is absent', async () => {
    const created = await seedFailedRow('uistate-put', {
      value: { mode: 'local' },
      revision: 3,
      schema_version: 1,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonResponse({ error: 'missing', code: 'not_found' }, 404)),
    );
    expect(await retryFailedUiStateRow(created.seq ?? 0)).toBe(true);
    const row = await db.outbox.get(created.seq ?? 0);
    expect(row).toMatchObject({
      state: 'pending',
      intentKind: 'uistate-put',
      body: { value: { mode: 'local' }, revision: 0, schema_version: 1 },
    });
    expect(row?.sourcePatch).toBeUndefined();
    const mirror = await db.uiState.get(dbKey);
    expect(mirror).toMatchObject({
      value: { mode: 'local' },
      revision: 0,
      pending: true,
    });
  });

  it('propagates fetch failure without requeueing the failed row', async () => {
    const created = await seedFailedRow('uistate-patch', {
      patch: { a: 1 },
      revision: 2,
      schema_version: 1,
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')));
    await expect(retryFailedUiStateRow(created.seq ?? 0)).rejects.toThrow();
    const row = await db.outbox.get(created.seq ?? 0);
    expect(row?.state).toBe('failed');
    expect(row?.conflictAttempts).toBe(3);
    expect(row?.attempts).toBe(2);
  });
});

describe('parseUiStateFeedFrame', () => {
  it('parses data-only frames (no event line); op is in the payload', () => {
    const ev = makeUiStateEvent({ seq: 3, op: 'put' });
    const parsed = parseUiStateFeedFrame({ data: JSON.stringify(ev), id: '3' });
    expect(parsed?.seq).toBe(3);
    expect(parsed?.event.op).toBe('put');
  });

  it('parses reset events with zeroed address fields and ignores unknown frame events', () => {
    const reset = makeUiStateEvent({
      seq: 9,
      op: 'reset',
      ui: '',
      namespace: '',
      key: '',
      scope: '',
      revision: 0,
    });
    const parsed = parseUiStateFeedFrame({ data: JSON.stringify(reset) });
    expect(parsed?.event.op).toBe('reset');
    expect(parsed?.seq).toBe(9);
    expect(parseUiStateFeedFrame({ event: 'future', data: '{}' })).toBeNull();
    expect(() => parseUiStateFeedFrame({ data: 'not-json' })).toThrow();
  });
});

describe('applyUiStateFeedEvent', () => {
  it('ignores stale seq and applies delete', async () => {
    await setMeta(META_UI_STATE_CURSOR, 5);
    const stale = await applyUiStateFeedEvent(makeUiStateEvent({ seq: 5, op: 'put' }));
    expect(stale.applied).toBe(false);
    expect(await getMeta<number>(META_UI_STATE_CURSOR)).toBe(5);

    await db.uiState.put(docRow({ key: 'k', value: 1 }));
    const del = await applyUiStateFeedEvent(
      makeUiStateEvent({ seq: 7, op: 'delete', key: 'k' }),
    );
    expect(del.applied).toBe(true);
    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'k', 'ui'])).toBeUndefined();
    expect(await getMeta<number>(META_UI_STATE_CURSOR)).toBe(7);
  });

  it('refetches a put because feed events carry no value, and deletes the mirror on 404', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(makeUiStateRow({ key: 'theme', value: { from: 'server' }, revision: 4 })),
      )
      .mockResolvedValueOnce(jsonResponse({ error: 'missing', code: 'not_found' }, 404));
    vi.stubGlobal('fetch', fetchMock);
    const first = await applyUiStateFeedEvent(makeUiStateEvent({ seq: 1, op: 'put', key: 'theme' }));
    expect(first.applied).toBe(true);
    const row = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(row?.ui).toBe('nuxtui');
    expect(row?.value).toEqual({ from: 'server' });
    expect(row?.revision).toBe(4);
    expect(row?.updatedAt).toBe(1_700_000_000_000);
    expect(fetchMock).toHaveBeenCalledWith(
      '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    );

    const second = await applyUiStateFeedEvent(
      makeUiStateEvent({ seq: 2, op: 'put', key: 'theme' }),
    );
    expect(second.applied).toBe(true);
    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui'])).toBeUndefined();
  });

  it('keeps a pending optimistic local write on put echo and skips foreign UI events', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await writeUiStatePatch({ namespace: 'ui.prefs', key: 'theme' }, { mode: 'dark' });
    await applyUiStateFeedEvent(makeUiStateEvent({ seq: 1, op: 'put', key: 'theme' }));
    expect(fetchMock).not.toHaveBeenCalled();
    const row = await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']);
    expect(row?.pending).toBe(true);
    expect(row?.value).toEqual({ mode: 'dark' });

    await applyUiStateFeedEvent(
      makeUiStateEvent({ seq: 2, op: 'put', ui: 'other-ui', key: 'x' }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getMeta<number>(META_UI_STATE_CURSOR)).toBe(2);
  });

  it('scope_removed deletes scope rows and pending writes for that scope', async () => {
    await db.uiState.put(docRow({ key: 'a', scope: 'chat:c1' }));
    await db.uiState.put(docRow({ key: 'b', scope: 'ui' }));
    await writeUiStatePatch(
      { namespace: 'ui.surfaces', key: 'panel', scope: 'chat:c1' },
      { open: true },
    );
    const result = await applyUiStateFeedEvent(
      makeUiStateEvent({ seq: 1, op: 'scope_removed', ui: '', namespace: '', key: '', scope: 'chat:c1', revision: 0 }),
    );
    expect(result.applied).toBe(true);
    expect(result.scopeRemoved).toBe('chat:c1');
    const remaining = await db.uiState.toArray();
    expect(remaining.map((row) => `${row.namespace}:${row.key}:${row.scope}`)).toEqual([
      'ui.prefs:b:ui',
    ]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('reset triggers a batch read with {ui,scopes,select}, replaces non-pending rows and keeps pending locals', async () => {
    await db.uiState.put(docRow({ namespace: 'ui.prefs', key: 'stale', value: 1 }));
    await db.uiState.put(docRow({ namespace: 'ui.prefs', key: 'pending', pending: true, value: 9 }));
    await setMeta(META_UI_STATE_CURSOR, 10);

    const response = UIStateReadResponseSchema.parse({
      ui: 'nuxtui',
      limits,
      rows: [
        makeUiStateRow({ namespace: 'ui.prefs', key: 'theme', value: { mode: 'dark' }, revision: 3 }),
        makeUiStateRow({ namespace: 'ui.prefs', key: 'new', value: true, revision: 1 }),
      ],
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);

    const result = await applyUiStateFeedEvent(
      makeUiStateEvent({
        seq: 11,
        op: 'reset',
        ui: '',
        namespace: '',
        key: '',
        scope: '',
        revision: 0,
      }),
    );
    expect(result.applied).toBe(true);
    expect(result.resetPerformed).toBe(true);
    expect(result.cursor).toBe(11);
    expect(await getMeta<number>(META_UI_STATE_CURSOR)).toBe(11);

    const rows = await db.uiState.toArray();
    const byKey = new Map(rows.map((row) => [row.key, row]));
    expect(byKey.has('stale')).toBe(false);
    expect(byKey.get('theme')?.value).toEqual({ mode: 'dark' });
    expect(byKey.get('theme')?.revision).toBe(3);
    expect(byKey.get('theme')?.pending).toBe(false);
    expect(byKey.get('new')?.value).toBe(true);
    expect(byKey.get('pending')?.pending).toBe(true);
    expect(byKey.get('pending')?.value).toBe(9);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/ui-state/read');
    const sent = JSON.parse(String(init.body)) as { ui: string; scopes: string[]; select: Record<string, string[]> };
    expect(sent.ui).toBe('nuxtui');
    expect(sent.scopes).toEqual(['ui']);
    expect(sent.select['ui.prefs']).toEqual([]);
  });
});

describe('scope-aware replace and malformed feed recovery', () => {
  it('replace read only prunes rows covered by the requested scopes/selectors (keeps chat-scoped rows)', async () => {
    await db.uiState.put(docRow({ namespace: 'ui.prefs', key: 'stale', scope: 'ui', value: 1 }));
    await db.uiState.put(docRow({ namespace: 'ui.surfaces', key: 'panel', scope: 'ui', value: 1 }));
    await db.uiState.put(
      docRow({ namespace: 'ui.surfaces', key: 'panel', scope: 'chat:c1', value: 'scoped' }),
    );
    const response = UIStateReadResponseSchema.parse({
      ui: 'nuxtui',
      limits,
      rows: [makeUiStateRow({ key: 'theme', value: { mode: 'dark' }, revision: 2 })],
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);

    await readUiState({ replace: true });

    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui'])).toBeDefined();
    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'stale', 'ui'])).toBeUndefined();
    // Covered by the default selectors/scopes (ui.surfaces, ui scope) -> pruned.
    expect(await db.uiState.get(['nuxtui', 'ui.surfaces', 'panel', 'ui'])).toBeUndefined();
    // Non-ui scoped row is outside the read scope and must be preserved.
    expect(await db.uiState.get(['nuxtui', 'ui.surfaces', 'panel', 'chat:c1'])).toBeDefined();
  });

  it('selector-restricted replace preserves other keys/namespaces', async () => {
    await db.uiState.put(docRow({ namespace: 'ui.prefs', key: 'other', scope: 'ui', value: 1 }));
    await db.uiState.put(docRow({ namespace: 'ui.layout', key: 'layout', scope: 'ui', value: 1 }));
    const response = UIStateReadResponseSchema.parse({ ui: 'nuxtui', limits, rows: [] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse(response)));

    await readUiState({
      replace: true,
      selectors: [{ namespace: 'ui.prefs', keys: ['theme'] }],
    });

    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'other', 'ui'])).toBeDefined();
    expect(await db.uiState.get(['nuxtui', 'ui.layout', 'layout', 'ui'])).toBeDefined();
  });

  it('malformed or unknown feed frames advance the cursor and recover without replay loops', async () => {
    await setMeta(META_UI_STATE_CURSOR, 4);
    await db.uiState.put(docRow({ namespace: 'ui.prefs', key: 'old', scope: 'ui' }));
    const readResponse = UIStateReadResponseSchema.parse({
      ui: 'nuxtui',
      limits,
      rows: [makeUiStateRow({ key: 'theme', value: { mode: 'dark' }, revision: 3 })],
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(readResponse));
    vi.stubGlobal('fetch', fetchMock);

    const recovered = await processUiStateFeedFrame({ id: '7', data: 'not-json' });
    expect(recovered.recovered).toBe(true);
    expect(recovered.cursor).toBe(7);
    expect(await getMeta<number>(META_UI_STATE_CURSOR)).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui']))?.value).toEqual({
      mode: 'dark',
    });
    expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'old', 'ui'])).toBeUndefined();

    // Unknown frame event names are skipped after advancing past their id.
    const skipped = await processUiStateFeedFrame({ event: 'future', id: '8', data: '{}' });
    expect(skipped.skipped).toBe(true);
    expect(await getMeta<number>(META_UI_STATE_CURSOR)).toBe(8);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
