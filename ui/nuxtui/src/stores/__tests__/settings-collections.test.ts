import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type {
  Book,
  Card,
  ConnectionDTO,
  ProfileEffectiveResponse,
  ProfileRegexResponse,
  PromptbookEntry,
  QuickReply,
  Sheet,
} from '@/contracts/wire.generated';
import type { MirrorMock } from './mirror-mock';

const mocks = vi.hoisted(() => ({
  mirror: null as unknown as MirrorMock,
  connectionsList: vi.fn(),
  effectiveGet: vi.fn(),
  profileRegexGet: vi.fn(),
  universesList: vi.fn(),
  universesGet: vi.fn(),
  charactersList: vi.fn(),
  promptbookList: vi.fn(),
  lorebooksList: vi.fn(),
  quickRepliesList: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of } = await import('rxjs');
  const { createMirrorMock } = await import('./mirror-mock');
  const mirror = createMirrorMock();
  mocks.mirror = mirror;
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: of({ state: 'authenticated', account: null }),
      observeRecords: mirror.observeRecords,
      observeRecord: mirror.observeRecord,
      providers: mirror.providers({ connections: { list: mocks.connectionsList } }),
      profile: mirror.profile({
        effective: { get: mocks.effectiveGet },
        regex: { get: mocks.profileRegexGet },
      }),
      library: mirror.library({
        universes: { list: mocks.universesList, get: mocks.universesGet },
        characters: { list: mocks.charactersList },
        promptbook: { list: mocks.promptbookList },
        lorebooks: { list: mocks.lorebooksList },
        quickReplies: { list: mocks.quickRepliesList },
      }),
    },
  };
});

import { CHAT_CONNECTION_ROLE, useSettingsStore } from '../settings';
import { COLLECTION_KINDS, useCollectionsStore } from '../collections';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function connection(
  id: string,
  type: 'chat' | 'image',
  overrides: Partial<ConnectionDTO> = {},
): ConnectionDTO {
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
  };
}

function universe(
  id: string,
  displayName: string,
  scenario = 'A Rainy Evening',
  greeting = 'Hello there.',
): Card {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    data: {
      scenarios: [{ name: scenario, greetings: [greeting] }],
    },
    display_name: displayName,
    fingerprint: `fp-${id}`,
    id,
    name: `20260101_${id}`,
    revision: 1,
    tags: [],
    updated_at: 1,
    version: '1.0',
  };
}

function book(id: string, name: string): Book {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    display_name: name,
    home: 'user',
    id,
    name,
    revision: 1,
    tags: [],
    note: '',
    updated_at: 1,
    version: '1.0',
  };
}

function promptbookEntry(id: string, name: string): PromptbookEntry {
  return {
    created_at: 1,
    created_by: 'admin',
    display_name: name,
    fingerprint: `fp-${id}`,
    id,
    name,
    placement: 'instruction',
    revision: 1,
    scope: [],
    tags: [],
    note: '',
    text: 'Be a careful narrator.',
    updated_at: 1,
    version: '1.0',
  };
}

function quickReply(id: string, name: string, position: number): QuickReply {
  return {
    category: 'actions',
    scope: [],
    created_at: 1,
    created_by: 'admin',
    display_name: name,
    id,
    name,
    position,
    revision: 1,
    shortcut: `/${name}`,
    tags: [],
    text: 'Hello there!',
    updated_at: 1,
    version: '1.0',
  };
}

function effective(values: Record<string, unknown>): ProfileEffectiveResponse {
  return { values, server_compression_available: true, server_compression_ready: true, server_compression_block: '' };
}

function character(id: string, name: string): Sheet {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    data: {
      description: { description: `${name} description` },
      notes: { description: `${name} notes` },
    },
    display_name: name,
    fingerprint: `fp-${id}`,
    id,
    name: `20260101_${id}`,
    persona: false,
    revision: 1,
    tags: [],
    updated_at: 1,
    version: '1.0',
  };
}

function regexRules(revision = 1): ProfileRegexResponse {
  return {
    revision,
    rules: {
      request: [{ name: 'rule-1', find: 'foo', replace: 'bar' }],
      response: [],
    },
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  const { mirror, ...rpcs } = mocks;
  mirror.reset();
  for (const fn of Object.values(rpcs)) fn.mockReset();
});

