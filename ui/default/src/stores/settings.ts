import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { Ref } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { SINGLETON_RECORD_ID, sync } from '@/sync';
import type { RecordDoc, RecordKind } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import { routePath } from '../contracts/endpoints';
import type {
  Account,
  AdminAuditEvent,
  AdminOpsAcceptedResponse,
  APIDTO,
  APIInputStrict,
  APIPatchRequestStrict,
  Backup,
  BackupDetailResponse,
  ChangePasswordRequestStrict,
  ClearPasswordRequestStrict,
  CompanionStatus,
  ConnectionDTO,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  CreateAccountRequestStrict,
  DefaultsResponse,
  DeleteAccountRequestStrict,
  FileInfo,
  GuidedCatalogResponse,
  InvitationResponse,
  KickAllSessionsResponse,
  LookupResponse,
  ModelsResponse,
  PendingBackupResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexResponse,
  PromptContextResponse,
  PromptPayloadRequestStrict,
  PromptPayloadResponse,
  ProvidersResponse,
  PutSecretRequestStrict,
  RestoreStagedResponse,
  RevokeOtherSessionsResponse,
  RotateSigningKeyResponse,
  Rule,
  RuleSet,
  SecretDTO,
  SeedsApplyResponse,
  SeedsReimportResponse,
  SeedsSkipResponse,
  SessionInfo,
  ShareDraftRequestStrict,
  ShareDraftResponse,
  SystemConfigPatchRequestStrict,
  SystemConfigPatchResponse,
  SystemConfigResponse,
  SyscontrolStatus,
  TestConnectionResponse,
} from '../contracts/wire.generated';
import {
  API_SECTION_CONFIG_KEYS,
  CONNECTION_ROLE_KEYS,
  addRuleToSet,
  buildAccountUpdateRequest,
  buildProfileConfigPatch,
  buildRolesConfigPatch,
  buildSectionPatchRequest,
  buildSystemConfigPatchRequest,
  connectionRolesFromValues,
  duplicateRuleInSet,
  expectedRevisionOf,
  normalizeRuleSet,
  provenanceByPath,
  removeRuleFromSet,
  sectionValues,
  toRuleSetPayload,
  updateRuleInSet,
} from './settings-core';
import type {
  AccountPatchInput,
  ApiSectionName,
  CompressionSettingsValues,
  ConnectionRoles,
  GenerationSettingsValues,
  ImageSettingsValues,
  ProfileSectionKey,
  ProfileSectionSettings,
  ProvenanceEntry,
  ProvenanceMap,
  RegexRuleSet,
  RegexSection,
  ScrollSettingsValues,
} from './settings-core';
import { isConflictError, randomId, toUiError } from './helpers';
import { useSessionStore } from './session';
import type { UiError } from './types';

// Settings/configuration store. All data lives in the Dexie records mirror
// (written by the sync worker/facade) and is observed reactively; actions call
// facade RPCs and surface per-key errors. Real server contract: profile config
// (single sparse aggregate + effective read), profile regex whole-set PUT,
// seeds, providers, admin accounts/backups/status/system-config, shared files
// (read-only list/download).

export type SharedScope = 'public' | 'profile';
export type ConnectionPatchInput = Omit<ConnectionPatchRequestStrict, 'expected_revision'> & {
  expected_revision?: number;
};
export type ApiPatchInput = Omit<APIPatchRequestStrict, 'expected_revision'> & {
  expected_revision?: number;
};
export type SystemConfigPatchInput = {
  patch?: JsonObject;
  clear?: string[];
  expected_revision?: number;
};
export type AccountQuery = { account_id?: string; limit?: number };

function sectionRecord<T extends object>(
  response: ProfileConfigResponse | null,
  key: ProfileSectionKey,
): ProfileSectionSettings<T> | null {
  if (!response) return null;
  const values = sectionValues<T>(response.values, key);
  return { values: values ?? ({} as T), revision: response.revision };
}

