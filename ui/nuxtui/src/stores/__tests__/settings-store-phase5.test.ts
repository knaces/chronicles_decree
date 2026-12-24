import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type {
  APIDTO,
  ConnectionDTO,
  DefaultsResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  ProfileRegexPutRequestStrict,
  ProfileRegexResponse,
  SecretDTO,
} from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  connectionsList: vi.fn(),
  connectionsCreate: vi.fn(),
  connectionsUpdate: vi.fn(),
  connectionsDelete: vi.fn(),
  connectionsTest: vi.fn(),
  apisList: vi.fn(),
  apisCreate: vi.fn(),
  apisUpdate: vi.fn(),
  apisDelete: vi.fn(),
  apisTest: vi.fn(),
  secretsList: vi.fn(),
  secretsPut: vi.fn(),
  secretsDelete: vi.fn(),
  effectiveGet: vi.fn(),
  configGet: vi.fn(),
  configPatch: vi.fn(),
  regexGet: vi.fn(),
  regexPut: vi.fn(),
  defaultsGet: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: of(status),
      auth: { stepUp: vi.fn(async () => ({ step_up: true })) },
      providers: {
        connections: {
          list: mocks.connectionsList,
          create: mocks.connectionsCreate,
          update: mocks.connectionsUpdate,
          delete: mocks.connectionsDelete,
          test: mocks.connectionsTest,
        },
        apis: {
          list: mocks.apisList,
          create: mocks.apisCreate,
          update: mocks.apisUpdate,
          delete: mocks.apisDelete,
          test: mocks.apisTest,
        },
        secrets: {
          list: mocks.secretsList,
          put: mocks.secretsPut,
          delete: mocks.secretsDelete,
        },
      },
      profile: {
        effective: { get: mocks.effectiveGet },
        config: { get: mocks.configGet, patch: mocks.configPatch },
        regex: { get: mocks.regexGet, put: mocks.regexPut },
      },
      defaults: { get: mocks.defaultsGet },
    },
  };
});

import { useSettingsStore } from '../settings';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function connectionDTO(id: string, type: 'chat' | 'image' = 'chat', overrides: Partial<ConnectionDTO> = {}) {
  return {
    api_id: 'api1',
    context_size: 8192,
    created_at: 1,
    extra_headers: {},
    id,
    max_concurrency: 2,
    model: 'gpt-4o-mini',
    name: id,
    options: {},
    party: {},
    provider_config: {},
    revision: 1,
    scroll: {},
    tokenizer: '',
    type,
    updated_at: 1,
    ...overrides,
  } satisfies ConnectionDTO;
}

function apiDTO(id = 'api1', overrides: Partial<APIDTO> = {}): APIDTO {
  return {
    auth_header: '',
    auth_mode: 'bearer',
    base_url: 'https://api.example.test/v1',
    created_at: 1,
    endpoint_mode: 'api',
    extra_headers: {},
    fixed_host: '',
    fixed_port: 0,
    id,
    max_concurrency: 4,
    name: 'API One',
    protocol: 'openai',
    revision: 2,
    secret_name: '',
    updated_at: 1,
    ...overrides,
  };
}

function secretDTO(name = 'Key', overrides: Partial<SecretDTO> = {}): SecretDTO {
  return {
    account: 'work',
    created_at: 1,
    name,
    revision: 1,
    updated_at: 2,
    ...overrides,
  };
}

function configResponse(values: Record<string, unknown>, revision = 1): ProfileConfigResponse {
  return { values, revision };
}

function effectiveResponse(values: Record<string, unknown>): ProfileEffectiveResponse {
  return { values, server_compression_available: true, server_compression_ready: true };
}

function defaultsResponse(): DefaultsResponse {
  return { catalog_hash: 'hash', configs: [], defines: [], provenance: [], skipped: false };
}

function resetMocks(): void {
  for (const fn of Object.values(mocks)) fn.mockReset();
}

beforeEach(() => {
  setActivePinia(createPinia());
  resetMocks();
});

