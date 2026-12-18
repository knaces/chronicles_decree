import { describe, expect, it } from 'vitest';
import type { APIDTO, ConnectionDTO, SecretDTO } from '@/contracts/wire.generated';
import {
  BASE_URL_ERROR,
  CONNECTION_LOCKED_REASON,
  CONNECTION_ROLE_DEFS,
  apiDisplayName,
  apiEndpointSummary,
  assignedRoleLabels,
  baseUrlSchemeHint,
  buildApiCreate,
  buildApiPatch,
  buildConnectionCreate,
  buildConnectionPatch,
  buildRolePatch,
  buildSecretPut,
  cacheGroupingAvailable,
  chatConnectionLabel,
  connectionDeepLink,
  connectionIdFromQuery,
  connectionRoleFit,
  createApiDraft,
  createConnectionDraft,
  createRoleDraft,
  createSecretDraft,
  describeConnectionTest,
  draftNumberText,
  draftNumberValue,
  effectiveConcurrency,
  groupConnectionsByCache,
  isValidHttpUrl,
  modelContextWindow,
  parseExtraHeaders,
  quickSwitchOptions,
  resolveChatConnection,
  roleAssignmentPatch,
  roleConnectionOptions,
  summarizeJsonObject,
  validateApiDraft,
  validateConnectionDraft,
  validateRoleDraft,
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
    created_at: 1,
    updated_at: 2,
    revision: 1,
    ...overrides,
  };
}

