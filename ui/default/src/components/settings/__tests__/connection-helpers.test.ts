import { describe, expect, it } from 'vitest';
import type { APIDTO, ConnectionDTO, SecretDTO } from '@/contracts/wire.generated';
import {
  buildApiCreate,
  buildApiPatch,
  buildConnectionCreate,
  buildConnectionPatch,
  buildSecretPut,
  connectionRoleFit,
  createApiDraft,
  createConnectionDraft,
  createSecretDraft,
  describeConnectionTest,
  effectiveConcurrency,
  modelContextWindow,
  parseExtraHeaders,
  roleConnectionOptions,
  validateApiDraft,
  validateConnectionDraft,
  validateSecretDraft,
} from '../connection-helpers';

function connection(overrides: Partial<ConnectionDTO> = {}): ConnectionDTO {
  return {
    id: 'conn1',
    name: 'Chat Fast',
    api_id: 'api1',
    type: 'chat',
    model: 'gpt-4o-mini',
    tokenizer: '',
    context_size: 8192,
    max_concurrency: 2,
    options: { temperature: 0.8 },
    provider_config: {},
    extra_headers: {},
    scroll: {},
    party: {},
    cache_hints: {},
    created_at: 1,
    updated_at: 2,
    revision: 1,
    ...overrides,
  };
}

function api(overrides: Partial<APIDTO> = {}): APIDTO {
  return {
    id: 'api1',
    protocol: 'openai',
    base_url: 'https://api.openai.com/v1',
    endpoint_mode: 'api',
    fixed_host: '',
    fixed_port: 0,
    auth_mode: 'bearer',
    auth_header: '',
    secret_name: 'sec1',
    extra_headers: {},
    max_concurrency: 4,
    created_at: 1,
    updated_at: 2,
    revision: 1,
    ...overrides,
  };
}

describe('secret helpers', () => {
  it('never prefills values and builds put bodies', () => {
    const secret: SecretDTO = {
      name: 'Key',
      account: 'acct',
      created_at: 1,
      updated_at: 2,
      revision: 1,
    };
    const draft = createSecretDraft(secret);
    expect(draft.value).toBe('');
    expect(draft.name).toBe('Key');
    expect(draft.account).toBe('acct');

    expect(validateSecretDraft(createSecretDraft(), true).map((issue) => issue.path)).toEqual([
      'name',
      'value',
    ]);
    expect(validateSecretDraft(createSecretDraft(secret), false).map((issue) => issue.path)).toEqual([
      'value',
    ]);
    expect(validateSecretDraft({ name: 'Key', account: '', value: 'v' }, true)).toEqual([]);

    const filled = { ...draft, value: 'new-secret' };
    expect(buildSecretPut(filled)).toEqual({ value: 'new-secret', account: 'acct' });
    expect(buildSecretPut({ ...filled, account: '  ' })).toEqual({ value: 'new-secret' });
  });
});

describe('API draft helpers', () => {
  it('validates protocol/endpoint/auth/secret/headers/concurrency', () => {
    const emptyIssues = validateApiDraft(createApiDraft()).map((issue) => issue.path);
    expect(emptyIssues).toContain('base_url');
    expect(emptyIssues).toContain('max_concurrency');

    const fixed = { ...createApiDraft(), endpoint_mode: 'fixed', fixed_host: '' };
    expect(validateApiDraft(fixed).some((issue) => issue.path === 'fixed_host')).toBe(true);
    expect(
      validateApiDraft({ ...fixed, fixed_host: '127.0.0.1', fixed_port: '70000' }).some(
        (issue) => issue.path === 'fixed_port',
      ),
    ).toBe(true);

    const header = { ...createApiDraft(), base_url: 'http://x', max_concurrency: '2', auth_mode: 'header' };
    expect(validateApiDraft(header).some((issue) => issue.path === 'auth_header')).toBe(true);

    const badHeaders = { ...createApiDraft(api()), extra_headers_json: '{"X-Thing": 3}' };
    expect(validateApiDraft(badHeaders).some((issue) => issue.path === 'extra_headers_json')).toBe(true);

    const badConc = { ...createApiDraft(api()), max_concurrency: '0' };
    expect(validateApiDraft(badConc).some((issue) => issue.path === 'max_concurrency')).toBe(true);

    const valid = createApiDraft(api());
    expect(validateApiDraft(valid)).toEqual([]);
  });

  it('builds create bodies and minimal patches', () => {
    const withExtras = api({ extra_headers: { 'X-A': '1' } });
    const draft = createApiDraft(withExtras);
    const create = buildApiCreate(draft);
    expect(create.protocol).toBe('openai');
    expect(create.extra_headers).toEqual({ 'X-A': '1' });
    expect(create.secret_name).toBe('sec1');

    expect(buildApiPatch(draft, withExtras)).toEqual({});

    const changed = { ...draft, base_url: 'https://other/v1', secret_name: '' };
    const patch = buildApiPatch(changed, withExtras);
    expect(patch.base_url).toBe('https://other/v1');
    expect(patch.secret_name).toBeNull();
    expect('protocol' in patch).toBe(false);
  });

  it('parses extra headers strictly as string values', () => {
    expect(parseExtraHeaders('')).toEqual({ ok: true, value: {} });
    expect(parseExtraHeaders('{"A":"b"}')).toEqual({ ok: true, value: { A: 'b' } });
    expect(parseExtraHeaders('[]').ok).toBe(false);
    expect(parseExtraHeaders('{"A":1}').ok).toBe(false);
    expect(parseExtraHeaders('{bad').ok).toBe(false);
  });
});

