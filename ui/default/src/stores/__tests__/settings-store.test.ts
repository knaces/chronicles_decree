import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';

const mocks = vi.hoisted(() => ({
  records: {} as Record<string, unknown[]>,
  subjects: new Map<string, { next: (value: unknown[]) => void }>(),
  configPatch: vi.fn(),
  regexGet: vi.fn(),
  regexPut: vi.fn(),
  accountList: vi.fn(),
  accountUpdate: vi.fn(),
  accountDelete: vi.fn(),
  systemConfigUpdate: vi.fn(),
  passwordClear: vi.fn(),
  controlsRestart: vi.fn(),
  backupsRestore: vi.fn(),
  backupsPending: vi.fn(),
  apiTest: vi.fn(),
  apiUpdate: vi.fn(),
  apiDelete: vi.fn(),
  apiList: vi.fn(async () => []),
  connectionTest: vi.fn(),
  connectionUpdate: vi.fn(),
  connectionDelete: vi.fn(),
  connectionList: vi.fn(async () => []),
  stepUp: vi.fn(),
  manifest: {},
}));

vi.mock('@/sync', async () => {
  const { of, BehaviorSubject } = await import('rxjs');
  const ok = async () => ({});
  const sync = {
    status$: of(null),
    auth: { stepUp: mocks.stepUp, account: vi.fn(async () => ({})) },
    observeRecords: (kind: string) => {
      let subject = mocks.subjects.get(kind) as unknown as
        | InstanceType<typeof BehaviorSubject<unknown[]>>
        | undefined;
      if (!subject) {
        subject = new BehaviorSubject<unknown[]>(mocks.records[kind] ?? []);
        mocks.subjects.set(kind, subject);
      }
      return subject.asObservable();
    },
    profile: {
      config: {
        get: vi.fn(async () => ({ revision: 0, values: {} })),
        patch: mocks.configPatch,
      },
      effective: { get: vi.fn(async () => ({ values: {} })) },
      regex: { get: mocks.regexGet, put: mocks.regexPut },
      reset: vi.fn(async () => ({ catalog_hash: 'h', revision: 1, values: {} })),
      seeds: {
        apply: vi.fn(async () => ({ applied: [], catalog_hash: 'h' })),
        skip: vi.fn(async () => ({ skipped: true, catalog_hash: 'h' })),
        reimport: vi.fn(async () => ({ applied: [], catalog_hash: 'h', revision: 1, values: {} })),
      },
    },
    defaults: {
      get: vi.fn(async () => ({
        configs: [],
        defines: [],
        catalog_hash: 'h',
        provenance: [],
        skipped: false,
      })),
    },
    providers: {
      connections: {
        list: mocks.connectionList,
        get: ok,
        create: ok,
        update: mocks.connectionUpdate,
        delete: mocks.connectionDelete,
        test: mocks.connectionTest,
      },
      apis: {
        list: mocks.apiList,
        get: ok,
        create: ok,
        update: mocks.apiUpdate,
        delete: mocks.apiDelete,
        test: mocks.apiTest,
        connections: ok,
        models: ok,
        providers: ok,
      },
      secrets: { list: ok, put: ok, delete: ok },
      models: { lookup: ok },
    },
    prompting: { tokens: { count: ok }, shares: ok },
    guided: { get: ok, preview: ok, card: ok, cancel: ok },
    chats: {
      contextPreview: ok,
      payloadPreview: ok,
    },
    account: {
      get: ok,
      password: { change: ok, clear: mocks.passwordClear },
      sessions: { list: async () => ({ sessions: [], current_family_id: '' }), revoke: ok, revokeOthers: ok },
    },
    admin: {
      accounts: {
        list: mocks.accountList,
        create: ok,
        update: mocks.accountUpdate,
        delete: mocks.accountDelete,
        invite: ok,
      },
      audit: { list: async () => [] },
      systemConfig: { get: ok, update: mocks.systemConfigUpdate },
      status: { get: ok },
      controls: {
        restart: mocks.controlsRestart,
        relisten: ok,
        kickAllSessions: ok,
        rotateKey: ok,
        companion: ok,
      },
      backups: {
        list: async () => [],
        get: ok,
        create: ok,
        delete: ok,
        restore: mocks.backupsRestore,
        pending: mocks.backupsPending,
      },
    },
    library: { shared: { list: ok, download: ok } },
  };
  return { sync, SINGLETON_RECORD_ID: 'default', RECORD_KINDS: [] };
});

