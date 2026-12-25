import { describe, expect, it } from 'vitest';
import {
  effectiveConcurrency,
  describeConnectionTest,
  apiDisplayName,
  apiEndpointSummary,
  connectionSummary,
  connectionOptionLabel,
  groupConnectionsByCache,
  filterSecrets,
  filterApis,
  filterConnections,
  CONNECTION_NEW_ENTITY_IDS,
  connectionNewEntityId,
  emptySecretDraft,
  secretDraftFromEntity,
  emptyApiDraft,
  apiDraftFromEntity,
  buildApiCreateBody,
  buildApiUpdateBody,
  DEFAULT_CONTEXT_SIZE,
  emptyConnectionDraft,
  connectionDraftFromEntity,
  buildConnectionCreateBody,
  buildConnectionUpdateBody,
  buildSecretPutBody,
  draftValueFromServer,
  validateSecretDraft,
  validateApiDraft,
  validateConnectionDraft,
  API_PROTOCOLS,
  baseUrlForProtocol,
  CONNECTION_SCROLL_CACHE_BILLING_MODES,
  CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES,
  connectionScrollCacheValue,
  setConnectionScrollCacheValue,
} from '../connections-core';
import type {
  APIDTO,
  ConnectionDTO,
  SecretDTO,
  TestConnectionResponse,
} from '@/contracts/wire.generated';

function secret(overrides: Partial<SecretDTO> = {}): SecretDTO {
  return {
    account: 'work',
    created_at: 10,
    name: 'Key',
    revision: 1,
    updated_at: 20,
    ...overrides,
  };
}

function api(overrides: Partial<APIDTO> = {}): APIDTO {
  return {
    auth_header: 'X-Auth',
    auth_mode: 'header',
    base_url: 'https://api.openai.com/v1',
    created_at: 1,
    endpoint_mode: 'api',
    extra_headers: { 'X-Test': '1' },
    fixed_host: '127.0.0.1',
    fixed_port: 0,
    id: 'api1',
    max_concurrency: 4,
    name: 'Test API',
    protocol: 'openai',
    revision: 2,
    secret_name: 'Key',
    updated_at: 1,
    ...overrides,
  };
}

function connection(overrides: Partial<ConnectionDTO> = {}): ConnectionDTO {
  return {
    api_id: 'api1',
    cache_identity: 'cache-1',
    context_size: 8192,
    created_at: 1,
    extra_headers: { 'X-Conn': 'yes' },
    id: 'conn1',
    max_concurrency: 2,
    model: 'gpt-4o-mini',
    name: 'Test Connection',
    options: { temperature: 0.7 },
    party: { max_window: 3 },
    provider_config: { allow: ['openai'], sticky: true },
    revision: 3,
    scroll: { budget: { reserved: 100 } },
    tokenizer: 'cl100k_base',
    type: 'chat',
    updated_at: 1,
    ...overrides,
  };
}