describe('connection draft helpers', () => {
  it('requires name, API, model, and explicit positive context size/concurrency', () => {
    const empty = createConnectionDraft();
    const paths = validateConnectionDraft(empty).map((issue) => issue.path);
    expect(paths).toContain('name');
    expect(paths).toContain('api_id');
    expect(paths).toContain('model');
    expect(paths).toContain('context_size');
    expect(paths).toContain('max_concurrency');

    for (const bad of ['', '0', '-1', 'abc', '12.5']) {
      const issues = validateConnectionDraft({ ...empty, name: 'C', api_id: 'api1', model: 'm', max_concurrency: '2', context_size: bad });
      expect(issues.some((issue) => issue.path === 'context_size')).toBe(true);
    }
    expect(
      validateConnectionDraft({ ...empty, name: 'C', api_id: 'api1', model: 'm', max_concurrency: '2', context_size: '8192' }),
    ).toEqual([]);
  });

  it('validates JSON option blocks and concurrency', () => {
    const base = { ...createConnectionDraft(connection()), api_id: 'api1' };
    expect(validateConnectionDraft(base)).toEqual([]);
    expect(
      validateConnectionDraft({ ...base, max_concurrency: '0' }).some((issue) => issue.path === 'max_concurrency'),
    ).toBe(true);
    expect(
      validateConnectionDraft({ ...base, provider_config_json: '[1]' }).some((issue) => issue.path === 'provider_config_json'),
    ).toBe(true);
    expect(
      validateConnectionDraft({ ...base, extra_headers_json: '{"A":1}' }).some((issue) => issue.path === 'extra_headers_json'),
    ).toBe(true);
  });

  it('builds create bodies and minimal patches', () => {
    const conn = connection();
    const draft = createConnectionDraft(conn);
    expect(validateConnectionDraft(draft)).toEqual([]);
    const body = buildConnectionCreate(draft);
    expect(body.context_size).toBe(8192);
    expect(body.max_concurrency).toBe(2);
    expect(body.options).toEqual({ temperature: 0.8 });
    expect(body.provider_config).toEqual({});
    expect(body.name).toBe('Chat Fast');

    expect(buildConnectionPatch(draft, conn)).toEqual({});

    const changed = {
      ...draft,
      model: 'gpt-4o',
      context_size: '32768',
      options_json: '{"temperature": 0.5}',
    };
    const patch = buildConnectionPatch(changed, conn);
    expect(patch.model).toBe('gpt-4o');
    expect(patch.context_size).toBe(32768);
    expect(patch.options).toEqual({ temperature: 0.5 });
    expect('api_id' in patch).toBe(false);
  });

  it('computes effective concurrency as min(API, connection)', () => {
    expect(effectiveConcurrency({ max_concurrency: 4 }, { max_concurrency: 2 })).toMatchObject({
      value: 2,
      source: 'both',
    });
    expect(effectiveConcurrency({ max_concurrency: 2 }, { max_concurrency: 8 })).toMatchObject({
      value: 2,
      source: 'both',
    });
    expect(effectiveConcurrency({ max_concurrency: 4 }, null)).toMatchObject({ value: 4, source: 'api' });
    expect(effectiveConcurrency(null, { max_concurrency: 3 })).toMatchObject({
      value: 3,
      source: 'connection',
    });
    expect(effectiveConcurrency({ max_concurrency: 0 }, { max_concurrency: null })).toMatchObject({
      value: null,
      source: 'none',
    });
  });

  it('reads model context window and formats test results', () => {
    expect(modelContextWindow({ entry: { context_window: 8192 }, found: true, warnings: [] })).toBe(8192);
    expect(modelContextWindow({ context_window: 4096 })).toBe(4096);
    expect(modelContextWindow({ context_window: 0 })).toBeNull();
    expect(modelContextWindow(null)).toBeNull();
    expect(describeConnectionTest({ ok: true, latency_ms: 42.2 })).toContain('Connection succeeded');
    expect(describeConnectionTest({ ok: false, error: 'denied', latency_ms: 10 })).toContain('denied');
    expect(describeConnectionTest({ ok: false, latency_ms: 10 })).toContain('Connection test failed');
  });
});

describe('connection role type helpers', () => {
  it('classifies image and chat connection types by role', () => {
    const textConn = { type: 'chat' };
    const imageConn = { type: 'image' };
    const unknownConn = { type: '' };
    expect(connectionRoleFit(textConn, 'party.role.response_connection_id')).toBe('ok');
    expect(connectionRoleFit(textConn, 'image.connection_id')).toBe('incompatible');
    expect(connectionRoleFit(textConn, 'image.text_connection_id')).toBe('ok');
    expect(connectionRoleFit(imageConn, 'image.text_connection_id')).toBe('incompatible');
    expect(connectionRoleFit(imageConn, 'image.connection_id')).toBe('ok');
    expect(connectionRoleFit(imageConn, 'party.role.generation_connection_id')).toBe('incompatible');
    expect(connectionRoleFit(unknownConn, 'image.connection_id')).toBe('unknown');
    expect(connectionRoleFit(unknownConn, 'guided.connection_id')).toBe('unknown');
  });

  it('filters incompatible connections but keeps the assigned one', () => {
    const connections = [
      { id: 'c1', name: 'Chat', type: 'chat' },
      { id: 'c2', name: 'Image', type: 'image' },
    ];
    const imageOptions = roleConnectionOptions(connections, 'image.connection_id');
    expect(imageOptions.map((option) => option.value)).toEqual(['c2']);
    const assigned = roleConnectionOptions(connections, 'image.connection_id', 'c1');
    expect(assigned.map((option) => option.value)).toEqual(['c1', 'c2']);
    const chatOptions = roleConnectionOptions(connections, 'guided.connection_id');
    expect(chatOptions.map((option) => option.value)).toEqual(['c1']);
  });
});
