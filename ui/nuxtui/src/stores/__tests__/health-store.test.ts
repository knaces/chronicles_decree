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
    idle_logout_minutes: 0,
    ui: '',
    media_limit_bytes: 0,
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
    ...overrides,
  });
  return {
    makeStatus,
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
      connect: vi.fn(async () => mocks.makeStatus('epoch-1', 10)),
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
      ping: vi.fn(async () => ({ status: 'ok' })),
    },
  };
});

import { useHealthStore } from '../health';
import { useSessionStore } from '../session';

let pinia: Pinia | null = null;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  vi.clearAllMocks();
  mocks.subject?.next(mocks.makeStatus('epoch-1', 10));
});

afterEach(() => {
  if (pinia) disposePinia(pinia);
  pinia = null;
});

describe('health store worker epoch invalidation', () => {
  it('clears stale per-chat health and error diagnostics when the worker epoch changes', async () => {
    const health = useHealthStore();
    const session = useSessionStore();
    expect(session.workerEpoch).toBe('epoch-1');

    health.markResyncing('chat:1');
    const error = health.noteError({
      status: 500,
      code: 'worker_error',
      message: 'old worker failed',
      request_id: 'req-1',
    });
    expect(error.requestId).toBe('req-1');
    expect(health.getChatHealth('chat:1')).toBe('resyncing');
    expect(health.lastError?.message).toBe('old worker failed');
    expect(health.requestId).toBe('req-1');

    // Same worker identity keeps diagnostics.
    mocks.subject?.next(mocks.makeStatus('epoch-1', 12));
    await nextTick();
    await flushPromises();
    expect(health.getChatHealth('chat:1')).toBe('resyncing');
    expect(health.lastError?.message).toBe('old worker failed');

    // New worker instance invalidates diagnostics bound to the previous worker.
    mocks.subject?.next(mocks.makeStatus('epoch-2', 14));
    await nextTick();
    await flushPromises();
    expect(health.getChatHealth('chat:1')).toBe('ok');
    expect(health.lastError).toBeNull();
    expect(health.requestId).toBeNull();
    expect(session.workerEpoch).toBe('epoch-2');
  });

  it('does not invalidate on the initial epoch baseline', async () => {
    const health = useHealthStore();
    health.markResyncing('chat:1');
    mocks.subject?.next(mocks.makeStatus('epoch-1', 11));
    await nextTick();
    await flushPromises();
    expect(health.getChatHealth('chat:1')).toBe('resyncing');
  });
});