describe('draft factories and converters', () => {
  it('keeps secret drafts write-only (value always empty from server)', () => {
    expect(emptySecretDraft()).toEqual({ name: '', account: '', value: '' });
    const draft = secretDraftFromEntity({ ...secret(), value: 'leak' } as SecretDTO);
    expect(draft).toEqual({ name: 'Key', account: 'work', value: '' });
    expect(draftValueFromServer('secret', secret())).toEqual({
      name: 'Key',
      account: 'work',
      value: '',
    });
    expect(draftValueFromServer('secret', null)).toBeNull();
  });

  it('creates API drafts with defaults and round-trips server numbers/objects', () => {
    expect(emptyApiDraft()).toMatchObject({
      protocol: 'openai',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      fixed_port: null,
      max_concurrency: null,
      extra_headers: {},
    });
    const draft = apiDraftFromEntity(api({ fixed_port: 5001 }));
    expect(draft).toEqual({
      name: 'Test API',
      protocol: 'openai',
      base_url: 'https://api.openai.com/v1',
      endpoint_mode: 'api',
      fixed_host: '127.0.0.1',
      fixed_port: 5001,
      auth_mode: 'header',
      auth_header: 'X-Auth',
      secret_name: 'Key',
      extra_headers: { 'X-Test': '1' },
      max_concurrency: 4,
    });
    expect(apiDraftFromEntity(api({ fixed_port: 0 })).fixed_port).toBeNull();
    expect(draftValueFromServer('api', api({ fixed_port: 5001 }))).toEqual(draft);
  });

  it('creates connection drafts preserving typed numbers and cloned objects', () => {
    expect(emptyConnectionDraft()).toMatchObject({
      type: 'chat',
      context_size: DEFAULT_CONTEXT_SIZE,
      max_concurrency: null,
      options: {},
      provider_config: {},
      scroll: {},
      party: {},
      extra_headers: {},
    });
    const entity = connection();
    const draft = connectionDraftFromEntity(entity);
    expect(draft).toEqual({
      name: 'Test Connection',
      api_id: 'api1',
      type: 'chat',
      model: 'gpt-4o-mini',
      tokenizer: 'cl100k_base',
      context_size: 8192,
      max_concurrency: 2,
      options: { temperature: 0.7 },
      provider_config: { allow: ['openai'], sticky: true },
      scroll: { budget: { reserved: 100 } },
      party: { max_window: 3 },
      extra_headers: { 'X-Conn': 'yes' },
    });
    expect(draft.options).not.toBe(entity.options);
    expect(draft.provider_config).not.toBe(entity.provider_config);
    expect(draftValueFromServer('connection', entity)).toEqual(draft);
    expect(draftValueFromServer('connection', null)).toBeNull();
  });
});

describe('request builders', () => {
  it('builds secret PUT bodies: sends trimmed non-empty account, omits blank account', () => {
    expect(buildSecretPutBody({ name: 'Key', account: '  work  ', value: 'secret-v' })).toEqual({
      value: 'secret-v',
      account: 'work',
    });
    expect(buildSecretPutBody({ name: 'Key', account: '   ', value: 'secret-v' })).toEqual({
      value: 'secret-v',
    });
  });

  it('builds full API create/update payloads including clears and optional fixed_port', () => {
    const draft = apiDraftFromEntity(api({ fixed_port: 5001 }));
    draft.auth_header = '';
    draft.secret_name = '';
    draft.fixed_host = '';
    draft.base_url = ' https://example.test/v1 ';
    const create = buildApiCreateBody(draft);
    expect(create).toEqual({
      name: 'Test API',
      protocol: 'openai',
      base_url: 'https://example.test/v1',
      endpoint_mode: 'api',
      fixed_host: '',
      auth_mode: 'header',
      auth_header: '',
      secret_name: '',
      extra_headers: { 'X-Test': '1' },
      max_concurrency: 4,
      fixed_port: 5001,
    });
    const update = buildApiUpdateBody(draft, 7);
    expect(update).toEqual({
      ...create,
      expected_revision: 7,
    });
    const noPort = buildApiUpdateBody({ ...draft, fixed_port: null }, 8);
    expect('fixed_port' in noPort).toBe(false);
    expect(noPort.expected_revision).toBe(8);
  });

  it('builds full connection create/update payloads and supplies raw blocks on type change', () => {
    const draft = connectionDraftFromEntity(connection());
    draft.type = 'image';
    draft.options = {};
    draft.provider_config = {};
    draft.scroll = {};
    draft.party = {};
    draft.extra_headers = {};
    draft.tokenizer = '';
    const create = buildConnectionCreateBody(draft);
    expect(create).toEqual({
      name: 'Test Connection',
      api_id: 'api1',
      type: 'image',
      model: 'gpt-4o-mini',
      tokenizer: '',
      context_size: 8192,
      max_concurrency: 2,
      options: {},
      provider_config: {},
      scroll: {},
      party: {},
      extra_headers: {},
    });
    const update = buildConnectionUpdateBody(draft, 9);
    expect(update).toEqual({ ...create, expected_revision: 9 });
    expect('options' in update).toBe(true);
    expect('provider_config' in update).toBe(true);
    expect('scroll' in update).toBe(true);
    expect('party' in update).toBe(true);
    expect('extra_headers' in update).toBe(true);
  });
});

