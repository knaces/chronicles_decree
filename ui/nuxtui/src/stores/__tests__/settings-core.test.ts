import { describe, expect, it } from 'vitest';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import {
  CONNECTION_ROLE_KEYS,
  EDITABLE_ROLE_KINDS,
  PARTY_PAIR_COMBINED_LABEL,
  PARTY_ROLE_PAIR_MESSAGE,
  ROLE_DEFAULT_DEFS,
  ROLE_KINDS,
  UNIVERSE_REACTION_KIND,
  UNIVERSE_REACTION_ROLE,
  assignedRoleLabels,
  connectionRoleFit,
  overlayDraftOnEffective,
  readRoleConnectionId,
  resolveRoleDefault,
  roleConnectionOptions,
  validateRoleValues,
} from '../settings-core';

function connection(
  id: string,
  type: 'chat' | 'image' | 'tts',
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

describe('connection role catalog', () => {
  it('exports the exact profile role keys and editable kinds', () => {
    expect(CONNECTION_ROLE_KEYS).toEqual([
      'chat.connection_id',
      'party.role.response_connection_id',
      'party.role.generation_connection_id',
      'image.connection_id',
      'image.text_connection_id',
      'guided.connection_id',
      'reword.connection_id',
      'speech.connection_id',
      'music.connection_id',
      'vectors.connection_id',
    ]);
    expect(EDITABLE_ROLE_KINDS).toEqual([
      'chat',
      'party.response',
      'party.generation',
      'image',
      'image.text',
      'guided',
      'reword',
      'speech',
      'music',
      'vectors',
    ]);
    expect(ROLE_DEFAULT_DEFS.map((def) => def.key)).toEqual([...CONNECTION_ROLE_KEYS]);
    expect(ROLE_DEFAULT_DEFS.map((def) => def.kind)).toEqual([...EDITABLE_ROLE_KINDS]);
    expect(ROLE_KINDS).toEqual([...EDITABLE_ROLE_KINDS, UNIVERSE_REACTION_KIND]);
  });

  it('flags the party pair and declares universe reaction as read-only/optional', () => {
    const partyPair = ROLE_DEFAULT_DEFS.filter((def) => def.pairGroup === 'party');
    expect(partyPair.map((def) => def.kind)).toEqual(['party.response', 'party.generation']);
    expect(ROLE_DEFAULT_DEFS.find((def) => def.kind === 'image')?.connectionType).toBe('image');
    expect(UNIVERSE_REACTION_ROLE.kind).toBe('universe.reaction');
    expect(UNIVERSE_REACTION_ROLE.resolvesFromKey).toBe('party.role.generation_connection_id');
    expect(UNIVERSE_REACTION_ROLE.connectionType).toBe('chat');
    // No invented profile key: resolvesFromKey is one of the real keys.
    expect(CONNECTION_ROLE_KEYS).toContain(UNIVERSE_REACTION_ROLE.resolvesFromKey);
  });
});

describe('readRoleConnectionId', () => {
  it('reads dotted nested values with trimming and flat fallback', () => {
    expect(readRoleConnectionId({ chat: { connection_id: '  conn-1  ' } }, 'chat.connection_id')).toBe(
      'conn-1',
    );
    expect(readRoleConnectionId({ 'chat.connection_id': '  flat-1 ' }, 'chat.connection_id')).toBe(
      'flat-1',
    );
    expect(
      readRoleConnectionId({ chat: { connection_id: 42 }, 'chat.connection_id': 'flat-2' }, 'chat.connection_id'),
    ).toBe('flat-2');
    expect(
      readRoleConnectionId({ chat: { connection_id: '' }, 'chat.connection_id': 'flat-2' }, 'chat.connection_id'),
    ).toBe('');
    expect(readRoleConnectionId({ image: { connection_id: 42 } }, 'image.connection_id')).toBe('');
    expect(readRoleConnectionId({ chat: { connection_id: '   ' } }, 'chat.connection_id')).toBe('');
    expect(readRoleConnectionId(null, 'chat.connection_id')).toBe('');
    expect(readRoleConnectionId(undefined, 'chat.connection_id')).toBe('');
    expect(readRoleConnectionId({ chat: { connection_id: 'c' } }, '')).toBe('');
  });
});

describe('resolveRoleDefault', () => {
  const chatConnections = [connection('chat-a', 'chat', { name: 'Chat A' }), connection('chat-b', 'chat')];
  const imageConnections = [connection('image-a', 'image', { name: 'Image A' })];

  it('resolves a stored leaf with matching connection', () => {
    const resolved = resolveRoleDefault('chat', {
      effectiveValues: { chat: { connection_id: 'chat-a' } },
      storedValues: { chat: { connection_id: 'chat-a' } },
      connections: chatConnections,
    });
    expect(resolved).toMatchObject({
      kind: 'chat',
      key: 'chat.connection_id',
      optional: false,
      expectedType: 'chat',
      value: 'chat-a',
      storedValue: 'chat-a',
      source: 'stored',
      state: 'ok',
      effectiveLabel: 'Chat A',
      warning: null,
    });
    expect(resolved.connection?.id).toBe('chat-a');
    expect('resolvesFromKey' in resolved).toBe(false);
  });

  it('resolves an inherited default when stored is empty', () => {
    const resolved = resolveRoleDefault('guided', {
      effectiveValues: { guided: { connection_id: 'chat-b' } },
      storedValues: {},
      connections: chatConnections,
    });
    expect(resolved.source).toBe('default');
    expect(resolved.value).toBe('chat-b');
    expect(resolved.storedValue).toBe('');
    expect(resolved.state).toBe('ok');
    expect(resolved.connection?.id).toBe('chat-b');
  });

  it('reports unset, missing, and incompatible states with warnings', () => {
    const unset = resolveRoleDefault('chat', {
      effectiveValues: {},
      storedValues: {},
      connections: chatConnections,
    });
    expect(unset).toMatchObject({
      value: '',
      source: 'unset',
      state: 'unset',
      connection: null,
      effectiveLabel: 'Not set',
      warning: null,
    });

    const missing = resolveRoleDefault('chat', {
      effectiveValues: { chat: { connection_id: 'gone' } },
      storedValues: {},
      connections: chatConnections,
    });
    expect(missing.state).toBe('missing');
    expect(missing.warning).toContain('not found');
    expect(missing.connection).toBeNull();

    const incompatible = resolveRoleDefault('chat', {
      effectiveValues: { chat: { connection_id: 'image-a' } },
      storedValues: { chat: { connection_id: 'image-a' } },
      connections: [...chatConnections, ...imageConnections],
    });
    expect(incompatible.state).toBe('incompatible');
    expect(incompatible.connection?.id).toBe('image-a');
    expect(incompatible.warning).toContain('chat connection');
    expect(incompatible.warning).toContain('image connection');

    const imageWrong = resolveRoleDefault('image', {
      effectiveValues: { image: { connection_id: 'chat-a' } },
      connections: chatConnections,
    });
    expect(imageWrong.state).toBe('incompatible');
    expect(imageWrong.expectedType).toBe('image');
    expect(imageWrong.warning).toContain('an image connection');
  });

  it('falls back to stored values when effective values are not loaded yet', () => {
    const resolved = resolveRoleDefault('chat', {
      effectiveValues: {},
      storedValues: { 'chat.connection_id': ' chat-a ' },
      connections: chatConnections,
    });
    expect(resolved.value).toBe('chat-a');
    expect(resolved.source).toBe('stored');
    expect(resolved.state).toBe('ok');
  });

  it('resolves universe reaction from the party generation key and marks it optional', () => {
    const resolved = resolveRoleDefault('universe.reaction', {
      effectiveValues: { party: { role: { generation_connection_id: 'chat-a' } } },
      storedValues: { party: { role: { generation_connection_id: 'chat-a' } } },
      connections: chatConnections,
    });
    expect(resolved.kind).toBe('universe.reaction');
    expect(resolved.key).toBe('party.role.generation_connection_id');
    expect(resolved.resolvesFromKey).toBe('party.role.generation_connection_id');
    expect(resolved.optional).toBe(true);
    expect(resolved.source).toBe('stored');
    expect(resolved.state).toBe('ok');
    expect(resolved.connection?.id).toBe('chat-a');

    const missing = resolveRoleDefault('universe.reaction', {
      effectiveValues: { party: { role: { generation_connection_id: 'gone' } } },
      connections: chatConnections,
    });
    expect(missing.state).toBe('missing');
    expect(missing.warning).toContain('optional');
  });
});

describe('overlayDraftOnEffective', () => {
  it('deep-merges objects, replaces arrays/scalars, skips null/undefined, and is immutable', () => {
    const effective = {
      chat: { connection_id: 'c1' },
      prompting: { promptbook: ['a'], scene: { final_role: 'system', final_instruction: 'keep' } },
      image: { width: 1024 },
    };
    const draft = {
      chat: { connection_id: 'c2' },
      prompting: { promptbook: ['x', 'y'], scene: { final_role: null } },
      image: null,
      unknown: { nested: { value: null } },
    };
    const merged = overlayDraftOnEffective(effective, draft);
    expect(merged).toEqual({
      chat: { connection_id: 'c2' },
      prompting: { promptbook: ['x', 'y'], scene: { final_role: 'system', final_instruction: 'keep' } },
      image: { width: 1024 },
    });
    expect(effective).toEqual({
      chat: { connection_id: 'c1' },
      prompting: { promptbook: ['a'], scene: { final_role: 'system', final_instruction: 'keep' } },
      image: { width: 1024 },
    });
    merged.chat = { connection_id: 'mutated' };
    expect(effective.chat.connection_id).toBe('c1');
  });

  it('handles missing effective/draft inputs', () => {
    expect(overlayDraftOnEffective(null, { chat: { connection_id: 'c1' } })).toEqual({
      chat: { connection_id: 'c1' },
    });
    expect(overlayDraftOnEffective({ chat: { connection_id: 'c1' } }, null)).toEqual({
      chat: { connection_id: 'c1' },
    });
  });
});

describe('connectionRoleFit and roleConnectionOptions', () => {
  const connections = [
    connection('chat-z', 'chat', { name: 'Zeta', model: 'm2' }),
    connection('chat-a', 'chat', { name: 'alpha', model: 'm1' }),
    connection('image-a', 'image', { name: 'Image A' }),
  ];

  it('checks connection type fit for role kinds', () => {
    expect(connectionRoleFit(connections[0], 'chat')).toBe(true);
    expect(connectionRoleFit(connections[2], 'chat')).toBe(false);
    expect(connectionRoleFit(connections[2], 'image')).toBe(true);
    expect(connectionRoleFit(connections[0], 'image.text')).toBe(true);
    expect(connectionRoleFit(null, 'chat')).toBe(false);
    expect(connectionRoleFit({ type: 'image' }, 'image')).toBe(true);
  });

  it('filters to fitting connections plus an assigned incompatible one, labeled and sorted', () => {
    const options = roleConnectionOptions(connections, 'chat', 'image-a');
    expect(options.map((option) => option.value)).toEqual(['chat-a', 'image-a', 'chat-z']);
    expect(options[0]).toEqual({
      value: 'chat-a',
      label: 'alpha (m1)',
      type: 'chat',
      fit: true,
      assigned: false,
    });
    expect(options[1]).toMatchObject({ value: 'image-a', fit: false, assigned: true });
    const withoutAssigned = roleConnectionOptions(connections, 'image');
    expect(withoutAssigned.map((option) => option.value)).toEqual(['image-a']);
    expect(roleConnectionOptions(null, 'chat')).toEqual([]);
  });
});

describe('validateRoleValues', () => {
  const connections = [
    connection('chat-a', 'chat'),
    connection('chat-b', 'chat'),
    connection('image-a', 'image'),
  ];

  it('accepts empty and valid role assignments', () => {
    expect(validateRoleValues({}, connections)).toEqual([]);
    expect(
      validateRoleValues(
        {
          chat: { connection_id: 'chat-a' },
          party: {
            role: { response_connection_id: 'chat-a', generation_connection_id: 'chat-b' },
          },
          image: { connection_id: 'image-a', text_connection_id: 'chat-b' },
          guided: { connection_id: 'chat-a' },
        },
        connections,
      ),
    ).toEqual([]);
  });

  it('reports missing and wrong-type references naming the leaf key', () => {
    const issues = validateRoleValues(
      {
        chat: { connection_id: 'gone' },
        image: { connection_id: 'chat-a' },
        'guided.connection_id': 'missing-flat',
      },
      connections,
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        { path: 'chat.connection_id', message: 'chat.connection_id: connection not found' },
        { path: 'image.connection_id', message: 'image.connection_id: must reference an image connection' },
        { path: 'guided.connection_id', message: 'guided.connection_id: connection not found' },
      ]),
    );
  });

  it('enforces the party pair (both set or both empty)', () => {
    const responseOnly = validateRoleValues(
      { party: { role: { response_connection_id: 'chat-a' } } },
      connections,
    );
    expect(responseOnly).toEqual([
      {
        path: 'party.role.generation_connection_id',
        message: PARTY_ROLE_PAIR_MESSAGE,
      },
    ]);
    const generationOnly = validateRoleValues(
      { party: { role: { generation_connection_id: 'chat-a' } } },
      connections,
    );
    expect(generationOnly).toEqual([
      {
        path: 'party.role.response_connection_id',
        message: PARTY_ROLE_PAIR_MESSAGE,
      },
    ]);
    expect(
      validateRoleValues(
        { party: { role: { response_connection_id: 'chat-a', generation_connection_id: 'chat-b' } } },
        connections,
      ),
    ).toEqual([]);
  });
});

