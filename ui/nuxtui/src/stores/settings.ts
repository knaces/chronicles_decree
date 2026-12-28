import { defineStore } from 'pinia';
import { computed, watch, shallowRef } from 'vue';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import type { EmptyResponse } from '../contracts/common';
import type {
  SeedsReimportResponse,
  APIDTO,
  APIInputStrict,
  APIPatchRequestStrict,
  ConnectionDTO,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  ConnectionImagesTodayResponse,
  ConnectionUsesResponse,
  DefaultsResponse,
  ProfileConfigPatchRequestStrict,
  ModelsResponse,
  TriedModel,
  ProvidersResponse,
  VoicesResponse,
  ImageChoicesResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexPutRequestStrict,
  ProfileRegexResponse,
  ChatGPTAttemptResponse,
  ChatGPTSignInDTO,
  ChatGPTSignOutResponse,
  PutSecretRequestStrict,
  SecretDTO,
  TestConnectionResponse,
} from '../contracts/wire.generated';
import { runStoreMutation } from './mutation';
import { createResourceLoader, useMirror } from './resource';
import type { Mirror } from './resource';
import { useSessionStore } from './session';
import {
  readRoleConnectionId,
  resolveRoleDefault as resolveRoleDefaultCore,
} from './settings-core';
import type { RoleDefaultResolution, RoleKind } from './settings-core';
import type { StoreResult } from './types';

// Settings store: connections, APIs, secret metadata, and the profile documents
// (config, effective, regex, defaults). The sync worker owns the data: every
// read and mutation, including the re-reads a mutation makes necessary, lands
// in the Dexie record mirror, and this store is a view of that mirror. All
// windows therefore show the same values. Mutations return typed StoreResults.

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

interface Created {
  id: string;
  created_at: number;
}

