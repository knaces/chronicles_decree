import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db, getMeta, setMeta, META_UI_STATE_CURSOR } from '../db';
import type { UiStateDoc } from '../db';
import {
  applyMergePatch,
  applyUiStateFeedEvent,
  composeMergePatches,
  deleteUiStateNamespace,
  deleteUiStateRow,
  fetchUiStateRead,
  isUiStateTooLargeError,
  parseUiStateFeedFrame,
  processUiStateFeedFrame,
  readUiState,
  resolveUiStateConflict,
  writeUiStatePatch,
  writeUiStateValue,
} from '../ui-state';
import { ApiError } from '../transport';
import { UIStateReadResponseSchema } from '../../contracts/wire.generated';
import {
  jsonResponse,
  makeUiStateEvent,
  makeUiStateRow,
} from './fixtures';

function docRow(overrides: Partial<UiStateDoc> = {}): UiStateDoc {
  return {
    ui: 'default',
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
      ui: 'default',
      limits,
      rows: [makeUiStateRow({ key: 'theme', value: { mode: 'dark' }, revision: 3 })],
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchUiStateRead();
    expect(result.ui).toBe('default');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/ui-state/read');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    const sent = JSON.parse(String(init.body)) as {
      ui: string;
      scopes: string[];
      select: Record<string, string[]>;
    };
    expect(sent.ui).toBe('default');
    expect(sent.scopes).toEqual(['ui']);
    expect(sent.select['ui.prefs']).toEqual([]);
    expect(sent.select['ui.layout']).toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('optimistic ui-state writes + outbox intents', () => {
  it('writes a pending patch row with snake_case body; repeated patches merge into one row', async () => {
    const addr = { namespace: 'ui.prefs', key: 'theme', scope: 'ui' };
    const first = await writeUiStatePatch(addr, { mode: 'dark' });
    expect(first.row.pending).toBe(true);
    expect(first.row.value).toEqual({ mode: 'dark' });
    expect(first.row.revision).toBe(0);
    expect(first.row.ui).toBe('default');
    expect(first.outbox.intentKind).toBe('uistate-patch');
    expect(first.outbox.messageKey).toBe('ui:ui.prefs:theme:ui');
    expect(first.outbox.group).toBe('ui:ui.prefs');
    expect(first.outbox.path).toBe('/ui-state/default/ui.prefs/theme?scope=ui');
    expect(first.outbox.body).toEqual({
      patch: { mode: 'dark' },
      revision: 0,
      schema_version: 1,
    });

    const second = await writeUiStatePatch(addr, { density: 'compact' });
    expect(second.outbox.seq).toBe(first.outbox.seq);
    expect(second.row.value).toEqual({ mode: 'dark', density: 'compact' });
    expect(second.outbox.body).toEqual({
      patch: { mode: 'dark', density: 'compact' },
      revision: 0,
      schema_version: 1,
    });
    const outboxRows = await db.outbox.toArray();
    expect(outboxRows).toHaveLength(1);
  });

  it('promotes a pending patch to a value write and supports overwrite', async () => {
    const addr = { namespace: 'ui.prefs', key: 'theme' };
    const patch = await writeUiStatePatch(addr, { mode: 'dark' });
    const value = await writeUiStateValue(addr, { mode: 'light', font: 14 }, { overwrite: true });
    expect(value.outbox.seq).toBe(patch.outbox.seq);
    expect(value.outbox.intentKind).toBe('uistate-put');
    expect(value.row.value).toEqual({ mode: 'light', font: 14 });
    expect(value.outbox.body).toEqual({
      value: { mode: 'light', font: 14 },
      revision: 0,
      schema_version: 1,
      overwrite: true,
    });
    const merged = await writeUiStatePatch(addr, { font: 16 });
    expect(merged.outbox.intentKind).toBe('uistate-put');
    expect(merged.row.value).toEqual({ mode: 'light', font: 16 });
    expect(merged.outbox.body).toEqual({
      value: { mode: 'light', font: 16 },
      revision: 0,
      schema_version: 1,
    });
  });

  it('deletes a row/namespace locally and enqueues DELETE intents', async () => {
    const addr = { namespace: 'ui.prefs', key: 'theme', scope: 'ui' };
    await writeUiStatePatch(addr, { mode: 'dark' });
    const outbox = await deleteUiStateRow(addr);
    expect(await db.uiState.get(['default', 'ui.prefs', 'theme', 'ui'])).toBeUndefined();
    expect(outbox.intentKind).toBe('request');
    expect(outbox.method).toBe('DELETE');
    expect(outbox.messageKey).toBe('ui:ui.prefs:theme:ui:delete');
    expect(outbox.path).toBe('/ui-state/default/ui.prefs/theme?scope=ui');
    expect(await db.outbox.count()).toBe(1);

    await db.uiState.put(docRow({ namespace: 'ui.layout', key: 'layout' }));
    const nsOutbox = await deleteUiStateNamespace('ui.layout', 'ui');
    expect(nsOutbox.path).toBe('/ui-state/default/ui.layout?scope=ui');
    expect(nsOutbox.messageKey).toBe('ui:ui.layout:namespace:ui:delete');
  });
});

describe('resolveUiStateConflict', () => {
  it('reapplies the patch onto the server current value with the new revision', () => {
    const current = makeUiStateRow({ value: { a: 1, c: 3 }, revision: 5 });
    const result = resolveUiStateConflict({
      current,
      patch: { b: 2, c: null },
      schemaVersion: 1,
      attempts: 0,
    });
    expect(result.retry).toBe(true);
    expect(result.revision).toBe(5);
    expect(result.value).toEqual({ a: 1, b: 2 });
    expect(result.body).toEqual({
      patch: { b: 2, c: null },
      revision: 5,
      schema_version: 1,
    });
  });

  it('stops after 3 conflict retries', () => {
    const input = {
      current: makeUiStateRow({ revision: 2 }),
      patch: { x: 1 },
      schemaVersion: 1,
    };
    expect(resolveUiStateConflict({ ...input, attempts: 2 }).retry).toBe(true);
    expect(resolveUiStateConflict({ ...input, attempts: 3 }).retry).toBe(false);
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
    expect(await db.uiState.get(['default', 'ui.prefs', 'k', 'ui'])).toBeUndefined();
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
    const row = await db.uiState.get(['default', 'ui.prefs', 'theme', 'ui']);
    expect(row?.ui).toBe('default');
    expect(row?.value).toEqual({ from: 'server' });
    expect(row?.revision).toBe(4);
    expect(row?.updatedAt).toBe(1_700_000_000_000);
    expect(fetchMock).toHaveBeenCalledWith(
      '/ui-state/default/ui.prefs/theme?scope=ui',
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    );

    const second = await applyUiStateFeedEvent(
      makeUiStateEvent({ seq: 2, op: 'put', key: 'theme' }),
    );
    expect(second.applied).toBe(true);
    expect(await db.uiState.get(['default', 'ui.prefs', 'theme', 'ui'])).toBeUndefined();
  });

  it('keeps a pending optimistic local write on put echo and skips foreign UI events', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await writeUiStatePatch({ namespace: 'ui.prefs', key: 'theme' }, { mode: 'dark' });
    await applyUiStateFeedEvent(makeUiStateEvent({ seq: 1, op: 'put', key: 'theme' }));
    expect(fetchMock).not.toHaveBeenCalled();
    const row = await db.uiState.get(['default', 'ui.prefs', 'theme', 'ui']);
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
      ui: 'default',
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
    expect(sent.ui).toBe('default');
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
      ui: 'default',
      limits,
      rows: [makeUiStateRow({ key: 'theme', value: { mode: 'dark' }, revision: 2 })],
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);

    await readUiState({ replace: true });

    expect(await db.uiState.get(['default', 'ui.prefs', 'theme', 'ui'])).toBeDefined();
    expect(await db.uiState.get(['default', 'ui.prefs', 'stale', 'ui'])).toBeUndefined();
    // Covered by the default selectors/scopes (ui.surfaces, ui scope) -> pruned.
    expect(await db.uiState.get(['default', 'ui.surfaces', 'panel', 'ui'])).toBeUndefined();
    // Non-ui scoped row is outside the read scope and must be preserved.
    expect(await db.uiState.get(['default', 'ui.surfaces', 'panel', 'chat:c1'])).toBeDefined();
  });

  it('selector-restricted replace preserves other keys/namespaces', async () => {
    await db.uiState.put(docRow({ namespace: 'ui.prefs', key: 'other', scope: 'ui', value: 1 }));
    await db.uiState.put(docRow({ namespace: 'ui.layout', key: 'layout', scope: 'ui', value: 1 }));
    const response = UIStateReadResponseSchema.parse({ ui: 'default', limits, rows: [] });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse(response)));

    await readUiState({
      replace: true,
      selectors: [{ namespace: 'ui.prefs', keys: ['theme'] }],
    });

    expect(await db.uiState.get(['default', 'ui.prefs', 'other', 'ui'])).toBeDefined();
    expect(await db.uiState.get(['default', 'ui.layout', 'layout', 'ui'])).toBeDefined();
  });

  it('malformed or unknown feed frames advance the cursor and recover without replay loops', async () => {
    await setMeta(META_UI_STATE_CURSOR, 4);
    await db.uiState.put(docRow({ namespace: 'ui.prefs', key: 'old', scope: 'ui' }));
    const readResponse = UIStateReadResponseSchema.parse({
      ui: 'default',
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
    expect((await db.uiState.get(['default', 'ui.prefs', 'theme', 'ui']))?.value).toEqual({
      mode: 'dark',
    });
    expect(await db.uiState.get(['default', 'ui.prefs', 'old', 'ui'])).toBeUndefined();

    // Unknown frame event names are skipped after advancing past their id.
    const skipped = await processUiStateFeedFrame({ event: 'future', id: '8', data: '{}' });
    expect(skipped.skipped).toBe(true);
    expect(await getMeta<number>(META_UI_STATE_CURSOR)).toBe(8);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
