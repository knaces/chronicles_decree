import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { SyncStatus } from '@/sync';
import type {
  AcceptInvitationRequestStrict,
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
  LoginRequestStrict,
  SetupRequestStrict,
  StepUpResponse,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import type { UiError } from './types';

// Session/auth store: wraps sync status (worker-pushed), auth RPCs, and
// capability/API mismatch errors. Subscribes to sync.status$ exactly once.
// Server truth: SyncStatus carries account/authStatus/authMode/hasAccounts/
// setupAllowed/needsSetup; there is no separate `user` shape.

const BOOTING_STATUS: SyncStatus = {
  state: 'booting',
  capabilities: null,
  authStatus: null,
  account: null,
  authMode: null,
  hasAccounts: false,
  setupAllowed: false,
  needsSetup: false,
  error: null,
  online: true,
  updatedAt: 0,
};

export const useSessionStore = defineStore('session', () => {
  const error = ref<UiError | null>(null);
  const loading = ref(false);
  const initialized = ref(false);
  const supported = ref(true);
  const bootStatus = ref<SyncStatus | null>(null);

  const liveStatus = useObservable(sync.status$, {
    initialValue: BOOTING_STATUS as SyncStatus,
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });

  /** Effective sync status: newest of the Dexie-backed stream and the boot RPC. */
  const syncStatus = computed<SyncStatus>(() => {
    const live = liveStatus.value ?? BOOTING_STATUS;
    const boot = bootStatus.value;
    if (boot && boot.updatedAt > live.updatedAt) return boot;
    return live;
  });

  const state = computed(() => syncStatus.value.state);
  const account = computed<Account | null>(() => syncStatus.value.account);
  const authStatus = computed<AuthStatusResponse | null>(() => syncStatus.value.authStatus);
  const authenticated = computed(() => syncStatus.value.state === 'authenticated');
  /** Auth mode; falls back to 'single' only until the first status arrives. */
  const authMode = computed<string>(() => syncStatus.value.authMode ?? 'single');
  const singleAccountId = computed<string>(() => syncStatus.value.authStatus?.single_account_id ?? '');
  const hasAccounts = computed(() => syncStatus.value.hasAccounts);
  const setupAllowed = computed(() => syncStatus.value.setupAllowed);
  const needsSetup = computed(() => syncStatus.value.needsSetup);
  const capabilities = computed<CapabilitiesResponse | null>(() => syncStatus.value.capabilities);
  /** Capability/API mismatch or worker error reported by the sync status. */
  const statusError = computed<UiError | null>(() =>
    syncStatus.value.error ? toUiError(syncStatus.value.error) : null,
  );
  const isAdmin = computed(() => account.value?.is_admin === true);
  const displayName = computed(() => account.value?.username ?? '');

  let bootstrapPromise: Promise<SyncStatus | null> | null = null;

  /**
   * Connect the worker and load boot status. Subscribes to sync.status$ once
   * (already established at store creation). Sets error on capability/API
   * mismatch or worker failure.
   */
  async function bootstrap(): Promise<SyncStatus | null> {
    if (bootstrapPromise) return bootstrapPromise;
    loading.value = true;
    error.value = null;
    supported.value = sync.isSupported();
    if (!supported.value) {
      error.value = {
        message: 'This browser does not support SharedWorker. Use a Chromium or Firefox based browser.',
        code: 'worker_unsupported',
      };
      initialized.value = true;
      loading.value = false;
      return null;
    }
    bootstrapPromise = (async () => {
      try {
        const status = await sync.connect();
        bootStatus.value = status;
        return status;
      } catch (err) {
        error.value = toUiError(err);
        return null;
      } finally {
        initialized.value = true;
        loading.value = false;
        bootstrapPromise = null;
      }
    })();
    return bootstrapPromise;
  }

  async function runAuth<T>(fn: () => Promise<T>): Promise<T | null> {
    loading.value = true;
    error.value = null;
    try {
      return await fn();
    } catch (err) {
      error.value = toUiError(err);
      return null;
    } finally {
      loading.value = false;
    }
  }

  /** Re-fetch GET /account (worker status refreshes via the sync layer). */
  async function refreshAccount(): Promise<Account | null> {
    return runAuth(() => sync.auth.account());
  }

  /** Re-fetch GET /auth/status through the worker. */
  async function refreshStatus(): Promise<AuthStatusResponse | null> {
    return runAuth(() => sync.auth.status());
  }

  /** Log in; on success nudges the outbox drain (pending intents from before auth). */
  async function login(username: string, password: string): Promise<Account | null> {
    const body: LoginRequestStrict = { username, password };
    const session = await runAuth(() => sync.auth.login(body));
    if (session) sync.nudgeOutbox();
    return session ? session.account : null;
  }

  /** Log out; worker status moves to anonymous and canonical caches clear (drafts/outbox kept). */
  async function logout(): Promise<boolean> {
    const ok = await runAuth(() => sync.auth.logout());
    return ok !== null;
  }

  /** First-account setup; single mode omits an empty password. */
  async function setup(username: string, password: string): Promise<Account | null> {
    const body: SetupRequestStrict = password.length > 0 ? { username, password } : { username };
    const session = await runAuth(() => sync.auth.setup(body));
    if (session) sync.nudgeOutbox();
    return session ? session.account : null;
  }

  /** Accept an invitation token; nudges outbox drain on success. */
  async function inviteAccept(token: string, password: string): Promise<Account | null> {
    const body: AcceptInvitationRequestStrict = { token, password };
    const session = await runAuth(() => sync.auth.inviteAccept(body));
    if (session) sync.nudgeOutbox();
    return session ? session.account : null;
  }

  /** Re-authenticate the current session for step-up protected actions. */
  async function stepUp(password: string): Promise<boolean> {
    const res = await runAuth<StepUpResponse>(() => sync.auth.stepUp({ password }));
    return res?.step_up === true;
  }

  function clearError(): void {
    error.value = null;
  }

  return {
    // state
    syncStatus,
    account,
    authStatus,
    authenticated,
    authMode,
    singleAccountId,
    hasAccounts,
    setupAllowed,
    needsSetup,
    capabilities,
    isAdmin,
    displayName,
    state,
    statusError,
    supported,
    loading,
    error,
    initialized,
    // actions
    bootstrap,
    refreshAccount,
    refreshStatus,
    login,
    logout,
    setup,
    inviteAccept,
    stepUp,
    clearError,
  };
});