export const useSettingsStore = defineStore('settings', () => {
  const errors = ref<Record<string, UiError>>({});
  const loading = ref(false);
  const loaded = ref(false);
  const connectionTests = ref<Record<string, TestConnectionResponse>>({});
  const apiTests = ref<Record<string, TestConnectionResponse>>({});
  const modelLookup = ref<LookupResponse | null>(null);
  const contextPreviewResult = ref<PromptContextResponse | null>(null);
  const payloadPreviewResult = ref<PromptPayloadResponse | null>(null);
  const shareDraftResult = ref<ShareDraftResponse | null>(null);

  // Account / admin / shared selection state (server data lives in records).
  const currentFamilyId = ref<string | null>(null);
  const backupDetailName = ref<string | null>(null);
  const adminStatus = ref<SyscontrolStatus | null>(null);
  const companionStatus = ref<CompanionStatus | null>(null);
  const adminRestartRequired = ref(false);

  function setError(key: string, error: unknown): UiError {
    const ui = toUiError(error);
    errors.value = { ...errors.value, [key]: ui };
    return ui;
  }

  function clearError(key?: string): void {
    if (key === undefined) {
      errors.value = {};
      return;
    }
    if (!(key in errors.value)) return;
    const next = { ...errors.value };
    delete next[key];
    errors.value = next;
  }

  function clearErrorsByPrefix(prefix: string): void {
    const next: Record<string, UiError> = {};
    let changed = false;
    for (const [key, value] of Object.entries(errors.value)) {
      if (key.startsWith(prefix)) {
        changed = true;
        continue;
      }
      next[key] = value;
    }
    if (changed) errors.value = next;
  }

  function invalidateApiTest(id: string): void {
    clearError(`apiTest:${id}`);
    if (!(id in apiTests.value)) return;
    const next = { ...apiTests.value };
    delete next[id];
    apiTests.value = next;
  }

  function invalidateConnectionTest(id: string): void {
    clearError(`connectionTest:${id}`);
    if (!(id in connectionTests.value)) return;
    const next = { ...connectionTests.value };
    delete next[id];
    connectionTests.value = next;
  }

  function errorFor(key: string): UiError | null {
    return errors.value[key] ?? null;
  }

  function useRecordDocs<T>(kind: RecordKind) {
    return useObservable(sync.observeRecords<T>(kind), {
      initialValue: [] as RecordDoc<T>[],
      onError: (err: unknown) => {
        setError(String(kind), err);
      },
    });
  }

  function pickSingleton<T>(docs: Readonly<Ref<RecordDoc<T>[]>>): T | null {
    const list = docs.value ?? [];
    const row = list.find((doc) => doc.id === SINGLETON_RECORD_ID) ?? list[0];
    return row ? row.data : null;
  }

  // --- Reactive reads from the records mirror --------------------------------

  const connectionDocs = useRecordDocs<ConnectionDTO>('connection');
  const apiDocs = useRecordDocs<APIDTO>('api');
  const secretDocs = useRecordDocs<SecretDTO>('secret');
  const profileConfigDocs = useRecordDocs<ProfileConfigResponse>('profile_config');
  const profileEffectiveDocs = useRecordDocs<ProfileEffectiveResponse>('profile_effective');
  const profileRegexDocs = useRecordDocs<ProfileRegexResponse>('profile_regex');
  const defaultsDocs = useRecordDocs<DefaultsResponse>('defaults');
  const guidedDocs = useRecordDocs<GuidedCatalogResponse>('guided');
  const systemConfigDocs = useRecordDocs<SystemConfigResponse>('system_config');
  const accountDocs = useRecordDocs<Account>('account');
  const sessionDocs = useRecordDocs<SessionInfo>('session');
  const auditDocs = useRecordDocs<{ items: AdminAuditEvent[] }>('admin_audit');
  const backupDocs = useRecordDocs<Backup>('backup');
  const backupDetailDocs = useRecordDocs<BackupDetailResponse>('backup_detail');
  const backupRestoreDocs = useRecordDocs<PendingBackupResponse>('backup_restore');
  const sharedDocs = useRecordDocs<FileInfo>('shared');
  const sessionStore = useSessionStore();

  const connections = computed<ConnectionDTO[]>(() =>
    (connectionDocs.value ?? []).map((doc) => doc.data),
  );
  const apis = computed<APIDTO[]>(() => (apiDocs.value ?? []).map((doc) => doc.data));
  const secrets = computed<SecretDTO[]>(() => (secretDocs.value ?? []).map((doc) => doc.data));
  const profileConfigResponse = computed<ProfileConfigResponse | null>(() =>
    pickSingleton(profileConfigDocs),
  );
  const profileConfig = computed<JsonObject | null>(() => {
    const response = profileConfigResponse.value;
    return response ? (response.values as JsonObject) : null;
  });
  const profileConfigRevision = computed<number | null>(
    () => profileConfigResponse.value?.revision ?? null,
  );
  const effectiveResponse = computed<ProfileEffectiveResponse | null>(() =>
    pickSingleton(profileEffectiveDocs),
  );
  const effective = computed<JsonObject | null>(() => {
    const response = effectiveResponse.value;
    return response ? (response.values as JsonObject) : null;
  });
  const regexResponse = computed<ProfileRegexResponse | null>(() =>
    pickSingleton(profileRegexDocs),
  );
  const defaults = computed<DefaultsResponse | null>(() => pickSingleton(defaultsDocs));
  const guidedCatalog = computed<GuidedCatalogResponse | null>(() => pickSingleton(guidedDocs));
  const systemConfig = computed<SystemConfigResponse | null>(() =>
    pickSingleton(systemConfigDocs),
  );
  const account = computed<Account | null>(() => {
    const currentId = sessionStore.account?.id;
    if (!currentId) return null;
    const row = (accountDocs.value ?? []).find((doc) => doc.id === currentId);
    return row?.data ?? null;
  });
  const adminAccounts = computed<Account[]>(() =>
    [...(accountDocs.value ?? [])]
      .map((doc) => doc.data)
      .sort((a, b) => a.username.localeCompare(b.username) || a.id.localeCompare(b.id)),
  );
  const sessions = computed<SessionInfo[]>(() =>
    [...(sessionDocs.value ?? [])]
      .map((doc) => doc.data)
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id)),
  );
  const auditEvents = computed<AdminAuditEvent[]>(() => {
    const doc = (auditDocs.value ?? []).find((row) => row.id === SINGLETON_RECORD_ID) ??
      (auditDocs.value ?? [])[0];
    const items = doc?.data?.items;
    return Array.isArray(items) ? items : [];
  });
  const backups = computed<Backup[]>(() =>
    [...(backupDocs.value ?? [])]
      .map((doc) => doc.data)
      .sort((a, b) => b.created_at - a.created_at || a.name.localeCompare(b.name)),
  );
  const backupDetails = computed<BackupDetailResponse | null>(() => {
    const name = backupDetailName.value;
    if (!name) return null;
    const doc = (backupDetailDocs.value ?? []).find((row) => row.id === name);
    return doc?.data ?? null;
  });
  const restoreStatus = computed<PendingBackupResponse | null>(() =>
    pickSingleton(backupRestoreDocs),
  );
  const sharedFiles = computed<Record<string, FileInfo[]>>(() => {
    const out: Record<string, FileInfo[]> = {};
    for (const doc of sharedDocs.value ?? []) {
      const separator = doc.id.indexOf(':');
      if (separator <= 0) continue;
      const scope = doc.id.slice(0, separator);
      const file = doc.data;
      if (!file) continue;
      const list = out[scope];
      if (list) list.push(file);
      else out[scope] = [file];
    }
    for (const list of Object.values(out)) {
      list.sort((a, b) => a.name.localeCompare(b.name));
    }
    return out;
  });

  const imagesSettings = computed<ProfileSectionSettings<ImageSettingsValues> | null>(() =>
    sectionRecord<ImageSettingsValues>(profileConfigResponse.value, 'image'),
  );
  const scrollSettings = computed<ProfileSectionSettings<ScrollSettingsValues> | null>(() =>
    sectionRecord<ScrollSettingsValues>(profileConfigResponse.value, 'scroll'),
  );
  const queueSettings = computed<ProfileSectionSettings<GenerationSettingsValues> | null>(() =>
    sectionRecord<GenerationSettingsValues>(profileConfigResponse.value, 'generation'),
  );
  const compressionSettings = computed<ProfileSectionSettings<CompressionSettingsValues> | null>(
    () => sectionRecord<CompressionSettingsValues>(profileConfigResponse.value, 'compression'),
  );

  /** Provenance entries keyed by dotted leaf path. */
  const provenance = computed<ProvenanceMap>(() =>
    provenanceByPath(defaults.value?.provenance ?? []),
  );

  const regexRuleSet = computed<RegexRuleSet>(() =>
    normalizeRuleSet(regexResponse.value?.rules),
  );
  const regexRevision = computed<number>(() => regexResponse.value?.revision ?? 0);

  /** Connection role assignments read from profile config paths. */
  const connectionRoles = computed<ConnectionRoles | null>(() => {
    const values = profileConfig.value;
    if (!values) return null;
    return connectionRolesFromValues(values);
  });

  const compressionStatus = computed(() => adminStatus.value?.compression ?? null);
  const restartRequired = computed(
    () => adminStatus.value?.restart_required === true || adminRestartRequired.value,
  );

  // --- Lookups ---------------------------------------------------------------

  function connectionById(id: string | null | undefined): ConnectionDTO | undefined {
    if (!id) return undefined;
    return connections.value.find((connection) => connection.id === id);
  }

  function apiById(id: string | null | undefined): APIDTO | undefined {
    if (!id) return undefined;
    return apis.value.find((api) => api.id === id);
  }

  function secretByName(name: string | null | undefined): SecretDTO | undefined {
    if (!name) return undefined;
    return secrets.value.find((secret) => secret.name === name);
  }

  /** Profile default connection for a real role key (null when unset). */
  function defaultConnectionForRole(role: (typeof CONNECTION_ROLE_KEYS)[number]): string | null {
    return connectionRoles.value?.[role] ?? null;
  }

  /** Dotted lookup into the effective (inherited/resolved) profile values. */
  function effectiveValue(path: string): JsonValue | undefined {
    const root = effective.value ?? {};
    let cursor: unknown = root;
    for (const part of path.split('.')) {
      if (cursor && typeof cursor === 'object' && !Array.isArray(cursor) && part in cursor) {
        cursor = (cursor as Record<string, unknown>)[part];
      } else {
        return undefined;
      }
    }
    return cursor === undefined ? undefined : (cursor as JsonValue);
  }

  /** Provenance entry for a dotted path (seeded/edited/missing badges). */
  function provenanceFor(path: string): ProvenanceEntry | undefined {
    return provenance.value[path];
  }

  // --- Core load / refresh ---------------------------------------------------

  async function track<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      const value = await sessionStore.runWithStepUp(fn);
      clearError(key);
      return value;
    } catch (err) {
      setError(key, err);
      return null;
    }
  }

  let loadPromise: Promise<void> | null = null;

  /** Parallel initial load of profile config/effective/defaults/providers/regex/guided. */
  async function loadCore(): Promise<void> {
    loading.value = true;
    try {
      await Promise.all([
        track('profileConfig', () => sync.profile.config.get()),
        track('profileEffective', () => sync.profile.effective.get()),
        track('defaults', () => sync.defaults.get() as Promise<DefaultsResponse>),
        track('connections', () => sync.providers.connections.list()),
        track('apis', () => sync.providers.apis.list()),
        track('secrets', () => sync.providers.secrets.list()),
        track('regex', () => sync.profile.regex.get()),
        track('guided', () => sync.guided.get()),
      ]);
      loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  /** Load once (idempotent; concurrent callers share one load). */
  async function ensureLoaded(): Promise<void> {
    if (loaded.value) return;
    if (loadPromise) return loadPromise;
    loadPromise = loadCore().finally(() => {
      loadPromise = null;
    });
    return loadPromise;
  }

  function refreshProfileConfig(): Promise<ProfileConfigResponse | null> {
    return track('profileConfig', () => sync.profile.config.get());
  }

  function refreshEffective(): Promise<ProfileEffectiveResponse | null> {
    return track('profileEffective', () => sync.profile.effective.get());
  }

  function refreshDefaults(): Promise<DefaultsResponse | null> {
    return track('defaults', () => sync.defaults.get() as Promise<DefaultsResponse>);
  }

  async function refreshConnections(): Promise<ConnectionDTO[] | null> {
    const res = await track('connections', () => sync.providers.connections.list());
    if (res) {
      connectionTests.value = {};
      clearErrorsByPrefix('connectionTest:');
    }
    return res;
  }

  async function refreshApis(): Promise<APIDTO[] | null> {
    const res = await track('apis', () => sync.providers.apis.list());
    if (res) {
      apiTests.value = {};
      clearErrorsByPrefix('apiTest:');
    }
    return res;
  }

  function refreshSecrets(): Promise<SecretDTO[] | null> {
    return track('secrets', () => sync.providers.secrets.list());
  }

  function refreshRegex(): Promise<ProfileRegexResponse | null> {
    return track('regex', () => sync.profile.regex.get());
  }

  function refreshGuidedCatalog(): Promise<GuidedCatalogResponse | null> {
    return track('guided', () => sync.guided.get());
  }

  // --- Profile config / reset ------------------------------------------------

  async function patchConfig(
    patch: JsonObject,
    opts: { clear?: string[]; expectedRevision?: number } = {},
  ): Promise<ProfileConfigResponse | null> {
    const body = buildProfileConfigPatch(
      patch,
      opts.clear,
      opts.expectedRevision ?? profileConfigRevision.value ?? 0,
    );
    try {
      const res = await sessionStore.runWithStepUp(() => sync.profile.config.patch(body));
      clearError('profileConfig');
      void refreshEffective();
      return res;
    } catch (err) {
      setError('profileConfig', err);
      return null;
    }
  }

  async function resetProfile(
    keepConnections = true,
    keepSecrets = true,
  ): Promise<boolean> {
    try {
      await sessionStore.runWithStepUp(() =>
        sync.profile.reset({
          keep_connections: keepConnections,
          keep_secrets: keepSecrets,
        }),
      );
      clearError();
      await loadCore();
      return true;
    } catch (err) {
      setError('profileReset', err);
      return false;
    }
  }

  // --- Profile sections (image / scroll / generation / compression) ---------

  async function saveSection(
    errorKey: string,
    section: ProfileSectionKey,
    patch: object,
    clear?: string[],
  ): Promise<ProfileConfigResponse | null> {
    const body = buildSectionPatchRequest(
      section,
      patch as JsonObject,
      clear,
      profileConfigRevision.value ?? 0,
    );
    try {
      const res = await sessionStore.runWithStepUp(() => sync.profile.config.patch(body));
      clearError(errorKey);
      void refreshEffective();
      return res;
    } catch (err) {
      setError(errorKey, err);
      return null;
    }
  }

  function saveImagesSettings(
    patch: Partial<ImageSettingsValues>,
    clear?: string[],
  ): Promise<ProfileConfigResponse | null> {
    return saveSection('imagesSettings', API_SECTION_CONFIG_KEYS.images, patch, clear);
  }

  function saveScrollSettings(
    patch: Partial<ScrollSettingsValues>,
    clear?: string[],
  ): Promise<ProfileConfigResponse | null> {
    return saveSection('scrollSettings', API_SECTION_CONFIG_KEYS.scroll, patch, clear);
  }

  function saveQueueSettings(
    patch: Partial<GenerationSettingsValues>,
    clear?: string[],
  ): Promise<ProfileConfigResponse | null> {
    return saveSection('queueSettings', API_SECTION_CONFIG_KEYS.queue, patch, clear);
  }

  function saveCompressionSettings(
    patch: Partial<CompressionSettingsValues>,
    clear?: string[],
  ): Promise<ProfileConfigResponse | null> {
    return saveSection('compressionSettings', API_SECTION_CONFIG_KEYS.compression, patch, clear);
  }

  /** Save any profile section by real config key (absolute patch paths). */
  function saveProfileSection(
    section: ApiSectionName | ProfileSectionKey,
    patch: JsonObject,
    clear?: string[],
  ): Promise<ProfileConfigResponse | null> {
    const key: ProfileSectionKey =
      section in API_SECTION_CONFIG_KEYS
        ? API_SECTION_CONFIG_KEYS[section as ApiSectionName]
        : (section as ProfileSectionKey);
    return saveSection('profileConfig', key, patch, clear);
  }

  // --- Connection roles (profile config keys) --------------------------------

  async function saveRoles(
    patch: Partial<Record<(typeof CONNECTION_ROLE_KEYS)[number], string | null>>,
  ): Promise<ConnectionRoles | null> {
    const body = buildProfileConfigPatch(
      buildRolesConfigPatch(patch),
      undefined,
      profileConfigRevision.value ?? 0,
    );
    try {
      const res = await sessionStore.runWithStepUp(() => sync.profile.config.patch(body));
      clearError('roles');
      void refreshEffective();
      return connectionRolesFromValues(res.values);
    } catch (err) {
      setError('roles', err);
      return null;
    }
  }

  async function refreshRoles(): Promise<ConnectionRoles | null> {
    const res = await track('roles', () => sync.profile.config.get());
    return res ? connectionRolesFromValues(res.values) : null;
  }

  // --- Providers CRUD --------------------------------------------------------

  async function createConnection(body: ConnectionInputStrict): Promise<ConnectionDTO | null> {
    try {
      const res = await sessionStore.runWithStepUp(() => sync.providers.connections.create(body));
      clearError('connections');
      return res;
    } catch (err) {
      setError('connections', err);
      return null;
    }
  }

  async function updateConnection(
    id: string,
    patch: ConnectionPatchInput,
    expectedRevision?: number,
  ): Promise<ConnectionDTO | null> {
    const existing = connectionById(id);
    const body: ConnectionPatchRequestStrict = {
      ...patch,
      expected_revision: expectedRevisionOf(existing, patch.expected_revision ?? expectedRevision),
    };
    try {
      const res = await sessionStore.runWithStepUp(() =>
        sync.providers.connections.update(id, body),
      );
      clearError(`connection:${id}`);
      invalidateConnectionTest(id);
      return res;
    } catch (err) {
      setError(`connection:${id}`, err);
      return null;
    }
  }

  async function deleteConnection(id: string, expectedRevision?: number): Promise<boolean> {
    const expected = expectedRevisionOf(connectionById(id), expectedRevision);
    try {
      await sessionStore.runWithStepUp(() =>
        sync.providers.connections.delete(id, { expected_revision: expected }),
      );
      clearError(`connection:${id}`);
      invalidateConnectionTest(id);
      return true;
    } catch (err) {
      setError(`connection:${id}`, err);
      return false;
    }
  }

  async function testConnection(id: string): Promise<TestConnectionResponse | null> {
    try {
      const res = await sessionStore.runWithStepUp(() => sync.providers.connections.test(id));
      connectionTests.value = { ...connectionTests.value, [id]: res };
      clearError(`connectionTest:${id}`);
      return res;
    } catch (err) {
      clearError(`connectionTest:${id}`);
      const next = { ...connectionTests.value };
      delete next[id];
      connectionTests.value = next;
      setError(`connectionTest:${id}`, err);
      return null;
    }
  }

  async function createApi(body: APIInputStrict): Promise<APIDTO | null> {
    try {
      const res = await sessionStore.runWithStepUp(() => sync.providers.apis.create(body));
      clearError('apis');
      return res;
    } catch (err) {
      setError('apis', err);
      return null;
    }
  }

  async function updateApi(
    id: string,
    patch: ApiPatchInput,
    expectedRevision?: number,
  ): Promise<APIDTO | null> {
    const existing = apiById(id);
    const body: APIPatchRequestStrict = {
      ...patch,
      expected_revision: expectedRevisionOf(existing, patch.expected_revision ?? expectedRevision),
    };
    try {
      const res = await sessionStore.runWithStepUp(() => sync.providers.apis.update(id, body));
      clearError(`api:${id}`);
      invalidateApiTest(id);
      return res;
    } catch (err) {
      setError(`api:${id}`, err);
      return null;
    }
  }

  async function deleteApi(id: string, expectedRevision?: number): Promise<boolean> {
    const expected = expectedRevisionOf(apiById(id), expectedRevision);
    try {
      await sessionStore.runWithStepUp(() =>
        sync.providers.apis.delete(id, { expected_revision: expected }),
      );
      clearError(`api:${id}`);
      invalidateApiTest(id);
      return true;
    } catch (err) {
      setError(`api:${id}`, err);
      return false;
    }
  }

  async function testApi(id: string): Promise<TestConnectionResponse | null> {
    try {
      const res = await sessionStore.runWithStepUp(() => sync.providers.apis.test(id));
      apiTests.value = { ...apiTests.value, [id]: res };
      clearError(`apiTest:${id}`);
      return res;
    } catch (err) {
      clearError(`apiTest:${id}`);
      const next = { ...apiTests.value };
      delete next[id];
      apiTests.value = next;
      setError(`apiTest:${id}`, err);
      return null;
    }
  }

  async function listApiModels(apiId: string): Promise<ModelsResponse | null> {
    return track(`apiModels:${apiId}`, () => sync.providers.apis.models(apiId));
  }

  async function listApiProviders(apiId: string): Promise<ProvidersResponse | null> {
    return track(`apiProviders:${apiId}`, () => sync.providers.apis.providers(apiId));
  }

  async function listApiConnections(apiId: string): Promise<ConnectionDTO[] | null> {
    return track(`apiConnections:${apiId}`, () => sync.providers.apis.connections(apiId));
  }

  async function putSecret(
    name: string,
    body: PutSecretRequestStrict,
  ): Promise<SecretDTO | null> {
    try {
      const res = await sessionStore.runWithStepUp(() =>
        sync.providers.secrets.put(name, body),
      );
      clearError(`secret:${name}`);
      return res;
    } catch (err) {
      setError(`secret:${name}`, err);
      return null;
    }
  }

  async function deleteSecret(name: string): Promise<boolean> {
    try {
      await sessionStore.runWithStepUp(() => sync.providers.secrets.delete(name));
      clearError(`secret:${name}`);
      return true;
    } catch (err) {
      setError(`secret:${name}`, err);
      return false;
    }
  }

  // --- Models ----------------------------------------------------------------

  async function lookupModel(model: string, provider?: string): Promise<LookupResponse | null> {
    const query: Record<string, string> = { model };
    if (provider && provider.length > 0) query.provider = provider;
    try {
      const res = await sessionStore.runWithStepUp(() => sync.providers.models.lookup(query));
      modelLookup.value = res;
      clearError('modelLookup');
      return res;
    } catch (err) {
      setError('modelLookup', err);
      return null;
    }
  }

  // --- Defaults / seeds / templates ------------------------------------------

  async function reapplyDefaults(
    unitIds?: string[],
    leafPaths?: string[],
  ): Promise<SeedsReimportResponse | null> {
    const body: { units?: string[]; leaves?: string[] } = {};
    if (unitIds && unitIds.length > 0) body.units = unitIds;
    if (leafPaths && leafPaths.length > 0) body.leaves = leafPaths;
    try {
      const res = await sessionStore.runWithStepUp(() => sync.profile.seeds.reimport(body));
      clearError('defaults');
      await Promise.all([refreshProfileConfig(), refreshEffective(), refreshDefaults()]);
      return res as SeedsReimportResponse;
    } catch (err) {
      setError('defaults', err);
      return null;
    }
  }

  async function applyMissingSeeds(): Promise<SeedsApplyResponse | null> {
    try {
      const res = (await sessionStore.runWithStepUp(() =>
        sync.profile.seeds.apply(),
      )) as SeedsApplyResponse;
      clearError('defaults');
      await Promise.all([refreshProfileConfig(), refreshEffective(), refreshDefaults()]);
      return res;
    } catch (err) {
      setError('defaults', err);
      return null;
    }
  }

  async function skipDefaults(): Promise<SeedsSkipResponse | null> {
    try {
      const res = (await sessionStore.runWithStepUp(() =>
        sync.profile.seeds.skip(),
      )) as SeedsSkipResponse;
      clearError('defaults');
      await refreshDefaults();
      return res;
    } catch (err) {
      setError('defaults', err);
      return null;
    }
  }

  // --- Profile regex (whole RuleSet editing) ---------------------------------

  async function saveRegex(
    rules: RegexRuleSet | RuleSet,
    expectedRevision?: number,
  ): Promise<ProfileRegexResponse | null> {
    const normalized = normalizeRuleSet(rules as RuleSet);
    const body = {
      expected_revision: expectedRevision ?? regexRevision.value,
      rules: toRuleSetPayload(normalized),
    };
    try {
      const res = await sessionStore.runWithStepUp(() => sync.profile.regex.put(body));
      clearError('regex');
      return res;
    } catch (err) {
      setError('regex', err);
      if (isConflictError(err)) {
        // Conflict reload: refresh the mirrored set without clearing the error banner.
        void sessionStore
          .runWithStepUp(() => sync.profile.regex.get())
          .catch(() => undefined);
      }
      return null;
    }
  }

  async function addRegexRule(section: RegexSection, rule?: Partial<Rule>): Promise<Rule | null> {
    const next: Rule = {
      id: rule?.id ?? randomId('rule'),
      name: rule?.name ?? 'New rule',
      find: rule?.find ?? '',
      replace: rule?.replace ?? '',
      enabled: rule?.enabled ?? true,
      ...rule,
    };
    const set = addRuleToSet(regexRuleSet.value, section, next);
    const res = await saveRegex(set);
    return res ? next : null;
  }

  async function updateRegexRule(
    section: RegexSection,
    ruleId: string,
    patch: Partial<Rule>,
  ): Promise<Rule | null> {
    const current = regexRuleSet.value;
    const existing = current[section].find((rule) => rule.id === ruleId);
    if (!existing) {
      setError('regex', { message: 'Regex rule not found', code: 'not_found' });
      return null;
    }
    const nextSet = updateRuleInSet(current, section, ruleId, patch);
    const updated = nextSet[section].find((rule) => rule.id === ruleId) ?? null;
    const res = await saveRegex(nextSet);
    return res ? updated : null;
  }

  async function deleteRegexRule(section: RegexSection, ruleId: string): Promise<boolean> {
    const current = regexRuleSet.value;
    if (!current[section].some((rule) => rule.id === ruleId)) return false;
    const res = await saveRegex(removeRuleFromSet(current, section, ruleId));
    return res !== null;
  }

  async function duplicateRegexRule(section: RegexSection, ruleId: string): Promise<Rule | null> {
    const newId = randomId('rule');
    const nextSet = duplicateRuleInSet(regexRuleSet.value, section, ruleId, newId);
    if (!nextSet) {
      setError('regex', { message: 'Regex rule not found', code: 'not_found' });
      return null;
    }
    const copy = nextSet[section].find((rule) => rule.id === newId) ?? null;
    const res = await saveRegex(nextSet);
    return res ? copy : null;
  }

  async function setRegexRuleEnabled(
    section: RegexSection,
    ruleId: string,
    enabled: boolean,
  ): Promise<Rule | null> {
    return updateRegexRule(section, ruleId, { enabled });
  }

  function exportRegexRules(): RegexRuleSet {
    const current = regexRuleSet.value;
    return {
      request: current.request.map((rule) => ({ ...rule })),
      response: current.response.map((rule) => ({ ...rule })),
    };
  }

  async function importRegexRules(
    rules: RuleSet | RegexRuleSet,
    mode: 'merge' | 'replace' = 'merge',
  ): Promise<ProfileRegexResponse | null> {
    const incoming = normalizeRuleSet(rules as RuleSet);
    if (mode === 'replace') return saveRegex(incoming);
    const current = regexRuleSet.value;
    const merged: RegexRuleSet = {
      request: [...current.request],
      response: [...current.response],
    };
    for (const section of ['request', 'response'] as const) {
      const seen = new Set(merged[section].map((rule) => rule.id));
      for (const rule of incoming[section]) {
        const id = rule.id && rule.id.length > 0 && !seen.has(rule.id) ? rule.id : randomId('rule');
        seen.add(id);
        merged[section].push({ ...rule, id });
      }
    }
    return saveRegex(merged);
  }

  // --- Tokens / preview ------------------------------------------------------

  async function previewContext(chatId: string): Promise<PromptContextResponse | null> {
    if (!chatId) return null;
    try {
      const res = await sessionStore.runWithStepUp(() => sync.chats.contextPreview(chatId));
      contextPreviewResult.value = res;
      clearError('contextPreview');
      return res;
    } catch (err) {
      setError('contextPreview', err);
      return null;
    }
  }

  async function previewPayload(
    chatId: string,
    body: PromptPayloadRequestStrict = {},
  ): Promise<PromptPayloadResponse | null> {
    if (!chatId) return null;
    try {
      const res = await sessionStore.runWithStepUp(() =>
        sync.chats.payloadPreview(chatId, body),
      );
      payloadPreviewResult.value = res;
      clearError('payloadPreview');
      return res;
    } catch (err) {
      setError('payloadPreview', err);
      return null;
    }
  }

  async function previewShares(
    body: ShareDraftRequestStrict,
  ): Promise<ShareDraftResponse | null> {
    try {
      const res = await sessionStore.runWithStepUp(() => sync.prompting.shares(body));
      shareDraftResult.value = res;
      clearError('scrollShares');
      return res;
    } catch (err) {
      setError('scrollShares', err);
      return null;
    }
  }

  // --- Account: account, password, sessions ---------------------------------

  async function refreshAccount(): Promise<Account | null> {
    return track('account', () => sync.account.get());
  }

  async function updatePassword(body: ChangePasswordRequestStrict): Promise<boolean> {
    const ok = await track('accountPassword', async () => {
      await sync.account.password.change(body);
      return true;
    });
    return ok === true;
  }

  /** Clear the current account's password (sole-account auto-login); keeps the session. */
  async function clearPassword(body: ClearPasswordRequestStrict): Promise<boolean> {
    const ok = await track('accountPassword', async () => {
      await sync.account.password.clear(body);
      return true;
    });
    return ok === true;
  }

  async function refreshSessions(): Promise<SessionInfo[] | null> {
    return track('sessions', async () => {
      const res = await sync.account.sessions.list();
      currentFamilyId.value = res.current_family_id;
      return res.sessions;
    });
  }

  async function revokeSession(id: string): Promise<boolean> {
    const res = await track('sessions', () => sync.account.sessions.revoke(id));
    if (!res) return false;
    await refreshSessions();
    return true;
  }

  async function revokeOtherSessions(): Promise<RevokeOtherSessionsResponse | null> {
    const res = await track('sessions', () =>
      sync.account.sessions.revokeOthers() as Promise<RevokeOtherSessionsResponse>,
    );
    if (res) await refreshSessions();
    return res;
  }

  // --- Admin accounts + audit -----------------------------------------------

  async function refreshAdminAccounts(): Promise<Account[] | null> {
    return track('adminAccounts', () => sync.admin.accounts.list());
  }

  async function createAdminAccount(body: CreateAccountRequestStrict): Promise<Account | null> {
    const res = await track('adminAccounts', () => sync.admin.accounts.create(body));
    if (res) await refreshAdminAccounts();
    return res;
  }

  async function updateAdminAccount(
    id: string,
    patch: AccountPatchInput,
  ): Promise<Account | null> {
    const existing = adminAccounts.value.find((entry) => entry.id === id);
    const body = buildAccountUpdateRequest(patch, existing?.revision ?? 0);
    const res = await track('adminAccounts', () => sync.admin.accounts.update(id, body));
    if (res) await refreshAdminAccounts();
    return res;
  }

  async function deleteAdminAccount(id: string, expectedRevision?: number): Promise<boolean> {
    const existing = adminAccounts.value.find((entry) => entry.id === id);
    const body = {
      expected_revision: expectedRevisionOf(existing, expectedRevision),
    } as DeleteAccountRequestStrict;
    const res = await track('adminAccounts', () => sync.admin.accounts.delete(id, body));
    if (!res) return false;
    await refreshAdminAccounts();
    return true;
  }

  async function resetAdminPassword(id: string, password: string): Promise<Account | null> {
    return updateAdminAccount(id, { password });
  }

  async function inviteAccount(id: string): Promise<InvitationResponse | null> {
    return track('adminAccounts', () => sync.admin.accounts.invite(id));
  }

  async function refreshAudit(query?: AccountQuery): Promise<AdminAuditEvent[] | null> {
    const q = query
      ? Object.fromEntries(
          Object.entries(query).filter(([, value]) => value !== undefined) as Array<
            [string, string | number]
          >,
        )
      : undefined;
    return track('audit', () => sync.admin.audit.list(q));
  }

  // --- Admin system config, status, controls --------------------------------

  async function refreshSystemConfig(): Promise<SystemConfigResponse | null> {
    return track('systemConfig', () => sync.admin.systemConfig.get());
  }

  /** PATCH /admin/system-config with expected_revision CAS. */
  async function updateSystemConfig(
    input: SystemConfigPatchInput,
  ): Promise<SystemConfigPatchResponse | null> {
    const body: SystemConfigPatchRequestStrict = buildSystemConfigPatchRequest(
      input,
      systemConfig.value?.revision ?? 0,
    );
    try {
      const res = await sessionStore.runWithStepUp(() =>
        sync.admin.systemConfig.update(body),
      );
      adminRestartRequired.value = res.restart_required;
      clearError('systemConfig');
      return res;
    } catch (err) {
      setError('systemConfig', err);
      return null;
    }
  }

  async function refreshAdminStatus(): Promise<SyscontrolStatus | null> {
    const res = await track('adminStatus', async () => {
      const status = await sync.admin.status.get();
      adminStatus.value = status;
      companionStatus.value = status.companion;
      adminRestartRequired.value = status.restart_required;
      return status;
    });
    return res;
  }

  async function restartServer(): Promise<AdminOpsAcceptedResponse | null> {
    const res = await track('adminControl', () => sync.admin.controls.restart());
    if (res) {
      adminRestartRequired.value = true;
      void refreshAdminStatus();
    }
    return res;
  }

  async function relistenServer(): Promise<AdminOpsAcceptedResponse | null> {
    const res = await track('adminControl', () => sync.admin.controls.relisten());
    if (res) {
      adminRestartRequired.value = true;
      void refreshAdminStatus();
    }
    return res;
  }

  async function kickAllSessions(): Promise<KickAllSessionsResponse | null> {
    return track('adminControl', () => sync.admin.controls.kickAllSessions());
  }

  async function rotateSigningKey(): Promise<RotateSigningKeyResponse | null> {
    return track('adminControl', () => sync.admin.controls.rotateKey());
  }

  // --- Admin companion -------------------------------------------------------

  async function refreshCompanion(): Promise<CompanionStatus | null> {
    const status = await refreshAdminStatus();
    return status ? status.companion : null;
  }

  async function controlCompanion(action: string): Promise<CompanionStatus | null> {
    const res = await track('companion', async () => {
      const response = await sync.admin.controls.companion(action);
      companionStatus.value = response.status;
      if (adminStatus.value) {
        adminStatus.value = { ...adminStatus.value, companion: response.status };
      }
      return response.status;
    });
    return res;
  }

  // --- Admin backups + restore staging ---------------------------------------

  async function refreshBackups(): Promise<Backup[] | null> {
    return track('backups', () => sync.admin.backups.list());
  }

  async function createBackup(): Promise<Backup | null> {
    const res = await track('backups', () => sync.admin.backups.create());
    if (!res) return null;
    await refreshBackups();
    return res;
  }

  async function getBackupDetails(name: string): Promise<BackupDetailResponse | null> {
    const res = await track('backups', () => sync.admin.backups.get(name));
    if (res) backupDetailName.value = name;
    return res;
  }

  async function deleteBackup(name: string): Promise<boolean> {
    const res = await track('backups', () => sync.admin.backups.delete(name));
    if (!res) return false;
    if (backupDetailName.value === name) backupDetailName.value = null;
    await refreshBackups();
    await refreshRestoreStatus();
    return true;
  }

  async function refreshRestoreStatus(): Promise<PendingBackupResponse | null> {
    return track('restore', () => sync.admin.backups.pending());
  }

  /** Stage a backup restore (applies on restart; no cancel route). */
  async function stageRestore(name: string): Promise<RestoreStagedResponse | null> {
    const res = await track('restore', () => sync.admin.backups.restore(name));
    if (res) await refreshRestoreStatus();
    return res;
  }

  // --- Shared files (read-only list/download) --------------------------------

  function sharedFilesFor(scope: SharedScope): FileInfo[] {
    return sharedFiles.value[scope] ?? [];
  }

  async function refreshSharedFiles(scope: SharedScope): Promise<FileInfo[] | null> {
    return track(`sharedFiles:${scope}`, () => sync.library.shared.list(scope));
  }

  async function downloadSharedFile(scope: SharedScope, name: string): Promise<Blob | null> {
    try {
      const blob = await sessionStore.runWithStepUp(() =>
        sync.library.shared.download(name, scope),
      );
      clearError(`sharedFiles:${scope}`);
      return blob;
    } catch (err) {
      setError(`sharedFiles:${scope}`, err);
      return null;
    }
  }

  /** Origin-root download path for a shared file (for anchor hrefs). */
  function sharedFileDownloadUrl(scope: SharedScope, name: string): string {
    return `${routePath('shared.files.download', { name })}?root=${encodeURIComponent(scope)}`;
  }

  return {
    // state
    loading,
    loaded,
    errors,
    connectionTests,
    apiTests,
    modelLookup,
    contextPreviewResult,
    payloadPreviewResult,
    shareDraftResult,
    // account / admin / shared state
    account,
    sessions,
    currentFamilyId,
    adminAccounts,
    auditEvents,
    systemConfig,
    adminStatus,
    companionStatus,
    compressionStatus,
    backups,
    backupDetails,
    restoreStatus,
    sharedFiles,
    restartRequired,
    // data
    connections,
    apis,
    secrets,
    connectionRoles,
    profileConfig,
    profileConfigRevision,
    effective,
    defaults,
    imagesSettings,
    scrollSettings,
    queueSettings,
    compressionSettings,
    guidedCatalog,
    regexResponse,
    regexRuleSet,
    regexRevision,
    provenance,
    // lookups
    connectionById,
    apiById,
    secretByName,
    defaultConnectionForRole,
    effectiveValue,
    provenanceFor,
    errorFor,
    // load/refresh
    loadCore,
    ensureLoaded,
    refreshProfileConfig,
    refreshEffective,
    refreshDefaults,
    refreshConnections,
    refreshApis,
    refreshSecrets,
    refreshRegex,
    refreshGuidedCatalog,
    // mutations
    patchConfig,
    resetProfile,
    saveImagesSettings,
    saveScrollSettings,
    saveQueueSettings,
    saveCompressionSettings,
    saveProfileSection,
    saveRoles,
    refreshRoles,
    createConnection,
    updateConnection,
    deleteConnection,
    testConnection,
    createApi,
    updateApi,
    deleteApi,
    testApi,
    listApiModels,
    listApiProviders,
    listApiConnections,
    putSecret,
    deleteSecret,
    lookupModel,
    reapplyDefaults,
    applyMissingSeeds,
    skipDefaults,
    saveRegex,
    addRegexRule,
    updateRegexRule,
    deleteRegexRule,
    duplicateRegexRule,
    setRegexRuleEnabled,
    exportRegexRules,
    importRegexRules,
    previewContext,
    previewPayload,
    previewShares,
    // account
    refreshAccount,
    updatePassword,
    clearPassword,
    refreshSessions,
    revokeSession,
    revokeOtherSessions,
    // admin accounts / audit
    refreshAdminAccounts,
    createAdminAccount,
    updateAdminAccount,
    deleteAdminAccount,
    resetAdminPassword,
    inviteAccount,
    refreshAudit,
    // admin system / status / controls
    refreshSystemConfig,
    updateSystemConfig,
    refreshAdminStatus,
    restartServer,
    relistenServer,
    kickAllSessions,
    rotateSigningKey,
    // admin backups / restore
    refreshBackups,
    createBackup,
    getBackupDetails,
    deleteBackup,
    stageRestore,
    refreshRestoreStatus,
    // companion
    refreshCompanion,
    controlCompanion,
    // shared files
    sharedFilesFor,
    refreshSharedFiles,
    downloadSharedFile,
    sharedFileDownloadUrl,
    clearError,
  };
});

export type {
  AccountPatchInput,
  CompressionSettingsValues,
  ConnectionRoleKey,
  ConnectionRoles,
  GenerationSettingsValues,
  ImageSettingsValues,
  ProfileSectionKey,
  ProfileSectionSettings,
  ProvenanceEntry,
  RegexRuleSet,
  RegexSection,
  ScrollSettingsValues,
} from './settings-core';