describe('scroll cache billing_mode/keepalive typed modes', () => {
  const cacheScroll = {
    budget: { reserved: 100 },
    cache: {
      ttl_secs: 300,
      billing_mode: 'subscription',
      keepalive: 'off',
      override: { profile: 'deepseek-disk' },
    },
  };

  it('round-trips billing_mode/keepalive inside scroll.cache through draft and payloads', () => {
    expect(CONNECTION_SCROLL_CACHE_BILLING_MODES).toEqual(['payg', 'subscription']);
    expect(CONNECTION_SCROLL_CACHE_KEEPALIVE_MODES).toEqual(['auto', 'off']);

    const entity = connection({ scroll: cacheScroll });
    const draft = connectionDraftFromEntity(entity);
    expect(draft.scroll).toEqual(cacheScroll);
    expect(draft.scroll).not.toBe(entity.scroll);
    expect(connectionScrollCacheValue(draft.scroll, 'billing_mode')).toBe('subscription');
    expect(connectionScrollCacheValue(draft.scroll, 'keepalive')).toBe('off');

    expect(buildConnectionCreateBody(draft).scroll).toEqual(cacheScroll);
    expect(buildConnectionUpdateBody(draft, 9).scroll).toEqual(cacheScroll);
  });

  it('treats unset as empty reads and omits empty-string keys on serialize', () => {
    expect(connectionScrollCacheValue({}, 'billing_mode')).toBe('');
    expect(connectionScrollCacheValue(undefined, 'keepalive')).toBe('');
    expect(connectionScrollCacheValue({ cache: 'x' }, 'billing_mode')).toBe('');
    expect(buildConnectionCreateBody(emptyConnectionDraft()).scroll).toEqual({});

    const draft = connectionDraftFromEntity(
      connection({ scroll: { cache: { billing_mode: '', keepalive: 'auto' } } }),
    );
    expect(connectionScrollCacheValue(draft.scroll, 'billing_mode')).toBe('');
    expect(buildConnectionCreateBody(draft).scroll).toEqual({ cache: { keepalive: 'auto' } });
    expect(buildConnectionUpdateBody(draft, 2).scroll).toEqual({ cache: { keepalive: 'auto' } });

    const onlyEmpty = connectionDraftFromEntity(
      connection({ scroll: { cache: { billing_mode: '' } } }),
    );
    expect(buildConnectionCreateBody(onlyEmpty).scroll).toEqual({});
  });

  it('sets and unsets typed modes without dropping sibling cache keys', () => {
    expect(setConnectionScrollCacheValue({}, 'billing_mode', 'payg')).toEqual({
      cache: { billing_mode: 'payg' },
    });
    const withKeepalive = setConnectionScrollCacheValue(
      { cache: { ttl_secs: 60, override: { profile: 'mimo-hybrid' } } },
      'keepalive',
      'off',
    );
    expect(withKeepalive).toEqual({
      cache: { ttl_secs: 60, override: { profile: 'mimo-hybrid' }, keepalive: 'off' },
    });
    expect(setConnectionScrollCacheValue(withKeepalive, 'keepalive', '')).toEqual({
      cache: { ttl_secs: 60, override: { profile: 'mimo-hybrid' } },
    });
    // Unsetting the only cache key prunes the empty cache container.
    expect(setConnectionScrollCacheValue({ cache: { billing_mode: 'payg' } }, 'billing_mode', '')).toEqual(
      {},
    );
    expect(
      setConnectionScrollCacheValue({ budget: { mode: 'simple' } }, 'billing_mode', null),
    ).toEqual({ budget: { mode: 'simple' } });
    // A non-object cache container is replaced by the typed write.
    expect(setConnectionScrollCacheValue({ cache: 'x' }, 'billing_mode', 'payg')).toEqual({
      cache: { billing_mode: 'payg' },
    });
  });

  it('validates billing_mode/keepalive enums inside scroll.cache', () => {
    const valid = connectionDraftFromEntity(connection({ scroll: cacheScroll }));
    expect(validateConnectionDraft(valid)).toEqual([]);
    expect(
      validateConnectionDraft({
        ...valid,
        scroll: { cache: { billing_mode: 'payg', keepalive: 'auto' } },
      }),
    ).toEqual([]);
    // Empty string is the unset sentinel: valid here, omitted on serialize.
    expect(
      validateConnectionDraft({ ...valid, scroll: { cache: { billing_mode: '', keepalive: '' } } }),
    ).toEqual([]);
    expect(
      validateConnectionDraft({ ...valid, scroll: { cache: { billing_mode: 'nope' } } }).map(
        (i) => i.path,
      ),
    ).toEqual(['scroll.cache.billing_mode']);
    expect(
      validateConnectionDraft({ ...valid, scroll: { cache: { keepalive: 'sometimes' } } }).map(
        (i) => i.path,
      ),
    ).toEqual(['scroll.cache.keepalive']);
    expect(
      validateConnectionDraft({ ...valid, scroll: { cache: { billing_mode: 1 } } }).map(
        (i) => i.path,
      ),
    ).toEqual(['scroll.cache.billing_mode']);
    expect(
      validateConnectionDraft({ ...valid, scroll: { cache: { keepalive: null } } }).map(
        (i) => i.path,
      ),
    ).toEqual(['scroll.cache.keepalive']);
    expect(validateConnectionDraft({ ...valid, scroll: { cache: 'x' } }).map((i) => i.path)).toEqual(
      ['scroll'],
    );
    // Raw invalid values stay readable so the editor can surface the error.
    expect(connectionScrollCacheValue({ cache: { billing_mode: 'nope' } }, 'billing_mode')).toBe(
      'nope',
    );
  });
});