describe('settings store', () => {
  it('ensureLoaded is idempotent and single-flight', async () => {
    const connections = deferred<ConnectionDTO[]>();
    const profile = deferred<ProfileEffectiveResponse>();
    mocks.connectionsList.mockReturnValueOnce(connections.promise);
    mocks.effectiveGet.mockReturnValueOnce(profile.promise);

    const settings = useSettingsStore();
    expect(settings.loaded).toBe(false);
    expect(settings.loading).toBe(false);

    const first = settings.ensureLoaded();
    const second = settings.ensureLoaded();
    expect(settings.loading).toBe(true);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);

    connections.resolve([connection('conn1', 'chat'), connection('conn3', 'image')]);
    profile.resolve(effective({ chat: { connection_id: 'conn1' } }));
    await Promise.all([first, second]);

    expect(settings.loaded).toBe(true);
    expect(settings.loading).toBe(false);
    expect(settings.error).toBeNull();
    expect(settings.connections.map((entry) => entry.id)).toEqual(['conn1', 'conn3']);
    expect(settings.chatConnections.map((entry) => entry.id)).toEqual(['conn1']);
    expect(settings.profileEffective?.values.chat).toEqual({ connection_id: 'conn1' });

    await settings.ensureLoaded();
    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
  });

  it('init delegates to ensureLoaded and is idempotent', async () => {
    mocks.connectionsList.mockResolvedValue([connection('conn1', 'chat')]);
    mocks.effectiveGet.mockResolvedValue(effective({}));

    const settings = useSettingsStore();
    await settings.init();
    await settings.init();

    expect(mocks.connectionsList).toHaveBeenCalledTimes(1);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(1);
    expect(settings.loaded).toBe(true);
  });

  it('filters chat connections and resolves connections by id', async () => {
    mocks.connectionsList.mockResolvedValue([
      connection('conn1', 'chat'),
      connection('conn2', 'chat'),
      connection('conn3', 'image'),
    ]);
    mocks.effectiveGet.mockResolvedValue(effective({}));

    const settings = useSettingsStore();
    await settings.ensureLoaded();

    expect(settings.chatConnections.map((entry) => entry.id)).toEqual(['conn1', 'conn2']);
    expect(settings.connectionById('conn3')?.type).toBe('image');
    expect(settings.connectionById('conn1')?.name).toBe('conn1');
    expect(settings.connectionById('missing')).toBeUndefined();
    expect(settings.connectionById(null)).toBeUndefined();
    expect(settings.connectionById(undefined)).toBeUndefined();
    expect(settings.connectionById('')).toBeUndefined();
  });

  it('extracts the normal-chat role default from effective values', async () => {
    mocks.connectionsList.mockResolvedValue([]);
    mocks.effectiveGet.mockResolvedValue(
      effective({
        chat: { connection_id: '  conn-chat  ' },
        image: { connection_id: 'conn-image' },
      }),
    );

    const settings = useSettingsStore();
    await settings.ensureLoaded();

    expect(settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE)).toBe('conn-chat');
    expect(settings.defaultConnectionForRole('image.connection_id')).toBe('conn-image');
  });

  it('returns empty string for missing, blank, or non-string role defaults', async () => {
    mocks.connectionsList.mockResolvedValue([]);
    mocks.effectiveGet.mockResolvedValue(
      effective({
        chat: { connection_id: '   ' },
        image: { connection_id: 42 },
        guided: {},
      }),
    );

    const settings = useSettingsStore();
    await settings.ensureLoaded();

    expect(settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE)).toBe('');
    expect(settings.defaultConnectionForRole('image.connection_id')).toBe('');
    expect(settings.defaultConnectionForRole('guided.connection_id')).toBe('');
    expect(settings.defaultConnectionForRole('')).toBe('');
  });

  it('supports flat role keys in effective values', async () => {
    mocks.connectionsList.mockResolvedValue([]);
    mocks.effectiveGet.mockResolvedValue(
      effective({ 'chat.connection_id': '  flat-conn  ' }),
    );

    const settings = useSettingsStore();
    await settings.ensureLoaded();

    expect(settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE)).toBe('flat-conn');
  });

  it('records toUiError on failure, clears it, and retries on the next ensureLoaded', async () => {
    mocks.connectionsList
      .mockRejectedValueOnce({
        status: 503,
        code: 'unavailable',
        message: 'offline',
        requestId: 'req-1',
      })
      .mockResolvedValueOnce([connection('conn1', 'chat')]);
    mocks.effectiveGet.mockResolvedValue(effective({ chat: { connection_id: 'conn1' } }));

    const settings = useSettingsStore();
    await settings.ensureLoaded();

    expect(settings.loaded).toBe(false);
    expect(settings.loading).toBe(false);
    expect(settings.error).toEqual({
      message: 'offline',
      code: 'unavailable',
      status: 503,
      requestId: 'req-1',
    });

    settings.clearError();
    expect(settings.error).toBeNull();

    await settings.ensureLoaded();
    expect(settings.loaded).toBe(true);
    expect(settings.error).toBeNull();
    expect(settings.connections.map((entry) => entry.id)).toEqual(['conn1']);
    expect(mocks.connectionsList).toHaveBeenCalledTimes(2);
  });

  it('refresh reloads connections and effective values even when loaded', async () => {
    mocks.connectionsList
      .mockResolvedValueOnce([connection('conn1', 'chat')])
      .mockResolvedValueOnce([connection('conn2', 'chat')]);
    mocks.effectiveGet
      .mockResolvedValueOnce(effective({ chat: { connection_id: 'conn1' } }))
      .mockResolvedValueOnce(effective({ chat: { connection_id: 'conn2' } }));

    const settings = useSettingsStore();
    await settings.ensureLoaded();
    expect(settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE)).toBe('conn1');

    await settings.refresh();
    expect(settings.connections.map((entry) => entry.id)).toEqual(['conn2']);
    expect(settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE)).toBe('conn2');
    expect(mocks.connectionsList).toHaveBeenCalledTimes(2);
    expect(mocks.effectiveGet).toHaveBeenCalledTimes(2);
  });

  it('loads profile regex once, shares in-flight work, and supports forced reload', async () => {
    const pending = deferred<ProfileRegexResponse>();
    mocks.profileRegexGet.mockReturnValueOnce(pending.promise);

    const settings = useSettingsStore();
    expect(settings.profileRegex).toBeNull();
    expect(settings.regexLoaded).toBe(false);
    expect(settings.regexLoading).toBe(false);
    expect(settings.regexError).toBeNull();

    const first = settings.ensureRegexLoaded();
    const second = settings.ensureRegexLoaded();
    expect(settings.regexLoading).toBe(true);
    expect(mocks.profileRegexGet).toHaveBeenCalledTimes(1);

    const rules = regexRules();
    pending.resolve(rules);
    await Promise.all([first, second]);

    expect(settings.profileRegex).toEqual(rules);
    expect(settings.regexLoaded).toBe(true);
    expect(settings.regexLoading).toBe(false);
    expect(settings.regexError).toBeNull();

    // ensureRegexLoaded is idempotent once loaded.
    await settings.ensureRegexLoaded();
    expect(mocks.profileRegexGet).toHaveBeenCalledTimes(1);

    // loadProfileRegex(false) is idempotent; force reloads even when loaded.
    await settings.loadProfileRegex();
    expect(mocks.profileRegexGet).toHaveBeenCalledTimes(1);
    const reloaded = regexRules(2);
    mocks.profileRegexGet.mockResolvedValueOnce(reloaded);
    await settings.loadProfileRegex(true);
    expect(settings.profileRegex).toEqual(reloaded);
    expect(mocks.profileRegexGet).toHaveBeenCalledTimes(2);
  });

  it('records regex errors, clears them, and retries on the next ensureRegexLoaded', async () => {
    mocks.profileRegexGet
      .mockRejectedValueOnce({
        status: 503,
        code: 'unavailable',
        message: 'regex offline',
        requestId: 'req-rx',
      })
      .mockResolvedValueOnce(regexRules(3));

    const settings = useSettingsStore();
    await settings.ensureRegexLoaded();

    expect(settings.profileRegex).toBeNull();
    expect(settings.regexLoaded).toBe(false);
    expect(settings.regexLoading).toBe(false);
    expect(settings.regexError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'regex offline',
      requestId: 'req-rx',
    });

    settings.clearRegexError();
    expect(settings.regexError).toBeNull();

    await settings.ensureRegexLoaded();
    expect(settings.regexLoaded).toBe(true);
    expect(settings.regexError).toBeNull();
    expect(settings.profileRegex?.revision).toBe(3);
    expect(mocks.profileRegexGet).toHaveBeenCalledTimes(2);
  });
});

