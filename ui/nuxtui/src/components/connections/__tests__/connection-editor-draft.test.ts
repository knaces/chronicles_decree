// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, nextTick, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import {
  DEFAULT_MAX_CONCURRENCY,
  buildApiCreateBody,
  buildConnectionCreateBody,
  draftKey,
  emptyApiDraft,
  emptyConnectionDraft,
  useConnectionsStore,
  useDraftsStore,
  validateApiDraft,
  validateConnectionDraft,
} from '@/stores';
import type { DraftEcho, ConnectionEntityKind, UiError } from '@/stores';
import type {
  APIDTO,
  ConnectionDTO,
  ProviderConfigDTO,
  SecretDTO,
} from '@/contracts/wire.generated';
import {
  adoptApiDraft,
  adoptConnectionDraft,
  adoptSecretDraft,
  apiSaveFailure,
  connectionSaveFailure,
  secretSaveFailure,
  useConnectionEditorDraft,
} from '../connection-editor-draft';
import type {
  ConnectionEditorDraftBinding,
  ConnectionEditorDraftSource,
  ConnectionEditorTarget,
} from '../connection-editor-draft';

interface Entity {
  name: string;
  revision: number;
}

interface Value {
  name: string;
}

function entity(name: string, revision = 1): Entity {
  return { name, revision };
}

