import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { Pinia } from 'pinia';
import { flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';

const mocks = vi.hoisted(() => {
  const account = {
    id: 'acc:1',
    username: 'local',
    is_admin: true,
    active: true,
    has_password: false,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
  const makeStatus = (epoch: string, updatedAt: number, overrides: Record<string, unknown> = {}) => ({
    state: 'authenticated',
    capabilities: null,
    authStatus: {
      mode: 'single',
      has_accounts: true,
      user_count: 1,
      login_required: false,
      auto_login: false,
      setup_allowed: false,
      authenticated: true,
      step_up_required: false,
      account,
    },
    account,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt,
    epoch,
    protocol: 1,
    schemaVersion: 1,
    ...overrides,
  });
  return {
    makeStatus,
    connect: vi.fn(async (): Promise<unknown> => null),
    subject: null as null | { next: (value: unknown) => void },
  };
});

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject } = await import('rxjs');
  const subject = new BehaviorSubject<unknown>(mocks.makeStatus('epoch-1', 10));
  mocks.subject = subject;
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      isSupported: () => true,
      connect: () => mocks.connect(),
      status$: subject.asObservable(),
      nudgeOutbox: vi.fn(),
      auth: {
        status: vi.fn(),
        stepUp: vi.fn(),
        login: vi.fn(),
        logout: vi.fn(),
        setup: vi.fn(),
        inviteAccept: vi.fn(),
      },
    },
  };
});

import { useSessionStore } from '../session';

let pinia: Pinia | null = null;

function freshPinia(): void {
  if (pinia) disposePinia(pinia);
  pinia = createPinia();
  setActivePinia(pinia);
}

beforeEach(() => {
  freshPinia();
  vi.clearAllMocks();
  mocks.subject?.next(mocks.makeStatus('epoch-1', 10));
  mocks.connect.mockResolvedValue(mocks.makeStatus('epoch-1', 10));
});

afterEach(() => {
  if (pinia) disposePinia(pinia);
  pinia = null;
});