import { useSettingsStore } from '../settings';
import { useSessionStore } from '../session';

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function seedRecord(kind: string, data: unknown, revision?: number): void {
  const docs = [{ kind, id: 'default', data, updatedAt: 1 }];
  mocks.records[kind] = docs;
  mocks.subjects.get(kind)?.next(docs);
  if (revision !== undefined) {
    expect(revision).toBeGreaterThanOrEqual(0);
  }
}

function emitRecords(kind: string, docs: Array<{ id: string; data: unknown }>): void {
  const rows = docs.map((doc) => ({ kind, id: doc.id, data: doc.data, updatedAt: 1 }));
  mocks.records[kind] = rows;
  mocks.subjects.get(kind)?.next(rows);
}

describe('settings store profile-config section mapping', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.records = {};
    mocks.subjects.clear();
  });

  it('maps image/scroll/queue/compression sections to real config keys and revisions', async () => {
    seedRecord('profile_config', {
      revision: 5,
      values: {
        image: { width: 1024, height: 1024, cfg: 6.5, connection_id: '' },
        scroll: { turn_grouping: 'full_round', lore: { percent: 25 } },
        generation: { max_global_jobs: 32, adaptive: { enabled: true } },
        compression: {
          keep_turns: 8,
          min_chars: 80,
          use_server: true,
          server_profile: 'balanced',
          server_rate: 0.65,
        },
      },
    });
    mocks.configPatch.mockResolvedValue({
      revision: 6,
      values: {
        image: { width: 2048, height: 1024, cfg: 6.5, connection_id: '' },
        scroll: { turn_grouping: 'party_rows', lore: { percent: 25 } },
        generation: { max_chat_jobs: 8, max_global_jobs: 32 },
        compression: {
          keep_turns: 12,
          min_chars: 80,
          use_server: false,
          server_profile: 'strong',
          server_rate: 0.55,
        },
      },
    });

    const settings = useSettingsStore();
    await nextTick();
    expect(settings.imagesSettings?.values.width).toBe(1024);
    expect(settings.imagesSettings?.revision).toBe(5);
    expect(settings.effectiveValue('image.width')).toBeUndefined();

    await settings.saveImagesSettings({ width: 2048 });
    expect(mocks.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 5,
      patch: { image: { width: 2048 } },
    });

    await settings.saveScrollSettings(
      { turn_grouping: 'party_rows' },
      ['lore.percent'],
    );
    expect(mocks.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 5,
      patch: { scroll: { turn_grouping: 'party_rows' } },
      clear: ['scroll.lore.percent'],
    });

    await settings.saveQueueSettings({ max_chat_jobs: 8 });
    expect(mocks.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 5,
      patch: { generation: { max_chat_jobs: 8 } },
    });

    await settings.saveCompressionSettings({ use_server: false, server_profile: 'strong' });
    expect(mocks.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 5,
      patch: { compression: { use_server: false, server_profile: 'strong' } },
    });
  });

  it('maps role assignment patches to profile config paths and reports conflicts', async () => {
    seedRecord('profile_config', {
      revision: 3,
      values: {
        image: { connection_id: 'conn:1' },
        party: { role: { response_connection_id: 'conn:2' } },
      },
    });
    mocks.configPatch.mockResolvedValueOnce({
      revision: 4,
      values: {
        image: { connection_id: null },
        party: { role: { response_connection_id: 'conn:2' } },
      },
    });

    const settings = useSettingsStore();
    await nextTick();
    expect(settings.connectionRoles?.['image.connection_id']).toBe('conn:1');
    expect(settings.defaultConnectionForRole('image.connection_id')).toBe('conn:1');
    expect(settings.defaultConnectionForRole('guided.connection_id')).toBeNull();

    const roles = await settings.saveRoles({ 'image.connection_id': null });
    expect(mocks.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 3,
      patch: { image: { connection_id: null } },
    });
    expect(roles?.['image.connection_id']).toBeNull();

    mocks.configPatch.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'profile config changed',
    });
    const failed = await settings.saveRoles({
      'party.role.response_connection_id': 'conn:9',
    });
    expect(failed).toBeNull();
    expect(settings.errorFor('roles')?.code).toBe('conflict');
  });
});

