import { defineStore } from 'pinia';
import { ref } from 'vue';
import { sync } from '@/sync';
import type {
  Account,
  ChangePasswordRequestStrict,
  ClearPasswordRequestStrict,
  ProfileResetRequestStrict,
  ProfileResetResponse,
  RevokeOtherSessionsResponse,
  RevokeSessionResponse,
  SessionInfo,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { useSessionStore } from './session';
import { useSettingsStore } from './settings';
import type { StoreResult, UiError } from './types';

// Account store: current account profile, session family list, password
// set/change/clear, session revoke actions, and profile reset. Single owner of
// `account` and `sessions` state; mutations go through the shared step-up
// wrapper and refresh session status + affected loaders after success.

export const useAccountStore = defineStore('account', () => {
  const account = ref<Account | null>(null);
  const accountLoaded = ref(false);
  const accountLoading = ref(false);
  const accountError = ref<UiError | null>(null);
  let accountPromise: Promise<void> | null = null;

  const sessions = ref<SessionInfo[]>([]);
  const currentFamilyId = ref<string | null>(null);
  const sessionsLoaded = ref(false);
  const sessionsLoading = ref(false);
  const sessionsError = ref<UiError | null>(null);
  let sessionsPromise: Promise<void> | null = null;

  /** Invalidates in-flight loader settlements after cached state is dropped. */
  let stateGeneration = 0;

  async function refreshAccount(generation: number): Promise<void> {
    try {
      const next = await sync.account.get();
      if (generation !== stateGeneration) return;
      account.value = next;
      accountLoaded.value = true;
    } catch (err) {
      if (generation !== stateGeneration) return;
      accountError.value = toUiError(err);
    } finally {
      if (generation === stateGeneration) accountLoading.value = false;
    }
  }

  /** Load GET /account once unless `force`; concurrent callers share one load. */
  function loadAccount(force = false): Promise<void> {
    if (!force && accountLoaded.value) return Promise.resolve();
    if (accountPromise) return accountPromise;
    const generation = stateGeneration;
    accountLoading.value = true;
    accountError.value = null;
    const promise = refreshAccount(generation);
    accountPromise = promise;
    void promise.then(() => {
      if (accountPromise === promise) accountPromise = null;
    });
    return promise;
  }

  async function refreshSessions(generation: number): Promise<void> {
    try {
      const res = await sync.account.sessions.list();
      if (generation !== stateGeneration) return;
      sessions.value = res.sessions ?? [];
      currentFamilyId.value =
        typeof res.current_family_id === 'string' ? res.current_family_id : null;
      sessionsLoaded.value = true;
    } catch (err) {
      if (generation !== stateGeneration) return;
      sessionsError.value = toUiError(err);
    } finally {
      if (generation === stateGeneration) sessionsLoading.value = false;
    }
  }

  /** Load GET /account/sessions once unless `force`; single-flight. */
  function loadSessions(force = false): Promise<void> {
    if (!force && sessionsLoaded.value) return Promise.resolve();
    if (sessionsPromise) return sessionsPromise;
    const generation = stateGeneration;
    sessionsLoading.value = true;
    sessionsError.value = null;
    const promise = refreshSessions(generation);
    sessionsPromise = promise;
    void promise.then(() => {
      if (sessionsPromise === promise) sessionsPromise = null;
    });
    return promise;
  }

  /**
   * Drop cached account/session data and stale errors from a revoked session.
   * Bumps the generation so late settlements of in-flight loaders cannot
   * repopulate the cleared state.
   */
  function resetAccountState(): void {
    stateGeneration++;
    account.value = null;
    accountLoaded.value = false;
    accountLoading.value = false;
    accountError.value = null;
    accountPromise = null;
    sessions.value = [];
    currentFamilyId.value = null;
    sessionsLoaded.value = false;
    sessionsLoading.value = false;
    sessionsError.value = null;
    sessionsPromise = null;
  }

  /**
   * Clear-password keeps the current session family, so refresh auth status
   * and the authenticated account/session data after success.
   */
  async function refreshAfterClearPassword(): Promise<void> {
    const session = useSessionStore();
    await Promise.all([session.refreshStatus(), loadAccount(true), loadSessions(true)]);
  }

  /**
   * Change or initially set the current account password. The server revokes
   * every session family of the account and clears cookies, so drop cached
   * authenticated data and refresh auth status (transitioning to login) without
   * issuing authenticated account/session loads.
   */
  async function changePassword(
    body: ChangePasswordRequestStrict,
  ): Promise<StoreResult<true>> {
    const result = await runStoreMutation(() => sync.account.password.change(body));
    if (!result.ok) return result;
    resetAccountState();
    const session = useSessionStore();
    await session.refreshStatus();
    return { ok: true, value: true };
  }

  /** Clear the current account password (sole-account auto-login path). */
  async function clearPassword(body: ClearPasswordRequestStrict): Promise<StoreResult<true>> {
    const result = await runStoreMutation(() => sync.account.password.clear(body));
    if (!result.ok) return result;
    await refreshAfterClearPassword();
    return { ok: true, value: true };
  }

  /** Revoke one session family; refreshes the session list on success. */
  async function revokeSession(id: string): Promise<StoreResult<RevokeSessionResponse>> {
    const result = await runStoreMutation(() => sync.account.sessions.revoke(id));
    if (!result.ok) return result;
    await loadSessions(true);
    return result;
  }

  /** Revoke all other session families; refreshes the session list on success. */
  async function revokeOtherSessions(): Promise<StoreResult<RevokeOtherSessionsResponse>> {
    const result = await runStoreMutation(() => sync.account.sessions.revokeOthers());
    if (!result.ok) return result;
    await loadSessions(true);
    return result;
  }

  /**
   * Reset profile data to shipped defaults (libraries/defaults/templates/UI
   * state); explicit keep flags preserve connections/secrets when true.
   * Refreshes settings/account data after success.
   */
  async function resetProfile(
    keepConnections: boolean,
    keepSecrets: boolean,
  ): Promise<StoreResult<ProfileResetResponse>> {
    const body: ProfileResetRequestStrict = {
      keep_connections: keepConnections,
      keep_secrets: keepSecrets,
    };
    const result = await runStoreMutation(() => sync.profile.reset(body));
    if (!result.ok) return result;
    const settings = useSettingsStore();
    const refreshes: Array<Promise<unknown>> = [
      settings.loadProfileConfig(true),
      settings.loadDefaults(true),
      settings.refresh(),
      settings.loadProviderLists(true),
      loadAccount(true),
      loadSessions(true),
    ];
    if (settings.regexLoaded) refreshes.push(settings.loadProfileRegex(true));
    await Promise.all(refreshes);
    return result;
  }

  return {
    // state
    account,
    accountLoaded,
    accountLoading,
    accountError,
    sessions,
    currentFamilyId,
    sessionsLoaded,
    sessionsLoading,
    sessionsError,
    // loaders
    loadAccount,
    loadSessions,
    // actions
    changePassword,
    clearPassword,
    revokeSession,
    revokeOtherSessions,
    resetProfile,
  };
});