describe('assignedRoleLabels', () => {
  it('labels assigned roles, combining the party pair once and omitting universe reaction', () => {
    const effective = {
      chat: { connection_id: 'c1' },
      party: {
        role: { response_connection_id: 'c2', generation_connection_id: 'c2' },
      },
      image: { connection_id: 'c3', text_connection_id: 'c1' },
      guided: { connection_id: 'c1' },
    };
    expect(assignedRoleLabels('c1', effective)).toEqual(['Chat', 'Picture descriptions', 'Guided add']);
    expect(assignedRoleLabels('c2', effective)).toEqual([PARTY_PAIR_COMBINED_LABEL]);
    expect(assignedRoleLabels('c3', effective)).toEqual(['Pictures']);
    expect(assignedRoleLabels('none', effective)).toEqual([]);
    expect(assignedRoleLabels('c4', { compression: { llm: { connection_id: 'c4' } } })).toEqual(['Compression']);
    expect(assignedRoleLabels('', effective)).toEqual([]);
  });

  it('labels a single party half independently when only one half matches', () => {
    const effective = {
      party: { role: { response_connection_id: 'c1', generation_connection_id: 'c2' } },
    };
    expect(assignedRoleLabels('c1', effective)).toEqual(['Party replies']);
    expect(assignedRoleLabels('c2', effective)).toEqual(['Party consolidated calls']);
  });

  it('does not add a separate star for universe reaction', () => {
    const effective = {
      party: { role: { response_connection_id: 'other', generation_connection_id: 'c9' } },
    };
    expect(assignedRoleLabels('c9', effective)).toEqual(['Party consolidated calls']);
  });
});