describe('settings store regex whole-set persistence', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.records = {};
    mocks.subjects.clear();
  });

  it('persists local rule edits as a strict RuleSet PUT with expected_revision', async () => {
    seedRecord('profile_regex', {
      revision: 7,
      rules: {
        request: [{ id: 'r1', name: 'rule one', find: 'a', replace: 'b', enabled: true }],
        response: [],
      },
    });
    mocks.regexPut.mockResolvedValue({
      revision: 8,
      rules: {
        request: [{ id: 'r1', name: 'rule one', find: 'a', replace: 'X', enabled: true }],
        response: [],
      },
    });

    const settings = useSettingsStore();
    await nextTick();
    expect(settings.regexRuleSet.request.map((rule) => rule.id)).toEqual(['r1']);

    const updated = await settings.updateRegexRule('request', 'r1', { replace: 'X' });
    expect(updated?.replace).toBe('X');
    expect(mocks.regexPut).toHaveBeenCalledWith({
      expected_revision: 7,
      rules: {
        request: [{ id: 'r1', name: 'rule one', find: 'a', replace: 'X', enabled: true }],
        response: [],
      },
    });
    expect(settings.errorFor('regex')).toBeNull();
  });

  it('adds and duplicates rules locally and reloads on revision conflict', async () => {
    seedRecord('profile_regex', {
      revision: 2,
      rules: { request: [{ id: 'r1', name: 'r1', find: 'a', replace: 'b' }], response: [] },
    });
    mocks.regexPut.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'regex changed elsewhere',
      current: { revision: 3, rules: { request: [], response: [] } },
    });
    mocks.regexGet.mockResolvedValue({
      revision: 3,
      rules: { request: [{ id: 'r9', name: 'fresh', find: 'q', replace: '' }], response: [] },
    });

    const settings = useSettingsStore();
    await nextTick();
    const result = await settings.duplicateRegexRule('request', 'r1');
    expect(result).toBeNull();
    expect(settings.errorFor('regex')?.code).toBe('conflict');
    expect(mocks.regexGet).toHaveBeenCalledTimes(1);
    // First attempt sent the duplicated set with ids r1 and generated copy id.
    const firstCall = mocks.regexPut.mock.calls[0]?.[0] as {
      expected_revision: number;
      rules: { request: Array<{ id: string; name: string }> };
    };
    expect(firstCall.expected_revision).toBe(2);
    expect(firstCall.rules.request).toHaveLength(2);
    expect(firstCall.rules.request[1]?.name).toBe('r1 copy');
    expect(firstCall.rules.request[1]?.id).not.toBe('r1');
  });
});