describe('validation', () => {
  it('validates secret drafts: create name/duplicate, value required on create or replace', () => {
    expect(
      validateSecretDraft({ name: '', account: '', value: '' }, { creating: true }).map((i) => i.path),
    ).toEqual(['name', 'value']);
    expect(
      validateSecretDraft({ name: 'Key', account: '', value: '' }, { creating: true }).map((i) => i.path),
    ).toEqual(['value']);
    expect(
      validateSecretDraft(
        { name: 'Key', account: '', value: 'x' },
        { creating: true, existingNames: ['Key', 'Other'] },
      ),
    ).toEqual([{ path: 'name', message: 'Secret "Key" already exists.' }]);
    expect(
      validateSecretDraft(
        { name: 'Key', account: '', value: 'x' },
        { creating: true, existingNames: ['Other'] },
      ),
    ).toEqual([]);
    expect(
      validateSecretDraft({ name: '', account: '', value: 'new-value' }, { creating: false }),
    ).toEqual([]);
    expect(
      validateSecretDraft(
        { name: 'Key', account: 'a', value: '   ' },
        { creating: false, replacing: true },
      ).map((i) => i.path),
    ).toEqual(['value']);
    // An untouched stored secret never asks for its value again.
    expect(validateSecretDraft({ name: 'Key', account: 'a', value: '' }, { creating: false })).toEqual([]);
  });

  it('validates API drafts including protocol, endpoint mode, auth, secret refs, concurrency, headers', () => {
    const valid = apiDraftFromEntity(api({ fixed_port: 5001 }));
    valid.endpoint_mode = 'api';
    expect(validateApiDraft(valid)).toEqual([]);
    const empty = emptyApiDraft();
    const emptyPaths = validateApiDraft(empty).map((issue) => issue.path);
    expect(emptyPaths).toEqual(expect.arrayContaining(['name', 'base_url']));
    // Creation drafts carry the shared max_concurrency default, so an
    // untouched empty draft is not flagged for it (explicit null/0 still is).
    expect(emptyPaths).not.toContain('max_concurrency');
    expect(validateApiDraft({ ...valid, protocol: 'bogus' }).map((i) => i.path)).toEqual(['protocol']);
    expect(validateApiDraft({ ...valid, endpoint_mode: 'bogus' }).map((i) => i.path)).toEqual([
      'endpoint_mode',
    ]);
    expect(validateApiDraft({ ...valid, base_url: 'ftp://x' }).map((i) => i.path)).toEqual([
      'base_url',
    ]);
    const fixed = {
      ...valid,
      endpoint_mode: 'fixed',
      fixed_host: '127.0.0.1',
      fixed_port: 5001,
    };
    expect(validateApiDraft(fixed)).toEqual([]);
    expect(validateApiDraft({ ...fixed, fixed_host: '  ' }).map((i) => i.path)).toEqual(['fixed_host']);
    expect(validateApiDraft({ ...fixed, fixed_port: null }).map((i) => i.path)).toEqual(['fixed_port']);
    expect(validateApiDraft({ ...fixed, fixed_port: 0 }).map((i) => i.path)).toEqual(['fixed_port']);
    expect(validateApiDraft({ ...fixed, fixed_port: 70000 }).map((i) => i.path)).toEqual([
      'fixed_port',
    ]);
    expect(validateApiDraft({ ...fixed, fixed_port: 12.5 }).map((i) => i.path)).toEqual(['fixed_port']);
    expect(validateApiDraft({ ...valid, auth_mode: 'header', auth_header: ' ' }).map((i) => i.path)).toEqual([
      'auth_header',
    ]);
    expect(validateApiDraft({ ...valid, auth_mode: 'bogus' }).map((i) => i.path)).toEqual(['auth_mode']);
    expect(
      validateApiDraft(valid, { secretNames: ['Other'] }).map((issue) => issue.path),
    ).toEqual(['secret_name']);
    expect(validateApiDraft(valid, { secretNames: ['Key'] })).toEqual([]);
    expect(validateApiDraft({ ...valid, secret_name: '' }, { secretNames: [] })).toEqual([]);
    expect(validateApiDraft({ ...valid, max_concurrency: -1 }).map((i) => i.path)).toEqual([
      'max_concurrency',
    ]);
    expect(validateApiDraft({ ...valid, max_concurrency: 2.5 }).map((i) => i.path)).toEqual([
      'max_concurrency',
    ]);
    expect(validateApiDraft({ ...valid, max_concurrency: null }).map((i) => i.path)).toEqual([]);
    expect(validateApiDraft({ ...valid, extra_headers: [] as never }).map((i) => i.path)).toEqual([
      'extra_headers',
    ]);
    expect(
      validateApiDraft({ ...valid, extra_headers: { X: 1 } as never }).map((i) => i.path),
    ).toEqual(['extra_headers']);
    expect(
      validateApiDraft({ ...valid, extra_headers: { ' ': 'v' } }).map((i) => i.path),
    ).toEqual(['extra_headers']);
    expect(API_PROTOCOLS).toContain(valid.protocol);
  });

  it('validates connection drafts including api binding, tokenizer, numbers, and maps', () => {
    const valid = connectionDraftFromEntity(connection());
    expect(validateConnectionDraft(valid)).toEqual([]);
    const emptyConnectionPaths = validateConnectionDraft(emptyConnectionDraft()).map(
      (i) => i.path,
    );
    expect(emptyConnectionPaths).toEqual(
      expect.arrayContaining(['name', 'api_id', 'model']),
    );
    expect(emptyConnectionPaths).not.toContain('max_concurrency');
    const apis = [{ id: 'api1' }];
    expect(validateConnectionDraft(valid, { apis })).toEqual([]);
    expect(
      validateConnectionDraft({ ...valid, api_id: 'missing' }, { apis }).map((i) => i.path),
    ).toEqual(['api_id']);
    expect(validateConnectionDraft({ ...valid, type: 'audio' }).map((i) => i.path)).toEqual([
      'type',
    ]);
    expect(validateConnectionDraft({ ...valid, tokenizer: 'bad token!' }).map((i) => i.path)).toEqual([
      'tokenizer',
    ]);
    expect(
      validateConnectionDraft({ ...valid, tokenizer: 'a'.repeat(65) }).map((i) => i.path),
    ).toEqual(['tokenizer']);
    expect(validateConnectionDraft({ ...valid, tokenizer: '' })).toEqual([]);
    expect(validateConnectionDraft({ ...valid, context_size: 0 }).map((i) => i.path)).toEqual([
      'context_size',
    ]);
    expect(validateConnectionDraft({ ...valid, context_size: null }).map((i) => i.path)).toEqual([
      'context_size',
    ]);
    expect(validateConnectionDraft({ ...valid, max_concurrency: -1 }).map((i) => i.path)).toEqual([
      'max_concurrency',
    ]);
    expect(
      validateConnectionDraft({ ...valid, options: [] as never }).map((i) => i.path),
    ).toEqual(['options']);
    expect(
      validateConnectionDraft({ ...valid, provider_config: 'x' as never }).map((i) => i.path),
    ).toEqual(['provider_config']);
    expect(
      validateConnectionDraft({ ...valid, scroll: [] as never }).map((i) => i.path),
    ).toEqual(['scroll']);
    expect(
      validateConnectionDraft({ ...valid, party: [] as never }).map((i) => i.path),
    ).toEqual(['party']);
    expect(
      validateConnectionDraft({ ...valid, extra_headers: { A: 1 } as never }).map((i) => i.path),
    ).toEqual(['extra_headers']);
    // Strict option keys remain server-owned; unknown keys pass client validation.
    expect(validateConnectionDraft({ ...valid, options: { anything: true } })).toEqual([]);
  });
});

