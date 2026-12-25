import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { OutboxRow, UiStateDoc } from '@/sync';

const mocks = vi.hoisted(() => ({
  outbox$: undefined as any,
  docs$: undefined as any,
  hydrated$: undefined as any,
  retryFailed: vi.fn(),
  discardFailed: vi.fn(),
  readUiState: vi.fn(),
  rereadSaved: vi.fn(),
  writeUiStateValue: vi.fn(),
  writeUiStatePatch: vi.fn(),
  deleteUiStateRow: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BehaviorSubject, of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const outbox$ = new BehaviorSubject<OutboxRow[]>([]);
  const docs$ = new BehaviorSubject<UiStateDoc[]>([]);
  const hydrated$ = new BehaviorSubject<boolean>(true);
  mocks.outbox$ = outbox$;
  mocks.docs$ = docs$;
  mocks.hydrated$ = hydrated$;
  const applyMergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = applyMergePatch(base[key], value as Record<string, unknown>);
      } else if (value !== undefined) {
        base[key] = value;
      }
    }
    return base;
  };
  const BOOTING_SYNC_STATUS = status;
  const sync = {
    status$: of(status),
    observeUiState: () => docs$.asObservable(),
    observeOutbox: () => outbox$.asObservable(),
    observeUiStateHydrated: () => hydrated$.asObservable(),
    retryFailed: mocks.retryFailed,
    discardFailed: mocks.discardFailed,
    readUiState: mocks.readUiState,
    rereadSaved: mocks.rereadSaved,
    writeUiStateValue: mocks.writeUiStateValue,
    writeUiStatePatch: mocks.writeUiStatePatch,
    deleteUiStateRow: mocks.deleteUiStateRow,
  };
  return { BOOTING_SYNC_STATUS, applyMergePatch, sync };
});

import { useUiStateStore } from '../uiState';
import { windowRecordKey } from '../uistate-core';

function makeRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    seq: 1,
    messageKey: 'ui:ui.prefs:theme:ui',
    group: 'ui:ui.prefs',
    intentKind: 'uistate-patch',
    method: 'PUT',
    path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
    body: {},
    state: 'failed',
    attempts: 1,
    error: {
      name: 'ApiError',
      status: 403,
      code: 'step_up_required',
      message: 'Verify your session',
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  } as OutboxRow;
}

function makeWindowDoc(open: boolean): UiStateDoc {
  const key = windowRecordKey('chat', 'c1');
  return {
    ui: 'nuxtui',
    namespace: 'ui.windows',
    key,
    scope: 'ui',
    value: { surface: 'chat', instanceKey: 'c1', host: 'window', open, openedAt: 1 },
    revision: 1,
    schemaVersion: 1,
    updatedAt: 1,
    pending: false,
    localUpdatedAt: 1,
  };
}