function api(overrides: Partial<APIDTO> = {}): APIDTO {
  return {
    id: 'api1',
    name: 'Test API',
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
  it('validates name/protocol/endpoint/auth/secret/headers/concurrency', () => {
    const emptyIssues = validateApiDraft(createApiDraft()).map((issue) => issue.path);
    expect(emptyIssues).toContain('name');
    expect(emptyIssues).toContain('base_url');
    expect(emptyIssues).toContain('max_concurrency');

    const fixed = { ...createApiDraft(api()), endpoint_mode: 'fixed', fixed_host: '' };
    expect(validateApiDraft(fixed).some((issue) => issue.path === 'fixed_host')).toBe(true);
    expect(validateApiDraft(fixed).some((issue) => issue.path === 'fixed_port')).toBe(true);
    expect(
      validateApiDraft({ ...fixed, fixed_host: '127.0.0.1', fixed_port: '70000' }).some(
        (issue) => issue.path === 'fixed_port',
      ),
    ).toBe(true);

    const header = {
      ...createApiDraft(api()),
      base_url: 'http://x',
      max_concurrency: '2',
      auth_mode: 'header',
    };
    expect(validateApiDraft(header).some((issue) => issue.path === 'auth_header')).toBe(true);

    const badHeaders = { ...createApiDraft(api()), extra_headers_json: '{"X-Thing": 3}' };
    expect(validateApiDraft(badHeaders).some((issue) => issue.path === 'extra_headers_json')).toBe(true);

    const badConc = { ...createApiDraft(api()), max_concurrency: '0' };
    expect(validateApiDraft(badConc).some((issue) => issue.path === 'max_concurrency')).toBe(true);

    const blankName = { ...createApiDraft(api()), name: '   ' };
    expect(validateApiDraft(blankName).some((issue) => issue.path === 'name')).toBe(true);

    const valid = createApiDraft(api());
    expect(validateApiDraft(valid)).toEqual([]);
  });

  it('validates base URL scheme/host and exposes a missing-scheme hint', () => {
    const baseDraft = createApiDraft(api());
    for (const bad of ['not-a-url', '127.0.0.1:8080', 'ftp://api.example/v1', 'http://']) {
      const issue = validateApiDraft({ ...baseDraft, base_url: bad }).find(
        (entry) => entry.path === 'base_url',
      );
      expect(issue?.message).toBe(BASE_URL_ERROR);
      expect(isValidHttpUrl(bad)).toBe(false);
    }
    for (const good of ['http://x', 'https://api.example.com/v1', 'http://127.0.0.1:1234/v1']) {
      expect(validateApiDraft({ ...baseDraft, base_url: good })).toEqual([]);
      expect(isValidHttpUrl(good)).toBe(true);
    }
    expect(baseUrlSchemeHint('127.0.0.1:8080/v1')).toContain('http://127.0.0.1:8080/v1');
    expect(baseUrlSchemeHint('localhost:1234')).toContain('http://localhost:1234');
    expect(baseUrlSchemeHint('https://api.example.com/v1')).toBeNull();
    expect(baseUrlSchemeHint('not-a-url')).toBeNull();
  });

  it('builds create bodies and minimal patches', () => {
    const withExtras = api({ extra_headers: { 'X-A': '1' } });
    const draft = createApiDraft(withExtras);
    const create = buildApiCreate(draft);
    expect(create.name).toBe('Test API');
    expect(create.protocol).toBe('openai');
    expect(create.extra_headers).toEqual({ 'X-A': '1' });
    expect(create.secret_name).toBe('sec1');

    expect(buildApiPatch(draft, withExtras)).toEqual({});

    const changed = { ...draft, base_url: 'https://other/v1', secret_name: '' };
    const patch = buildApiPatch(changed, withExtras);
    expect(patch.base_url).toBe('https://other/v1');
    expect(patch.secret_name).toBeNull();
    expect('protocol' in patch).toBe(false);

    const renamed = { ...draft, name: 'Renamed API' };
    expect(buildApiPatch(renamed, withExtras).name).toBe('Renamed API');
  });

  it('formats API display names/endpoints and JSON summaries', () => {
    expect(apiDisplayName(api())).toBe('Test API');
    expect(apiDisplayName({ ...api(), name: '   ' })).toBe('https://api.openai.com/v1');
    expect(apiDisplayName(null)).toBe('api');
    expect(apiEndpointSummary(api({ endpoint_mode: 'fixed', fixed_host: '127.0.0.1', fixed_port: 5001 }))).toBe(
      '127.0.0.1:5001',
    );
    expect(apiEndpointSummary(null)).toBe('api');
    expect(summarizeJsonObject({})).toBe('Defaults');
    expect(summarizeJsonObject({ temperature: 0.7 })).toBe('{"temperature":0.7}');
  });

  it('converts numeric drafts without stringly typed inputs', () => {
    expect(draftNumberValue('')).toBeNull();
    expect(draftNumberValue('  ')).toBeNull();
    expect(draftNumberValue('abc')).toBeNull();
    expect(draftNumberValue('8192')).toBe(8192);
    expect(draftNumberValue('-1')).toBe(-1);
    expect(draftNumberText(8192)).toBe('8192');
    expect(draftNumberText(0)).toBe('0');
    expect(draftNumberText(null)).toBe('');
    expect(draftNumberText(undefined)).toBe('');
    expect(draftNumberText(' 42 ')).toBe('42');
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
    expect(connectionRoleFit({ type: 'chat' }, 'chat.connection_id')).toBe('ok');
    expect(connectionRoleFit({ type: 'image' }, 'chat.connection_id')).toBe('incompatible');
    expect(CONNECTION_ROLE_DEFS[0]?.value).toBe('chat.connection_id');
    expect(CONNECTION_ROLE_DEFS.some((role) => role.pair && role.value.startsWith('party.role.'))).toBe(true);
  });

  it('validates and builds party role pair patches written together', () => {
    const empty = createRoleDraft(null);
    const draft = { ...empty, 'party.role.response_connection_id': 'c1' };
    expect(validateRoleDraft(draft).some((issue) => issue.path === 'party.role')).toBe(true);
    expect(
      validateRoleDraft({ ...draft, 'party.role.generation_connection_id': 'c2' }),
    ).toEqual([]);
    expect(buildRolePatch(empty, draft)).toEqual({
      'party.role.response_connection_id': 'c1',
      'party.role.generation_connection_id': null,
    });
    expect(buildRolePatch(empty, { ...draft, 'party.role.generation_connection_id': 'c2' })).toEqual({
      'party.role.response_connection_id': 'c1',
      'party.role.generation_connection_id': 'c2',
    });
    expect(roleAssignmentPatch('party.role.generation_connection_id', 'c1')).toEqual({
      'party.role.response_connection_id': 'c1',
      'party.role.generation_connection_id': 'c1',
    });
    expect(roleAssignmentPatch('chat.connection_id', null)).toEqual({ 'chat.connection_id': null });
  });

  it('summarizes assigned role labels and cache toggle availability', () => {
    const roles = {
      'chat.connection_id': 'c1',
      'party.role.response_connection_id': 'c2',
      'party.role.generation_connection_id': 'c2',
      'image.connection_id': 'c3',
      'image.text_connection_id': null,
      'guided.connection_id': 'c1',
    };
    expect(assignedRoleLabels('c1', roles)).toEqual(['Normal chat', 'Guided']);
    expect(assignedRoleLabels('c2', roles)).toEqual(['Party text (pair)']);
    expect(assignedRoleLabels('c3', roles)).toEqual(['Image']);
    expect(assignedRoleLabels('c4', roles)).toEqual([]);
    expect(assignedRoleLabels('c1', null)).toEqual([]);

    const apiRow = api();
    const secret: SecretDTO = { name: 'sec1', account: 'acct', created_at: 1, updated_at: 2, revision: 1 };
    const con = { ...connection({ api_id: 'api1', model: 'gpt-x' }), cache_identity: 'id-1' };
    const grouped = groupConnectionsByCache([con], [apiRow], [secret]);
    expect(cacheGroupingAvailable(grouped, 1)).toBe(true);
    expect(cacheGroupingAvailable(grouped, 0)).toBe(false);
    const missing = groupConnectionsByCache([connection()], [apiRow], [secret]);
    expect(cacheGroupingAvailable(missing, 1)).toBe(false);
    const empty = groupConnectionsByCache([], [apiRow], [secret]);
    expect(cacheGroupingAvailable(empty, 0)).toBe(false);
  });

  it('groups connections by cache identity and falls back ungrouped on stale data', () => {
    const apiRow = api();
    const secret: SecretDTO = { name: 'sec1', account: 'acct', created_at: 1, updated_at: 2, revision: 1 };
    const base = connection({ type: 'chat', api_id: 'api1', model: 'gpt-x' });
    const conns: ConnectionDTO[] = [
      { ...base, id: 'a', cache_identity: 'id-shared' },
      { ...base, id: 'b', cache_identity: 'id-shared' },
      { ...base, id: 'c', cache_identity: 'id-variant' },
      { ...connection({ type: 'chat', api_id: 'api1', model: 'gpt-other' }), id: 'd', cache_identity: 'id-other' },
    ];
    const grouped = groupConnectionsByCache(conns, [apiRow], [secret]);
    expect(grouped.grouped).toBe(true);
    expect(grouped.error).toBeNull();
    expect(grouped.count).toBe(3);
    const shared = grouped.groups.find((group) => group.identity === 'id-shared');
    expect(shared?.sameCache).toBe(true);
    expect(shared?.separateCache).toBe(true);
    expect(shared?.label).toBe('Same cache (shared); separate cache from same-base variants');
    const variant = grouped.groups.find((group) => group.identity === 'id-variant');
    expect(variant?.sameCache).toBe(false);
    expect(variant?.separateCache).toBe(true);
    expect(variant?.label).toContain('Separate cache');
    const other = grouped.groups.find((group) => group.identity === 'id-other');
    expect(other?.separateCache).toBe(false);
    expect(other?.label).toBe('Cache (single connection)');

    const stale = groupConnectionsByCache(conns, [apiRow], [secret], { error: 'network down' });
    expect(stale.grouped).toBe(false);
    expect(stale.count).toBe(0);
    expect(stale.error).toContain('network down');
    expect(stale.groups[0]?.connections).toHaveLength(4);

    const missing = groupConnectionsByCache([base], [apiRow], [secret]);
    expect(missing.grouped).toBe(false);
    expect(missing.error).toContain('missing cache identity');
    expect(missing.groups[0]?.connections).toHaveLength(1);
  });

  it('resolves quick switch override, inheritance, lock, missing and invalid states', () => {
    const conns = [
      connection({ id: 'c1', name: 'Fast', model: 'm1', context_size: 8192, type: 'chat' }),
      connection({ id: 'c2', name: 'Long', model: 'm2', context_size: 32768, type: 'chat' }),
      connection({ id: 'img', name: 'Image', model: 'im', context_size: 4096, type: 'image' }),
    ];
    const override = resolveChatConnection({
      overrideId: 'c1',
      profileDefaultId: 'c2',
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(override.effectiveId).toBe('c1');
    expect(override.overrideId).toBe('c1');
    expect(override.validity).toBe('ok');
    const inherited = resolveChatConnection({
      overrideId: '',
      profileDefaultId: 'c2',
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(inherited.overrideId).toBeNull();
    expect(inherited.effectiveId).toBe('c2');
    expect(inherited.validity).toBe('ok');
    expect(inherited.warning).toBeNull();
    const locked = resolveChatConnection({
      overrideId: null,
      profileDefaultId: 'c2',
      connections: conns,
      settingsLoaded: true,
      textJobActive: true,
    });
    expect(locked.locked).toBe(true);
    expect(locked.lockReason).toBe(CONNECTION_LOCKED_REASON);
    const missing = resolveChatConnection({
      overrideId: null,
      profileDefaultId: null,
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(missing.validity).toBe('missing');
    expect(missing.warning).toContain('No normal chat connection');
    const invalid = resolveChatConnection({
      overrideId: 'gone',
      profileDefaultId: null,
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(invalid.validity).toBe('invalid');
    expect(invalid.warning).toContain('no longer exists');
    const wrongType = resolveChatConnection({
      overrideId: 'img',
      profileDefaultId: null,
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(wrongType.validity).toBe('invalid');
    expect(wrongType.warning).toContain('not a chat connection');
    expect(
      resolveChatConnection({
        overrideId: 'c1',
        profileDefaultId: null,
        connections: conns,
        settingsLoaded: false,
        textJobActive: false,
      }).validity,
    ).toBe('unknown');

    expect(chatConnectionLabel(conns[0]!)).toBe('Fast - m1 (ctx 8192)');
    const options = quickSwitchOptions(conns, conns[1]);
    expect(options[0]?.value).toBe('');
    expect(options[0]?.label).toContain('Long - m2 (ctx 32768)');
    expect(options.map((option) => option.value)).toEqual(['', 'c1', 'c2']);
    expect(connectionDeepLink('c1')).toBe('/connections?connection=c1');
    expect(connectionDeepLink(null)).toBe('/settings/roles');
    expect(connectionIdFromQuery({ connection: ' c2 ' })).toBe('c2');
    expect(connectionIdFromQuery({ connection: ['c3', 'c4'] })).toBe('c3');
    expect(connectionIdFromQuery({})).toBeNull();
  });
});