describe('effective concurrency', () => {
  it('returns the min of valid positive caps with source and label', () => {
    expect(effectiveConcurrency(4, 2)).toMatchObject({
      value: 2,
      source: 'both',
    });
    expect(effectiveConcurrency(4, 2).label).toContain('min of API 4 and connection 2');
    expect(effectiveConcurrency(2, 8)).toMatchObject({ value: 2, source: 'both' });
    expect(effectiveConcurrency(4, null)).toMatchObject({ value: 4, source: 'api' });
    expect(effectiveConcurrency(4, null).label).toContain('from API');
    expect(effectiveConcurrency(null, 3)).toMatchObject({ value: 3, source: 'connection' });
    expect(effectiveConcurrency(undefined, undefined)).toMatchObject({
      value: null,
      source: 'none',
    });
    expect(effectiveConcurrency(0, -1)).toMatchObject({ value: null, source: 'none' });
    expect(effectiveConcurrency(0, 2)).toMatchObject({ value: 2, source: 'connection' });
    expect(effectiveConcurrency(3, 3)).toMatchObject({ value: 3, source: 'both' });
  });
});

describe('display helpers', () => {
  it('describes connection test results', () => {
    expect(describeConnectionTest({ ok: true, latency_ms: 42.2 })).toBe(
      'Connection succeeded in 42 ms',
    );
    expect(describeConnectionTest({ ok: false, error: 'denied', latency_ms: 10 })).toBe('denied');
    const failed = { ok: false, latency_ms: 10 } as TestConnectionResponse;
    expect(describeConnectionTest(failed)).toBe('Connection test failed');
    expect(describeConnectionTest(null)).toBe('');
    expect(describeConnectionTest(undefined)).toBe('');
  });

  it('summarizes API endpoint and display name', () => {
    expect(apiDisplayName(api())).toBe('Test API');
    expect(apiDisplayName(api({ name: '   ' }))).toBe('https://api.openai.com/v1');
    expect(apiDisplayName(null)).toBe('api');
    expect(apiEndpointSummary(api({ endpoint_mode: 'fixed', fixed_host: '127.0.0.1', fixed_port: 5001 }))).toBe(
      '127.0.0.1:5001',
    );
    expect(apiEndpointSummary(api({ base_url: 'http://localhost:1234' }))).toBe(
      'http://localhost:1234',
    );
    expect(apiEndpointSummary(api({ base_url: '  ' }))).toBe('api');
    expect(apiEndpointSummary(null)).toBe('api');
  });

  it('builds connection summary and option labels', () => {
    const conn = connection();
    expect(connectionOptionLabel(conn)).toBe('Test Connection (gpt-4o-mini)');
    expect(connectionOptionLabel({ name: 'Only name' })).toBe('Only name');
    expect(connectionOptionLabel({ model: 'model-only' })).toBe('model-only');
    expect(connectionOptionLabel({ id: 'id-only' })).toBe('id-only');
    expect(connectionOptionLabel(null)).toBe('');
    expect(connectionSummary(conn)).toBe(
      'Test Connection - chat - gpt-4o-mini - 8192 ctx - tokenizer cl100k_base - effective concurrency 2',
    );
    // Effective concurrency is the min of the linked API cap and the
    // connection cap; with no positive cap on either side it is omitted.
    expect(connectionSummary({ ...conn, api_max_concurrency: 4 })).toContain(
      'effective concurrency 2',
    );
    expect(connectionSummary({ ...conn, max_concurrency: 10, api_max_concurrency: 4 })).toContain(
      'effective concurrency 4',
    );
    expect(
      connectionSummary({ name: 'No cap', max_concurrency: 0, api_max_concurrency: 0 }),
    ).not.toContain('concurrency');
    expect(connectionSummary(null)).toBe('');
  });
});

