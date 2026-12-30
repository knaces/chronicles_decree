import { defineStore } from 'pinia';
import { computed, ref, shallowRef, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { BOOTING_SYNC_STATUS, sync } from '@/sync';
import type { LogoutReason, LogoutResult, SyncStatus } from '@/sync';
import type {
  AcceptInvitationRequestStrict,
  Account,
  AuthStatusResponse,
  CapabilitiesResponse,
  LoginRequestStrict,
  SetupRequestStrict,
} from '../contracts/wire.generated';
import {
  autoLoginOf,
  loginRequiredOf,
  normalizeAuthMode,
  userCountOf,
} from './auth-modes';
import { isStepUpRequiredUiError, resolveWorkerBootError, toUiError } from './helpers';
import type { UiError } from './types';

// Session/auth store: wraps sync status (worker-pushed), auth RPCs, and
// capability/API mismatch errors. Subscribes to sync.status$ exactly once.
// Server truth: SyncStatus carries account/authStatus/authMode/hasAccounts/
// setupAllowed/needsSetup; auth mode/loginRequired/autoLogin/userCount are
// derived from account rows in AuthStatusResponse (never configured).

export const useSessionStore = defineStore('session', () => {
  const error = ref<UiError | null>(null);
  /** Last bootstrap/connect failure (boot/worker liveness), distinct from auth action errors. */
  const bootFailure = ref<UiError | null>(null);
  let bootFailedAt = 0;
  const loading = ref(false);
  const initialized = ref(false);
  const supported = ref(true);
  const liveStatus = useObservable(sync.status$, {
    initialValue: BOOTING_SYNC_STATUS,
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });

  const bootStatus = ref<SyncStatus | null>(null);
  const stepUpOpen = ref(false);
  const stepUpBusy = ref(false);
  const stepUpError = ref<UiError | null>(null);
  const stepUpWaiters: Array<(ok: boolean) => void> = [];
  /** Last explicit GET /auth/status response; newer live status pushes clear it. */
  const responseAuthStatus = ref<AuthStatusResponse | null>(null);
  /** Invalidates in-flight step-up RPC outcomes after cancel/logout. */
  let stepUpGeneration = 0;

  /** Worker identity key; empty when status carries no epoch. */
  function workerKeyOf(status: SyncStatus | null | undefined): string {
    return status?.epoch ?? '';
  }

  const liveWorkerKey = computed(() => workerKeyOf(liveStatus.value));

  /** Newest of the Dexie-backed stream and the boot RPC, as reported. */
  const reportedStatus = computed<SyncStatus>(() => {
    const live = liveStatus.value ?? BOOTING_SYNC_STATUS;
    const boot = bootStatus.value;
    if (!boot) return live;
    const liveKey = workerKeyOf(live);
    const bootKey = workerKeyOf(boot);
    if (liveKey && bootKey && liveKey !== bootKey) {
      // Different worker identities: the explicit connect result supersedes
      // a stale persisted row until the live epoch-change watcher replaces it.
      return boot.updatedAt >= live.updatedAt ? boot : live;
    }
    if (boot.updatedAt > live.updatedAt) return boot;
    return live;
  });

  /**
   * The last status this window had while its page was up. Set once the first
   * boot succeeds; from then on trouble reaching the worker or the server
   * changes only the connection bar.
   */
  const heldStatus = shallowRef<SyncStatus | null>(null);
  const loaded = computed(() => heldStatus.value !== null);

  function holdStatus(): void {
    const next = reportedStatus.value;
    if (next.state === 'booting' || next.state === 'error') return;
    if (bootFailure.value) {
      // The worker recovered by itself after this window's first boot failed.
      if (next.updatedAt <= bootFailedAt) return;
      bootFailure.value = null;
      error.value = null;
    } else if (!initialized.value) return;
    heldStatus.value = next;
  }

  /**
   * Effective sync status. A worker that is starting over or cannot get through
   * does not know who is signed in, so the window keeps its last answer. Only a
   * server this build cannot talk to is allowed to take the page away.
   */
  const syncStatus = computed<SyncStatus>(() => {
    const next = reportedStatus.value;
    const held = heldStatus.value;
    if (!held) return next;
    const unknown =
      next.state === 'booting' ||
      (next.state === 'error' && next.error?.code !== 'api_incompatible');
    if (!unknown) return next;
    return {
      ...held,
      online: next.online,
      error: next.error,
      updatedAt: next.updatedAt,
      epoch: next.epoch || held.epoch,
    };
  });

  const state = computed(() => syncStatus.value.state);
  /** Epoch of the worker instance backing the effective status ('' = unknown). */
  const workerEpoch = computed(() => syncStatus.value.epoch ?? '');
  const authStatus = computed<AuthStatusResponse | null>(
    () => responseAuthStatus.value ?? syncStatus.value.authStatus,
  );
  const account = computed<Account | null>(() => {
    const response = responseAuthStatus.value;
    if (response) {
      if (response.account) return response.account;
      if (!response.authenticated && response.step_up_required !== true) return null;
    }
    return syncStatus.value.account ?? syncStatus.value.authStatus?.account ?? null;
  });
  const authenticated = computed(() => syncStatus.value.state === 'authenticated');
  /** Drifted session must verify its password (step-up screen) before resuming. */
  const stepUpRequired = computed(
    () =>
      syncStatus.value.state === 'step_up' ||
      authStatus.value?.step_up_required === true,
  );
  const authMode = computed(() =>
    normalizeAuthMode(authStatus.value?.mode ?? syncStatus.value.authMode ?? 'single'),
  );
  // Derived-auth flags mirror AuthStatusResponse (never configured).
  const loginRequired = computed(() => loginRequiredOf(authStatus.value));
  const autoLogin = computed(() => autoLoginOf(authStatus.value));
  const userCount = computed(() => userCountOf(authStatus.value));
  const hasAccounts = computed(() => syncStatus.value.hasAccounts);
  const setupAllowed = computed(() => syncStatus.value.setupAllowed);
  const needsSetup = computed(() => syncStatus.value.needsSetup);
  /** Signed in; the profile is still being read, by itself again when that fails. */
  const opening = computed(() => syncStatus.value.opening === true);
  /** First setup from another machine or a container port needs the logged code. */
  /** What the first setup asks about the server; null once an account exists. */
  const serverSetup = computed(() => authStatus.value?.server ?? null);
  const setupCodeRequired = computed(() => authStatus.value?.setup_code_required === true);
  const capabilities = computed<CapabilitiesResponse | null>(() => syncStatus.value.capabilities);
  /** Capability/API mismatch or worker error reported by the sync status. */
  const statusError = computed<UiError | null>(() =>
    syncStatus.value.error ? toUiError(syncStatus.value.error) : null,
  );
  const isAdmin = computed(() => account.value?.is_admin === true);
  const displayName = computed(() => account.value?.username ?? '');
  /** Worker/boot liveness error (boot failure, errored status, timeout/unavailable). */
  const workerError = computed<UiError | null>(() =>
    resolveWorkerBootError({
      bootFailure: bootFailure.value,
      loaded: loaded.value,
      state: syncStatus.value.state,
      statusError: statusError.value,
      error: error.value,
    }),
  );
  /**
   * Password-only step-up: required only when the known account has a password.
   * Unknown/null accounts stay permissive (blank allowed, passwordless hint);
   * the server remains the authority.
   */
  const stepUpPasswordRequired = computed(() => account.value?.has_password === true);

  watch(reportedStatus, holdStatus, { flush: 'sync' });

  let bootstrapPromise: Promise<SyncStatus | null> | null = null;
  let rebootstrapTask: Promise<void> | null = null;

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
      bootFailure.value = error.value;
      initialized.value = true;
      loading.value = false;
      return null;
    }
    bootstrapPromise = (async () => {
      try {
        const status = await sync.connect();
        bootStatus.value = status;
        if (status.state === 'error') {
          bootFailedAt = status.updatedAt;
          bootFailure.value = status.error
            ? toUiError(status.error)
            : { message: 'Unable to start the sync worker.', code: 'boot_error' };
        } else {
          bootFailure.value = null;
        }
        return status;
      } catch (err) {
        const ui = toUiError(err);
        error.value = ui;
        bootFailedAt = Date.now();
        bootFailure.value = ui;
        return null;
      } finally {
        initialized.value = true;
        holdStatus();
        loading.value = false;
        bootstrapPromise = null;
      }
    })();
    return bootstrapPromise;
  }

  /**
   * Re-bootstrap after the worker epoch changed. One in-flight task
   * loops until the connect result matches the newest live worker identity
   * (bounded, so a worker flipping identities cannot spin forever); the live
   * epoch-change watcher clears the stale boot status first.
   */
  function triggerRebootstrap(): void {
    if (rebootstrapTask) return;
    rebootstrapTask = (async () => {
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const status = await bootstrap();
          if (!status) return;
          const liveKey = liveWorkerKey.value;
          const statusKey = workerKeyOf(status);
          if (!liveKey || !statusKey || statusKey === liveKey) return;
          // Connect resolved for an older worker than the live stream now
          // reports; drop it and reconcile against the newest identity.
          bootStatus.value = null;
        }
      } finally {
        rebootstrapTask = null;
      }
    })();
  }

  watch(liveWorkerKey, (key, previous) => {
    if (!key || !previous || key === previous) return;
    // The status stream echo of the boot result we already hold is not a restart.
    if (key === workerKeyOf(bootStatus.value)) return;
    bootStatus.value = null;
    triggerRebootstrap();
  });

  // A live status push or explicit connect result is newer than any explicit
  // auth.status response.
  watch([liveStatus, bootStatus], () => {
    responseAuthStatus.value = null;
  });

  /**
   * Bumped whenever the worker wipes the profile mirror (sign-out, step-up
   * drift, account switch); stores drop their "loaded" flags on it. A worker
   * restart for the same account keeps the mirror and does not count.
   */
  const mirrorEpoch = ref(0);

  // Leaving the authenticated/step_up session (logout, expiry, account switch)
  // cancels any pending prompt and resolves waiters false so callers never hang.
  watch(
    [() => syncStatus.value.state, () => syncStatus.value.account?.id ?? null],
    ([state, accountId], [previousState, previousAccountId]) => {
      const wasActive = previousState === 'authenticated' || previousState === 'step_up';
      const isActive = state === 'authenticated' || state === 'step_up';
      const leftSession = wasActive && !isActive;
      const switchedAccount =
        state === 'authenticated' &&
        previousAccountId !== null &&
        accountId !== null &&
        previousAccountId !== accountId;
      if (leftSession || switchedAccount) {
        cancelStepUp(true);
      }
      const signedOut =
        state !== previousState &&
        (state === 'anonymous' || state === 'needs_setup' || state === 'step_up');
      if (signedOut || switchedAccount) mirrorEpoch.value++;
    },
    { flush: 'sync' },
  );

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

  /**
   * Re-fetch GET /auth/status through the worker and apply its response before
   * the corresponding live status push arrives (never discard the response).
   */
  async function refreshStatus(): Promise<AuthStatusResponse | null> {
    const response = await runAuth(() => sync.auth.status());
    if (response) responseAuthStatus.value = response;
    return response;
  }

  /** Ask for the status behind the page: the answer arrives as a status push, a failure is no news. */
  function askAgain(): void {
    void sync.auth.status().catch(() => undefined);
  }

  /** Log in; on success nudges the outbox drain (pending intents from before auth). */
  async function login(username: string, password: string): Promise<Account | null> {
    responseAuthStatus.value = null;
    const body: LoginRequestStrict = { username, password };
    const session = await runAuth(() => sync.auth.login(body));
    if (session) {
      cancelStepUp(true);
      sync.nudgeOutbox();
    }
    return session ? session.account : null;
  }

  /**
   * Log out; the pending step-up prompt is force-cancelled (waiters resolve
   * false) before the RPC and again after it, so a logout attempt never leaves
   * waiters hanging - even when verification is busy or logout fails.
   */
  async function logout(options: { force?: boolean } = {}): Promise<LogoutResult | null> {
    cancelStepUp(true);
    responseAuthStatus.value = null;
    const result = await runAuth(() => sync.auth.logout(options));
    cancelStepUp(true);
    return result;
  }

  /** First-account setup with the server settings chosen beside it; a blank password is omitted (passwordless auto-login admin). */
  async function setup(
    username: string,
    password: string,
    setupCode = '',
    settings: Record<string, unknown> = {},
  ): Promise<Account | null> {
    responseAuthStatus.value = null;
    const body: SetupRequestStrict = password.length > 0 ? { username, password } : { username };
    if (setupCode) body.setup_code = setupCode;
    if (Object.keys(settings).length > 0) body.settings = settings;
    const session = await runAuth(() => sync.auth.setup(body));
    const failure = error.value;
    if (!session && failure && (failure.status === 409 || !failure.status)) {
      // The account may exist all the same: its answer was lost, or another
      // window was first. Then the status leads on, and the failure is no news.
      const now = await refreshStatus();
      error.value = now?.has_accounts || opening.value ? null : failure;
    }
    if (session) {
      cancelStepUp(true);
      sync.nudgeOutbox();
    }
    return session ? session.account : null;
  }

  /** Accept an invitation token; nudges outbox drain on success. */
  async function inviteAccept(token: string, password: string): Promise<Account | null> {
    responseAuthStatus.value = null;
    const body: AcceptInvitationRequestStrict = { token, password };
    const session = await runAuth(() => sync.auth.inviteAccept(body));
    if (session) {
      cancelStepUp(true);
      sync.nudgeOutbox();
    }
    return session ? session.account : null;
  }

  /** Re-authenticate the current session for step-up protected actions. */
  async function stepUp(password: string): Promise<boolean> {
    const token = ++stepUpGeneration;
    stepUpBusy.value = true;
    stepUpError.value = null;
    try {
      const res = await sync.auth.stepUp({ password });
      // A logout/force-cancel invalidated this attempt while it was in flight.
      if (token !== stepUpGeneration) return false;
      if (res?.step_up === true) return true;
      stepUpError.value = {
        message: 'Step-up verification failed. Try again.',
        code: 'unauthorized',
      };
      return false;
    } catch (err) {
      if (token !== stepUpGeneration) return false;
      stepUpError.value = toUiError(err);
      return false;
    } finally {
      if (token === stepUpGeneration) stepUpBusy.value = false;
    }
  }

  function resolveStepUpWaiters(ok: boolean): void {
    const waiters = stepUpWaiters.splice(0, stepUpWaiters.length);
    for (const resolve of waiters) resolve(ok);
  }

  /**
   * Open the step-up prompt once and wait for its outcome. Concurrent callers
   * share the same prompt and waiters (single-flight).
   */
  function requireStepUp(): Promise<boolean> {
    if (!stepUpOpen.value) {
      stepUpOpen.value = true;
      stepUpError.value = null;
    }
    return new Promise<boolean>((resolve) => {
      stepUpWaiters.push(resolve);
    });
  }

  /**
   * Single validation/submit owner for both step-up surfaces (AuthView route
   * and StepUpDialog). A known passworded account submitting blank sets the
   * inline `stepUpError` without an RPC; otherwise the verification RPC runs.
   * Success closes the prompt, clears the error, and resolves waiting callers
   * true; wrong password keeps it open with `stepUpError`.
   */
  async function submitStepUp(password: string): Promise<boolean> {
    if (stepUpBusy.value) return false;
    if (stepUpPasswordRequired.value && password.length === 0) {
      stepUpError.value = { message: 'Enter a password.', code: 'validation' };
      return false;
    }
    const ok = await stepUp(password);
    if (!ok) return false;
    stepUpOpen.value = false;
    stepUpError.value = null;
    resolveStepUpWaiters(true);
    return true;
  }

  /**
   * Cancel the step-up prompt, clearing open/error and resolving waiters false.
   * Ignored while verification is busy unless forced (logout/session change),
   * which also invalidates the in-flight attempt.
   */
  function cancelStepUp(force = false): void {
    if (stepUpBusy.value && !force) return;
    stepUpGeneration++;
    stepUpOpen.value = false;
    stepUpError.value = null;
    if (force) stepUpBusy.value = false;
    resolveStepUpWaiters(false);
  }

  /**
   * Run a step-up protected call: on 403 step_up_required prompt once, retry
   * exactly once after verified step-up; cancel rethrows the original error;
   * a second failure propagates without re-prompting.
   */
  async function runWithStepUp<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (!isStepUpRequiredUiError(err)) throw err;
      const verified = await requireStepUp();
      if (!verified) throw err;
    }
    return fn();
  }

  function clearError(): void {
    error.value = null;
  }

  /** Called once when the session of this page ends, for whatever reason. */
  function onEnded(listener: (loggedOut?: LogoutReason) => void): void {
    sync.onSessionEnded(listener);
  }

  /** Clear the step-up failure (typing in the step-up form). */
  function clearStepUpError(): void {
    stepUpError.value = null;
  }

  return {
    // state
    syncStatus,
    account,
    authStatus,
    authenticated,
    stepUpRequired,
    authMode,
    loginRequired,
    autoLogin,
    userCount,
    hasAccounts,
    setupAllowed,
    needsSetup,
    opening,
    setupCodeRequired,
    serverSetup,
    capabilities,
    isAdmin,
    displayName,
    state,
    workerEpoch,
    mirrorEpoch,
    statusError,
    loaded,
    workerError,
    bootFailure,
    supported,
    loading,
    error,
    initialized,
    stepUpOpen,
    stepUpBusy,
    stepUpError,
    stepUpPasswordRequired,
    // actions
    bootstrap,
    onEnded,
    refreshStatus,
    askAgain,
    login,
    logout,
    setup,
    inviteAccept,
    stepUp,
    requireStepUp,
    submitStepUp,
    cancelStepUp,
    runWithStepUp,
    clearError,
    clearStepUpError,
  };
});