describe('settings store admin account / restore / system-config mapping', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.records = {};
    mocks.subjects.clear();
  });

  it('uses loaded account revision for update/delete bodies', async () => {
    const account = {
      id: 'acc:1',
      username: 'user',
      is_admin: false,
      active: true,
      has_password: true,
      created_at: 1,
      updated_at: 1,
      revision: 3,
    };
    mocks.accountList.mockImplementation(async () => {
      emitRecords('account', [{ id: account.id, data: account }]);
      return [account];
    });
    mocks.accountUpdate.mockImplementation(async () => {
      const updated = { ...account, active: false, revision: 4 };
      emitRecords('account', [{ id: updated.id, data: updated }]);
      return updated;
    });
    mocks.accountDelete.mockResolvedValue({});

    const settings = useSettingsStore();
    await settings.refreshAdminAccounts();
    expect(settings.adminAccounts).toHaveLength(1);

    const updated = await settings.updateAdminAccount('acc:1', { active: false });
    expect(updated?.active).toBe(false);
    expect(mocks.accountUpdate).toHaveBeenCalledWith('acc:1', {
      expected_revision: 3,
      active: false,
    });

    const removed = await settings.deleteAdminAccount('acc:1');
    expect(removed).toBe(true);
    expect(mocks.accountDelete).toHaveBeenCalledWith('acc:1', { expected_revision: 3 });
  });

  it('maps staged restore response into pending status and tracks restart flags', async () => {
    const pending = { created_at: 9, source: 'bk:1', staged: 'restore-bk:1' };
    const restoreStatus = { pending: true, restore: pending };
    mocks.backupsRestore.mockResolvedValue({ pending, restart_required: true });
    mocks.backupsPending.mockImplementation(async () => {
      emitRecords('backup_restore', [{ id: 'default', data: restoreStatus }]);
      return restoreStatus;
    });

    const settings = useSettingsStore();
    const res = await settings.stageRestore('bk:1');
    expect(res?.restart_required).toBe(true);
    expect(mocks.backupsRestore).toHaveBeenCalledWith('bk:1');
    expect(settings.restoreStatus).toEqual({ pending: true, restore: pending });
  });

  it('patches system config with expected_revision and surfaces restart_required', async () => {
    seedRecord('system_config', { revision: 2, values: { server: { listen: '127.0.0.1:8080' } } });
    mocks.systemConfigUpdate.mockImplementation(async () => {
      const res = {
        revision: 3,
        values: { server: { listen: '127.0.0.1:9090' } },
        restart_required: true,
      };
      emitRecords('system_config', [{ id: 'default', data: res }]);
      return res;
    });

    const settings = useSettingsStore();
    await nextTick();
    const res = await settings.updateSystemConfig({
      patch: { server: { listen: '127.0.0.1:9090' } },
    });
    expect(res?.restart_required).toBe(true);
    expect(mocks.systemConfigUpdate).toHaveBeenCalledWith({
      expected_revision: 2,
      patch: { server: { listen: '127.0.0.1:9090' } },
    });
    expect(settings.restartRequired).toBe(true);
    expect(settings.systemConfig?.revision).toBe(3);
  });

  it('clears the account password through the account RPC', async () => {
    mocks.passwordClear.mockResolvedValue({});
    const settings = useSettingsStore();
    expect(await settings.clearPassword({ current_password: 'localpass1' })).toBe(true);
    expect(mocks.passwordClear).toHaveBeenCalledWith({ current_password: 'localpass1' });
  });

  it('does not include removed auth mode fields on system config patches', async () => {
    seedRecord('system_config', { revision: 5, values: { server: { listen: '127.0.0.1:8080' } } });
    mocks.systemConfigUpdate.mockImplementation(async () => {
      const res = { revision: 6, values: { server: { listen: '127.0.0.1:9090' } }, restart_required: false };
      emitRecords('system_config', [{ id: 'default', data: res }]);
      return res;
    });
    const settings = useSettingsStore();
    await nextTick();
    const res = await settings.updateSystemConfig({
      patch: { server: { listen: '127.0.0.1:9090' } },
      expected_revision: 5,
    });
    expect(res?.values).toEqual({ server: { listen: '127.0.0.1:9090' } });
    expect(mocks.systemConfigUpdate).toHaveBeenCalledWith({
      expected_revision: 5,
      patch: { server: { listen: '127.0.0.1:9090' } },
    });
  });

  it('mirrors sessions, audit, backups, restore, shared files and system config reactively from records', async () => {
    const settings = useSettingsStore();
    emitRecords('session', [
      {
        id: 's1',
        data: {
          id: 's1',
          bound_ip_prefix: '',
          bound_user_agent_hash: '',
          created_at: 10,
          current: true,
          device_id: 'd1',
          expires_at: 20,
          generation: 1,
          grace_until: 30,
          issued_at: 10,
          revision: 1,
          revoked_at: 0,
          signing_key_id: 'k1',
          step_up_at: 0,
          updated_at: 10,
        },
      },
    ]);
    emitRecords('admin_audit', [
      { id: 'default', data: { items: [{ id: 'ev1', account_id: 'a1', event: 'login', detail: {}, created_at: 1 }] } },
    ]);
    emitRecords('backup', [
      { id: 'bk1', data: { name: 'bk1', bytes: 10, files: 1, created_at: 5 } },
    ]);
    emitRecords('backup_detail', [
      { id: 'bk1', data: { backup: { name: 'bk1', bytes: 10, files: 1, created_at: 5 }, manifest: { version: 1, format: 'x', created_at: 5, files: [] } } },
    ]);
    emitRecords('backup_restore', [{ id: 'default', data: { pending: true } }]);
    emitRecords('shared', [
      { id: 'public:b.json', data: { name: 'b.json', size: 2, modified_at: 2 } },
      { id: 'public:a.json', data: { name: 'a.json', size: 1, modified_at: 1 } },
      { id: 'profile:p.json', data: { name: 'p.json', size: 3, modified_at: 3 } },
    ]);
    emitRecords('system_config', [{ id: 'default', data: { revision: 4, values: { server: { listen: 'x' } } } }]);
    await nextTick();

    expect(settings.sessions.map((session) => session.id)).toEqual(['s1']);
    expect(settings.auditEvents.map((event) => event.id)).toEqual(['ev1']);
    expect(settings.backups.map((backup) => backup.name)).toEqual(['bk1']);
    expect(settings.restoreStatus).toEqual({ pending: true });
    expect(settings.sharedFilesFor('public').map((file) => file.name)).toEqual(['a.json', 'b.json']);
    expect(settings.sharedFilesFor('profile').map((file) => file.name)).toEqual(['p.json']);
    expect(settings.systemConfig?.revision).toBe(4);

    emitRecords('backup', []);
    await nextTick();
    expect(settings.backups).toEqual([]);
  });
});

