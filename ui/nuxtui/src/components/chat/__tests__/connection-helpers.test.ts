import { describe, expect, it } from 'vitest';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import {
  CONNECTION_LOCKED_REASON,
  CONNECTIONS_DEFAULTS_PATH,
  CONNECTIONS_LIST_PATH,
  chatConnectionLabel,
  connectionDeepLink,
  connectionGuide,
  quickSwitchOptions,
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

  it('formats connection labels and quick-switch options filtered to chat connections', () => {
    expect(chatConnectionLabel(conns[0]!)).toBe('Fast - m1 (ctx 8192)');
    expect(chatConnectionLabel({ id: 'x', name: '  ', model: '', context_size: 0 })).toBe('x - no model');

    const options = quickSwitchOptions(conns, conns[1]);
    expect(options[0]?.value).toBe('');
    expect(options[0]?.label).toBe('Inherit profile Normal chat default: Long - m2 (ctx 32768)');
    expect(options.map((option) => option.value)).toEqual(['', 'c1', 'c2']);
    expect(options.some((option) => option.label.includes('Image'))).toBe(false);

    const unconfigured = quickSwitchOptions(conns, null);
    expect(unconfigured[0]).toEqual({
      label: 'Inherit profile Normal chat default (not configured)',
      value: '',
    });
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
