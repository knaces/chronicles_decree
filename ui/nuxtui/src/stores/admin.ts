import { defineStore } from 'pinia';
import { ref } from 'vue';
import { sync } from '@/sync';
import type { EmptyResponse } from '../contracts/common';
import type {
  Account,
  AccountStats,
  AdminLoadResponse,
  AdminAuditEvent,
  AdminOpsAcceptedResponse,
  Backup,
  BackupDetailResponse,
  CompanionActionResponse,
  CreateAccountRequestStrict,
  DeleteAccountRequestStrict,
  HomeAccessRequestStrict,
  HomeaccessStatus,
  InvitationResponse,
  KickAllSessionsResponse,
  DatabaseSummary,
  PendingRestore,
  RestoreStagedResponse,
  RotateSigningKeyResponse,
  ServerSetup,
  SignOutAccountResponse,
  SyscontrolStatus,
  SystemConfigPatchRequestStrict,
  SystemConfigPatchResponse,
  UpdateAccountRequestStrict,
  UsageTotals,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { createResourceLoader } from './resource';
import type { StoreResult, UiError } from './types';

// Admin store: system config (CAS), syscontrol status + actions, backups +
// pending restore, account administration + invitations, and audit events.
// Single owner of each admin slice; list mutations reload affected slices.
// System config saves return the patch response (including `restart_required`);
// status refreshes stay lazy via `loadStatus`.

export type CompanionControlAction = 'start' | 'stop' | 'restart';

export interface AdminSystemConfigSnapshot {
  values: Record<string, unknown>;
  revision: number;
}

export interface AuditQuery {
  account_id?: string;
  limit?: number;
}

export const useAdminStore = defineStore('admin', () => {
  // --- System config ---------------------------------------------------------
  const systemConfigLoader = createResourceLoader<AdminSystemConfigSnapshot>({
    read: async () => {
      const res = await sync.admin.systemConfig.get();
      return { values: res.values, revision: res.revision };
    },
  });
  const {
    value: systemConfig,
    loaded: systemConfigLoaded,
    loading: systemConfigLoading,
    error: systemConfigError,
  } = systemConfigLoader;

  // --- Syscontrol status -----------------------------------------------------
  const statusLoader = createResourceLoader<SyscontrolStatus>({
    read: () => sync.admin.status.get(),
  });
  const {
    value: status,
    loaded: statusLoaded,
    loading: statusLoading,
    error: statusError,
  } = statusLoader;

  // --- HTTPS for other devices -------------------------------------------------
  const homeAccessLoader = createResourceLoader<HomeaccessStatus>({
    read: () => sync.admin.homeAccess.get(),
  });
  const {
    value: homeAccess,
    loading: homeAccessLoading,
    error: homeAccessError,
  } = homeAccessLoader;

  /** Load GET /admin/home-access once unless `force`; single-flight. */
  function loadHomeAccess(force = false): Promise<void> {
    return homeAccessLoader.load(force);
  }

  async function changeHomeAccess(
    call: () => Promise<HomeaccessStatus>,
  ): Promise<StoreResult<HomeaccessStatus>> {
    const result = await runStoreMutation(call);
    if (result.ok) homeAccess.value = result.value;
    return result;
  }
  const saveHomeAccess = (body: HomeAccessRequestStrict) =>
    changeHomeAccess(() => sync.admin.homeAccess.update(body));
  const forgetHomeAccess = () => changeHomeAccess(() => sync.admin.homeAccess.forget());
  const checkHomeAccess = () => changeHomeAccess(() => sync.admin.homeAccess.check());
  const setTailscale = (on: boolean) => changeHomeAccess(() => sync.admin.homeAccess.tailscale(on));

  // --- The questions of the first setup ----------------------------------------
  const serverSetupLoader = createResourceLoader<ServerSetup>({
    read: () => sync.admin.serverSetup(),
  });
  const { value: serverSetup, error: serverSetupError } = serverSetupLoader;

  function loadServerSetup(force = false): Promise<void> {
    return serverSetupLoader.load(force);
  }

  /** Saves answers to those questions; a new address is used at once. */
  async function saveServerSettings(patch: Record<string, unknown>): Promise<StoreResult<null>> {
    await loadSystemConfig(true);
    const saved = await saveSystemConfig({ expected_revision: systemConfig.value?.revision ?? 0, patch });
    const moved = saved.ok && 'server' in patch ? await relisten() : saved;
    await Promise.all([loadServerSetup(true), loadStatus(true)]);
    return moved.ok ? { ok: true, value: null } : moved;
  }

  // --- Backups ---------------------------------------------------------------
  const backupsLoader = createResourceLoader<Backup[]>({
    read: async () => (await sync.admin.backups.list()) ?? [],
  });
  const {
    value: backups,
    loaded: backupsLoaded,
    loading: backupsLoading,
    error: backupsError,
  } = backupsLoader;

  const backupDetail = ref<BackupDetailResponse | null>(null);
  const backupDetailLoading = ref(false);
  const backupDetailError = ref<UiError | null>(null);

  // --- Pending restore -------------------------------------------------------
  const pendingRestoreLoader = createResourceLoader<PendingRestore | null>({
    read: async () => {
      const res = await sync.admin.backups.pending();
      return res.pending ? (res.restore ?? null) : null;
    },
  });
  const {
    value: pendingRestore,
    loaded: pendingRestoreLoaded,
    loading: pendingRestoreLoading,
    error: pendingRestoreError,
  } = pendingRestoreLoader;

  // --- Accounts --------------------------------------------------------------
  const accountsLoader = createResourceLoader<Account[]>({
    read: async () => (await sync.admin.accounts.list()) ?? [],
  });
  const {
    value: accounts,
    loaded: accountsLoaded,
    loading: accountsLoading,
    error: accountsError,
  } = accountsLoader;

  // --- Audit events ----------------------------------------------------------
  const auditEvents = ref<AdminAuditEvent[]>([]);
  const auditLoaded = ref(false);
  const auditLoading = ref(false);
  const auditError = ref<UiError | null>(null);

  // --- Loaders ---------------------------------------------------------------

  /** Load GET /admin/system-config once unless `force`; single-flight. */
  function loadSystemConfig(force = false): Promise<void> {
    return systemConfigLoader.load(force);
  }

  /** Load GET /admin/status once unless `force`; single-flight. */
  function loadStatus(force = false): Promise<void> {
    return statusLoader.load(force);
  }

  /** Load GET /admin/backups once unless `force`; single-flight. */
  function loadBackups(force = false): Promise<void> {
    return backupsLoader.load(force);
  }

  /** Load GET /admin/backups/pending once unless `force`; single-flight. */
  function loadPendingRestore(force = false): Promise<void> {
    return pendingRestoreLoader.load(force);
  }

  /** Load GET /admin/accounts once unless `force`; single-flight. */
  function loadAccounts(force = false): Promise<void> {
    return accountsLoader.load(force);
  }

  // --- System config + control mutations -------------------------------------

  /** CAS PATCH /admin/system-config; adopts the echo and returns the response. */
  async function saveSystemConfig(
    body: SystemConfigPatchRequestStrict,
  ): Promise<StoreResult<SystemConfigPatchResponse>> {
    const result = await runStoreMutation(() => sync.admin.systemConfig.update(body));
    if (!result.ok) return result;
    systemConfig.value = { values: result.value.values, revision: result.value.revision };
    systemConfigLoaded.value = true;
    systemConfigError.value = null;
    return result;
  }

  function restart(): Promise<StoreResult<AdminOpsAcceptedResponse>> {
    return runStoreMutation(() => sync.admin.controls.restart());
  }

  function relisten(): Promise<StoreResult<AdminOpsAcceptedResponse>> {
    return runStoreMutation(() => sync.admin.controls.relisten());
  }

  function kickAllSessions(): Promise<StoreResult<KickAllSessionsResponse>> {
    return runStoreMutation(() => sync.admin.controls.kickAllSessions());
  }

  function rotateSigningKey(): Promise<StoreResult<RotateSigningKeyResponse>> {
    return runStoreMutation(() => sync.admin.controls.rotateKey());
  }

  /** Start/stop/restart the companion sidecar; updates loaded status.companion. */
  async function companionControl(
    action: CompanionControlAction,
  ): Promise<StoreResult<CompanionActionResponse>> {
    const result = await runStoreMutation(() => sync.admin.controls.companion(action));
    if (!result.ok) return result;
    if (status.value) {
      status.value = { ...status.value, companion: result.value.status };
    }
    return result;
  }

  // --- Backup actions --------------------------------------------------------

  /** Create a backup; echoes into the list slice then reloads backups. */
  async function createBackup(): Promise<StoreResult<Backup>> {
    const result = await runStoreMutation(() => sync.admin.backups.create());
    if (!result.ok) return result;
    if (backups.value !== null) {
      backups.value = [
        ...backups.value.filter((entry) => entry.name !== result.value.name),
        result.value,
      ];
    }
    await loadBackups(true);
    return result;
  }

  /** Load one backup detail + manifest (`GET /admin/backups/{name}`). */
  async function loadBackup(name: string): Promise<StoreResult<BackupDetailResponse>> {
    backupDetailLoading.value = true;
    backupDetailError.value = null;
    try {
      const detail = await sync.admin.backups.get(name);
      backupDetail.value = detail;
      return { ok: true, value: detail };
    } catch (err) {
      const error = toUiError(err);
      backupDetailError.value = error;
      return { ok: false, error };
    } finally {
      backupDetailLoading.value = false;
    }
  }

  /** Delete a backup; removes locally, clears matching detail, reloads backups. */
  async function deleteBackup(name: string): Promise<StoreResult<EmptyResponse>> {
    const result = await runStoreMutation(() => sync.admin.backups.delete(name));
    if (!result.ok) return result;
    if (backups.value !== null) {
      backups.value = backups.value.filter((entry) => entry.name !== name);
    }
    if (backupDetail.value?.backup.name === name) {
      backupDetail.value = null;
      backupDetailError.value = null;
    }
    await loadBackups(true);
    return result;
  }

  /** Stage a restore; updates pendingRestore from the response (applies on restart). */
  async function restoreBackup(name: string): Promise<StoreResult<RestoreStagedResponse>> {
    const result = await runStoreMutation(() => sync.admin.backups.restore(name));
    if (!result.ok) return result;
    pendingRestore.value = result.value.pending;
    pendingRestoreLoaded.value = true;
    pendingRestoreError.value = null;
    return result;
  }

  /** Apply the staged restore now: the server reloads and every session ends. */
  function applyRestore(): Promise<StoreResult<unknown>> {
    return runStoreMutation(() => sync.admin.backups.applyRestore());
  }

  /** Drop the staged restore before the restart applies it. */
  async function cancelRestore(): Promise<StoreResult<unknown>> {
    const result = await runStoreMutation(() => sync.admin.backups.cancelRestore());
    if (!result.ok) return result;
    pendingRestore.value = null;
    pendingRestoreError.value = null;
    return result;
  }

  // --- Database summary ------------------------------------------------------
  const databases = ref<DatabaseSummary | null>(null);
  const databasesLoading = ref(false);
  const databasesError = ref<UiError | null>(null);

  /** Sizes of the server's databases; `check` also runs the integrity check. */
  async function loadDatabases(check = false): Promise<void> {
    if (databasesLoading.value) return;
    databasesLoading.value = true;
    databasesError.value = null;
    const result = await runStoreMutation(() => sync.admin.backups.databases(check));
    if (result.ok) databases.value = result.value;
    else databasesError.value = result.error;
    databasesLoading.value = false;
  }

  // --- Account administration -------------------------------------------------

  /** Create an active passworded account or an inactive pending-invite account. */
  async function createAccount(
    body: CreateAccountRequestStrict,
  ): Promise<StoreResult<Account>> {
    const result = await runStoreMutation(() => sync.admin.accounts.create(body));
    if (!result.ok) return result;
    if (accounts.value !== null) {
      accounts.value = [
        ...accounts.value.filter((entry) => entry.id !== result.value.id),
        result.value,
      ];
    }
    await loadAccounts(true);
    return result;
  }

  /** CAS PATCH /admin/accounts/{id}; echoes into the list slice then reloads. */
  async function patchAccount(
    id: string,
    body: UpdateAccountRequestStrict,
  ): Promise<StoreResult<Account>> {
    const result = await runStoreMutation(() => sync.admin.accounts.update(id, body));
    if (!result.ok) return result;
    if (accounts.value !== null) {
      accounts.value = [
        ...accounts.value.filter((entry) => entry.id !== result.value.id),
        result.value,
      ];
    }
    await loadAccounts(true);
    return result;
  }

  /** Account edit/reset password CAS PATCH; shares the echo/reload path. */
  function updateAccount(
    id: string,
    body: UpdateAccountRequestStrict,
  ): Promise<StoreResult<Account>> {
    return patchAccount(id, body);
  }

  /**
   * Clear an account password (`clear_password: true`, sole-account guard on
   * the server); server keeps the session, so only the account slice reloads
   * here and the view refreshes derived auth state.
   */
  function clearAccountPassword(
    id: string,
    body: UpdateAccountRequestStrict,
  ): Promise<StoreResult<Account>> {
    return patchAccount(id, body);
  }

  /** DELETE /admin/accounts/{id}; removes locally then reloads accounts. */
  async function deleteAccount(
    id: string,
    body: DeleteAccountRequestStrict,
  ): Promise<StoreResult<EmptyResponse>> {
    const result = await runStoreMutation(() => sync.admin.accounts.delete(id, body));
    if (!result.ok) return result;
    if (accounts.value !== null) {
      accounts.value = accounts.value.filter((entry) => entry.id !== id);
    }
    await loadAccounts(true);
    return result;
  }

  /** Create a single-use invitation token for an inactive pending account. */
  function createInvitation(id: string): Promise<StoreResult<InvitationResponse>> {
    return runStoreMutation(() => sync.admin.accounts.invite(id));
  }

  /** Sign an account out on every device; the caller's own session stays. */
  async function signOutAccount(id: string): Promise<StoreResult<SignOutAccountResponse>> {
    const result = await runStoreMutation(() => sync.admin.accounts.signOut(id));
    if (result.ok) await Promise.all([loadAccountStats(), loadLoad()]);
    return result;
  }

  // --- What accounts hold and use ---------------------------------------------
  const accountStats = ref<Record<string, AccountStats>>({});
  const accountUsage = ref<Record<string, UsageTotals>>({});
  const accountStatsError = ref<UiError | null>(null);

  async function loadAccountStats(): Promise<void> {
    accountStatsError.value = null;
    try {
      const res = await sync.admin.accounts.stats();
      accountStats.value = Object.fromEntries(res.accounts.map((entry) => [entry.account_id, entry]));
    } catch (err) {
      accountStatsError.value = toUiError(err);
    }
  }

  /** Reads every call an account has on record, so one account after the other. */
  async function loadAccountUsage(): Promise<void> {
    for (const { account_id: id } of Object.values(accountStats.value)) {
      try {
        accountUsage.value[id] = (await sync.admin.accounts.usage(id)).totals;
      } catch (err) {
        accountStatsError.value = toUiError(err);
      }
    }
  }

  /** The last two readings: processor use is what changed between them. */
  const load = ref<AdminLoadResponse | null>(null);
  const previousLoad = ref<AdminLoadResponse | null>(null);
  const loadError = ref<UiError | null>(null);

  async function loadLoad(): Promise<void> {
    try {
      const next = await sync.admin.load();
      previousLoad.value = load.value;
      load.value = next;
      loadError.value = null;
    } catch (err) {
      loadError.value = toUiError(err);
    }
  }

  // --- Audit -----------------------------------------------------------------

  /** Load audit events newest-first with optional account/limit filters. */
  async function loadAudit(params?: AuditQuery): Promise<StoreResult<AdminAuditEvent[]>> {
    const query: Record<string, string | number> = {};
    if (params?.account_id !== undefined && params.account_id !== '') {
      query.account_id = params.account_id;
    }
    if (typeof params?.limit === 'number' && Number.isFinite(params.limit)) {
      query.limit = params.limit;
    }
    auditLoading.value = true;
    auditError.value = null;
    try {
      const events = await sync.admin.audit.list(
        Object.keys(query).length > 0 ? query : undefined,
      );
      auditEvents.value = events;
      auditLoaded.value = true;
      return { ok: true, value: events };
    } catch (err) {
      const error = toUiError(err);
      auditError.value = error;
      return { ok: false, error };
    } finally {
      auditLoading.value = false;
    }
  }

  return {
    homeAccess,
    homeAccessLoading,
    homeAccessError,
    loadHomeAccess,
    saveHomeAccess,
    forgetHomeAccess,
    checkHomeAccess,
    setTailscale,
    // state
    systemConfig,
    systemConfigLoaded,
    systemConfigLoading,
    systemConfigError,
    status,
    statusLoaded,
    statusLoading,
    statusError,
    backups,
    backupsLoaded,
    backupsLoading,
    backupsError,
    backupDetail,
    backupDetailLoading,
    backupDetailError,
    pendingRestore,
    pendingRestoreLoaded,
    pendingRestoreLoading,
    pendingRestoreError,
    accounts,
    accountsLoaded,
    accountsLoading,
    accountsError,
    accountStats,
    accountUsage,
    accountStatsError,
    load,
    previousLoad,
    loadError,
    auditEvents,
    auditLoaded,
    auditLoading,
    auditError,
    // loaders
    loadSystemConfig,
    loadStatus,
    loadBackups,
    loadPendingRestore,
    loadAccounts,
    loadAccountStats,
    loadAccountUsage,
    loadLoad,
    signOutAccount,
    loadBackup,
    loadAudit,
    // mutations / controls
    saveSystemConfig,
    restart,
    relisten,
    serverSetup,
    serverSetupError,
    loadServerSetup,
    saveServerSettings,
    kickAllSessions,
    rotateSigningKey,
    companionControl,
    createBackup,
    deleteBackup,
    restoreBackup,
    applyRestore,
    cancelRestore,
    databases,
    databasesLoading,
    databasesError,
    loadDatabases,
    createAccount,
    updateAccount,
    clearAccountPassword,
    deleteAccount,
    createInvitation,
  };
});