function value(name: string): Value {
  return { name };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function adoptValue(current: unknown, _draftId: string): DraftEcho<Value> | null {
  if (!current || typeof current !== 'object') return null;
  const record = current as { name?: unknown; revision?: unknown };
  if (typeof record.name !== 'string' || typeof record.revision !== 'number') return null;
  return { value: { name: record.name }, revision: record.revision };
}

describe('useConnectionEditorDraft adapter', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('creates, selects, updates, and prefetches reloads across create and existing targets', async () => {
    const kind: ConnectionEntityKind = 'connection';
    const state = reactive({
      target: {
        kind,
        entityId: '',
        creating: true,
        draftId: 'connection:__new__',
      } as ConnectionEditorTarget | null,
      entity: null as Entity | null,
    });
    const create = vi.fn(
      async (payload: Value): Promise<{ id: string; echo: DraftEcho<Value> }> => ({
        id: 'conn-new',
        echo: { value: { name: `Created ${payload.name}` }, revision: 1 },
      }),
    );
    const update = vi.fn(
      async (_id: string, payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
        value: payload,
        revision: expected + 1,
      }),
    );
    const load = vi.fn(async (): Promise<DraftEcho<Value>> => ({
      value: value('Loaded'),
      revision: 6,
    }));
    const adopt = vi.fn(adoptValue);
    const source: ConnectionEditorDraftSource<Value, Entity> = {
      kind,
      target: computed<ConnectionEditorTarget | null>(() => state.target),
      entity: computed(() => state.entity),
      toValue: (item) => ({ name: item.name }),
      emptyValue: () => ({ name: '' }),
      adopt,
      load,
      create,
      update,
    };
    let binding!: ConnectionEditorDraftBinding<Value>;
    const Probe = defineComponent({
      name: 'ConnectionDraftProbe',
      setup() {
        binding = useConnectionEditorDraft(source);
        return () => h('div');
      },
    });
    const wrapper = mount(Probe);
    const drafts = useDraftsStore();
    const connections = useConnectionsStore();

    expect(binding.key.value).toBe('connection:connection:__new__');
    expect(binding.creating.value).toBe(true);
    expect(binding.entityId.value).toBe('');
    expect(binding.value.value).toEqual(value(''));
    expect(binding.revision.value).toBe(0);

    binding.setValue({ name: 'New Conn' });
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(create).toHaveBeenCalledWith({ name: 'New Conn' });
    expect(drafts.drafts[draftKey(kind, 'connection:__new__')]).toBeUndefined();
    expect(connections.selection).toEqual({ kind: 'connection', id: 'conn-new', creating: false });
    expect(update).not.toHaveBeenCalled();

    // Existing target routes through the update hook.
    state.target = { kind, entityId: 'c1', creating: false, draftId: 'c1' };
    state.entity = entity('Existing', 4);
    await nextTick();
    expect(binding.key.value).toBe('connection:c1');
    expect(binding.creating.value).toBe(false);
    expect(binding.entityId.value).toBe('c1');
    expect(binding.value.value).toEqual(value('Existing'));
    expect(binding.revision.value).toBe(4);

    binding.setValue({ name: 'Updated' });
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(update).toHaveBeenCalledWith('c1', { name: 'Updated' }, 4);
    expect(binding.revision.value).toBe(5);
    expect(binding.dirty.value).toBe(false);

    // Reload prefetches the refreshed server entity before the store adopts it.
    update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection revision conflict',
      current: { name: 'Server', revision: 9 },
    });
    binding.setValue({ name: 'Conflict Local' });
    expect((await binding.save()).ok).toBe(false);
    expect(binding.conflict.value?.revision).toBe(9);
    load.mockResolvedValueOnce({ value: value('Refreshed'), revision: 10 });
    await expect(binding.reload()).resolves.toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(adopt).not.toHaveBeenCalled();
    expect(binding.value.value).toEqual(value('Refreshed'));
    expect(binding.revision.value).toBe(10);
    expect(binding.conflict.value).toBeNull();

    // Reload reports the prefetched load failure inline.
    load.mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'offline' });
    const failedReload = await binding.reload();
    expect(failedReload.ok).toBe(false);
    expect(failedReload.error).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'offline',
    });
    expect(binding.error.value).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'offline',
    });

    // Reload skips while a save is in flight.
    const pending = deferred<DraftEcho<Value>>();
    update.mockImplementationOnce(() => pending.promise);
    load.mockClear();
    binding.setValue({ name: 'Slow' });
    const saving = binding.save();
    await nextTick();
    await expect(binding.reload()).resolves.toEqual({ ok: false, reason: 'saving' });
    expect(load).not.toHaveBeenCalled();
    pending.resolve({ value: value('Slow'), revision: 11 });
    await saving;
    expect(binding.revision.value).toBe(11);

    // Reload returns missing once the draft is closed.
    binding.close({ discard: true });
    load.mockClear();
    await expect(binding.reload()).resolves.toEqual({ ok: false, reason: 'missing' });
    expect(load).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe('creation max_concurrency default', () => {
  it('initializes API/connection creation drafts to the shared default and still validates edits', () => {
    expect(DEFAULT_MAX_CONCURRENCY).toBe(4);
    expect(emptyApiDraft().max_concurrency).toBe(DEFAULT_MAX_CONCURRENCY);
    expect(emptyConnectionDraft().max_concurrency).toBe(DEFAULT_MAX_CONCURRENCY);
    // Untouched creation drafts always send the default on the wire.
    expect(buildApiCreateBody(emptyApiDraft()).max_concurrency).toBe(DEFAULT_MAX_CONCURRENCY);
    expect(buildConnectionCreateBody(emptyConnectionDraft()).max_concurrency).toBe(
      DEFAULT_MAX_CONCURRENCY,
    );
    // An untouched empty draft is not flagged for max_concurrency...
    expect(validateApiDraft(emptyApiDraft()).map((i) => i.path)).not.toContain('max_concurrency');
    expect(validateConnectionDraft(emptyConnectionDraft()).map((i) => i.path)).not.toContain(
      'max_concurrency',
    );
    // ...but explicitly clearing it or setting it below 1 still validates.
    expect(
      validateApiDraft({ ...emptyApiDraft(), max_concurrency: null }).map((i) => i.path),
    ).toContain('max_concurrency');
    expect(
      validateApiDraft({ ...emptyApiDraft(), max_concurrency: 0 }).map((i) => i.path),
    ).toContain('max_concurrency');
    expect(
      validateConnectionDraft({ ...emptyConnectionDraft(), max_concurrency: null }).map(
        (i) => i.path,
      ),
    ).toContain('max_concurrency');
    expect(
      validateConnectionDraft({ ...emptyConnectionDraft(), max_concurrency: 0 }).map(
        (i) => i.path,
      ),
    ).toContain('max_concurrency');
  });
});

function secretDto(overrides: Partial<SecretDTO> = {}): SecretDTO {
  return {
    account: 'work',
    created_at: 1,
    name: 'Key',
    revision: 2,
    updated_at: 3,
    ...overrides,
  };
}

function apiDto(overrides: Partial<APIDTO> = {}): APIDTO {
  return {
    auth_header: '',
    auth_mode: 'bearer',
    base_url: 'https://api.test/v1',
    created_at: 1,
    endpoint_mode: 'api',
    extra_headers: { 'X-Test': '1' },
    fixed_host: '',
    fixed_port: 0,
    id: 'api1',
    max_concurrency: 4,
    name: 'API One',
    protocol: 'openai',
    revision: 2,
    secret_name: '',
    updated_at: 1,
    ...overrides,
  };
}