describe('uiState store failed outbox recovery', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.outbox$.next([]);
    mocks.docs$.next([]);
    mocks.hydrated$.next(true);
  });

  it('filters failed UI-state outbox rows and retries them', async () => {
    const ui = useUiStateStore();
    mocks.outbox$.next([
      makeRow({ seq: 1 }),
      makeRow({ seq: 2, state: 'pending' }),
      makeRow({
        seq: 3,
        intentKind: 'action-stream',
        group: 'chat:c1:turn',
        messageKey: 'chat:c1:send',
      }),
    ]);
    await nextTick();
    expect(ui.failedOutboxRows.map((row) => row.seq)).toEqual([1]);

    mocks.retryFailed.mockResolvedValueOnce(true);
    await expect(ui.retryFailedWrite(1)).resolves.toBe(true);
    expect(mocks.retryFailed).toHaveBeenCalledWith(1);

    mocks.retryFailed.mockResolvedValueOnce(false);
    await expect(ui.retryFailedWrite(2)).resolves.toBe(false);
  });

  it('discards a failed row and refreshes authoritative UI state', async () => {
    const ui = useUiStateStore();
    mocks.discardFailed.mockResolvedValueOnce(true);
    mocks.readUiState.mockResolvedValueOnce({ rows: [] });
    await expect(ui.discardFailedWrite(7)).resolves.toBe(true);
    expect(mocks.discardFailed).toHaveBeenCalledWith(7);
    expect(mocks.readUiState).toHaveBeenCalledWith({ replace: true });
    expect(ui.errors._outbox).toBeUndefined();
  });

  it('names a failed save and reads its record again when it is discarded', async () => {
    const ui = useUiStateStore();
    mocks.outbox$.next([
      makeRow({
        seq: 4,
        intentKind: 'request',
        actionType: 'library.favorite.set',
        payload: { kind: 'character', id: 'ch1', favorite: true },
        group: 'record:character:ch1',
      }),
    ]);
    await nextTick();
    expect(ui.failedOutboxRows.map((row) => row.save)).toEqual(['Favorite mark']);
    mocks.discardFailed.mockResolvedValueOnce(true);
    await expect(ui.discardFailedWrite(4)).resolves.toBe(true);
    expect(mocks.rereadSaved).toHaveBeenCalledWith('record:character:ch1');
    expect(mocks.readUiState).not.toHaveBeenCalled();
  });

  it('records the refresh error after discard and still returns the discard result', async () => {
    const ui = useUiStateStore();
    mocks.discardFailed.mockResolvedValueOnce(true);
    mocks.readUiState.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'offline',
    });
    await expect(ui.discardFailedWrite(8)).resolves.toBe(true);
    expect(ui.errors._outbox).toMatchObject({ code: 'unavailable', message: 'offline' });

    mocks.retryFailed.mockResolvedValueOnce(true);
    await expect(ui.retryFailedWrite(9)).resolves.toBe(true);
    expect(ui.errors._outbox).toBeUndefined();
  });

  it('does not refresh or discard when discardFailed returns false', async () => {
    const ui = useUiStateStore();
    mocks.discardFailed.mockResolvedValueOnce(false);
    mocks.readUiState.mockClear();
    await expect(ui.discardFailedWrite(10)).resolves.toBe(false);
    expect(mocks.readUiState).not.toHaveBeenCalled();
  });

  it('records a retry refresh failure and clears it on the next accepted retry', async () => {
    const ui = useUiStateStore();
    mocks.retryFailed.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'offline',
    });
    await expect(ui.retryFailedWrite(11)).resolves.toBe(false);
    expect(ui.errors._outbox).toMatchObject({ code: 'unavailable', message: 'offline' });
    expect(ui.failedOutboxRows).toEqual([]);

    mocks.retryFailed.mockResolvedValueOnce(true);
    await expect(ui.retryFailedWrite(12)).resolves.toBe(true);
    expect(ui.errors._outbox).toBeUndefined();
  });
});

describe('uiState store single patch writer', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.outbox$.next([]);
    mocks.docs$.next([]);
    mocks.hydrated$.next(true);
  });

  it('routes patchValue on a missing row through writeUiStatePatch (create metadata stays in sync)', async () => {
    const ui = useUiStateStore();
    mocks.writeUiStatePatch.mockResolvedValueOnce({ row: {}, outbox: {} });
    await expect(ui.patchValue('ui.prefs', 'theme', 'ui', { mode: 'dark' })).resolves.toBe(true);
    expect(mocks.writeUiStatePatch).toHaveBeenCalledWith(
      { namespace: 'ui.prefs', key: 'theme', scope: 'ui' },
      { mode: 'dark' },
    );
    expect(mocks.writeUiStateValue).not.toHaveBeenCalled();
  });
});

