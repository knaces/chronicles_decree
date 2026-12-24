import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { sync } from '@/sync';
import type { EmptyResponse } from '../contracts/common';
import type {
  APIDTO,
  APIInputStrict,
  APIPatchRequestStrict,
  ConnectionDTO,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  DefaultsResponse,
  ProfileConfigPatchRequestStrict,
  ModelsResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexPutRequestStrict,
  ProfileRegexResponse,
  PutSecretRequestStrict,
  SecretDTO,
  TestConnectionResponse,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import { createResourceLoader } from './resource';
import {
  readRoleConnectionId,
  resolveRoleDefault as resolveRoleDefaultCore,
} from './settings-core';
import type { RoleDefaultResolution, RoleKind } from './settings-core';
import type { StoreResult, UiError } from './types';

// Settings store: connections + effective profile role defaults (Phase 2),
// profile regex (Phase 4), and Phase 5 provider lists (secrets/APIs/profile
// config/defaults) with typed StoreResult mutations. One owner for all these
// collections; views consume store actions/state only.

/** Profile role path for the normal chat default connection. */
export const CHAT_CONNECTION_ROLE = 'chat.connection_id';

function sanitizeSecretMeta(secret: SecretDTO): SecretDTO {
  return {
    name: typeof secret.name === 'string' ? secret.name : '',
    account: typeof secret.account === 'string' ? secret.account : '',
    created_at: typeof secret.created_at === 'number' ? secret.created_at : 0,
    updated_at: typeof secret.updated_at === 'number' ? secret.updated_at : 0,
    revision: typeof secret.revision === 'number' ? secret.revision : 0,
  };
}

function upsertById<T extends { id: string }>(items: readonly T[], entity: T): T[] {
  const index = items.findIndex((item) => item.id === entity.id);
  if (index < 0) return [...items, entity];
  const next = items.slice();
  next[index] = entity;
  return next;
}

function removeById<T extends { id: string }>(items: readonly T[], id: string): T[] {
  return items.filter((item) => item.id !== id);
}

function upsertSecret(items: readonly SecretDTO[], secret: SecretDTO): SecretDTO[] {
  const index = items.findIndex((item) => item.name === secret.name);
  if (index < 0) return [...items, secret];
  const next = items.slice();
  next[index] = secret;
  return next;
}

export const useSettingsStore = defineStore('settings', () => {
  const connections = ref<ConnectionDTO[]>([]);
  const profileEffective = ref<ProfileEffectiveResponse | null>(null);
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<UiError | null>(null);
  const profileLoader = createResourceLoader<{
    connections: ConnectionDTO[];
    effective: ProfileEffectiveResponse;
  }>({
    read: async () => {
      const [connectionList, effective] = await Promise.all([
        sync.providers.connections.list(),
        sync.profile.effective.get(),
      ]);
      return { connections: connectionList, effective };
    },
    state: { loading, loaded, error },
    onSuccess: (value) => {
      connections.value = value.connections;
      profileEffective.value = value.effective;
    },
  });

  // Profile regex rules (GET /profile/regex; single-flight, forced reload).
  const profileRegex = ref<ProfileRegexResponse | null>(null);
  const regexLoaded = ref(false);
  const regexLoading = ref(false);
  const regexError = ref<UiError | null>(null);
  const regexLoader = createResourceLoader<ProfileRegexResponse>({
    read: () => sync.profile.regex.get(),
    state: {
      value: profileRegex,
      loaded: regexLoaded,
      loading: regexLoading,
      error: regexError,
    },
  });

  // Provider lists + profile config/defaults (Phase 5 slice loaders).
  const secrets = ref<SecretDTO[]>([]);
  const secretsLoaded = ref(false);
  const secretsLoading = ref(false);
  const secretsError = ref<UiError | null>(null);
  const secretsLoader = createResourceLoader<SecretDTO[], SecretDTO[]>({
    read: async () => ((await sync.providers.secrets.list()) ?? []).map(sanitizeSecretMeta),
    state: {
      value: secrets,
      loaded: secretsLoaded,
      loading: secretsLoading,
      error: secretsError,
    },
  });

  const apis = ref<APIDTO[]>([]);
  const apisLoaded = ref(false);
  const apisLoading = ref(false);
  const apisError = ref<UiError | null>(null);
  const apisLoader = createResourceLoader<APIDTO[], APIDTO[]>({
    read: () => sync.providers.apis.list(),
    state: {
      value: apis,
      loaded: apisLoaded,
      loading: apisLoading,
      error: apisError,
    },
  });

  const profileConfig = ref<ProfileConfigResponse | null>(null);
  const profileConfigLoaded = ref(false);
  const profileConfigLoading = ref(false);
  const profileConfigError = ref<UiError | null>(null);
  const profileConfigLoader = createResourceLoader<ProfileConfigResponse>({
    read: () => sync.profile.config.get(),
    state: {
      value: profileConfig,
      loaded: profileConfigLoaded,
      loading: profileConfigLoading,
      error: profileConfigError,
    },
  });

  const defaults = ref<DefaultsResponse | null>(null);
  const defaultsLoaded = ref(false);
  const defaultsLoading = ref(false);
  const defaultsError = ref<UiError | null>(null);
  const defaultsLoader = createResourceLoader<DefaultsResponse>({
    read: () => sync.defaults.get(),
    state: {
      value: defaults,
      loaded: defaultsLoaded,
      loading: defaultsLoading,
      error: defaultsError,
    },
  });

  let profileFormPromise: Promise<void> | null = null;

  /** Chat connections only (image/other roles stay in `connections`). */
  const chatConnections = computed<ConnectionDTO[]>(() =>
    connections.value.filter((connection) => connection.type === 'chat'),
  );

  const effectiveValues = computed<Record<string, unknown>>(
    () => profileEffective.value?.values ?? {},
  );
  /** Administrator's server compression switch; null until loaded. */
  const serverCompressionAvailable = computed<boolean | null>(
    () => profileEffective.value?.server_compression_available ?? null,
  );
  /** Whether the server engine can compress right now; null until loaded. */
  const serverCompressionReady = computed<boolean | null>(
    () => profileEffective.value?.server_compression_ready ?? null,
  );
  const storedProfileValues = computed<Record<string, unknown>>(
    () => profileConfig.value?.values ?? {},
  );

  function connectionById(id: string | null | undefined): ConnectionDTO | undefined {
    if (!id) return undefined;
    return connections.value.find((connection) => connection.id === id);
  }

  /**
   * Raw profile default connection id for a dotted role key (trimmed, '' when
   * unset). Callers resolve existence/type against `chatConnections`.
   */
  function defaultConnectionForRole(role: string): string {
    return readRoleConnectionId(profileEffective.value?.values, role);
  }

  /** Resolve one role default against effective/stored values and connections. */
  function resolveRoleDefault(kind: RoleKind): RoleDefaultResolution {
    return resolveRoleDefaultCore(kind, {
      effectiveValues: profileEffective.value?.values,
      storedValues: profileConfig.value?.values,
      connections: connections.value,
    });
  }

  /** Load connections + effective profile once unless `force`; single-flight. */
  function ensureLoaded(): Promise<void> {
    return profileLoader.load(false);
  }

  /** Force a reload of connections + effective profile (single-flight). */
  function refresh(): Promise<void> {
    return profileLoader.load(true);
  }

  /** Idempotent entry point for views/components. */
  function init(): Promise<void> {
    return ensureLoaded();
  }

  function clearError(): void {
    profileLoader.clearError();
  }

  // --- Secrets / APIs loaders -------------------------------------------------

  /** Load secret metadata once unless `force`; concurrent callers share one load. */
  function loadSecrets(force = false): Promise<void> {
    return secretsLoader.load(force);
  }

  /** Load API list once unless `force`; concurrent callers share one load. */
  function loadApis(force = false): Promise<void> {
    return apisLoader.load(force);
  }

  /** Load secrets and APIs (each idempotent/single-flight unless forced). */
  async function loadProviderLists(force = false): Promise<void> {
    await Promise.all([loadSecrets(force), loadApis(force)]);
  }

  function ensureProviderListsLoaded(): Promise<void> {
    return loadProviderLists(false);
  }

  // --- Profile config / defaults loaders -------------------------------------

  /** Load stored profile config once unless `force`; single-flight. */
  function loadProfileConfig(force = false): Promise<void> {
    return profileConfigLoader.load(force);
  }

  /** Load shipped defaults/provenance once unless `force`; single-flight. */
  function loadDefaults(force = false): Promise<void> {
    return defaultsLoader.load(force);
  }

  // Profile form loaders stay outside the slice resource loaders: the form
  // combines connections/effective/config/defaults with allSettled and
  // form-specific error precedence over one shared in-flight promise.

  async function loadProfileForm(): Promise<void> {
    loading.value = true;
    profileConfigLoading.value = true;
    defaultsLoading.value = true;
    error.value = null;
    profileConfigError.value = null;
    defaultsError.value = null;
    try {
      const [connectionRes, effectiveRes, configRes, defaultsRes] = await Promise.allSettled([
        sync.providers.connections.list(),
        sync.profile.effective.get(),
        sync.profile.config.get(),
        sync.defaults.get(),
      ]);
      let connectionsOk = false;
      let effectiveOk = false;
      if (connectionRes.status === 'fulfilled') {
        connections.value = connectionRes.value;
        connectionsOk = true;
      } else {
        error.value = toUiError(connectionRes.reason);
      }
      if (effectiveRes.status === 'fulfilled') {
        profileEffective.value = effectiveRes.value;
        effectiveOk = true;
      } else if (!error.value) {
        error.value = toUiError(effectiveRes.reason);
      }
      if (connectionsOk && effectiveOk) loaded.value = true;
      if (configRes.status === 'fulfilled') {
        profileConfig.value = configRes.value;
        profileConfigLoaded.value = true;
      } else {
        profileConfigError.value = toUiError(configRes.reason);
      }
      if (defaultsRes.status === 'fulfilled') {
        defaults.value = defaultsRes.value;
        defaultsLoaded.value = true;
      } else {
        defaultsError.value = toUiError(defaultsRes.reason);
      }
    } finally {
      loading.value = false;
      profileConfigLoading.value = false;
      defaultsLoading.value = false;
    }
  }

  /**
   * Parallel profile form load (profile config, effective, defaults, and
   * connections). Idempotent once all are loaded; concurrent callers share one
   * in-flight load.
   */
  function ensureProfileFormLoaded(): Promise<void> {
    if (profileConfigLoaded.value && defaultsLoaded.value && loaded.value) {
      return Promise.resolve();
    }
    if (profileFormPromise) return profileFormPromise;
    profileFormPromise = loadProfileForm().finally(() => {
      profileFormPromise = null;
    });
    return profileFormPromise;
  }

  /**
   * Reload config + effective + defaults in parallel (conflict Reload). Updates
   * each state/error ref; returns the config snapshot or the first failure.
   */
  async function reloadProfileConfig(): Promise<StoreResult<ProfileConfigResponse>> {
    profileConfigLoading.value = true;
    defaultsLoading.value = true;
    profileConfigError.value = null;
    defaultsError.value = null;
    error.value = null;
    try {
      const [configRes, effectiveRes, defaultsRes] = await Promise.allSettled([
        sync.profile.config.get(),
        sync.profile.effective.get(),
        sync.defaults.get(),
      ]);
      let configValue: ProfileConfigResponse | null = null;
      let firstError: UiError | null = null;
      if (configRes.status === 'fulfilled') {
        configValue = configRes.value;
        profileConfig.value = configRes.value;
        profileConfigLoaded.value = true;
      } else {
        const ui = toUiError(configRes.reason);
        profileConfigError.value = ui;
        firstError = ui;
      }
      if (effectiveRes.status === 'fulfilled') {
        profileEffective.value = effectiveRes.value;
      } else {
        const ui = toUiError(effectiveRes.reason);
        error.value = ui;
        firstError = firstError ?? ui;
      }
      if (defaultsRes.status === 'fulfilled') {
        defaults.value = defaultsRes.value;
        defaultsLoaded.value = true;
      } else {
        const ui = toUiError(defaultsRes.reason);
        defaultsError.value = ui;
        firstError = firstError ?? ui;
      }
      if (firstError) return { ok: false, error: firstError };
      if (!configValue) {
        return {
          ok: false,
          error: { message: 'Profile config was not returned.', code: 'internal' },
        };
      }
      return { ok: true, value: configValue };
    } finally {
      profileConfigLoading.value = false;
      defaultsLoading.value = false;
    }
  }

  // --- Refresh helpers after mutations ----------------------------------------

  async function refreshConnectionsOnly(): Promise<void> {
    try {
      connections.value = await sync.providers.connections.list();
      error.value = null;
    } catch (err) {
      error.value = toUiError(err);
    }
  }

  async function refreshEffectiveOnly(): Promise<void> {
    try {
      profileEffective.value = await sync.profile.effective.get();
      error.value = null;
    } catch (err) {
      error.value = toUiError(err);
    }
  }

  // --- Connection / API / secret mutations ------------------------------------

  async function putSecret(
    name: string,
    body: PutSecretRequestStrict,
  ): Promise<StoreResult<SecretDTO>> {
    const result = await runStoreMutation(() => sync.providers.secrets.put(name, body));
    if (!result.ok) return result;
    const metadata = sanitizeSecretMeta(result.value);
    secrets.value = upsertSecret(secrets.value, metadata);
    secretsError.value = null;
    await Promise.all([loadSecrets(true), refreshConnectionsOnly()]);
    return { ok: true, value: metadata };
  }

  async function deleteSecret(name: string): Promise<StoreResult<EmptyResponse>> {
    const result = await runStoreMutation(() => sync.providers.secrets.delete(name));
    if (!result.ok) return result;
    secrets.value = secrets.value.filter((secret) => secret.name !== name);
    await Promise.all([loadSecrets(true), refreshConnectionsOnly()]);
    return result;
  }

  async function createApi(body: APIInputStrict): Promise<StoreResult<APIDTO>> {
    const result = await runStoreMutation(() => sync.providers.apis.create(body));
    if (!result.ok) return result;
    apis.value = upsertById(apis.value, result.value);
    apisError.value = null;
    await Promise.all([loadApis(true), refreshConnectionsOnly()]);
    return result;
  }

  async function updateApi(
    id: string,
    body: APIPatchRequestStrict,
  ): Promise<StoreResult<APIDTO>> {
    const result = await runStoreMutation(() => sync.providers.apis.update(id, body));
    if (!result.ok) return result;
    apis.value = upsertById(apis.value, result.value);
    apisError.value = null;
    await Promise.all([loadApis(true), refreshConnectionsOnly()]);
    return result;
  }

  async function deleteApi(id: string, expectedRevision: number): Promise<StoreResult<EmptyResponse>> {
    const result = await runStoreMutation(() =>
      sync.providers.apis.delete(id, { expected_revision: expectedRevision }),
    );
    if (!result.ok) return result;
    apis.value = removeById(apis.value, id);
    await Promise.all([loadApis(true), refreshConnectionsOnly()]);
    return result;
  }

  function testApi(id: string): Promise<StoreResult<TestConnectionResponse>> {
    return runStoreMutation(() => sync.providers.apis.test(id));
  }

  /** Discover the models an API offers (`GET /apis/{id}/models`); not cached. */
  function listApiModels(id: string): Promise<StoreResult<ModelsResponse>> {
    return runStoreMutation(() => sync.providers.apis.models(id));
  }

  async function createConnection(
    body: ConnectionInputStrict,
  ): Promise<StoreResult<ConnectionDTO>> {
    const result = await runStoreMutation(() => sync.providers.connections.create(body));
    if (!result.ok) return result;
    connections.value = upsertById(connections.value, result.value);
    error.value = null;
    await refreshConnectionsOnly();
    return result;
  }

  async function updateConnection(
    id: string,
    body: ConnectionPatchRequestStrict,
  ): Promise<StoreResult<ConnectionDTO>> {
    const result = await runStoreMutation(() => sync.providers.connections.update(id, body));
    if (!result.ok) return result;
    connections.value = upsertById(connections.value, result.value);
    error.value = null;
    await refreshConnectionsOnly();
    return result;
  }

  async function deleteConnection(
    id: string,
    expectedRevision: number,
  ): Promise<StoreResult<EmptyResponse>> {
    const result = await runStoreMutation(() =>
      sync.providers.connections.delete(id, { expected_revision: expectedRevision }),
    );
    if (!result.ok) return result;
    connections.value = removeById(connections.value, id);
    await refreshConnectionsOnly();
    return result;
  }

  function testConnection(id: string): Promise<StoreResult<TestConnectionResponse>> {
    return runStoreMutation(() => sync.providers.connections.test(id));
  }

  // --- Profile config mutation -------------------------------------------------

  async function patchProfileConfig(
    body: ProfileConfigPatchRequestStrict,
  ): Promise<StoreResult<ProfileConfigResponse>> {
    const result = await runStoreMutation(() => sync.profile.config.patch(body));
    if (!result.ok) return result;
    profileConfig.value = result.value;
    profileConfigLoaded.value = true;
    profileConfigError.value = null;
    await Promise.all([refreshEffectiveOnly(), loadDefaults(true)]);
    return result;
  }

  /** Make a connection the profile's Normal chat default. */
  async function setDefaultChatConnection(
    id: string,
  ): Promise<StoreResult<ProfileConfigResponse>> {
    // Read the stored revision first; a cached one may predate another window's save.
    const current = await reloadProfileConfig();
    if (!current.ok) return current;
    return patchProfileConfig({
      expected_revision: current.value.revision,
      patch: { chat: { connection_id: id } },
    });
  }

  // --- Profile regex -----------------------------------------------------------

  /**
   * Load profile regex rules (`GET /profile/regex`). Loads once unless
   * `force` is true; concurrent callers share one in-flight request.
   */
  function loadProfileRegex(force = false): Promise<void> {
    return regexLoader.load(force);
  }

  function ensureRegexLoaded(): Promise<void> {
    return loadProfileRegex(false);
  }

  function clearRegexError(): void {
    regexLoader.clearError();
  }

  /**
   * Whole-set regex PUT with one CAS revision (`PUT /profile/regex`). On
   * success adopts the server echo into `profileRegex` state and clears the
   * regex error; 409 conflicts surface as UiError with `current`.
   */
  async function putProfileRegex(
    body: ProfileRegexPutRequestStrict,
  ): Promise<StoreResult<ProfileRegexResponse>> {
    const result = await runStoreMutation(() => sync.profile.regex.put(body));
    if (!result.ok) return result;
    profileRegex.value = result.value;
    regexLoaded.value = true;
    regexError.value = null;
    return result;
  }

  return {
    // state
    connections,
    chatConnections,
    profileEffective,
    effectiveValues,
    serverCompressionAvailable,
    serverCompressionReady,
    storedProfileValues,
    loaded,
    loading,
    error,
    profileRegex,
    regexLoaded,
    regexLoading,
    regexError,
    secrets,
    secretsLoaded,
    secretsLoading,
    secretsError,
    apis,
    apisLoaded,
    apisLoading,
    apisError,
    profileConfig,
    profileConfigLoaded,
    profileConfigLoading,
    profileConfigError,
    defaults,
    defaultsLoaded,
    defaultsLoading,
    defaultsError,
    // lookups / resolver
    connectionById,
    defaultConnectionForRole,
    resolveRoleDefault,
    // loaders
    init,
    ensureLoaded,
    refresh,
    refreshEffective: refreshEffectiveOnly,
    loadSecrets,
    loadApis,
    loadProviderLists,
    ensureProviderListsLoaded,
    loadProfileConfig,
    loadDefaults,
    ensureProfileFormLoaded,
    reloadProfileConfig,
    loadProfileRegex,
    ensureRegexLoaded,
    clearRegexError,
    clearError,
    // mutations
    putSecret,
    deleteSecret,
    createApi,
    updateApi,
    deleteApi,
    testApi,
    createConnection,
    updateConnection,
    deleteConnection,
    testConnection,
    patchProfileConfig,
    setDefaultChatConnection,
    listApiModels,
    putProfileRegex,
  };
});