function connectionDto(overrides: Partial<ConnectionDTO> = {}): ConnectionDTO {
  const providerConfig: ProviderConfigDTO = { allow: ['openai'], sticky: true };
  return {
    api_id: 'api1',
    cache_identity: 'cache-a',
    context_size: 8192,
    created_at: 1,
    extra_headers: { 'X-Test': '1' },
    id: 'conn1',
    max_concurrency: 2,
    model: 'gpt-4o-mini',
    name: 'Conn One',
    options: { temperature: 0.7, future: { nested: true } },
    party: { max_window: 3 },
    provider_config: providerConfig,
    revision: 3,
    scroll: { budget: { reserved: 1 } },
    tokenizer: 'cl100k_base',
    type: 'chat',
    updated_at: 1,
    ...overrides,
  };
}

describe('connection draft DTO adopt transforms', () => {
  it('adopts a valid own secret current and rejects foreign or malformed shapes', () => {
    expect(adoptSecretDraft(secretDto({ revision: 5 }), 'Key')).toEqual({
      value: { name: 'Key', account: 'work', value: '' },
      revision: 5,
    });
    expect(adoptSecretDraft(secretDto({ name: 'Other' }), 'Key')).toBeNull();
    expect(adoptSecretDraft(secretDto(), 'Other')).toBeNull();
    expect(adoptSecretDraft({ ...secretDto(), revision: '2' }, 'Key')).toBeNull();
    expect(adoptSecretDraft({ ...secretDto(), account: 7 }, 'Key')).toBeNull();
    expect(adoptSecretDraft({ ...secretDto(), updated_at: undefined }, 'Key')).toBeNull();
    expect(adoptSecretDraft({ ...secretDto(), name: '' }, 'Key')).toBeNull();
    expect(adoptSecretDraft(null, 'Key')).toBeNull();
  });

  it('adopts a valid own API current and rejects foreign or malformed shapes', () => {
    const adopted = adoptApiDraft(
      apiDto({ name: 'Server API', fixed_port: 5001, revision: 6 }),
      'api1',
    );
    expect(adopted).toEqual({
      revision: 6,
      value: expect.objectContaining({
        name: 'Server API',
        protocol: 'openai',
        base_url: 'https://api.test/v1',
        endpoint_mode: 'api',
        fixed_host: '',
        fixed_port: 5001,
        auth_mode: 'bearer',
        auth_header: '',
        secret_name: '',
        extra_headers: { 'X-Test': '1' },
        max_concurrency: 4,
      }),
    });
    expect(adoptApiDraft(apiDto(), 'api2')).toBeNull();
    expect(adoptApiDraft({ ...apiDto(), id: '' }, 'api1')).toBeNull();
    expect(adoptApiDraft({ ...apiDto(), protocol: undefined }, 'api1')).toBeNull();
    expect(adoptApiDraft({ ...apiDto(), fixed_port: '5001' }, 'api1')).toBeNull();
    expect(adoptApiDraft({ ...apiDto(), extra_headers: { 'X-Test': 1 } }, 'api1')).toBeNull();
    expect(adoptApiDraft({ ...apiDto(), revision: 2.5 }, 'api1')).toBeNull();
    expect(adoptApiDraft([], 'api1')).toBeNull();
  });

  it('adopts a valid own connection current with revision/name/shape and nested keys', () => {
    const adopted = adoptConnectionDraft(
      connectionDto({
        name: 'Server Conn',
        revision: 7,
        options: { temperature: 0.2, future: { keep: true } },
        provider_config: {
          allow: ['openai'],
          sticky: true,
          future_key: 'keep',
        } as ProviderConfigDTO,
      }),
      'conn1',
    );
    expect(adopted).toEqual({
      revision: 7,
      value: {
        name: 'Server Conn',
        api_id: 'api1',
        type: 'chat',
        model: 'gpt-4o-mini',
        tokenizer: 'cl100k_base',
        context_size: 8192,
        max_concurrency: 2,
        options: { temperature: 0.2, future: { keep: true } },
        provider_config: { allow: ['openai'], sticky: true, future_key: 'keep' },
        scroll: { budget: { reserved: 1 } },
        party: { max_window: 3 },
        extra_headers: { 'X-Test': '1' },
      },
    });
    expect(adoptConnectionDraft(connectionDto(), 'conn2')).toBeNull();
    expect(adoptConnectionDraft({ ...connectionDto(), id: '' }, 'conn1')).toBeNull();
    expect(adoptConnectionDraft({ ...connectionDto(), model: undefined }, 'conn1')).toBeNull();
    expect(adoptConnectionDraft({ ...connectionDto(), options: [] }, 'conn1')).toBeNull();
    expect(adoptConnectionDraft({ ...connectionDto(), scroll: null }, 'conn1')).toBeNull();
    expect(
      adoptConnectionDraft({ ...connectionDto(), provider_config: [] }, 'conn1'),
    ).toBeNull();
    expect(
      adoptConnectionDraft(
        { ...connectionDto(), provider_config: { allow: 'openai' } },
        'conn1',
      ),
    ).toBeNull();
    expect(
      adoptConnectionDraft({ ...connectionDto(), extra_headers: { 'X-Test': 1 } }, 'conn1'),
    ).toBeNull();
    expect(adoptConnectionDraft(connectionDto(), '')).toBeNull();
  });
});