describe('uiState store window ensure semantics', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.outbox$.next([]);
    mocks.docs$.next([]);
    mocks.hydrated$.next(true);
  });

  function windowDoc(surface: string, instanceKey: string, value: Record<string, unknown>): UiStateDoc {
    return {
      ui: 'nuxtui',
      namespace: 'ui.windows',
      key: windowRecordKey(surface, instanceKey),
      scope: 'ui',
      value: value as never,
      revision: 2,
      schemaVersion: 1,
      updatedAt: 1,
      pending: false,
      localUpdatedAt: 1,
    };
  }

  it('creates a complete open record with openedAt when the row is absent', async () => {
    const ui = useUiStateStore();
    const now = vi.spyOn(Date, 'now').mockReturnValue(4242);
    await expect(
      ui.recordWindowOpen({
        surface: 'media.lightbox',
        instanceKey: 'chat:new1:image:i1',
        host: 'window',
        context: { chat: 'new1', extra: { image: 'i1' } },
      }),
    ).resolves.toBe(true);
    expect(mocks.writeUiStateValue).toHaveBeenCalledWith(
      {
        namespace: 'ui.windows',
        key: windowRecordKey('media.lightbox', 'chat:new1:image:i1'),
        scope: 'ui',
      },
      {
        surface: 'media.lightbox',
        instanceKey: 'chat:new1:image:i1',
        host: 'window',
        open: true,
        openedAt: 4242,
        context: { chat: 'new1', extra: { image: 'i1' } },
      },
    );
    expect(mocks.writeUiStatePatch).not.toHaveBeenCalled();
    now.mockRestore();
  });

  it('re-opening an existing record patches open:true without rewriting pinned context/openedAt', async () => {
    const ui = useUiStateStore();
    const pinned = {
      surface: 'media.lightbox',
      instanceKey: 'chat:pin1:image:i1',
      host: 'window',
      open: false,
      openedAt: 111,
      context: { chat: 'pin1', extra: { image: 'i1' }, tab: 'pinned' },
    };
    mocks.docs$.next([windowDoc('media.lightbox', 'chat:pin1:image:i1', pinned)]);
    await nextTick();
    mocks.writeUiStatePatch.mockResolvedValueOnce({ row: {}, outbox: {} });
    await expect(
      ui.recordWindowOpen({
        surface: 'media.lightbox',
        instanceKey: 'chat:pin1:image:i1',
        host: 'window',
        context: { chat: 'pin1', extra: { image: 'i1' }, tab: 'rewritten' },
        openedAt: 999,
      }),
    ).resolves.toBe(true);
    expect(mocks.writeUiStatePatch).toHaveBeenCalledWith(
      {
        namespace: 'ui.windows',
        key: windowRecordKey('media.lightbox', 'chat:pin1:image:i1'),
        scope: 'ui',
      },
      { open: true },
    );
    expect(mocks.writeUiStateValue).not.toHaveBeenCalled();

    mocks.docs$.next([
      windowDoc('media.lightbox', 'chat:pin1:image:i1', { ...pinned, open: true }),
    ]);
    await nextTick();
    expect(ui.windows[0]).toMatchObject({
      open: true,
      openedAt: 111,
      context: pinned.context,
    });
  });

  it('patches host too when an existing record host differs from the opener host', async () => {
    const ui = useUiStateStore();
    mocks.docs$.next([
      windowDoc('chat.party', 'chat:host1', {
        surface: 'chat.party',
        instanceKey: 'chat:host1',
        host: 'panel',
        open: false,
        openedAt: 7,
        context: { chat: 'host1' },
      }),
    ]);
    await nextTick();
    mocks.writeUiStatePatch.mockResolvedValueOnce({ row: {}, outbox: {} });
    await expect(
      ui.recordWindowOpen({
        surface: 'chat.party',
        instanceKey: 'chat:host1',
        host: 'window',
        context: { chat: 'different' },
      }),
    ).resolves.toBe(true);
    expect(mocks.writeUiStatePatch).toHaveBeenCalledWith(
      { namespace: 'ui.windows', key: windowRecordKey('chat.party', 'chat:host1'), scope: 'ui' },
      { open: true, host: 'window' },
    );
    expect(mocks.writeUiStateValue).not.toHaveBeenCalled();
  });

  it('opening a second image window never rewrites the first image pinned record', async () => {
    const ui = useUiStateStore();
    const i1 = {
      surface: 'media.lightbox',
      instanceKey: 'chat:two1:image:i1',
      host: 'window',
      open: true,
      openedAt: 111,
      context: { chat: 'two1', extra: { image: 'i1' } },
    };
    mocks.docs$.next([windowDoc('media.lightbox', 'chat:two1:image:i1', i1)]);
    await nextTick();
    mocks.writeUiStateValue.mockResolvedValueOnce({ row: {}, outbox: {} });
    await expect(
      ui.recordWindowOpen({
        surface: 'media.lightbox',
        instanceKey: 'chat:two1:image:i2',
        host: 'window',
        context: { chat: 'two1', extra: { image: 'i2' } },
      }),
    ).resolves.toBe(true);
    expect(mocks.writeUiStateValue).toHaveBeenCalledWith(
      {
        namespace: 'ui.windows',
        key: windowRecordKey('media.lightbox', 'chat:two1:image:i2'),
        scope: 'ui',
      },
      expect.objectContaining({
        surface: 'media.lightbox',
        instanceKey: 'chat:two1:image:i2',
        host: 'window',
        open: true,
        openedAt: expect.any(Number),
        context: { chat: 'two1', extra: { image: 'i2' } },
      }),
    );
    expect(mocks.writeUiStatePatch).not.toHaveBeenCalled();
    expect(ui.windows).toHaveLength(1);
    expect(ui.windows[0]).toMatchObject({
      instanceKey: 'chat:two1:image:i1',
      openedAt: 111,
      context: i1.context,
    });
  });
});

