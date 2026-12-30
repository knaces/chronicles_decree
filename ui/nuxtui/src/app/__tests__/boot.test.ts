import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: null as any,
  chatsInit: vi.fn(),
  jobsInit: vi.fn(),
  compressionInit: vi.fn(),
  uiInit: vi.fn(),
  healthInit: vi.fn(),
  chatDeleted: vi.fn(),
  keepForReload: vi.fn(),
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const { resolveWorkerBootError } = await import('@/stores/helpers');
  const session = reactive({
    supported: true,
    initialized: true,
    state: 'authenticated',
    authenticated: true,
    loading: false,
    error: null as any,
    statusError: null as any,
    bootFailure: null as any,
    workerError: null as any,
    clearError: vi.fn(() => {
      session.error = null;
    }),
    bootstrap: vi.fn(async () => null as any),
    onEnded: vi.fn(),
  });
  mocks.session = session;
  return {
    resolveWorkerBootError,
    useSessionStore: () => session,
    useUiStateStore: () => ({ init: mocks.uiInit }),
    useHealthStore: () => ({ init: mocks.healthInit }),
    useChatsStore: () => ({ init: mocks.chatsInit }),
    useJobsStore: () => ({ init: mocks.jobsInit }),
    useCompressionStore: () => ({ init: mocks.compressionInit }),
    useLogoutStore: () => ({ forget: vi.fn() }),
    useDraftsStore: () => ({ keepForReload: mocks.keepForReload }),
  };
});
vi.mock('@/surfaces/overlay', () => ({ closeOverlay: vi.fn() }));
vi.mock('../chat-deleted', () => ({
  useChatDeletedHandler: () => {
    mocks.chatDeleted();
  },
}));

vi.mock('../landing', () => ({ useMissingUiNotice: vi.fn() }));
vi.mock('../unsent-drafts', () => ({ useUnsentDraftsNotice: vi.fn() }));

import { useAppBoot } from '../boot';

const boot = useAppBoot();

beforeEach(() => {
  const session = mocks.session;
  session.supported = true;
  session.initialized = true;
  session.state = 'authenticated';
  session.authenticated = true;
  session.loading = false;
  session.error = null;
  session.statusError = null;
  session.bootFailure = null;
  session.workerError = null;
  session.clearError.mockClear();
  session.bootstrap.mockReset();
  session.bootstrap.mockResolvedValue({ state: 'authenticated' });
  mocks.chatsInit.mockClear();
  mocks.jobsInit.mockClear();
  mocks.compressionInit.mockClear();
  mocks.uiInit.mockClear();
  mocks.healthInit.mockClear();
  mocks.chatDeleted.mockClear();
});

describe('useAppBoot worker/boot liveness errors', () => {
  it('wins over a stale persisted authenticated status with a boot/worker error', () => {
    mocks.session.state = 'authenticated';
    mocks.session.bootFailure = {
      message: 'Sync worker boot timed out',
      code: 'boot_timeout',
    };
    expect(boot.bootError.value).toMatchObject({
      message: 'Sync worker boot timed out',
      code: 'boot_timeout',
    });
    expect(boot.booting.value).toBe(false);

    mocks.session.bootFailure = null;
    mocks.session.statusError = {
      message: 'Sync worker is not responding. Retry to reconnect.',
      code: 'worker_unavailable',
    };
    expect(boot.bootError.value).toMatchObject({ code: 'worker_unavailable' });

    mocks.session.statusError = null;
    mocks.session.state = 'error';
    expect(boot.bootError.value).toMatchObject({ code: 'boot_error' });
  });

  it('does not turn auth-entry inline errors into a boot error', () => {
    mocks.session.state = 'anonymous';
    mocks.session.authenticated = false;
    mocks.session.error = { message: 'Wrong password', code: 'unauthorized' };
    expect(boot.bootError.value).toBeNull();
  });

  it('retryBoot re-bootstraps in place without reload, clears the boot error, and initializes stores on recovery', async () => {
    mocks.session.state = 'error';
    mocks.session.authenticated = false;
    mocks.session.bootFailure = { message: 'Sync worker boot timed out', code: 'boot_timeout' };
    mocks.session.bootstrap.mockImplementationOnce(async () => {
      mocks.session.state = 'authenticated';
      mocks.session.authenticated = true;
      mocks.session.bootFailure = null;
      mocks.session.error = null;
      return { state: 'authenticated' };
    });

    await boot.retryBoot();

    expect(mocks.session.clearError).toHaveBeenCalledTimes(1);
    expect(mocks.session.bootstrap).toHaveBeenCalledTimes(1);
    expect(boot.bootError.value).toBeNull();
    expect(mocks.chatsInit).toHaveBeenCalled();
    expect(mocks.jobsInit).toHaveBeenCalled();
  });
});

describe('end of the session', () => {
  it('stores unsaved edits, then reloads the page', async () => {
    await boot.start();
    const reload = vi.fn(() => expect(mocks.keepForReload).toHaveBeenCalledTimes(1));
    vi.stubGlobal('window', { location: { reload } });
    mocks.session.onEnded.mock.calls[0][0]();
    expect(reload).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
