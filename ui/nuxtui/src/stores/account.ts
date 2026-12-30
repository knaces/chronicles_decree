import { defineStore } from 'pinia';
import { computed } from 'vue';
import { sync } from '@/sync';
import type {
  Account,
  AccountMediaResponse,
  AccountSessionsResponse,
  AudioDeleteResponse,
  ChangePasswordRequestStrict,
  ClearPasswordRequestStrict,
  ProfileFilePreview,
  ProfileImportResult,
  ProfileResetRequestStrict,
  ProfileResetResponse,
  RevokeOtherSessionsResponse,
  RevokeSessionResponse,
} from '../contracts/wire.generated';
import { runStoreMutation } from './mutation';
import { createResourceLoader } from './resource';
import { useSessionStore } from './session';
import type { ProfileLeftOut, StoreResult } from './types';

// Account store: current account profile, session family list, password
// set/change/clear, session revoke actions, and profile reset. Single owner of
// `account` and `sessions` state; mutations go through the shared step-up
// wrapper and refresh session status + affected loaders after success.

export const useAccountStore = defineStore('account', () => {
  const accountLoader = createResourceLoader<Account>({ read: () => sync.account.get() });
  const sessionsLoader = createResourceLoader<AccountSessionsResponse>({
    read: () => sync.account.sessions.list(),
  });
  const mediaLoader = createResourceLoader<AccountMediaResponse>({ read: () => sync.account.media() });
  const sessions = computed(() => sessionsLoader.value.value?.sessions ?? []);
  const currentFamilyId = computed(() => sessionsLoader.value.value?.current_family_id ?? null);

  /** Load GET /account once unless `force`; concurrent callers share one load. */
  function loadAccount(force = false): Promise<void> {
    return accountLoader.load(force);
  }

  /** Load GET /account/sessions once unless `force`; single-flight. */
  function loadSessions(force = false): Promise<void> {
    return sessionsLoader.load(force);
  }

  /** Load GET /account/media once unless `force`; single-flight. */
  function loadMedia(force = false): Promise<void> {
    return mediaLoader.load(force);
  }

  /** Delete the spoken audio of one chat, or of all without an id. */
  async function deleteAudio(chatId?: string): Promise<StoreResult<AudioDeleteResponse>> {
    const result = await runStoreMutation(() => sync.account.deleteAudio(chatId));
    if (result.ok) await loadMedia(true);
    return result;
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
    // Late settlements of in-flight loads must not repopulate a revoked session.
    accountLoader.reset({ clearValue: true });
    sessionsLoader.reset({ clearValue: true });
    mediaLoader.reset({ clearValue: true });
    const session = useSessionStore();
    await session.refreshStatus();
    return { ok: true, value: true };
  }

  /** Log out after `minutes` without activity; 0 turns it off. */
  async function setIdleLogout(minutes: number): Promise<StoreResult<true>> {
    const result = await runStoreMutation(() => sync.account.setIdleLogout(minutes));
    if (!result.ok) return result;
    await loadAccount(true);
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
   * The worker reloads the profile data into the mirror; account data is read here.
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
    await Promise.all([loadAccount(true), loadSessions(true)]);
    return result;
  }

  /** Chosen parts of the profile as one file; the component downloads it. */
  function exportProfile(
    parts: string[],
    password: string,
  ): Promise<StoreResult<{ blob: Blob; name: string; leftOut: ProfileLeftOut | null }>> {
    return runStoreMutation(() =>
      sync.profile.file.export({ parts, ...(password ? { password } : {}) }),
    );
  }

  function previewProfileFile(file: Blob): Promise<StoreResult<ProfileFilePreview>> {
    return runStoreMutation(() => sync.profile.file.preview(file));
  }

  /** Bring chosen parts of a file in; the worker reloads what they changed. */
  function importProfile(
    file: Blob,
    parts: string[],
    mode: string,
  ): Promise<StoreResult<ProfileImportResult>> {
    return runStoreMutation(() => sync.profile.file.import(file, parts, mode));
  }

  return {
    // state
    account: accountLoader.value,
    accountLoaded: accountLoader.loaded,
    accountLoading: accountLoader.loading,
    accountError: accountLoader.error,
    sessions,
    currentFamilyId,
    sessionsLoaded: sessionsLoader.loaded,
    sessionsLoading: sessionsLoader.loading,
    sessionsError: sessionsLoader.error,
    media: mediaLoader.value,
    mediaLoading: mediaLoader.loading,
    mediaError: mediaLoader.error,
    // loaders
    loadAccount,
    loadSessions,
    loadMedia,
    // actions
    deleteAudio,
    changePassword,
    setIdleLogout,
    clearPassword,
    revokeSession,
    revokeOtherSessions,
    resetProfile,
    exportProfile,
    previewProfileFile,
    importProfile,
  };
});