describe('settings store provider tests and invalidation', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.records = {};
    mocks.subjects.clear();
    mocks.apiTest.mockResolvedValue({ ok: true, latency_ms: 10 });
    mocks.connectionTest.mockResolvedValue({ ok: true, latency_ms: 10 });
  });

  it('tests APIs per id and invalidates results on edit/delete/refresh', async () => {
    const api = {
      id: 'api1',
      name: 'Main API',
      protocol: 'openai',
      base_url: 'https://api.example.test/v1',
      endpoint_mode: 'api',
      fixed_host: '',
      fixed_port: 0,
      auth_mode: 'bearer',
      auth_header: '',
      secret_name: '',
      extra_headers: {},
      max_concurrency: 2,
      created_at: 1,
      updated_at: 1,
      revision: 1,
    };
    const settings = useSettingsStore();
    await nextTick();
    emitRecords('api', [{ id: api.id, data: api }]);
    await nextTick();

    mocks.apiTest.mockResolvedValueOnce({ ok: true, latency_ms: 12 });
    const result = await settings.testApi('api1');
    expect(mocks.apiTest).toHaveBeenCalledWith('api1');
    expect(result).toEqual({ ok: true, latency_ms: 12 });
    expect(settings.apiTests.api1).toEqual({ ok: true, latency_ms: 12 });
    expect(settings.errorFor('apiTest:api1')).toBeNull();

    mocks.apiTest.mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'endpoint down' });
    expect(await settings.testApi('api2')).toBeNull();
    expect(settings.errorFor('apiTest:api2')?.message).toBe('endpoint down');

    mocks.apiUpdate.mockResolvedValueOnce({ ...api, name: 'Renamed', revision: 2 });
    const updated = await settings.updateApi('api1', { name: 'Renamed' });
    expect(updated?.name).toBe('Renamed');
    expect(mocks.apiUpdate).toHaveBeenCalledWith('api1', {
      name: 'Renamed',
      expected_revision: 1,
    });
    expect(settings.apiTests.api1).toBeUndefined();

    mocks.apiTest.mockResolvedValueOnce({ ok: false, error: 'denied', latency_ms: 4 });
    await settings.testApi('api1');
    expect(settings.apiTests.api1?.ok).toBe(false);
    mocks.apiDelete.mockResolvedValueOnce({});
    expect(await settings.deleteApi('api1')).toBe(true);
    expect(mocks.apiDelete).toHaveBeenCalledWith('api1', { expected_revision: 1 });
    expect(settings.apiTests.api1).toBeUndefined();

    await settings.testApi('api1');
    expect(settings.apiTests.api1).toBeDefined();
    mocks.apiList.mockResolvedValueOnce([]);
    await settings.refreshApis();
    expect(settings.apiTests).toEqual({});
  });

  it('keeps connection tests keyed by id and invalidates on edit/delete/refresh', async () => {
    const connection = {
      id: 'conn1',
      name: 'Chat Fast',
      type: 'chat',
      api_id: 'api1',
      model: 'gpt-4o-mini',
      tokenizer: '',
      context_size: 8192,
      options: {},
      provider_config: {},
      extra_headers: {},
      scroll: {},
      party: {},
      max_concurrency: 2,
      created_at: 1,
      updated_at: 1,
      revision: 1,
    };
    const settings = useSettingsStore();
    await nextTick();
    emitRecords('connection', [{ id: connection.id, data: connection }]);
    await nextTick();

    mocks.connectionTest.mockResolvedValueOnce({ ok: true, latency_ms: 7 });
    const result = await settings.testConnection('conn1');
    expect(mocks.connectionTest).toHaveBeenCalledWith('conn1');
    expect(result).toEqual({ ok: true, latency_ms: 7 });
    expect(settings.connectionTests.conn1).toEqual({ ok: true, latency_ms: 7 });

    mocks.connectionUpdate.mockResolvedValueOnce({ ...connection, name: 'Chat Fast 2', revision: 2 });
    await settings.updateConnection('conn1', { name: 'Chat Fast 2' });
    expect(mocks.connectionUpdate).toHaveBeenCalledWith('conn1', {
      name: 'Chat Fast 2',
      expected_revision: 1,
    });
    expect(settings.connectionTests.conn1).toBeUndefined();

    await settings.testConnection('conn1');
    expect(settings.connectionTests.conn1).toBeDefined();
    mocks.connectionDelete.mockResolvedValueOnce({});
    expect(await settings.deleteConnection('conn1')).toBe(true);
    expect(mocks.connectionDelete).toHaveBeenCalledWith('conn1', { expected_revision: 1 });
    expect(settings.connectionTests.conn1).toBeUndefined();

    await settings.testConnection('conn1');
    expect(settings.connectionTests.conn1).toBeDefined();
    mocks.connectionList.mockResolvedValueOnce([]);
    await settings.refreshConnections();
    expect(settings.connectionTests).toEqual({});
  });
});