describe('collections store', () => {
  it('starts with empty catalogs and per-kind state', () => {
    const collections = useCollectionsStore();

    expect(collections.universes).toEqual([]);
    expect(collections.characters).toEqual([]);
    expect(collections.promptbookEntries).toEqual([]);
    expect(collections.lorebooks).toEqual([]);
    expect(collections.quickReplies).toEqual([]);
    expect(COLLECTION_KINDS).toContain('characters');
    for (const kind of COLLECTION_KINDS) {
      expect(collections.loaded[kind]).toBe(false);
      expect(collections.loading[kind]).toBe(false);
      expect(collections.errors[kind]).toBeNull();
    }
  });

  it('ensureLoaded is idempotent and shares one in-flight request per kind', async () => {
    const pending = deferred<Card[]>();
    mocks.universesList.mockReturnValueOnce(pending.promise);

    const collections = useCollectionsStore();
    const first = collections.ensureLoaded('universes');
    const second = collections.ensureLoaded('universes');

    expect(collections.loading.universes).toBe(true);
    expect(collections.loading.promptbook).toBe(false);
    expect(mocks.universesList).toHaveBeenCalledTimes(1);

    pending.resolve([universe('u1', 'The Ember Tavern')]);
    await Promise.all([first, second]);

    expect(collections.loaded.universes).toBe(true);
    expect(collections.loading.universes).toBe(false);
    expect(collections.universes.map((entry) => entry.id)).toEqual(['u1']);

    await collections.ensureLoaded('universes');
    expect(mocks.universesList).toHaveBeenCalledTimes(1);
    expect(mocks.promptbookList).not.toHaveBeenCalled();
  });

  it('loads each catalog kind from its library list endpoint', async () => {
    mocks.universesList.mockResolvedValue([universe('u1', 'The Ember Tavern')]);
    mocks.charactersList.mockResolvedValue([character('ch1', 'Mara Vell')]);
    mocks.promptbookList.mockResolvedValue([promptbookEntry('pb1', 'core-director')]);
    mocks.lorebooksList.mockResolvedValue([book('lb1', 'Ember Tavern Lore')]);
    mocks.quickRepliesList.mockResolvedValue([quickReply('qr1', 'Greet', 0)]);

    const collections = useCollectionsStore();
    await collections.ensureLoaded('universes');
    await collections.ensureLoaded('characters');
    await collections.ensureLoaded('promptbook');
    await collections.ensureLoaded('lorebooks');
    await collections.ensureLoaded('quickReplies');

    expect(collections.universes.map((entry) => entry.id)).toEqual(['u1']);
    expect(collections.characters.map((entry) => entry.id)).toEqual(['ch1']);
    expect(collections.characters[0]?.display_name).toBe('Mara Vell');
    expect(collections.promptbookEntries.map((entry) => entry.id)).toEqual(['pb1']);
    expect(collections.lorebooks.map((entry) => entry.id)).toEqual(['lb1']);
    expect(collections.quickReplies.map((entry) => entry.id)).toEqual(['qr1']);
    for (const kind of COLLECTION_KINDS) {
      expect(collections.loaded[kind]).toBe(true);
      expect(collections.loading[kind]).toBe(false);
      expect(collections.errors[kind]).toBeNull();
    }
  });

  it('surfaces character catalog errors per kind and keeps other kinds untouched', async () => {
    mocks.charactersList
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'characters offline' })
      .mockResolvedValueOnce([character('ch1', 'Mara Vell')]);

    const collections = useCollectionsStore();
    await collections.ensureLoaded('characters');
    expect(collections.characters).toEqual([]);
    expect(collections.loaded.characters).toBe(false);
    expect(collections.errors.characters).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'characters offline',
    });
    expect(collections.errors.universes).toBeNull();

    await collections.ensureLoaded('characters');
    expect(collections.loaded.characters).toBe(true);
    expect(collections.characters.map((entry) => entry.id)).toEqual(['ch1']);
    expect(collections.errors.characters).toBeNull();
  });

  it('records per-kind toUiError on failure and retries on the next ensureLoaded', async () => {
    mocks.lorebooksList
      .mockRejectedValueOnce({
        status: 503,
        code: 'unavailable',
        message: 'library offline',
        requestId: 'req-2',
      })
      .mockResolvedValueOnce([book('lb1', 'Ember Tavern Lore')]);

    const collections = useCollectionsStore();
    await collections.ensureLoaded('lorebooks');

    expect(collections.loaded.lorebooks).toBe(false);
    expect(collections.loading.lorebooks).toBe(false);
    expect(collections.errors.lorebooks).toEqual({
      message: 'library offline',
      code: 'unavailable',
      status: 503,
      requestId: 'req-2',
    });
    expect(collections.errors.universes).toBeNull();
    expect(collections.universes).toEqual([]);

    collections.clearError('lorebooks');
    expect(collections.errors.lorebooks).toBeNull();

    await collections.ensureLoaded('lorebooks');
    expect(collections.loaded.lorebooks).toBe(true);
    expect(collections.lorebooks.map((entry) => entry.id)).toEqual(['lb1']);
    expect(mocks.lorebooksList).toHaveBeenCalledTimes(2);
  });

  it('refresh forces a reload and keeps prior data on failure', async () => {
    mocks.quickRepliesList
      .mockResolvedValueOnce([quickReply('qr1', 'Greet', 0)])
      .mockResolvedValueOnce([quickReply('qr2', 'Nudge NPC', 1)])
      .mockRejectedValueOnce({ status: 500, code: 'internal', message: 'boom' });

    const collections = useCollectionsStore();
    await collections.ensureLoaded('quickReplies');
    await collections.refresh('quickReplies');
    expect(collections.quickReplies.map((entry) => entry.id)).toEqual(['qr2']);

    await collections.refresh('quickReplies');
    expect(collections.quickReplies.map((entry) => entry.id)).toEqual(['qr2']);
    expect(collections.loaded.quickReplies).toBe(true);
    expect(collections.loading.quickReplies).toBe(false);
    expect(collections.errors.quickReplies).toEqual({
      message: 'boom',
      code: 'internal',
      status: 500,
    });
    expect(mocks.quickRepliesList).toHaveBeenCalledTimes(3);
  });

  it('loadUniverse fetches detail, updates the cached list, and surfaces errors', async () => {
    const detailed = universe('u1', 'The Ember Tavern', 'The Cellar Door', 'A cold draft slips in.');
    mocks.universesList.mockResolvedValue([universe('u1', 'The Ember Tavern')]);
    mocks.universesGet
      .mockResolvedValueOnce(detailed)
      .mockRejectedValueOnce({ status: 404, code: 'not_found', message: 'universe not found' });

    const collections = useCollectionsStore();
    await collections.ensureLoaded('universes');

    const card = await collections.loadUniverse('u1');
    expect(mocks.universesGet).toHaveBeenCalledWith('u1');
    expect(card?.data.scenarios?.[0]?.name).toBe('The Cellar Door');
    expect(collections.universes[0]?.data.scenarios?.[0]?.name).toBe('The Cellar Door');

    const failed = await collections.loadUniverse('u1');
    expect(failed).toBeNull();
    expect(collections.errors.universes).toEqual({
      message: 'universe not found',
      code: 'not_found',
      status: 404,
    });
    expect(collections.universes[0]?.data.scenarios?.[0]?.name).toBe('The Cellar Door');
  });
});