/** Server list order (creation time, then id). */
function byCreation(a: Created, b: Created): number {
  return a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export const useSettingsStore = defineStore('settings', () => {
  /** Loader that settles once its mirrors show what the worker stored. */
  function mirrorLoader(read: () => Promise<unknown>, mirrors: () => Mirror<unknown>[]) {
    return createResourceLoader<void>({
      read: async () => {
        await read();
        await pull(...mirrors());
      },
    });
  }

  async function pull(...mirrors: Mirror<unknown>[]): Promise<void> {
    await Promise.all(mirrors.map((mirror) => mirror.pull()));
  }

  const profileLoader = mirrorLoader(
    () => Promise.all([sync.providers.connections.list(), sync.profile.effective.get()]),
    () => [connectionDocs, effectiveDoc],
  );
  const secretsLoader = mirrorLoader(() => sync.providers.secrets.list(), () => [secretDocs]);
  const apisLoader = mirrorLoader(() => sync.providers.apis.list(), () => [apiDocs]);
  const configLoader = mirrorLoader(() => sync.profile.config.get(), () => [configDoc]);
  const defaultsLoader = mirrorLoader(() => sync.defaults.get(), () => [defaultsDoc]);
  const regexLoader = mirrorLoader(() => sync.profile.regex.get(), () => [regexDoc]);
  const loaders = [
    profileLoader,
    secretsLoader,
    apisLoader,
    configLoader,
    defaultsLoader,
    regexLoader,
  ];

  type Loader = (typeof loaders)[number];

  function list<T>(kind: string, loader: Loader): Mirror<RecordDoc<T>[]> {
    return useMirror<RecordDoc<T>[]>(() => sync.observeRecords<T>(kind), [], (error) => {
      loader.error.value = error;
    });
  }

  function document<T>(kind: string, loader: Loader): Mirror<RecordDoc<T> | undefined> {
    return useMirror<RecordDoc<T> | undefined>(
      () => sync.observeRecord<T>(kind, 'default'),
      undefined,
      (error) => {
        loader.error.value = error;
      },
    );
  }

  const connectionDocs = list<ConnectionDTO>('connection', profileLoader);
  const apiDocs = list<APIDTO>('api', apisLoader);
  const secretDocs = list<SecretDTO>('secret', secretsLoader);
  const effectiveDoc = document<ProfileEffectiveResponse>('profile_effective', profileLoader);
  const configDoc = document<ProfileConfigResponse>('profile_config', configLoader);
  const defaultsDoc = document<DefaultsResponse>('defaults', defaultsLoader);
  const regexDoc = document<ProfileRegexResponse>('profile_regex', regexLoader);

  const connections = computed(() =>
    connectionDocs.value.value.map((doc) => doc.data).sort(byCreation),
  );
  const apis = computed(() => apiDocs.value.value.map((doc) => doc.data).sort(byCreation));
  const secrets = computed(() => secretDocs.value.value.map((doc) => sanitizeSecretMeta(doc.data)));
  const profileEffective = computed(() => effectiveDoc.value.value?.data ?? null);
  const profileConfig = computed(() => configDoc.value.value?.data ?? null);
  const defaults = computed(() => defaultsDoc.value.value?.data ?? null);
  const profileRegex = computed(() => regexDoc.value.value?.data ?? null);

  // The worker wipes the mirror with the session; load again on the next visit.
  const session = useSessionStore();
  watch(
    () => session.mirrorEpoch,
    () => {
      for (const loader of loaders) loader.reset();
    },
    { flush: 'sync' },
  );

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
  /** What somebody has to change before the server can compress; '' for nothing. */
  const serverCompressionBlock = computed(
    () => profileEffective.value?.server_compression_block ?? '',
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

  /**
   * The chat connection a role works with when nothing else is chosen: the
   * role's default, else the default for chats, else the only one there is.
   * '' when several exist and none is the default: that choice is the user's.
   */
  function chatConnectionFor(role: string): string {
    const chats = chatConnections.value;
    const known = [role, CHAT_CONNECTION_ROLE]
      .map((key) => defaultConnectionForRole(key))
      .find((id) => chats.some((connection) => connection.id === id));
    return known ?? (chats.length === 1 ? chats[0]!.id : '');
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
    return configLoader.load(force);
  }

  /** Load shipped defaults/provenance once unless `force`; single-flight. */
  function loadDefaults(force = false): Promise<void> {
    return defaultsLoader.load(force);
  }

  /** Put shipped defaults back for the given leaves. */
  function reimportDefaults(leaves: string[]): Promise<StoreResult<SeedsReimportResponse>> {
    return runStoreMutation(() => sync.profile.seeds.reimport({ leaves }));
  }

  /** Everything the profile form needs; loads only what is still missing. */
  async function ensureProfileFormLoaded(): Promise<void> {
    await Promise.all([profileLoader.load(), configLoader.load(), defaultsLoader.load()]);
  }

  /** Re-read the profile documents (conflict Reload); the config or the first failure. */
  async function reloadProfileConfig(): Promise<StoreResult<ProfileConfigResponse>> {
    await Promise.all([
      configLoader.load(true),
      profileLoader.load(true),
      defaultsLoader.load(true),
    ]);
    const error =
      configLoader.error.value ?? profileLoader.error.value ?? defaultsLoader.error.value;
    if (error) return { ok: false, error };
    if (!profileConfig.value) {
      return {
        ok: false,
        error: { message: 'Profile config was not returned.', code: 'internal' },
      };
    }
    return { ok: true, value: profileConfig.value };
  }

  /** Run a mutation; on success the given mirrors show it before this resolves. */
  async function mutate<T>(
    run: () => Promise<T>,
    ...mirrors: Mirror<unknown>[]
  ): Promise<StoreResult<T>> {
    const result = await runStoreMutation(run);
    if (result.ok) await pull(...mirrors);
    return result;
  }

  // --- Connection / API / secret mutations ------------------------------------

  async function putSecret(
    name: string,
    body: PutSecretRequestStrict,
  ): Promise<StoreResult<SecretDTO>> {
    const result = await mutate(
      () => sync.providers.secrets.put(name, body),
      secretDocs,
      connectionDocs,
    );
    return result.ok ? { ok: true, value: sanitizeSecretMeta(result.value) } : result;
  }

  function deleteSecret(name: string): Promise<StoreResult<EmptyResponse>> {
    return mutate(() => sync.providers.secrets.delete(name), secretDocs, connectionDocs);
  }

  // --- ChatGPT sign-ins ---------------------------------------------------------
  // Asked for each time and kept nowhere else: the server owns them.

  const chatgptSignIns = shallowRef<ChatGPTSignInDTO[]>([]);
  const chatgptLoader = createResourceLoader<void>({
    read: async () => {
      chatgptSignIns.value = (await sync.providers.chatgpt.list()).sign_ins;
    },
  });

  function startChatgptSignIn(secretName: string): Promise<StoreResult<ChatGPTAttemptResponse>> {
    return runStoreMutation(() =>
      sync.providers.chatgpt.start(secretName ? { secret_name: secretName } : {}),
    );
  }

  /** A finished attempt is in the list before this resolves. */
  async function withSignIns(
    run: () => Promise<ChatGPTAttemptResponse>,
  ): Promise<StoreResult<ChatGPTAttemptResponse>> {
    const result = await runStoreMutation(run);
    if (result.ok && result.value.state === 'done') await chatgptLoader.load(true);
    return result;
  }

  async function signOutChatgpt(name: string): Promise<StoreResult<ChatGPTSignOutResponse>> {
    const result = await runStoreMutation(() => sync.providers.chatgpt.signOut(name));
    await chatgptLoader.load(true);
    return result;
  }

  function createApi(body: APIInputStrict): Promise<StoreResult<APIDTO>> {
    return mutate(() => sync.providers.apis.create(body), apiDocs, connectionDocs);
  }

  function updateApi(id: string, body: APIPatchRequestStrict): Promise<StoreResult<APIDTO>> {
    return mutate(() => sync.providers.apis.update(id, body), apiDocs, connectionDocs);
  }

  function deleteApi(id: string, expectedRevision: number): Promise<StoreResult<EmptyResponse>> {
    return mutate(
      () => sync.providers.apis.delete(id, { expected_revision: expectedRevision }),
      apiDocs,
      connectionDocs,
    );
  }

  function testApi(id: string): Promise<StoreResult<TestConnectionResponse>> {
    return runStoreMutation(() => sync.providers.apis.test(id));
  }

  /** Discover the models an API offers for a connection type; not cached. */
  function listApiModels(id: string, type: string): Promise<StoreResult<ModelsResponse>> {
    return runStoreMutation(() => sync.providers.apis.models(id, type));
  }

  /** What the server says of a model by its name alone; 0 and null are not known. */
  async function catalogModel(
    protocol: string,
    model: string,
  ): Promise<{ window: number; settings: string[] | null }> {
    const result = await runStoreMutation(() =>
      sync.providers.models.lookup({ provider: protocol, model }),
    );
    return {
      window: (result.ok && result.value.entry?.context_window) || 0,
      settings: (result.ok && result.value.settings) || null,
    };
  }

  /** Models the project tried for a job: 'reword' or 'summary'. */
  function listTriedModels(): Promise<StoreResult<TriedModel[]>> {
    return runStoreMutation(() => sync.providers.models.tried());
  }

  /** The upstream providers a router has for a model. */
  function listApiProviders(id: string, model: string): Promise<StoreResult<ProvidersResponse>> {
    return runStoreMutation(() => sync.providers.apis.providers(id, model));
  }

  /** The voices an API names for a speech model; an empty list is normal. */
  function listApiVoices(id: string, model: string): Promise<StoreResult<VoicesResponse>> {
    return runStoreMutation(() => sync.providers.apis.voices(id, model));
  }

  /** Samplers, schedulers and the stated size of a picture program. */
  function listApiImageChoices(id: string, model: string): Promise<StoreResult<ImageChoicesResponse>> {
    return runStoreMutation(() => sync.providers.apis.imageChoices(id, model));
  }

  /** The first chat connection also becomes the default, so chats can start. */
  async function createConnection(
    body: ConnectionInputStrict,
  ): Promise<StoreResult<ConnectionDTO>> {
    const result = await mutate(() => sync.providers.connections.create(body), connectionDocs);
    if (result.ok && result.value.type === 'chat' && !hasDefaultChatConnection()) {
      // Not being the default is no failed save: Connections > Defaults sets it.
      await setDefaultChatConnection(result.value.id);
    }
    return result;
  }

  function hasDefaultChatConnection(): boolean {
    const id = defaultConnectionForRole(CHAT_CONNECTION_ROLE);
    return connections.value.some((connection) => connection.id === id);
  }

  function updateConnection(
    id: string,
    body: ConnectionPatchRequestStrict,
  ): Promise<StoreResult<ConnectionDTO>> {
    return mutate(() => sync.providers.connections.update(id, body), connectionDocs);
  }

  function duplicateConnection(id: string): Promise<StoreResult<{ id: string }>> {
    return mutate(() => sync.library.duplicate('connection', id), connectionDocs);
  }

  function deleteConnection(
    id: string,
    expectedRevision: number,
  ): Promise<StoreResult<EmptyResponse>> {
    return mutate(
      () => sync.providers.connections.delete(id, { expected_revision: expectedRevision }),
      connectionDocs,
    );
  }

  function connectionImagesToday(id: string): Promise<StoreResult<ConnectionImagesTodayResponse>> {
    return runStoreMutation(() => sync.providers.connections.imagesToday(id));
  }

  function connectionUses(id: string): Promise<StoreResult<ConnectionUsesResponse>> {
    return runStoreMutation(() => sync.providers.connections.uses(id));
  }

  /** Moves the defaults and chats that use a connection to another one. */
  function replaceConnection(
    id: string,
    withId: string,
  ): Promise<StoreResult<ConnectionUsesResponse>> {
    return mutate(
      () => sync.providers.connections.replace(id, { with: withId }),
      configDoc,
      effectiveDoc,
    );
  }

  function testConnection(id: string): Promise<StoreResult<TestConnectionResponse>> {
    return runStoreMutation(() => sync.providers.connections.test(id));
  }

  // --- Profile config mutation -------------------------------------------------

  function patchProfileConfig(
    body: ProfileConfigPatchRequestStrict,
  ): Promise<StoreResult<ProfileConfigResponse>> {
    return mutate(() => sync.profile.config.patch(body), configDoc, effectiveDoc, defaultsDoc);
  }

  async function patchLatestConfig(
    patch: ProfileConfigPatchRequestStrict['patch'],
  ): Promise<StoreResult<ProfileConfigResponse>> {
    // Read the stored revision first; a cached one may predate another browser's save.
    const current = await mutate(() => sync.profile.config.get(), configDoc);
    if (!current.ok) return current;
    return patchProfileConfig({ expected_revision: current.value.revision, patch });
  }

  /** Make a connection the profile's Normal chat default. */
  function setDefaultChatConnection(id: string): Promise<StoreResult<ProfileConfigResponse>> {
    return patchLatestConfig({ chat: { connection_id: id } });
  }

  /** The persona new chats start with. */
  function setDefaultPersona(id: string): Promise<StoreResult<ProfileConfigResponse>> {
    return patchLatestConfig({ party: { user_character_id: id } });
  }

  /** Days that sent requests and error texts of model calls are kept. */
  function setDetailsDays(days: number): Promise<StoreResult<ProfileConfigResponse>> {
    return patchLatestConfig({ usage: { details_days: days } });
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

  /** Whole-set regex PUT with one CAS revision (`PUT /profile/regex`). */
  function putProfileRegex(
    body: ProfileRegexPutRequestStrict,
  ): Promise<StoreResult<ProfileRegexResponse>> {
    return mutate(() => sync.profile.regex.put(body), regexDoc);
  }

  return {
    // state
    connections,
    chatConnections,
    profileEffective,
    effectiveValues,
    serverCompressionAvailable,
    serverCompressionReady,
    serverCompressionBlock,
    storedProfileValues,
    loaded: profileLoader.loaded,
    loading: profileLoader.loading,
    error: profileLoader.error,
    profileRegex,
    regexLoaded: regexLoader.loaded,
    regexLoading: regexLoader.loading,
    regexError: regexLoader.error,
    secrets,
    secretsLoaded: secretsLoader.loaded,
    secretsLoading: secretsLoader.loading,
    secretsError: secretsLoader.error,
    apis,
    apisLoaded: apisLoader.loaded,
    apisLoading: apisLoader.loading,
    apisError: apisLoader.error,
    profileConfig,
    profileConfigLoaded: configLoader.loaded,
    profileConfigLoading: configLoader.loading,
    profileConfigError: configLoader.error,
    defaults,
    defaultsLoaded: defaultsLoader.loaded,
    defaultsLoading: defaultsLoader.loading,
    defaultsError: defaultsLoader.error,
    // lookups / resolver
    connectionById,
    defaultConnectionForRole,
    chatConnectionFor,
    resolveRoleDefault,
    // loaders
    init,
    ensureLoaded,
    refresh,
    loadSecrets,
    chatgptSignIns,
    chatgptLoaded: chatgptLoader.loaded,
    chatgptError: chatgptLoader.error,
    loadChatgptSignIns: (force = false) => chatgptLoader.load(force),
    startChatgptSignIn,
    chatgptAttempt: (id: string) => withSignIns(() => sync.providers.chatgpt.status(id)),
    finishChatgptSignIn: (id: string, address: string) =>
      withSignIns(() => sync.providers.chatgpt.finish(id, address)),
    cancelChatgptSignIn: (id: string) => runStoreMutation(() => sync.providers.chatgpt.cancel(id)),
    signOutChatgpt,
    loadApis,
    loadProviderLists,
    ensureProviderListsLoaded,
    loadProfileConfig,
    loadDefaults,
    reimportDefaults,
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
    connectionImagesToday,
    connectionUses,
    replaceConnection,
    duplicateConnection,
    testConnection,
    patchProfileConfig,
    setDefaultChatConnection,
    setDefaultPersona,
    setDetailsDays,
    listApiModels,
    catalogModel,
    listTriedModels,
    listApiProviders,
    listApiVoices,
    listApiImageChoices,
    putProfileRegex,
  };
});