describe('settings store step-up retry', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.records = {};
    mocks.subjects.clear();
    mocks.stepUp.mockReset();
    mocks.stepUp.mockResolvedValue({ step_up: true });
  });

  it('retries a step_up_required write once after verified step-up', async () => {
    seedRecord('profile_config', {
      revision: 3,
      values: { image: { connection_id: 'conn:1' } },
    });
    const settings = useSettingsStore();
    const session = useSessionStore();
    await nextTick();
    mocks.configPatch
      .mockRejectedValueOnce({
        status: 403,
        code: 'step_up_required',
        message: 'verify your session',
      })
      .mockResolvedValueOnce({
        revision: 4,
        values: { image: { connection_id: null } },
      });

    const pending = settings.saveRoles({ 'image.connection_id': null });
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    expect(settings.errorFor('roles')).toBeNull();

    await expect(session.submitStepUp('localpass1')).resolves.toBe(true);
    const roles = await pending;
    expect(mocks.stepUp).toHaveBeenCalledWith({ password: 'localpass1' });
    expect(mocks.configPatch).toHaveBeenCalledTimes(2);
    expect(mocks.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 3,
      patch: { image: { connection_id: null } },
    });
    expect(roles?.['image.connection_id']).toBeNull();
    expect(settings.errorFor('roles')).toBeNull();
  });

  it('surfaces the step_up_required error when the prompt is cancelled', async () => {
    seedRecord('profile_config', {
      revision: 3,
      values: { image: { connection_id: 'conn:1' } },
    });
    const settings = useSettingsStore();
    const session = useSessionStore();
    await nextTick();
    mocks.configPatch.mockRejectedValueOnce({
      status: 403,
      code: 'step_up_required',
      message: 'verify your session',
    });

    const pending = settings.saveRoles({ 'image.connection_id': null });
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    session.cancelStepUp();
    expect(await pending).toBeNull();
    expect(mocks.configPatch).toHaveBeenCalledTimes(1);
    expect(mocks.stepUp).not.toHaveBeenCalled();
    expect(settings.errorFor('roles')?.code).toBe('step_up_required');
  });

  it('wraps track-based reads with the same retry path', async () => {
    const settings = useSettingsStore();
    const session = useSessionStore();
    mocks.connectionList
      .mockRejectedValueOnce({
        status: 403,
        code: 'step_up_required',
        message: 'verify your session',
      })
      .mockResolvedValueOnce([]);

    const pending = settings.refreshConnections();
    await flushMicrotasks();
    expect(session.stepUpOpen).toBe(true);
    await expect(session.submitStepUp('localpass1')).resolves.toBe(true);
    await expect(pending).resolves.toEqual([]);
    expect(mocks.connectionList).toHaveBeenCalledTimes(2);
    expect(settings.errorFor('connections')).toBeNull();
  });
});