describe('connection save conflict classification', () => {
  function conflict(current: unknown, message = 'record already exists'): UiError {
    return { status: 409, code: 'conflict', message, current };
  }

  it('passes own-revision conflicts and non-conflict failures through unchanged', () => {
    const apiOwn = conflict(apiDto({ id: 'api1', revision: 4 }), 'api revision conflict');
    expect(apiSaveFailure(apiOwn, 'api1')).toBe(apiOwn);
    const connectionOwn = conflict(
      connectionDto({ id: 'conn1', revision: 8 }),
      'connection revision conflict',
    );
    expect(connectionSaveFailure(connectionOwn, 'conn1')).toBe(connectionOwn);
    const secretOwn = conflict(secretDto({ name: 'Key', revision: 3 }), 'secret revision conflict');
    expect(secretSaveFailure(secretOwn, 'Key')).toBe(secretOwn);

    const missingApi = conflict(null, 'api revision conflict');
    expect(apiSaveFailure(missingApi, 'api1')).toBe(missingApi);
    const missingConnection = conflict(undefined, 'connection revision conflict');
    expect(connectionSaveFailure(missingConnection, 'conn1')).toBe(missingConnection);

    const validation: UiError = {
      status: 400,
      code: 'validation',
      message: 'bad input',
      current: apiDto({ id: 'api2' }),
    };
    expect(apiSaveFailure(validation, 'api1')).toBe(validation);
    const notFound: UiError = { status: 404, code: 'not_found', message: 'missing' };
    expect(secretSaveFailure(notFound, 'Key')).toBe(notFound);
  });

  it('maps foreign or malformed conflict currents to inline duplicate_name errors', () => {
    const foreignApi = apiSaveFailure(
      conflict(apiDto({ id: 'api2', name: 'Taken' }), 'api "Taken" already exists'),
      'api1',
    );
    expect(foreignApi).toEqual({
      message: 'api "Taken" already exists',
      code: 'duplicate_name',
    });
    expect(foreignApi.status).toBeUndefined();
    expect(foreignApi.current).toBeUndefined();

    const malformedApi = apiSaveFailure(
      conflict({ id: 'api1', revision: 9 }, 'api revision conflict'),
      'api1',
    );
    expect(malformedApi).toEqual({
      message: 'api revision conflict',
      code: 'duplicate_name',
    });

    const foreignConnection = connectionSaveFailure(
      conflict(connectionDto({ id: 'conn2' }), 'connection "Taken" already exists'),
      'conn1',
    );
    expect(foreignConnection).toEqual({
      message: 'connection "Taken" already exists',
      code: 'duplicate_name',
    });

    const malformedConnection = connectionSaveFailure(
      conflict({ id: 'conn1', revision: 9 }, 'connection revision conflict'),
      'conn1',
    );
    expect(malformedConnection).toEqual({
      message: 'connection revision conflict',
      code: 'duplicate_name',
    });

    const foreignSecret = secretSaveFailure(
      conflict(secretDto({ name: 'Other' }), 'secret "Other" already exists'),
      'Key',
    );
    expect(foreignSecret).toEqual({
      message: 'secret "Other" already exists',
      code: 'duplicate_name',
    });

    const unsupportedCurrent = connectionSaveFailure(conflict('nope'), 'conn1');
    expect(unsupportedCurrent).toEqual({ message: 'record already exists', code: 'duplicate_name' });
    const emptyIdentity = apiSaveFailure(conflict({}), 'api1');
    expect(emptyIdentity).toEqual({ message: 'record already exists', code: 'duplicate_name' });
  });
});
