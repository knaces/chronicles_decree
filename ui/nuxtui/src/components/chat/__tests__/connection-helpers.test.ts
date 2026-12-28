import { describe, expect, it } from 'vitest';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import {
  BREAKS_CACHE_LABEL,
  CONNECTION_LOCKED_REASON,
  CONNECTIONS_DEFAULTS_PATH,
  CONNECTIONS_LIST_PATH,
  KEEPS_CACHE_LABEL,
  chatConnectionLabel,
  connectionDeepLink,
  connectionGuide,
  quickSwitchItems,
  resolveChatConnection,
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
    options: {},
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

describe('chat connection quick switch helpers', () => {
  const conns = [
    connection({ id: 'c1', name: 'Fast', model: 'm1', context_size: 8192, type: 'chat' }),
    connection({ id: 'c2', name: 'Long', model: 'm2', context_size: 32768, type: 'chat' }),
    connection({ id: 'img', name: 'Image', model: 'im', context_size: 4096, type: 'image' }),
  ];

  it('resolves override, inheritance, lock, missing, invalid, wrong type, and unknown', () => {
    const override = resolveChatConnection({
      overrideId: 'c1',
      profileDefaultId: 'c2',
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(override.effectiveId).toBe('c1');
    expect(override.overrideId).toBe('c1');
    expect(override.connection?.id).toBe('c1');
    expect(override.validity).toBe('ok');
    expect(override.warning).toBeNull();
    expect(override.locked).toBe(false);
    expect(override.lockReason).toBeNull();

    const inherited = resolveChatConnection({
      overrideId: '',
      profileDefaultId: '  c2  ',
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(inherited.overrideId).toBeNull();
    expect(inherited.effectiveId).toBe('c2');
    expect(inherited.validity).toBe('ok');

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
    expect(missing.effectiveId).toBeNull();
    expect(missing.warning).toContain('No normal chat connection');
    expect(missing.warning).toContain('Normal chat role');

    const invalid = resolveChatConnection({
      overrideId: 'gone',
      profileDefaultId: null,
      connections: conns,
      settingsLoaded: true,
      textJobActive: false,
    });
    expect(invalid.validity).toBe('invalid');
    expect(invalid.connection).toBeNull();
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

    const unknown = resolveChatConnection({
      overrideId: 'c1',
      profileDefaultId: null,
      connections: conns,
      settingsLoaded: false,
      textJobActive: false,
    });
    expect(unknown.validity).toBe('unknown');
    expect(unknown.warning).toBeNull();
  });

  it('formats the one-line label of the party pickers', () => {
    expect(chatConnectionLabel(conns[0]!)).toBe('Fast - m1 (ctx 8192)');
    expect(chatConnectionLabel({ id: 'x', name: '  ', model: '', context_size: 0 })).toBe('x - no model');
  });

  it('lists chat connections by name, with model and temperature', () => {
    const [items] = quickSwitchItems({
      connections: [
        connection({ id: 'calm', name: 'Calm', model: 'glm', options: { temperature: 0.6, top_p: 0.9 } }),
        connection({ id: 'wild', name: 'Wild', model: 'glm', options: { temperature: 1.2, top_p: 0.9, stop: ['x'] } }),
        connection({ id: 'other', name: '', model: 'solo', context_size: 4096 }),
        conns[2]!,
      ],
      current: null,
      cacheGroups: true,
    });
    expect(items).toEqual([
      { label: 'Calm', value: 'calm', temperature: 'T.6', description: 'glm' },
      { label: 'Wild', value: 'wild', temperature: 'T1.2', description: 'glm' },
      { label: 'solo', value: 'other', description: 'solo' },
    ]);
  });

  it('names the settings that differ where model and temperature are the same', () => {
    const [items] = quickSwitchItems({
      connections: [
        connection({ id: 'a', name: 'A', api_id: 'x' }),
        connection({
          id: 'b',
          name: 'B',
          api_id: 'y',
          context_size: 32000,
          options: { max_tokens: 400, stop: ['x'] },
          provider_config: { order: ['deepinfra'] },
          scroll: { budget: { mode: 'simple', preset: 'traditional' } },
        }),
      ],
      current: null,
      cacheGroups: false,
      apiName: (id) => `api ${id}`,
    });
    expect(items?.[1]?.description).toBe(
      'gpt-4o-mini · API api y · context size 32,000 · context split traditional · response size 400 · own stop · provider deepinfra',
    );
    expect(items?.[0]?.description).toContain('context size 8,192');
    expect(items?.[0]?.description).toContain('response size not set');
  });

  it('puts what keeps the cache of the current connection first', () => {
    const rows = [
      connection({ id: 'far', cache_identity: 'b' }),
      connection({ id: 'now', cache_identity: 'a' }),
      connection({ id: 'big', cache_identity: 'a', context_size: 64000 }),
      connection({ id: 'near', cache_identity: 'a', options: { temperature: 1 } }),
    ];
    const ids = (input: Partial<Parameters<typeof quickSwitchItems>[0]>) =>
      quickSwitchItems({ connections: rows, current: rows[1]!, cacheGroups: true, ...input }).map((group) =>
        group.map((item) => item.value ?? item.label),
      );
    expect(ids({})).toEqual([
      [KEEPS_CACHE_LABEL, 'now', 'near'],
      [BREAKS_CACHE_LABEL, 'far', 'big'],
    ]);
    // With a size of its own the chat ignores the one of the connection.
    expect(ids({ chatContextSize: 16000 })[0]).toEqual([KEEPS_CACHE_LABEL, 'now', 'big', 'near']);
    expect(ids({ cacheGroups: false })).toEqual([['far', 'now', 'big', 'near']]);
    // Nothing true can be said while the current one has no known cache.
    expect(ids({ current: connection({ cache_identity: undefined }) })).toHaveLength(1);
    expect(ids({ connections: [rows[1]!] })).toEqual([['now']]);
  });

  it('maps missing and invalid configuration to Nuxt UI Connections routes', () => {
    expect(connectionDeepLink('c1')).toBe(CONNECTIONS_LIST_PATH);
    expect(connectionDeepLink(' c2 ')).toBe(CONNECTIONS_LIST_PATH);
    expect(connectionDeepLink(null)).toBe(CONNECTIONS_DEFAULTS_PATH);
    expect(connectionDeepLink('')).toBe(CONNECTIONS_DEFAULTS_PATH);

    expect(connectionGuide('missing')).toEqual({
      label: 'Configure Normal chat role',
      to: '/connections/defaults',
    });
    expect(connectionGuide('invalid')).toEqual({
      label: 'Configure connections',
      to: '/connections/connections',
    });
    expect(connectionGuide('ok')).toBeNull();
    expect(connectionGuide('unknown')).toBeNull();
  });
});