describe('cache grouping (view-only)', () => {
  it('groups connections by server cache_identity preserving first-seen order', () => {
    const connections = [
      connection({ id: 'c1', cache_identity: 'cache-a' }),
      connection({ id: 'c2', cache_identity: 'cache-b' }),
      connection({ id: 'c3', cache_identity: 'cache-a' }),
    ];
    const result = groupConnectionsByCache(connections);
    expect(result.grouped).toBe(true);
    expect(result.count).toBe(2);
    expect(result.error).toBeNull();
    expect(result.groups.map((group) => group.identity)).toEqual(['cache-a', 'cache-b']);
    expect(result.groups[0]?.connections.map((c) => c.id)).toEqual(['c1', 'c3']);
    expect(result.groups[0]?.label).toContain('2 connections');
    expect(result.groups[1]?.connections.map((c) => c.id)).toEqual(['c2']);
  });

  it('returns an ungrouped fallback with inline error on missing/empty identity or error', () => {
    const connections = [
      connection({ id: 'c1', cache_identity: 'cache-a' }),
      connection({ id: 'c2', cache_identity: '   ' }),
    ];
    const missing = groupConnectionsByCache(connections);
    expect(missing).toMatchObject({ count: 0, grouped: false });
    expect(missing.error).toContain('1 connection missing cache identity');
    expect(missing.groups).toHaveLength(1);
    expect(missing.groups[0]?.identity).toBe('');
    expect(missing.groups[0]?.connections.map((c) => c.id)).toEqual(['c1', 'c2']);

    const injected = groupConnectionsByCache([connection()], { error: 'list offline' });
    expect(injected).toMatchObject({ count: 0, grouped: false, error: 'list offline' });
    expect(injected.groups[0]?.connections).toHaveLength(1);

    const empty = groupConnectionsByCache([]);
    expect(empty).toEqual({ groups: [], count: 0, grouped: true, error: null });

    const omitted = groupConnectionsByCache([connection({ cache_identity: undefined })]);
    expect(omitted.grouped).toBe(false);
    expect(omitted.count).toBe(0);
    expect(omitted.error).toContain('missing cache identity');
  });
});