describe('settings store loaders', () => {
  it('loadSecrets is single-flight, sanitizes metadata, and retries after errors clearing load errors', async () => {
    const secretsDeferred = deferred<SecretDTO[]>();
    mocks.secretsList.mockReturnValueOnce(secretsDeferred.promise);

    const settings = useSettingsStore();
    expect(settings.secrets).toEqual([]);
    expect(settings.secretsLoaded).toBe(false);
    expect(settings.secretsLoading).toBe(false);
    expect(settings.secretsError).toBeNull();

    const first = settings.loadSecrets();
    const second = settings.loadSecrets();
    expect(settings.secretsLoading).toBe(true);
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);

    secretsDeferred.resolve([{ ...secretDTO('Key'), value: 'leaked-secret' } as SecretDTO]);
    await Promise.all([first, second]);

    expect(settings.secretsLoaded).toBe(true);
    expect(settings.secretsLoading).toBe(false);
    expect(settings.secretsError).toBeNull();
    expect(settings.secrets).toEqual([secretDTO('Key')]);
    expect('value' in settings.secrets[0]!).toBe(false);
    expect(JSON.stringify(settings.secrets)).not.toContain('leaked-secret');

    // Idempotent once loaded.
    await settings.loadSecrets();
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);

    mocks.secretsList.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'secrets offline',
      requestId: 'req-s',
    });
    await settings.loadSecrets(true);
    expect(settings.secretsLoading).toBe(false);
    expect(settings.secretsError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'secrets offline',
      requestId: 'req-s',
    });
    // Existing data kept on refresh failure.
    expect(settings.secrets).toEqual([secretDTO('Key')]);

    const retryDeferred = deferred<SecretDTO[]>();
    mocks.secretsList.mockReturnValueOnce(retryDeferred.promise);
    const retry = settings.loadSecrets(true);
    // Load error is cleared before retry begins.
    expect(settings.secretsError).toBeNull();
    expect(settings.secretsLoading).toBe(true);
    retryDeferred.resolve([secretDTO('Retry')]);
    await retry;
    expect(settings.secretsError).toBeNull();
    expect(settings.secrets).toEqual([secretDTO('Retry')]);
  });

  it('loadApis/loadProviderLists/ensureProviderListsLoaded are idempotent and single-flight', async () => {
    const apisDeferred = deferred<APIDTO[]>();
    const secretsDeferred = deferred<SecretDTO[]>();
    mocks.apisList.mockReturnValueOnce(apisDeferred.promise);
    mocks.secretsList.mockReturnValueOnce(secretsDeferred.promise);

    const settings = useSettingsStore();
    const first = settings.ensureProviderListsLoaded();
    const second = settings.ensureProviderListsLoaded();
    expect(settings.apisLoading).toBe(true);
    expect(settings.secretsLoading).toBe(true);
    expect(mocks.apisList).toHaveBeenCalledTimes(1);
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);

    apisDeferred.resolve([apiDTO()]);
    secretsDeferred.resolve([secretDTO()]);
    await Promise.all([first, second]);

    expect(settings.apisLoaded).toBe(true);
    expect(settings.secretsLoaded).toBe(true);
    expect(settings.apisLoading).toBe(false);
    expect(settings.secretsLoading).toBe(false);
    expect(settings.apis).toEqual([apiDTO()]);
    expect(settings.secrets).toEqual([secretDTO()]);

    await settings.ensureProviderListsLoaded();
    expect(mocks.apisList).toHaveBeenCalledTimes(1);
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);

    mocks.apisList.mockResolvedValueOnce([apiDTO('api2')]);
    mocks.secretsList.mockResolvedValueOnce([secretDTO('New')]);
    await settings.loadProviderLists(true);
    expect(mocks.apisList).toHaveBeenCalledTimes(2);
    expect(mocks.secretsList).toHaveBeenCalledTimes(2);
    expect(settings.apis.map((entry) => entry.id)).toEqual(['api2']);
    expect(settings.secrets.map((entry) => entry.name)).toEqual(['New']);

    // Initial failure is recorded per list; ensure retries only unloaded kinds.
    setActivePinia(createPinia());
    mocks.apisList.mockReset();
    mocks.secretsList.mockReset();
    mocks.apisList
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'apis offline' })
      .mockResolvedValueOnce([apiDTO('api3')]);
    mocks.secretsList.mockResolvedValueOnce([secretDTO('Only')]);
    const retryStore = useSettingsStore();
    await retryStore.ensureProviderListsLoaded();
    expect(retryStore.secretsLoaded).toBe(true);
    expect(retryStore.secretsError).toBeNull();
    expect(retryStore.apisLoaded).toBe(false);
    expect(retryStore.apisError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'apis offline',
    });
    await retryStore.ensureProviderListsLoaded();
    expect(retryStore.apisError).toBeNull();
    expect(retryStore.apisLoaded).toBe(true);
    expect(retryStore.apis.map((entry) => entry.id)).toEqual(['api3']);
    // Secrets was already loaded, so ensure did not refetch it.
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);
    expect(mocks.apisList).toHaveBeenCalledTimes(2);
  });

  it('loadProfileConfig and loadDefaults are single-flight, error-capturing, and retryable', async () => {
    const configDeferred = deferred<ProfileConfigResponse>();
    const defaultsDeferred = deferred<DefaultsResponse>();
    mocks.configGet.mockReturnValueOnce(configDeferred.promise);
    mocks.defaultsGet
      .mockReturnValueOnce(defaultsDeferred.promise)
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'defaults offline' })
      .mockResolvedValueOnce(defaultsResponse());

    const settings = useSettingsStore();
    const c1 = settings.loadProfileConfig();
    const c2 = settings.loadProfileConfig();
    const d1 = settings.loadDefaults();
    const d2 = settings.loadDefaults();
    expect(settings.profileConfigLoading).toBe(true);
    expect(settings.defaultsLoading).toBe(true);
    expect(mocks.configGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);

    configDeferred.resolve(configResponse({ chat: { connection_id: 'c1' } }, 4));
    defaultsDeferred.resolve(defaultsResponse());
    await Promise.all([c1, c2, d1, d2]);

    expect(settings.profileConfigLoaded).toBe(true);
    expect(settings.defaultsLoaded).toBe(true);
    expect(settings.profileConfigLoading).toBe(false);
    expect(settings.defaultsLoading).toBe(false);
    expect(settings.profileConfig).toEqual(configResponse({ chat: { connection_id: 'c1' } }, 4));
    expect(settings.defaults).toEqual(defaultsResponse());
    expect(settings.storedProfileValues).toEqual({ chat: { connection_id: 'c1' } });

    await settings.loadProfileConfig();
    await settings.loadDefaults();
    expect(mocks.configGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);

    await settings.loadDefaults(true);
    expect(settings.defaultsError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'defaults offline',
    });

    await settings.loadDefaults(true);
    expect(settings.defaultsError).toBeNull();
    expect(settings.defaults).toEqual(defaultsResponse());

    mocks.configGet.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'config boom' });
    await settings.loadProfileConfig(true);
    expect(settings.profileConfigError).toEqual({
      status: 500,
      code: 'internal',
      message: 'config boom',
    });
    expect(settings.profileConfigLoaded).toBe(true);
  });

  it('ensureProfileFormLoaded loads config/effective/defaults/connections in parallel, single-flight, idempotent', async () => {
    const connDeferred = deferred<ConnectionDTO[]>();
    const effDeferred = deferred<ProfileEffectiveResponse>();
    const configDeferred = deferred<ProfileConfigResponse>();
    const defaultsDeferred = deferred<DefaultsResponse>();
    mocks.connectionsList.mockReturnValueOnce(connDeferred.promise);
    mocks.effectiveGet.mockReturnValueOnce(effDeferred.promise);
    mocks.configGet.mockReturnValueOnce(configDeferred.promise);
    mocks.defaultsGet.mockReturnValueOnce(defaultsDeferred.promise);

    const settings = useSettingsStore();
    const first = settings.ensureProfileFormLoaded();
    const second = settings.ensureProfileFormLoaded();
    expect(settings.loading).toBe(true);
    expect(settings.profileConfigLoading).toBe(true);
    expect(settings.defaultsLoading).toBe(true);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
    expect(mocks.configGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);

    connDeferred.resolve([connectionDTO('conn1')]);
    effDeferred.resolve(effectiveResponse({ chat: { connection_id: 'conn1' } }));
    configDeferred.resolve(configResponse({ chat: { connection_id: 'conn1' } }, 2));
    defaultsDeferred.resolve(defaultsResponse());
    await Promise.all([first, second]);

    expect(settings.loaded).toBe(true);
    expect(settings.profileConfigLoaded).toBe(true);
    expect(settings.defaultsLoaded).toBe(true);
    expect(settings.loading).toBe(false);
    expect(settings.profileConfigLoading).toBe(false);
    expect(settings.defaultsLoading).toBe(false);
    expect(settings.connections.map((entry) => entry.id)).toEqual(['conn1']);
    expect(settings.profileEffective).toEqual(effectiveResponse({ chat: { connection_id: 'conn1' } }));
    expect(settings.profileConfig).toEqual(configResponse({ chat: { connection_id: 'conn1' } }, 2));
    expect(settings.defaults).toEqual(defaultsResponse());

    await settings.ensureProfileFormLoaded();
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
    expect(mocks.configGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);
  });

  it('ensureProfileFormLoaded captures per-domain errors and retries idempotently', async () => {
    mocks.connectionsList.mockResolvedValueOnce([connectionDTO('conn1')]);
    mocks.effectiveGet.mockResolvedValueOnce(effectiveResponse({}));
    mocks.configGet
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'config offline' })
      .mockResolvedValueOnce(configResponse({}, 1));
    mocks.defaultsGet.mockResolvedValue(defaultsResponse());

    const settings = useSettingsStore();
    await settings.ensureProfileFormLoaded();
    expect(settings.loaded).toBe(true);
    expect(settings.profileConfigLoaded).toBe(false);
    expect(settings.defaultsLoaded).toBe(true);
    expect(settings.profileConfigError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'config offline',
    });
    expect(settings.defaultsError).toBeNull();

    await settings.ensureProfileFormLoaded();
    expect(settings.profileConfigLoaded).toBe(true);
    expect(settings.profileConfigError).toBeNull();
    expect(settings.profileConfig).toEqual(configResponse({}, 1));
    // Retried in parallel because one domain was still unloaded.
    expect(mocks.connectionsList).toHaveBeenCalledTimes(2);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(2);
    expect(mocks.configGet).toHaveBeenCalledTimes(2);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(2);
  });

  it('reloadProfileConfig fetches config/effective/defaults in parallel and reports failures', async () => {
    mocks.configGet.mockResolvedValueOnce(configResponse({ chat: { connection_id: 'new' } }, 5));
    mocks.effectiveGet.mockResolvedValueOnce(effectiveResponse({ chat: { connection_id: 'new' } }));
    mocks.defaultsGet.mockResolvedValueOnce(defaultsResponse());

    const settings = useSettingsStore();
    const result = await settings.reloadProfileConfig();
    expect(result).toEqual({
      ok: true,
      value: configResponse({ chat: { connection_id: 'new' } }, 5),
    });
    expect(settings.profileConfig).toEqual(configResponse({ chat: { connection_id: 'new' } }, 5));
    expect(settings.profileEffective).toEqual(effectiveResponse({ chat: { connection_id: 'new' } }));
    expect(settings.defaults).toEqual(defaultsResponse());
    expect(settings.profileConfigError).toBeNull();
    expect(settings.defaultsError).toBeNull();
    expect(settings.error).toBeNull();
    expect(mocks.configGet).toHaveBeenCalledTimes(1);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);

    mocks.configGet.mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'config offline' });
    mocks.effectiveGet.mockResolvedValueOnce(effectiveResponse({ chat: { connection_id: 'newer' } }));
    mocks.defaultsGet.mockResolvedValueOnce(defaultsResponse());
    const failed = await settings.reloadProfileConfig();
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toEqual({
        status: 503,
        code: 'unavailable',
        message: 'config offline',
      });
    }
    expect(settings.profileConfigError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'config offline',
    });
    // Successful domains still updated.
    expect(settings.profileEffective).toEqual(effectiveResponse({ chat: { connection_id: 'newer' } }));
    expect(settings.profileConfigLoading).toBe(false);
    expect(settings.defaultsLoading).toBe(false);
  });
});