describe('uiState store window close tombstone', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.outbox$.next([]);
    mocks.docs$.next([]);
    mocks.hydrated$.next(true);
  });

  it('marks an existing window row open:false without deleting it', async () => {
    const ui = useUiStateStore();
    mocks.docs$.next([makeWindowDoc(true)]);
    await nextTick();
    expect(ui.openWindows).toHaveLength(1);

    mocks.writeUiStatePatch.mockResolvedValueOnce({ row: {}, outbox: {} });
    await expect(ui.recordWindowClosed('chat', 'c1')).resolves.toBe(true);
    expect(mocks.writeUiStatePatch).toHaveBeenCalledWith(
      { namespace: 'ui.windows', key: windowRecordKey('chat', 'c1'), scope: 'ui' },
      { open: false },
    );
    expect(mocks.deleteUiStateRow).not.toHaveBeenCalled();

    mocks.docs$.next([makeWindowDoc(false)]);
    await nextTick();
    expect(ui.openWindows).toEqual([]);
  });

  it('writes a close/dock closeIntent tombstone when provided', async () => {
    const ui = useUiStateStore();
    mocks.docs$.next([makeWindowDoc(true)]);
    await nextTick();
    mocks.writeUiStatePatch.mockResolvedValueOnce({ row: {}, outbox: {} });
    await expect(ui.recordWindowClosed('chat', 'c1', 'dock')).resolves.toBe(true);
    expect(mocks.writeUiStatePatch).toHaveBeenCalledWith(
      { namespace: 'ui.windows', key: windowRecordKey('chat', 'c1'), scope: 'ui' },
      { open: false, closeIntent: 'dock' },
    );
  });

  it('is an idempotent success when the window row is absent', async () => {
    const ui = useUiStateStore();
    await expect(ui.recordWindowClosed('chat', 'missing')).resolves.toBe(true);
    expect(mocks.writeUiStatePatch).not.toHaveBeenCalled();
    expect(mocks.deleteUiStateRow).not.toHaveBeenCalled();
  });
});

describe('uiState store write errors', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.outbox$.next([]);
    mocks.docs$.next([]);
    mocks.hydrated$.next(true);
  });

  it('records revision conflicts per address and clears them on a later accepted write', async () => {
    const ui = useUiStateStore();
    mocks.writeUiStateValue.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'revision conflict',
    });
    await expect(ui.setValue('ui.prefs', 'theme', 'ui', 'dark')).resolves.toBe(false);
    expect(ui.errorFor('ui.prefs', 'theme', 'ui')).toMatchObject({ code: 'conflict', status: 409 });

    mocks.writeUiStateValue.mockResolvedValueOnce({ row: {}, outbox: {} });
    await expect(ui.setValue('ui.prefs', 'theme', 'ui', 'dark')).resolves.toBe(true);
    expect(ui.errorFor('ui.prefs', 'theme', 'ui')).toBeNull();
  });

  it('rejects invalid addresses locally without calling sync', async () => {
    const ui = useUiStateStore();
    await expect(ui.setValue('Bad Namespace', 'theme', 'ui', 'dark')).resolves.toBe(false);
    expect(mocks.writeUiStateValue).not.toHaveBeenCalled();
    expect(ui.errors['Bad Namespace|theme|ui']).toMatchObject({ code: 'validation' });
  });
});