describe('filtering', () => {
  it('filters secrets by case-insensitive search and account, empty opts return all', () => {
    const secrets = [
      secret({ name: 'OpenAI Key', account: 'Work' }),
      secret({ name: 'Local', account: 'personal' }),
    ];
    expect(filterSecrets(secrets)).toEqual(secrets);
    expect(filterSecrets(secrets, { search: 'openai' }).map((s) => s.name)).toEqual(['OpenAI Key']);
    expect(filterSecrets(secrets, { search: 'PERSONAL' }).map((s) => s.name)).toEqual(['Local']);
    expect(filterSecrets(secrets, { account: 'work' }).map((s) => s.name)).toEqual(['OpenAI Key']);
    expect(filterSecrets(secrets, { search: 'key', account: 'work' }).map((s) => s.name)).toEqual([
      'OpenAI Key',
    ]);
    expect(filterSecrets(null, { search: 'x' })).toEqual([]);
  });

  it('filters APIs by search and case-insensitive protocol', () => {
    const apis = [
      api({ id: 'a1', name: 'OpenAI Primary', protocol: 'openai' }),
      api({ id: 'a2', name: 'Kobold Local', protocol: 'koboldcpp', base_url: 'http://localhost:5001/v1' }),
    ];
    expect(filterApis(apis, { search: 'local' }).map((a) => a.id)).toEqual(['a2']);
    expect(filterApis(apis, { search: 'api.openai.com' }).map((a) => a.id)).toEqual(['a1']);
    expect(filterApis(apis, { protocol: 'OPENAI' }).map((a) => a.id)).toEqual(['a1']);
    expect(filterApis(apis, { search: 'local', protocol: 'koboldcpp' }).map((a) => a.id)).toEqual(['a2']);
    expect(filterApis(apis)).toEqual(apis);
  });

  it('filters connections by search and type', () => {
    const connections = [
      connection({ id: 'c1', name: 'Story Chat', type: 'chat', model: 'gpt-4o' }),
      connection({ id: 'c2', name: 'Illustrator', type: 'image', model: 'flux', tokenizer: 'clip' }),
    ];
    expect(filterConnections(connections, { search: 'flux' }).map((c) => c.id)).toEqual(['c2']);
    expect(filterConnections(connections, { search: 'Gpt' }).map((c) => c.id)).toEqual(['c1']);
    expect(filterConnections(connections, { type: 'IMAGE' }).map((c) => c.id)).toEqual(['c2']);
    expect(filterConnections(connections, { search: 'c1' }).map((c) => c.id)).toEqual(['c1']);
    expect(filterConnections(connections, { search: 'api1' }).map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(filterConnections(null)).toEqual([]);
  });

  it('exposes synthetic new entity ids', () => {
    expect(CONNECTION_NEW_ENTITY_IDS).toEqual({
      secret: 'secret:__new__',
      api: 'api:__new__',
      connection: 'connection:__new__',
    });
    expect(connectionNewEntityId('api')).toBe('api:__new__');
  });
});

describe('provider base URL presets', () => {
  it('prefills fixed-address providers and keeps a typed URL', () => {
    expect(baseUrlForProtocol('openrouter', '')).toBe('https://openrouter.ai/api/v1');
    expect(baseUrlForProtocol('nanogpt', 'https://openrouter.ai/api/v1')).toBe('https://api.nano-gpt.com');
    expect(baseUrlForProtocol('openai', 'https://api.nano-gpt.com')).toBe('');
    expect(baseUrlForProtocol('nanogpt', 'http://my-proxy:5000')).toBe('http://my-proxy:5000');
  });
});