describe('session store worker epoch changes', () => {
  it('surfaces a boot/connect failure as workerError over a stale authenticated status and clears it on retry', async () => {
    mocks.connect.mockRejectedValueOnce({
      message: 'Sync worker request "boot.status" timed out',
      code: 'timeout',
      retryable: true,
      network: true,
    });
    const session = useSessionStore();
    await expect(session.bootstrap()).resolves.toBeNull();
    // Stale live status remains authenticated, but boot failure is surfaced
    // with precedence so the shell cannot hide the dead worker.
    expect(session.state).toBe('authenticated');
    expect(session.bootFailure).toMatchObject({
      code: 'timeout',
      message: 'Sync worker request "boot.status" timed out',
    });
    expect(session.workerError).toMatchObject({ code: 'timeout' });

    mocks.connect.mockResolvedValueOnce(mocks.makeStatus('epoch-1', 20));
    const recovered = await session.bootstrap();
    expect(recovered?.state).toBe('authenticated');
    expect(session.bootFailure).toBeNull();
    expect(session.workerError).toBeNull();
  });

  it('surfaces an errored boot.status SyncStatus as workerError', async () => {
    mocks.connect.mockResolvedValueOnce(
      mocks.makeStatus('epoch-1', 30, {
        state: 'error',
        error: {
          name: 'ApiError',
          status: 0,
          code: 'boot_timeout',
          message: 'Sync worker boot timed out',
          retryable: true,
          network: true,
        },
      }),
    );
    const session = useSessionStore();
    const status = await session.bootstrap();
    expect(status?.state).toBe('error');
    expect(session.bootFailure).toMatchObject({ code: 'boot_timeout' });
    expect(session.workerError).toMatchObject({ code: 'boot_timeout' });
  });

  it('re-bootstraps on a new worker epoch and does not mask the new live status with the stale boot status', async () => {
    mocks.connect.mockResolvedValueOnce(mocks.makeStatus('epoch-1', 100));
    const session = useSessionStore();
    await session.bootstrap();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(session.workerEpoch).toBe('epoch-1');
    expect(session.authenticated).toBe(true);

    let releaseConnect!: (value: unknown) => void;
    const gate = new Promise<unknown>((resolve) => {
      releaseConnect = resolve;
    });
    mocks.connect.mockReturnValueOnce(gate);
    const booting = {
      state: 'booting',
      capabilities: null,
      authStatus: null,
      account: null,
    };
    // New worker instance writes a booting status with a lower timestamp than
    // the previous authenticated boot result.
    mocks.subject?.next(mocks.makeStatus('epoch-2', 5, booting));
    await nextTick();
    await flushPromises();
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(2));
    expect(session.workerEpoch).toBe('epoch-2');
    // A page that is up keeps its last answer while the new worker starts.
    expect(session.state).toBe('authenticated');
    expect(session.authenticated).toBe(true);

    releaseConnect(mocks.makeStatus('epoch-2', 20));
    await flushPromises();
    expect(session.workerEpoch).toBe('epoch-2');
    expect(session.state).toBe('authenticated');
    expect(session.authenticated).toBe(true);
    expect(mocks.connect).toHaveBeenCalledTimes(2);

    // A status update for the same worker identity does not trigger another bootstrap.
    mocks.subject?.next(mocks.makeStatus('epoch-2', 25));
    await nextTick();
    await flushPromises();
    expect(mocks.connect).toHaveBeenCalledTimes(2);
  });

  it('never reports a boot screen state for a loaded window, only online/error', async () => {
    const session = useSessionStore();
    await session.bootstrap();
    expect(session.loaded).toBe(true);
    const seen: string[] = [];
    const outage = {
      name: 'ApiError',
      status: 0,
      code: 'boot_timeout',
      message: 'Sync worker boot timed out',
      retryable: true,
      network: true,
    };
    for (let i = 0; i < 5; i++) {
      const at = 100 + i * 2;
      mocks.subject?.next(
        mocks.makeStatus('epoch-1', at, { state: 'booting', account: null, authStatus: null }),
      );
      seen.push(session.state);
      mocks.subject?.next(
        mocks.makeStatus('epoch-1', at + 1, { state: 'error', online: false, error: outage }),
      );
      seen.push(session.state);
    }
    expect(new Set(seen)).toEqual(new Set(['authenticated']));
    expect(session.account?.id).toBe('acc:1');
    expect(session.syncStatus.online).toBe(false);
    expect(session.workerError).toBeNull();

    // A real answer still applies: signed out elsewhere.
    mocks.subject?.next(
      mocks.makeStatus('epoch-1', 200, { state: 'anonymous', account: null, authStatus: null }),
    );
    expect(session.state).toBe('anonymous');
  });

  it('still reports a server this build cannot talk to after loading', async () => {
    const session = useSessionStore();
    await session.bootstrap();
    mocks.subject?.next(
      mocks.makeStatus('epoch-1', 50, {
        state: 'error',
        error: { name: 'Error', code: 'api_incompatible', message: 'Server API version 2' },
      }),
    );
    expect(session.state).toBe('error');
    expect(session.workerError).toMatchObject({ code: 'api_incompatible' });
  });

  it('leaves the first-load error screen when the worker recovers by itself', async () => {
    mocks.connect.mockRejectedValueOnce({ message: 'timed out', code: 'timeout' });
    const session = useSessionStore();
    await session.bootstrap();
    expect(session.workerError).toMatchObject({ code: 'timeout' });
    mocks.subject?.next(mocks.makeStatus('epoch-1', Date.now() + 1_000));
    expect(session.workerError).toBeNull();
    expect(session.loaded).toBe(true);
  });

  it('re-bootstraps on a protocol change within the same epoch', async () => {
    mocks.connect.mockResolvedValueOnce(mocks.makeStatus('epoch-1', 10));
    const session = useSessionStore();
    await session.bootstrap();
    expect(session.workerProtocol).toBe(1);

    mocks.connect.mockResolvedValueOnce(mocks.makeStatus('epoch-1', 20, { protocol: 2 }));
    mocks.subject?.next(mocks.makeStatus('epoch-1', 15, { protocol: 2 }));
    await nextTick();
    await flushPromises();
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(2));
    expect(session.workerProtocol).toBe(2);
    expect(session.workerEpoch).toBe('epoch-1');
  });

  it('reconciles a stale connect result against the newest live worker identity', async () => {
    mocks.connect.mockResolvedValueOnce(mocks.makeStatus('epoch-1', 10));
    const session = useSessionStore();
    await session.bootstrap();

    mocks.connect
      .mockResolvedValueOnce(mocks.makeStatus('epoch-1', 50))
      .mockResolvedValueOnce(mocks.makeStatus('epoch-2', 60));
    const booting = {
      state: 'booting',
      capabilities: null,
      authStatus: null,
      account: null,
    };
    mocks.subject?.next(mocks.makeStatus('epoch-2', 30, booting));
    await nextTick();
    await flushPromises();
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(3));
    await flushPromises();
    expect(session.workerEpoch).toBe('epoch-2');
    expect(session.state).toBe('authenticated');
    expect(mocks.connect).toHaveBeenCalledTimes(3);
  });

  it('treats the first epoch as baseline and suppresses the live echo of a boot result', async () => {
    const legacy: Record<string, unknown> = { ...mocks.makeStatus('', 10) };
    delete legacy.epoch;
    mocks.subject?.next(legacy);
    mocks.connect.mockResolvedValueOnce(legacy);
    const session = useSessionStore();
    await session.bootstrap();
    expect(session.workerEpoch).toBe('');

    mocks.subject?.next(mocks.makeStatus('epoch-1', 12));
    await nextTick();
    await flushPromises();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(session.workerEpoch).toBe('epoch-1');

    // A fresh store sees a stale persisted epoch, connects to a newer worker
    // epoch, and then receives the live echo of that connect result: not a restart.
    freshPinia();
    mocks.subject?.next(mocks.makeStatus('epoch-1', 10));
    mocks.connect.mockReset();
    mocks.connect.mockResolvedValueOnce(mocks.makeStatus('epoch-2', 20));
    const next = useSessionStore();
    await next.bootstrap();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(next.workerEpoch).toBe('epoch-2');
    mocks.subject?.next(mocks.makeStatus('epoch-2', 20));
    await nextTick();
    await flushPromises();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(next.workerEpoch).toBe('epoch-2');
  });
});