describe('settings store mutations', () => {
  it('putSecret is write-only, updates metadata, refreshes secrets+connections, and returns metadata', async () => {
    mocks.secretsPut.mockResolvedValue(secretDTO('Key'));
    mocks.secretsList.mockResolvedValue([secretDTO('Key')]);
    mocks.connectionsList.mockResolvedValue([connectionDTO('conn1')]);

    const settings = useSettingsStore();
    const result = await settings.putSecret('Key', { value: 'super-secret-value', account: 'work' });
    expect(mocks.secretsPut).toHaveBeenCalledWith('Key', {
      value: 'super-secret-value',
      account: 'work',
    });
    expect(result).toEqual({ ok: true, value: secretDTO('Key') });
    if (result.ok) {
      expect('value' in result.value).toBe(false);
    }
    expect(settings.secrets).toEqual([secretDTO('Key')]);
    expect(JSON.stringify(settings.secrets)).not.toContain('super-secret-value');
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(settings.secretsError).toBeNull();
    expect(settings.error).toBeNull();
  });

  it('putSecret keeps success when post-mutation list refreshes fail (captures error refs)', async () => {
    mocks.secretsPut.mockResolvedValue(secretDTO('Key'));
    mocks.secretsList.mockRejectedValue({ status: 503, code: 'unavailable', message: 'secrets offline' });
    mocks.connectionsList.mockRejectedValue({ status: 503, code: 'unavailable', message: 'connections offline' });

    const settings = useSettingsStore();
    const result = await settings.putSecret('Key', { value: 'v' });
    expect(result).toEqual({ ok: true, value: secretDTO('Key') });
    expect(settings.secrets).toEqual([secretDTO('Key')]);
    expect(settings.secretsError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'secrets offline',
    });
    expect(settings.error).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'connections offline',
    });
  });

  it('captures UiError including conflict current and skips refreshes on mutation failure', async () => {
    const current = { name: 'Key', account: 'work', revision: 2 };
    mocks.secretsPut.mockRejectedValue({
      status: 409,
      code: 'conflict',
      message: 'secret revision conflict',
      current,
    });

    const settings = useSettingsStore();
    const result = await settings.putSecret('Key', { value: 'v' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({
        status: 409,
        code: 'conflict',
        message: 'secret revision conflict',
        current,
      });
    }
    expect(settings.secrets).toEqual([]);
    expect(mocks.secretsList).not.toHaveBeenCalled();
    expect(mocks.connectionsList).not.toHaveBeenCalled();
  });

  it('deleteSecret refreshes lists on success and passes delete guard errors through', async () => {
    const settings = useSettingsStore();
    settings.secrets = [secretDTO('Key')];
    mocks.secretsDelete.mockResolvedValueOnce({});
    mocks.secretsList.mockResolvedValueOnce([]);
    mocks.connectionsList.mockResolvedValueOnce([]);

    const ok = await settings.deleteSecret('Key');
    expect(mocks.secretsDelete).toHaveBeenCalledWith('Key');
    expect(ok).toEqual({ ok: true, value: {} });
    expect(settings.secrets).toEqual([]);
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);

    mocks.secretsDelete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'secret is referenced by an API configuration',
    });
    const blocked = await settings.deleteSecret('Key');
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.message).toBe('secret is referenced by an API configuration');
      expect(blocked.error.status).toBe(409);
    }
    expect(mocks.secretsList).toHaveBeenCalledTimes(1);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
  });

  it('API mutations upsert/remove state, refresh apis+connections, and surface conflicts', async () => {
    const settings = useSettingsStore();
    const created = apiDTO('api1');
    mocks.apisCreate.mockResolvedValueOnce(created);
    mocks.apisList.mockResolvedValueOnce([created]);
    mocks.connectionsList.mockResolvedValueOnce([connectionDTO('conn1')]);
    const createResult = await settings.createApi({
      name: 'API One',
      protocol: 'openai',
      base_url: 'https://api.example.test/v1',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      max_concurrency: 4,
    });
    expect(mocks.apisCreate).toHaveBeenCalledTimes(1);
    expect(createResult).toEqual({ ok: true, value: created });
    expect(settings.apis).toEqual([created]);
    expect(mocks.apisList).toHaveBeenCalledTimes(1);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(settings.apisError).toBeNull();

    const current = apiDTO('api1', { name: 'Server API', revision: 3 });
    mocks.apisUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'api revision conflict',
      current,
    });
    const conflict = await settings.updateApi('api1', { expected_revision: 2, name: 'Mine' });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error.current).toEqual(current);
    expect(mocks.apisList).toHaveBeenCalledTimes(1);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);

    const updated = apiDTO('api1', { name: 'Updated', revision: 4 });
    mocks.apisUpdate.mockResolvedValueOnce(updated);
    mocks.apisList.mockResolvedValueOnce([updated]);
    mocks.connectionsList.mockResolvedValueOnce([connectionDTO('conn1')]);
    const updateOk = await settings.updateApi('api1', { expected_revision: 3, name: 'Updated' });
    expect(updateOk).toEqual({ ok: true, value: updated });
    expect(settings.apis).toEqual([updated]);
    expect(mocks.apisList).toHaveBeenCalledTimes(2);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(2);

    mocks.apisTest.mockResolvedValueOnce({ ok: true, latency_ms: 12 });
    const tested = await settings.testApi('api1');
    expect(tested).toEqual({ ok: true, value: { ok: true, latency_ms: 12 } });
    expect(mocks.apisList).toHaveBeenCalledTimes(2);

    mocks.apisTest.mockRejectedValueOnce({ status: 404, code: 'not_found', message: 'api not found' });
    const testFail = await settings.testApi('missing');
    expect(testFail.ok).toBe(false);
    if (!testFail.ok) expect(testFail.error.code).toBe('not_found');

    mocks.apisDelete.mockResolvedValueOnce({});
    mocks.apisList.mockResolvedValueOnce([]);
    mocks.connectionsList.mockResolvedValueOnce([connectionDTO('conn1')]);
    const deleted = await settings.deleteApi('api1', 4);
    expect(mocks.apisDelete).toHaveBeenCalledWith('api1', { expected_revision: 4 });
    expect(deleted).toEqual({ ok: true, value: {} });
    expect(settings.apis).toEqual([]);
    expect(mocks.apisList).toHaveBeenCalledTimes(3);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(3);
  });

  it('connection mutations update connections and refresh only connections; delete guard passes through', async () => {
    const settings = useSettingsStore();
    const created = connectionDTO('conn1');
    mocks.connectionsCreate.mockResolvedValueOnce(created);
    mocks.connectionsList.mockResolvedValueOnce([created]);
    const createResult = await settings.createConnection({
      name: 'conn1',
      api_id: 'api1',
      type: 'chat',
      model: 'gpt-4o-mini',
      context_size: 8192,
      max_concurrency: 2,
    });
    expect(createResult).toEqual({ ok: true, value: created });
    expect(settings.connections).toEqual([created]);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(mocks.apisList).not.toHaveBeenCalled();
    expect(mocks.secretsList).not.toHaveBeenCalled();

    const updated = connectionDTO('conn1', 'image', { revision: 2 });
    mocks.connectionsUpdate.mockResolvedValueOnce(updated);
    mocks.connectionsList.mockResolvedValueOnce([updated]);
    const updateResult = await settings.updateConnection('conn1', { expected_revision: 1, type: 'image' });
    expect(updateResult).toEqual({ ok: true, value: updated });
    expect(settings.connections).toEqual([updated]);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(2);

    mocks.connectionsTest.mockResolvedValueOnce({ ok: false, error: 'denied', latency_ms: 9 });
    const tested = await settings.testConnection('conn1');
    expect(tested).toEqual({ ok: true, value: { ok: false, error: 'denied', latency_ms: 9 } });

    mocks.connectionsDelete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection is referenced',
    });
    const blocked = await settings.deleteConnection('conn1', 2);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.message).toBe('connection is referenced');
    expect(settings.connections).toEqual([updated]);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(2);

    mocks.connectionsDelete.mockResolvedValueOnce({});
    mocks.connectionsList.mockResolvedValueOnce([]);
    const deleted = await settings.deleteConnection('conn1', 2);
    expect(mocks.connectionsDelete).toHaveBeenLastCalledWith('conn1', { expected_revision: 2 });
    expect(deleted).toEqual({ ok: true, value: {} });
    expect(settings.connections).toEqual([]);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(3);
    expect(mocks.apisList).not.toHaveBeenCalled();
    expect(mocks.secretsList).not.toHaveBeenCalled();
  });

  it('patchProfileConfig adopts echo, refreshes effective+defaults, and surfaces conflict current', async () => {
    const echo = configResponse({ chat: { connection_id: 'conn1' } }, 6);
    const nextEffective = effectiveResponse({ chat: { connection_id: 'conn1' } });
    mocks.configPatch.mockResolvedValueOnce(echo);
    mocks.effectiveGet.mockResolvedValueOnce(nextEffective);
    mocks.defaultsGet.mockResolvedValueOnce(defaultsResponse());

    const settings = useSettingsStore();
    const body = { expected_revision: 5, patch: { chat: { connection_id: 'conn1' } } };
    const result = await settings.patchProfileConfig(body);
    expect(mocks.configPatch).toHaveBeenCalledWith(body);
    expect(result).toEqual({ ok: true, value: echo });
    expect(settings.profileConfig).toEqual(echo);
    expect(settings.profileConfigLoaded).toBe(true);
    expect(settings.profileConfigError).toBeNull();
    expect(settings.profileEffective).toEqual(nextEffective);
    expect(settings.defaults).toEqual(defaultsResponse());
    expect(settings.defaultsLoaded).toBe(true);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);
    expect(mocks.connectionsList).not.toHaveBeenCalled();
    expect(mocks.apisList).not.toHaveBeenCalled();
    expect(mocks.secretsList).not.toHaveBeenCalled();

    const current = { values: { chat: { connection_id: 'server' } }, revision: 8, updated_at: 99 };
    mocks.configPatch.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'profile config revision conflict',
      current,
    });
    const conflict = await settings.patchProfileConfig({ expected_revision: 6, patch: {} });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.error.status).toBe(409);
      expect(conflict.error.current).toEqual(current);
    }
    expect(settings.profileConfig).toEqual(echo);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
    expect(mocks.defaultsGet).toHaveBeenCalledTimes(1);
  });

  it('patchProfileConfig keeps success when effective/defaults refreshes fail', async () => {
    mocks.configPatch.mockResolvedValueOnce(configResponse({ chat: { connection_id: 'c1' } }, 2));
    mocks.effectiveGet.mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'eff down' });
    mocks.defaultsGet.mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'def down' });
    const settings = useSettingsStore();

    const result = await settings.patchProfileConfig({ expected_revision: 1, patch: {} });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.revision).toBe(2);
    expect(settings.profileConfig).toEqual(configResponse({ chat: { connection_id: 'c1' } }, 2));
    // Refresh failures are captured on the loader error refs, not the mutation result.
    expect(settings.profileConfigError).toBeNull();
    expect(settings.error?.message).toBe('eff down');
    expect(settings.defaultsError?.message).toBe('def down');
  });

  it('putProfileRegex adopts the server echo, clears regex errors, and returns the response', async () => {
    const body: ProfileRegexPutRequestStrict = {
      expected_revision: 1,
      rules: {
        request: [{ name: 'r1', find: 'foo', replace: 'bar' }],
        response: [],
      },
    };
    const echo: ProfileRegexResponse = { revision: 2, rules: body.rules };
    mocks.regexGet.mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'regex offline' });
    mocks.regexPut.mockResolvedValueOnce(echo);

    const settings = useSettingsStore();
    await settings.loadProfileRegex(true);
    expect(settings.regexError).not.toBeNull();
    expect(settings.regexLoaded).toBe(false);

    const result = await settings.putProfileRegex(body);
    expect(mocks.regexPut).toHaveBeenCalledWith(body);
    expect(result).toEqual({ ok: true, value: echo });
    expect(settings.profileRegex).toEqual(echo);
    expect(settings.regexLoaded).toBe(true);
    expect(settings.regexError).toBeNull();
  });

  it('putProfileRegex surfaces 409 conflict current and keeps prior regex state', async () => {
    const prior: ProfileRegexResponse = { revision: 3, rules: { request: [], response: [] } };
    mocks.regexGet.mockResolvedValueOnce(prior);
    const conflictCurrent = {
      values: { rules: { request: [{ name: 'r2', find: 'x', replace: 'y' }], response: [] } },
      revision: 4,
      updated_at: 10,
    };
    mocks.regexPut.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'profile regex revision mismatch',
      current: conflictCurrent,
      requestId: 'req-c',
    });

    const settings = useSettingsStore();
    await settings.loadProfileRegex();
    const result = await settings.putProfileRegex({
      expected_revision: 3,
      rules: { request: [], response: [] },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.status).toBe(409);
      expect(result.error.code).toBe('conflict');
      expect(result.error.message).toBe('profile regex revision mismatch');
      expect(result.error.current).toEqual(conflictCurrent);
      expect(result.error.requestId).toBe('req-c');
    }
    expect(settings.profileRegex).toEqual(prior);
    expect(settings.regexLoaded).toBe(true);
  });

  it('putProfileRegex normalizes non-conflict failures without mutating state', async () => {
    const prior: ProfileRegexResponse = { revision: 5, rules: { request: [], response: [] } };
    mocks.regexGet.mockResolvedValueOnce(prior);
    mocks.regexPut.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'response rule bad: invalid find',
    });

    const settings = useSettingsStore();
    await settings.loadProfileRegex();
    const result = await settings.putProfileRegex({
      expected_revision: 5,
      rules: { request: [], response: [{ name: 'bad', find: '[', replace: '' }] },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({
        status: 400,
        code: 'validation',
        message: 'response rule bad: invalid find',
      });
    }
    expect(settings.profileRegex).toEqual(prior);
    expect(settings.regexError).toBeNull();
  });
});

