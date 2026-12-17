import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';

const mocks = vi.hoisted(() => ({
  records: {} as Record<string, unknown[]>,
  configPatch: vi.fn(),
  regexGet: vi.fn(),
  regexPut: vi.fn(),
  accountList: vi.fn(),
  accountUpdate: vi.fn(),
  accountDelete: vi.fn(),
  systemConfigUpdate: vi.fn(),
  controlsRestart: vi.fn(),
  backupsRestore: vi.fn(),
  backupsPending: vi.fn(),
  manifest: {},
}));

vi.mock('@/sync', async () => {
  const { of } = await import('rxjs');
  const ok = async () => ({});
  const sync = {
    observeRecords: (kind: string) => of(mocks.records[kind] ?? []),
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
      connections: { list: ok, get: ok, create: ok, update: ok, delete: ok, test: ok },
      apis: { list: ok, get: ok, create: ok, update: ok, delete: ok, connections: ok, models: ok, providers: ok },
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
      password: { change: ok },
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

function seedRecord(kind: string, data: unknown, revision?: number): void {
  mocks.records[kind] = [
    { kind, id: 'default', data, updatedAt: 1 },
  ];
  if (revision !== undefined) {
    expect(revision).toBeGreaterThanOrEqual(0);
  }
}

describe('settings store profile-config section mapping', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    mocks.records = {};
  });

  it('maps image/scroll/queue/compression sections to real config keys and revisions', async () => {
    seedRecord('profile_config', {
      revision: 5,
      values: {
        image: { width: 1024, height: 1024, cfg: 6.5, connection_id: '' },
        scroll: { turn_grouping: 'full_round', lore: { percent: 25 } },
        generation: { max_global_jobs: 32, adaptive: { enabled: true } },
        compression: { enabled: true, profile: 'balanced', rate: 0.65 },
      },
    });
    mocks.configPatch.mockResolvedValue({
      revision: 6,
      values: {
        image: { width: 2048, height: 1024, cfg: 6.5, connection_id: '' },
        scroll: { turn_grouping: 'party_rows', lore: { percent: 25 } },
        generation: { max_chat_jobs: 8, max_global_jobs: 32 },
        compression: { enabled: false, rate: 0.5 },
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

    await settings.saveCompressionSettings({ enabled: false, rate: 0.5 });
    expect(mocks.configPatch).toHaveBeenLastCalledWith({
      expected_revision: 5,
      patch: { compression: { enabled: false, rate: 0.5 } },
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
    mocks.accountList.mockResolvedValue([account]);
    mocks.accountUpdate.mockResolvedValue({ ...account, active: false, revision: 4 });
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
    mocks.backupsRestore.mockResolvedValue({ pending, restart_required: true });
    mocks.backupsPending.mockResolvedValue({ pending: true, restore: pending });

    const settings = useSettingsStore();
    const res = await settings.stageRestore('bk:1');
    expect(res?.restart_required).toBe(true);
    expect(mocks.backupsRestore).toHaveBeenCalledWith('bk:1');
    expect(settings.restoreStatus).toEqual({ pending: true, restore: pending });
  });

  it('patches system config with expected_revision and surfaces restart_required', async () => {
    seedRecord('system_config', { revision: 2, values: { server: { listen: '127.0.0.1:8080' } } });
    mocks.systemConfigUpdate.mockResolvedValue({
      revision: 3,
      values: { server: { listen: '127.0.0.1:9090' } },
      restart_required: true,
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
});
