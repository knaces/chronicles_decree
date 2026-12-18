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
  const sync = {
    status$: of(status),
    observeUiState: () => docs$.asObservable(),
    observeOutbox: () => outbox$.asObservable(),
    observeUiStateHydrated: () => hydrated$.asObservable(),
    retryFailed: mocks.retryFailed,
    discardFailed: mocks.discardFailed,
    readUiState: mocks.readUiState,
    writeUiStateValue: mocks.writeUiStateValue,
    writeUiStatePatch: mocks.writeUiStatePatch,
    deleteUiStateRow: mocks.deleteUiStateRow,
  };
  return { applyMergePatch, sync };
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
    path: '/ui-state/default/ui.prefs/theme?scope=ui',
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
    ui: 'default',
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
        intentKind: 'request',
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

  it('is an idempotent success when the window row is absent', async () => {
    const ui = useUiStateStore();
    await expect(ui.recordWindowClosed('chat', 'missing')).resolves.toBe(true);
    expect(mocks.writeUiStatePatch).not.toHaveBeenCalled();
    expect(mocks.deleteUiStateRow).not.toHaveBeenCalled();
  });
});