describe('settings store role resolver', () => {
  it('resolves role defaults from effective, stored profile config, and connections', async () => {
    mocks.connectionsList.mockResolvedValue([connectionDTO('conn1', 'chat', { name: 'Chat One' })]);
    mocks.effectiveGet.mockResolvedValue(
      effectiveResponse({
        chat: { connection_id: 'conn1' },
        guided: { connection_id: 'conn1' },
        party: { role: { generation_connection_id: 'conn1' } },
      }),
    );
    mocks.configGet.mockResolvedValue(
      configResponse(
        {
          chat: { connection_id: 'conn1' },
          party: { role: { generation_connection_id: 'conn1' } },
        },
        3,
      ),
    );
    mocks.defaultsGet.mockResolvedValue(defaultsResponse());

    const settings = useSettingsStore();
    await settings.ensureProfileFormLoaded();

    const chat = settings.resolveRoleDefault('chat');
    expect(chat).toMatchObject({
      kind: 'chat',
      key: 'chat.connection_id',
      source: 'stored',
      state: 'ok',
      value: 'conn1',
      storedValue: 'conn1',
      effectiveLabel: 'Chat One',
      warning: null,
    });
    expect(chat.connection?.id).toBe('conn1');

    const guided = settings.resolveRoleDefault('guided');
    expect(guided.source).toBe('default');
    expect(guided.state).toBe('ok');
    expect(guided.storedValue).toBe('');
    expect(guided.value).toBe('conn1');

    const image = settings.resolveRoleDefault('image');
    expect(image).toMatchObject({ source: 'unset', state: 'unset', value: '', connection: null });

    const reaction = settings.resolveRoleDefault('universe.reaction');
    expect(reaction).toMatchObject({
      key: 'party.role.generation_connection_id',
      resolvesFromKey: 'party.role.generation_connection_id',
      optional: true,
      source: 'stored',
      state: 'ok',
      value: 'conn1',
    });

    expect(settings.effectiveValues).toEqual(
      effectiveResponse({
        chat: { connection_id: 'conn1' },
        guided: { connection_id: 'conn1' },
        party: { role: { generation_connection_id: 'conn1' } },
      }).values,
    );
    expect(settings.storedProfileValues).toEqual({
      chat: { connection_id: 'conn1' },
      party: { role: { generation_connection_id: 'conn1' } },
    });
    expect(settings.defaultConnectionForRole('chat.connection_id')).toBe('conn1');
  });
});
