import { describe, expect, it } from 'vitest';
import type {
  ChatSettings,
  ConnectionDTO,
  Party,
  PartyMember,
  Sheet,
} from '@/contracts/wire.generated';
import {
  INHERIT_CONNECTION_VALUE,
  MAX_PARTY_TRIGGERS,
  NO_CHARACTER_VALUE,
  PARTY_FALLBACK_OPTIONS,
  PARTY_ORDER_OPTIONS,
  PARTY_RESPONSE_MODE_OPTIONS,
  PARTY_TRIGGER_MODE_OPTIONS,
  PARTY_TRIGGER_TURN_BASIS_OPTIONS,
  PARTY_UNIVERSE_REACTION_OPTIONS,
  addableCharacters,
  buildPartyDraft,
  buildPartyPutBody,
  buildPartySettingsDraft,
  buildPartySettingsPatch,
  characterLabel,
  characterSelectItems,
  characterSelectValue,
  characterValueFromSelect,
  connectionSelectItems,
  connectionSelectValue,
  connectionValueFromSelect,
  createMemberFromCharacter,
  declaredToggleNames,
  emptyPartyDraft,
  memberRepliesWhen,
  parseTriggerToken,
  partyDraftDirty,
  partyRevision,
  validatePartyDraft,
  validatePartySettingsDraft,
  worldSummary,
  worldTurnsOf,
  validateTriggerToken,
} from '../party-helpers';
import { initials } from '@/shared/initials';
import type {
  PartyDraft,
  PartyDraftMember,
  PartyDraftToggle,
  PartySettingsDraft,
} from '../party-helpers';

function makeMember(overrides: Partial<PartyMember> = {}): PartyMember {
  return {
    character_id: 'char-1',
    connection_id: '',
    created_at: 1,
    enabled: true,
    id: '1',
    name: 'Mira',
    overrides: {},
    present: false,
    revision: 1,
    toggle_state: {},
    match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
    toggles: {},
    trigger_mode: 'normal',
    triggers: [],
    updated_at: 1,
    ...overrides,
  };
}

function makeParty(overrides: Partial<Party> = {}): Party {
  return {
    created_at: 1,
    members: [],
    fallback: 'none', order: 'roster',
    response_mode: 'parallel',
    revision: 7,
    universe_reaction: 'off',
    updated_at: 1,
    user: { character_id: '', name: 'Alex' },
    ...overrides,
  };
}

function makeSettings(values: Record<string, unknown> = {}, revision = 5): ChatSettings {
  return { revision, updated_at: 1, values };
}

function makeConnection(overrides: Partial<ConnectionDTO> = {}): ConnectionDTO {
  return {
    id: 'conn-1',
    name: 'Chatty',
    model: 'model-a',
    type: 'chat',
    context_size: 8192,
    ...overrides,
  } as unknown as ConnectionDTO;
}

function makeSheet(overrides: { id: string; name?: string; display_name?: string; note?: string }): Sheet {
  return {
    id: overrides.id,
    name: overrides.name ?? '',
    display_name: overrides.display_name ?? '',
    ...(overrides.note && { data: { note: overrides.note } }),
  } as unknown as Sheet;
}

function draftWithMember(member: PartyDraftMember): PartyDraft {
  const draft = emptyPartyDraft();
  draft.members.push(member);
  return draft;
}

function freshMember(overrides: Partial<PartyDraftMember> = {}): PartyDraftMember {
  return {
    ...createMemberFromCharacter({ id: 'char-1', display_name: 'Mira' }, 'm1'),
    ...overrides,
  };
}

const noWorld = { worldAdvance: 'none', world: false, worldTriggers: ['turn:party:1'], mentions: 1, variety: 0.5 };

describe('party draft model', () => {
  it('returns empty defaults and new-member defaults from character display_name', () => {
    expect(emptyPartyDraft()).toEqual({
      user: { name: '', characterId: '' },
      members: [],
      fallback: 'none', order: 'roster',
      responseMode: 'parallel',
      universeReaction: 'off',
    });
    expect(buildPartyDraft(null)).toEqual(emptyPartyDraft());

    const created = createMemberFromCharacter(
      { id: ' char-2 ', display_name: ' Mira Prime ', name: 'mira' },
      'new-member:1',
    );
    expect(created).toEqual({
      key: 'new-member:1',
      id: '',
      name: 'Mira Prime',
      characterId: 'char-2',
      connectionId: '',
      enabled: true,
      present: false,
      triggerMode: 'normal',
      triggers: [],
      toggles: [],
      matchTurns: 1,
      fuzzy: true,
      wordOrder: 'any_order',
      cooldown: 0,
      overrides: { responseConnectionId: '', generationConnectionId: '', instructionAppend: '' },
    });
    // Only display_name seeds the name; a missing display_name leaves it blank.
    const unnamed = createMemberFromCharacter({ id: 'char-3', name: 'fallback' }, 'k');
    expect(unnamed.name).toBe('');
  });

  it('maps a server party into a draft (toggles, state sanitizing, overrides, enums, last turn)', () => {
    const party = makeParty({
      user: { character_id: 'persona', name: 'Alex' },
      fallback: 'none', order: 'random',
      response_mode: 'grouped',
      universe_reaction: 'individual',
      members: [
        makeMember({
          id: '2',
          name: 'Mira',
          character_id: 'char-2',
          connection_id: 'conn-2',
          enabled: false,
          present: true,
          trigger_mode: 'sticky',
          triggers: ['keyword:hi', 'always'],
          toggles: { mood: false, focus: true },
          toggle_state: { focus: false, ghost: true, mood: 'bad' },
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
          overrides: {
            response_connection_id: ' conn-1 ',
            generation_connection_id: 'conn-2',
            instruction_append: 'Be brief',
          },
        }),
      ],
    });
    const draft = buildPartyDraft(party);
    expect(draft.user).toEqual({ name: 'Alex', characterId: 'persona' });
    expect(draft.order).toBe('random');
    expect(draft.responseMode).toBe('grouped');
    expect(draft.universeReaction).toBe('individual');
    const member = draft.members[0]!;
    expect(member.key).toBe('existing:2');
    expect(member.id).toBe('2');
    expect(member.name).toBe('Mira');
    expect(member.characterId).toBe('char-2');
    expect(member.connectionId).toBe('conn-2');
    expect(member.enabled).toBe(false);
    expect(member.present).toBe(true);
    expect(member.triggerMode).toBe('sticky');
    expect(member.triggers).toEqual(['keyword:hi', 'always']);
    // Sorted declared toggles only; undeclared stored state is dropped and a
    // non-boolean state falls back to the declared default.
    expect(member.toggles).toEqual<PartyDraftToggle[]>([
      { key: 'toggle:focus', name: 'focus', defaultActive: true, state: false },
      { key: 'toggle:mood', name: 'mood', defaultActive: false, state: false },
    ]);
    expect(member.overrides).toEqual({
      responseConnectionId: 'conn-1',
      generationConnectionId: 'conn-2',
      instructionAppend: 'Be brief',
    });

    const normalized = buildPartyDraft(
      makeParty({
        order: 'weird',
        response_mode: 'weird',
        universe_reaction: 'weird',
        members: [makeMember({ trigger_mode: 'weird' })],
      }),
    );
    expect(normalized.order).toBe('roster');
    expect(normalized.responseMode).toBe('parallel');
    expect(normalized.universeReaction).toBe('off');
    expect(normalized.members[0]?.triggerMode).toBe('normal');
    expect(partyRevision(party)).toBe(7);
    expect(partyRevision(null)).toBe(0);
  });

  it('builds the strict PUT body exactly', () => {
    const party = makeParty({
      user: { character_id: ' persona ', name: ' Alex ' },
      fallback: 'none', order: 'random',
      response_mode: 'grouped',
      universe_reaction: 'individual',
      members: [
        makeMember({
          id: '2',
          name: ' Mira ',
          character_id: 'char-2',
          connection_id: ' conn-2 ',
          enabled: false,
          present: true,
          trigger_mode: 'sticky',
          triggers: [' keyword:hi ', 'always'],
          toggles: { focus: true, mood: false },
          toggle_state: { focus: false, ghost: true },
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
          overrides: {
            response_connection_id: ' conn-1 ',
            generation_connection_id: '',
            instruction_append: '  Be brief  ',
          },
        }),
      ],
    });
    const body = buildPartyPutBody(buildPartyDraft(party), 7);
    expect(body).toEqual({
      expected_revision: 7,
      fallback: 'none', order: 'random',
      response_mode: 'grouped',
      universe_reaction: 'individual',
      user: { name: 'Alex', character_id: 'persona' },
      members: [
        {
          id: '2',
          name: 'Mira',
          character_id: 'char-2',
          connection_id: 'conn-2',
          enabled: false,
          present: true,
          trigger_mode: 'sticky',
          triggers: ['keyword:hi', 'always'],
          toggles: { focus: true, mood: false },
          toggle_state: { focus: false, mood: false },
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
          overrides: { response_connection_id: 'conn-1', instruction_append: 'Be brief' },
        },
      ],
    });
    expect(Object.keys(body.members[0]!).sort()).toEqual([
      'character_id',
      'connection_id',
      'cooldown',
      'enabled',
      'fuzzy',
      'id',
      'match_turns',
      'name',
      'overrides',
      'present',
      'toggle_state',
      'toggles',
      'trigger_mode',
      'triggers',
      'word_order',
    ]);

    // New members carry blank ids.
    const draft = emptyPartyDraft();
    draft.members.push({
      ...createMemberFromCharacter({ id: 'char-3', display_name: 'Newbie' }, 'new-member:1'),
      connectionId: '',
      overrides: { responseConnectionId: '', generationConnectionId: '', instructionAppend: '' },
    });
    const newBody = buildPartyPutBody(draft, 0);
    expect(newBody.members[0]).toEqual({
      id: '',
      name: 'Newbie',
      character_id: 'char-3',
      connection_id: '',
      enabled: true,
      present: false,
      trigger_mode: 'normal',
      triggers: [],
      toggles: {},
      toggle_state: {},
      match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
      overrides: {},
    });
    // Blank names are allowed (server resolves from character or leaves empty).
    draft.members[0]!.name = '';
    expect(buildPartyPutBody(draft, 0).members[0]?.name).toBe('');
  });

  it('prunes toggle_state to declared toggles across removal and rename', () => {
    const party = makeParty({
      members: [
        makeMember({
          id: '5',
          toggles: { focus: true, mood: false },
          toggle_state: { focus: false, ghost: true, mood: 'bad' },
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
        }),
      ],
    });
    const draft = buildPartyDraft(party);
    draft.members[0]!.name = '';
    let body = buildPartyPutBody(draft, 0);
    expect(body.members[0]!.toggles).toEqual({ focus: true, mood: false });
    expect(body.members[0]!.toggle_state).toEqual({ focus: false, mood: false });

    const member = draft.members[0]!;
    member.toggles = member.toggles.filter((toggle) => toggle.name !== 'mood');
    body = buildPartyPutBody(draft, 0);
    expect(body.members[0]!.toggles).toEqual({ focus: true });
    expect(body.members[0]!.toggle_state).toEqual({ focus: false });

    // Rename moves both declared default and state under the new name.
    member.toggles = [{ key: 'toggle:focus', name: ' attention ', defaultActive: true, state: true }];
    body = buildPartyPutBody(draft, 0);
    expect(body.members[0]!.toggles).toEqual({ attention: true });
    expect(body.members[0]!.toggle_state).toEqual({ attention: true });
    expect(Object.keys(body.members[0]!.toggle_state)).not.toContain('focus');
  });

  it('diffs party drafts canonically (whitespace-only edits stay clean)', () => {
    const party = makeParty({
      members: [
        makeMember({
          id: '1',
          name: 'Mira',
          toggles: { focus: false },
          triggers: ['always'],
        }),
        makeMember({ id: '2', name: 'Nolan' }),
      ],
    });
    const baseline = buildPartyDraft(party);
    const draft = buildPartyDraft(party);
    expect(partyDraftDirty(draft, baseline)).toBe(false);

    // Whitespace-only edits canonicalize away.
    draft.user.name = '  Alex  ';
    draft.members[0]!.name = ' Mira ';
    draft.members[0]!.triggers = [' always '];
    expect(partyDraftDirty(draft, baseline)).toBe(false);

    draft.members[0]!.name = 'Mira Prime';
    expect(partyDraftDirty(draft, baseline)).toBe(true);
    draft.members[0]!.name = 'Mira';
    expect(partyDraftDirty(draft, baseline)).toBe(false);

    // Reorder, toggle state, override, settings and enum edits are dirty.
    const swap = buildPartyDraft(party);
    swap.members = [swap.members[1]!, swap.members[0]!];
    expect(partyDraftDirty(swap, baseline)).toBe(true);

    const toggle = buildPartyDraft(party);
    toggle.members[0]!.toggles[0]!.state = true;
    expect(partyDraftDirty(toggle, baseline)).toBe(true);

    const override = buildPartyDraft(party);
    override.members[0]!.overrides.instructionAppend = 'Be brief';
    expect(partyDraftDirty(override, baseline)).toBe(true);

    const order = buildPartyDraft(party);
    order.order = 'random';
    expect(partyDraftDirty(order, baseline)).toBe(true);

    const response = buildPartyDraft(party);
    response.responseMode = 'grouped';
    expect(partyDraftDirty(response, baseline)).toBe(true);

    const reaction = buildPartyDraft(party);
    reaction.universeReaction = 'user';
    expect(partyDraftDirty(reaction, baseline)).toBe(true);
  });
});

describe('trigger grammar', () => {
  it('parses every valid trigger token shape and validates declared toggles', () => {
    const valid: Array<[string, unknown]> = [
      ['always', { kind: 'always', token: 'always' }],
      ['  always  ', { kind: 'always', token: 'always' }],
      ['keyword:sword', { kind: 'keyword', token: 'keyword:sword', keywords: ['sword'] }],
      [
        'keyword:sword, magic',
        { kind: 'keyword', token: 'keyword:sword, magic', keywords: ['sword', 'magic'] },
      ],
      ['turn:universe:2', { kind: 'turn', token: 'turn:universe:2', basis: 'universe', every: 2 }],
      ['turn:round:1', { kind: 'turn', token: 'turn:round:1', basis: 'round', every: 1 }],
      ['turn:any:3', { kind: 'turn', token: 'turn:any:3', basis: 'any', every: 3 }],
      ['probability:0.5', { kind: 'probability', token: 'probability:0.5', chance: 0.5 }],
      ['probability:0', { kind: 'probability', token: 'probability:0', chance: 0 }],
      ['probability:1', { kind: 'probability', token: 'probability:1', chance: 1 }],
      ['probability:1e-1', { kind: 'probability', token: 'probability:1e-1', chance: 0.1 }],
      ['toggle:alert', { kind: 'toggle', token: 'toggle:alert', toggle: 'alert' }],
      ['toggle: alert ', { kind: 'toggle', token: 'toggle: alert', toggle: 'alert' }],
      ['angry', { kind: 'label', token: 'angry', label: 'angry' }],
      ['  active label  ', { kind: 'label', token: 'active label', label: 'active label' }],
    ];
    for (const [raw, expected] of valid) {
      expect(parseTriggerToken(raw), raw).toEqual(expected);
      expect(validateTriggerToken(raw, ['alert']), raw).toBeNull();
    }
  });

  it('rejects each malformed token case and undeclared toggles', () => {
    const invalid: Array<[string, string]> = [
      ['', 'blank'],
      ['   ', 'blank'],
      ['keyword:', 'at least one keyword'],
      ['keyword:  ', 'at least one keyword'],
      ['keyword: , ', 'at least one keyword'],
      ['keyword:sword,', 'at least one keyword'],
      ['turn:', 'Turn trigger'],
      ['turn:universe', 'Turn trigger'],
      ['turn:universe:0', 'Turn trigger'],
      ['turn:universe:-1', 'Turn trigger'],
      ['turn:universe:x', 'Turn trigger'],
      ['turn:bad:2', 'Turn trigger'],
      ['turn:universe:2:3', 'Turn trigger'],
      ['probability:', 'Probability must'],
      ['probability:nope', 'Probability must'],
      ['probability:1.1', 'Probability must'],
      ['probability:-0.1', 'Probability must'],
      ['probability:NaN', 'Probability must'],
      ['probability:Infinity', 'Probability must'],
      ['toggle:', 'Toggle trigger'],
      ['toggle:   ', 'Toggle trigger'],
      ['bogus:x', 'Unknown trigger prefix'],
      [':x', 'Unknown trigger prefix'],
    ];
    for (const [raw, fragment] of invalid) {
      expect(parseTriggerToken(raw), raw).toBeNull();
      const error = validateTriggerToken(raw, ['alert']);
      expect(error, raw).not.toBeNull();
      expect(error, raw).toContain(fragment);
    }

    // There is no switch called tokens parse but fail validation until declared.
    expect(parseTriggerToken('toggle:ghost')).toEqual({
      kind: 'toggle',
      token: 'toggle:ghost',
      toggle: 'ghost',
    });
    expect(validateTriggerToken('toggle:ghost', ['alert'])).toContain('There is no switch called');
    expect(validateTriggerToken('toggle:ghost', [])).toContain('There is no switch called');
    expect(validateTriggerToken('toggle:ghost', ['ghost'])).toBeNull();
  });

  it('collects declared toggle names trimmed, unique, and in order', () => {
    expect(
      declaredToggleNames([
        { key: 'a', name: ' focus ', defaultActive: false, state: false },
        { key: 'b', name: '', defaultActive: false, state: false },
        { key: 'c', name: 'focus', defaultActive: true, state: true },
        { key: 'd', name: 'alert', defaultActive: false, state: false },
      ]),
    ).toEqual(['focus', 'alert']);
  });
});

describe('draft validation', () => {
  it('allows blank user/member names and blanks with no errors; keys are stable paths', () => {
    const draft = draftWithMember(freshMember({ name: '', connectionId: '' }));
    draft.user.name = '';
    expect(validatePartyDraft(draft, { connectionIds: ['conn-1'] })).toEqual({});

    const invalid = draftWithMember(
      freshMember({
        key: 'm1',
        connectionId: 'ghost',
        overrides: {
          responseConnectionId: 'conn-2',
          generationConnectionId: 'missing',
          instructionAppend: '',
        },
        toggles: [
          { key: 't1', name: '  ', defaultActive: false, state: false },
          { key: 't2', name: 'focus', defaultActive: false, state: false },
          { key: 't3', name: ' focus ', defaultActive: false, state: false },
        ],
        triggers: ['probability:2', 'toggle:ghost', 'keyword:sword, magic', 'turn:universe:0'],
      }),
    );
    const errors = validatePartyDraft(invalid, { connectionIds: ['conn-1'] });
    expect(Object.keys(errors).sort()).toEqual([
      'members.m1.connectionId',
      'members.m1.overrides.generationConnectionId',
      'members.m1.overrides.responseConnectionId',
      'members.m1.toggles.t1',
      'members.m1.toggles.t3',
      'members.m1.triggers.0',
      'members.m1.triggers.1',
      'members.m1.triggers.3',
    ]);
    expect(errors['members.m1.connectionId']).toBe('Connection "ghost" not found.');
    expect(errors['members.m1.overrides.responseConnectionId']).toBe(
      'Connection "conn-2" not found.',
    );
    expect(errors['members.m1.overrides.generationConnectionId']).toBe(
      'Connection "missing" not found.',
    );
    expect(errors['members.m1.toggles.t1']).toBe('Give the switch a name.');
    expect(errors['members.m1.toggles.t3']).toBe('Two switches are called "focus".');
    expect(errors['members.m1.triggers.0']).toContain('Probability');
    expect(errors['members.m1.triggers.1']).toContain('There is no switch called');
    expect(errors['members.m1.triggers.3']).toContain('Turn trigger');

    // Connection existence checks skip entirely when connection ids are unknown.
    const unloaded = validatePartyDraft(invalid, { connectionIds: null });
    expect(unloaded['members.m1.connectionId']).toBeUndefined();
    expect(unloaded['members.m1.overrides.responseConnectionId']).toBeUndefined();
    expect(unloaded['members.m1.overrides.generationConnectionId']).toBeUndefined();
    expect(unloaded['members.m1.toggles.t1']).toBe('Give the switch a name.');

    // Valid connections clear connection errors.
    const fixed = freshMember({
      key: 'm1',
      connectionId: 'conn-1',
      overrides: {
        responseConnectionId: 'conn-1',
        generationConnectionId: '',
        instructionAppend: '',
      },
    });
    expect(validatePartyDraft(draftWithMember(fixed), { connectionIds: ['conn-1'] })).toEqual({});
  });

  it('flags duplicate triggers, trigger count cap, and invalid settings connection refs', () => {
    const duplicate = draftWithMember(freshMember({ triggers: ['always', ' always '] }));
    expect(validatePartyDraft(duplicate)['members.m1.triggers.1']).toBe(
      'Duplicate trigger "always".',
    );

    const overflow = draftWithMember(
      freshMember({ triggers: new Array(MAX_PARTY_TRIGGERS + 1).fill('always') }),
    );
    const overflowErrors = validatePartyDraft(overflow);
    expect(overflowErrors['members.m1.triggers']).toBe(
      `At most ${MAX_PARTY_TRIGGERS} triggers are allowed.`,
    );

    expect(
      validatePartySettingsDraft(
        { enabled: true, responseConnectionId: 'ghost', generationConnectionId: 'missing', ...noWorld },
        { connectionIds: ['conn-1'] },
      ),
    ).toEqual({
      'settings.responseConnectionId': 'Connection "ghost" not found.',
      'settings.generationConnectionId': 'Connection "missing" not found.',
    });
    expect(
      validatePartySettingsDraft(
        { enabled: true, responseConnectionId: 'ghost', generationConnectionId: '', ...noWorld },
        { connectionIds: null },
      ),
    ).toEqual({});
    expect(
      validatePartySettingsDraft(
        { enabled: true, responseConnectionId: 'conn-1', generationConnectionId: '', ...noWorld },
        { connectionIds: ['conn-1'] },
      ),
    ).toEqual({});
  });
});

describe('party settings draft and patch plan', () => {
  it('reads party.* keys with absent party.enabled defaulting to enabled', () => {
    expect(buildPartySettingsDraft(null)).toEqual({
      enabled: true,
      responseConnectionId: '',
      generationConnectionId: '',
      ...noWorld,
    });
    expect(buildPartySettingsDraft(makeSettings({ greeting_index: 2 }))).toEqual({
      enabled: true,
      responseConnectionId: '',
      generationConnectionId: '',
      ...noWorld,
    });
    expect(
      buildPartySettingsDraft(
        makeSettings({
          'party.enabled': false,
          'party.response_connection_id': ' conn-1 ',
          'party.generation_connection_id': 'conn-2',
        }),
      ),
    ).toEqual({ enabled: false, responseConnectionId: 'conn-1', generationConnectionId: 'conn-2', ...noWorld });
    expect(buildPartySettingsDraft(makeSettings({ 'party.enabled': 'nope' })).enabled).toBe(true);
    expect(
      buildPartySettingsDraft(makeSettings({ 'party.response_connection_id': 3 }))
        .responseConnectionId,
    ).toBe('');
  });

  it('keeps the world of a party chat out of the patch until it changes', () => {
    const baseline = buildPartySettingsDraft(null);
    const on = { ...baseline, world: true, worldTriggers: ['keyword:storm'] };
    expect(buildPartySettingsPatch(on, baseline).patch).toEqual({
      'party.chat.world': true,
      'party.chat.world_triggers': ['keyword:storm'],
    });
    expect(buildPartySettingsDraft(makeSettings({ 'party.chat.world': true, 'party.chat.world_triggers': ['keyword:storm'] }))).toEqual(on);
    expect(validatePartySettingsDraft({ ...on, worldTriggers: ['keyword:'] })).toHaveProperty(['members.world.triggers.0']);
    expect(validatePartySettingsDraft({ ...on, worldTriggers: [] })).toHaveProperty(['members.world.triggers']);
  });

  it('takes the turns of the world from the chat, else the profile, else once per round', () => {
    const profile: Record<string, unknown> = { 'party.chat.world': true, 'party.chat.world_triggers': ['turn:party:3'] };
    expect(worldTurnsOf({}, () => undefined)).toEqual({ on: false, triggers: ['turn:party:1'] });
    expect(worldTurnsOf({}, (path) => profile[path])).toEqual({ on: true, triggers: ['turn:party:3'] });
    expect(worldTurnsOf({ 'party.chat.world': false }, (path) => profile[path]).on).toBe(false);
  });

  it('says how often the world comes', () => {
    expect(worldSummary(['turn:party:1'], 4)).toBe('Auto 1x: every 4 messages');
    expect(worldSummary(['turn:party:2'], 1)).toBe('Auto 2x: every 4 messages');
    expect(worldSummary(['turn:party:1'])).toBe('Auto 1x: once per round of the party');
    expect(worldSummary(['turn:party:3'])).toBe('Auto 3x: every 3 rounds of the party');
    expect(worldSummary(['turn:any:5', 'keyword:storm, rain', 'probability:0.05'], 4)).toBe('Every 5 messages; storm, rain; 5% chance');
    expect(worldSummary([])).toBe('Never');
  });

  it('takes the default for a connection the chat does not hold yet, and keeps an empty one empty', () => {
    const roles = (role: string) => `default:${role}`;
    const draftOf = (values: Record<string, unknown>) =>
      buildPartySettingsDraft({ values, revision: 1, updated_at: 1 } as never, roles);
    expect(draftOf({}).responseConnectionId).toBe('default:party.role.response_connection_id');
    expect(draftOf({ 'party.response_connection_id': '' }).responseConnectionId).toBe('');
  });

  it('takes the scene limit of the chat, else the profile, else none, and saves a change', () => {
    const profile = (path: string) => (path === 'party.world_advance' ? 'half_beat' : '');
    const draftOf = (values: Record<string, unknown>) =>
      buildPartySettingsDraft(makeSettings(values), profile);
    expect(draftOf({}).worldAdvance).toBe('half_beat');
    expect(draftOf({ 'party.world_advance': 'beat' }).worldAdvance).toBe('beat');
    expect(draftOf({ 'party.world_advance': 'far' }).worldAdvance).toBe('none');
    const baseline = draftOf({});
    expect(buildPartySettingsPatch({ ...baseline, worldAdvance: 'none' }, baseline).patch).toEqual({
      'party.world_advance': 'none',
    });
  });

  it('diffs settings into a patch keyed to party.* only; an empty connection is stored', () => {
    const baseline: PartySettingsDraft = {
      enabled: true,
      responseConnectionId: '',
      generationConnectionId: '',
      ...noWorld,
    };
    const clean = buildPartySettingsPatch({ ...baseline }, baseline);
    expect(clean).toEqual({ patch: {}, dirty: false });

    // absent party.enabled (effective true) -> off patches explicit false.
    const disabled = buildPartySettingsPatch(
      { ...baseline, enabled: false },
      baseline,
    );
    expect(disabled).toEqual({
      patch: { 'party.enabled': false },
      dirty: true,
    });

    // Empty is a value too: the connection of the chat.
    const chosen = buildPartySettingsPatch(
      { ...baseline, responseConnectionId: ' conn-1 ', generationConnectionId: 'conn-2', worldAdvance: 'none' },
      baseline,
    );
    expect(chosen).toEqual({
      patch: {
        'party.response_connection_id': 'conn-1',
        'party.generation_connection_id': 'conn-2',
      },
      dirty: true,
    });

    const cleared = buildPartySettingsPatch(
      { enabled: true, responseConnectionId: '', generationConnectionId: '', ...noWorld },
      { enabled: true, responseConnectionId: 'conn-1', generationConnectionId: 'conn-2', ...noWorld },
    );
    expect(cleared).toEqual({
      patch: { 'party.response_connection_id': '', 'party.generation_connection_id': '' },
      dirty: true,
    });

    const mixed = buildPartySettingsPatch(
      { enabled: false, responseConnectionId: '', generationConnectionId: 'conn-2', ...noWorld },
      { enabled: true, responseConnectionId: 'conn-1', generationConnectionId: 'conn-3', ...noWorld },
    );
    expect(mixed).toEqual({
      patch: {
        'party.enabled': false,
        'party.generation_connection_id': 'conn-2', 'party.response_connection_id': '' },
      dirty: true,
    });

    // Whitespace-only draft differences canonicalize away.
    expect(
      buildPartySettingsPatch(
        { enabled: true, responseConnectionId: ' conn-1 ', generationConnectionId: '', ...noWorld },
        { enabled: true, responseConnectionId: 'conn-1', generationConnectionId: '', ...noWorld },
      ).dirty,
    ).toBe(false);

    // Explicit party.enabled true over baseline false patches true.
    expect(
      buildPartySettingsPatch(
        { enabled: true, responseConnectionId: '', generationConnectionId: '', ...noWorld },
        { enabled: false, responseConnectionId: '', generationConnectionId: '', ...noWorld },
      ),
    ).toEqual({ patch: { 'party.enabled': true }, dirty: true });
  });
});

describe('when a member replies, in words', () => {
  const toggle = (name: string, state: boolean) => ({ key: name, name, defaultActive: false, state });
  it.each([
    ['Every turn', {}],
    ['Keywords: storm, ship', { triggers: ['keyword:storm,ship'] }],
    ['Keywords: storm or 30% chance', { triggers: ['keyword:storm', 'probability:0.3'] }],
    ['Every 3 turns', { triggers: ['turn:any:3'] }],
    ['Every turn', { triggers: ['turn:universe:1', 'keyword:storm'] }],
    ['Every turn', { triggers: ['keyword:storm', 'always'] }],
    ['While "awake" is on', { toggles: [toggle('awake', false)] }],
    ['Every turn while "awake" is on', { triggers: ['keyword:storm'], toggles: [toggle('awake', true)] }],
    ['Keywords: storm', { triggers: ['keyword:storm'], triggerMode: 'sticky' as const }],
    ['Keywords: storm; cooldown 2 turns', { triggers: ['keyword:storm'], cooldown: 2 }],
    ['Every turn; cooldown 1 turn', { cooldown: 1 }],
    ['Every turn while in the scene', { cooldown: 2, triggerMode: 'sticky' as const, present: true }],
    ['Every turn while in the scene', { triggers: ['keyword:storm'], triggerMode: 'sticky' as const, present: true }],
  ])('%s', (text, member) => {
    expect(memberRepliesWhen(freshMember(member))).toBe(text);
  });
});

describe('display and option helpers', () => {
  it('exposes enum option sets for the selects', () => {
    expect(PARTY_ORDER_OPTIONS.map((option) => option.value)).toEqual(['roster', 'random']);
    expect(PARTY_FALLBACK_OPTIONS.map((option) => option.value)).toEqual(['none', 'longest_waiting']);
    expect(PARTY_RESPONSE_MODE_OPTIONS.map((option) => option.value)).toEqual([
      'parallel',
      'sequential',
      'grouped',
    ]);
    expect(PARTY_UNIVERSE_REACTION_OPTIONS.map((option) => option.value)).toEqual([
      'off',
      'user',
      'grouped',
      'individual',
    ]);
    expect(PARTY_TRIGGER_MODE_OPTIONS.map((option) => option.value)).toEqual(['normal', 'sticky']);
    expect(PARTY_TRIGGER_TURN_BASIS_OPTIONS.map((option) => option.value)).toEqual([
      'universe',
      'round',
    ]);
    for (const group of [
      PARTY_ORDER_OPTIONS,
      PARTY_FALLBACK_OPTIONS,
      PARTY_RESPONSE_MODE_OPTIONS,
      PARTY_UNIVERSE_REACTION_OPTIONS,
      PARTY_TRIGGER_MODE_OPTIONS,
      PARTY_TRIGGER_TURN_BASIS_OPTIONS,
    ]) {
      for (const option of group) expect(option.label.length).toBeGreaterThan(0);
    }
  });

  it('derives roster initials through the shared unicode-safe owner', () => {
    // PartyPanel renders the same person as chat rows via `@/shared/initials`.
    expect(initials('')).toBe('?');
    expect(initials('   ')).toBe('?');
    expect(initials(null)).toBe('?');
    expect(initials('Mira')).toBe('MI');
    expect(initials('mira prime')).toBe('MP');
    expect(initials('  The   Great   Mira ')).toBe('TG');
  });

  it('builds connection select items with the inherit sentinel and unavailable fallback', () => {
    const connections = [
      makeConnection({ id: 'conn-1', name: 'Chatty', model: 'model-a', context_size: 8192 }),
      makeConnection({ id: 'conn-2', name: 'Other', model: '', context_size: 4096 }),
    ];
    const items = connectionSelectItems(connections, 'Inherit');
    expect(items[0]).toEqual({ label: 'Inherit', value: INHERIT_CONNECTION_VALUE });
    expect(items).toHaveLength(3);
    expect(items[1]?.value).toBe('conn-1');
    expect(items[1]?.label).toContain('Chatty');
    expect(items[1]?.label).toContain('model-a');
    expect(items[2]?.value).toBe('conn-2');
    expect(items[2]?.label).toContain('Other');

    expect(connectionSelectItems(connections, 'Inherit', 'conn-1')).toHaveLength(3);
    const fallback = connectionSelectItems(connections, 'Inherit', 'ghost');
    expect(fallback[fallback.length - 1]).toEqual({ label: 'ghost (unavailable)', value: 'ghost' });

    expect(connectionSelectValue(' conn-1 ')).toBe('conn-1');
    expect(connectionSelectValue('')).toBe(INHERIT_CONNECTION_VALUE);
    expect(connectionSelectValue(null)).toBe(INHERIT_CONNECTION_VALUE);
    expect(connectionValueFromSelect(INHERIT_CONNECTION_VALUE)).toBe('');
    expect(connectionValueFromSelect(' conn-1 ')).toBe('conn-1');
    expect(connectionValueFromSelect(null)).toBe('');
  });

  it('builds character select items, labels, and addable characters deduped by roster', () => {
    const sheets = [
      makeSheet({ id: 'char-1', display_name: 'Mira', name: 'mira', note: ' Innkeeper ' }),
      makeSheet({ id: 'char-2', display_name: '', name: 'nolan' }),
      makeSheet({ id: 'char-3', display_name: '', name: '' }),
    ];
    expect(characterLabel(sheets[0])).toBe('Mira');
    expect(characterLabel(sheets[1])).toBe('nolan');
    expect(characterLabel(sheets[2])).toBe('char-3');
    expect(characterLabel(null)).toBe('');

    const items = characterSelectItems(sheets, 'No character');
    expect(items).toEqual([
      { label: 'No character', value: NO_CHARACTER_VALUE },
      { label: 'Mira', value: 'char-1', description: 'Innkeeper' },
      { label: 'nolan', value: 'char-2', description: '' },
      { label: 'char-3', value: 'char-3', description: '' },
    ]);
    expect(characterSelectItems(sheets, 'No character', 'char-1')).toHaveLength(4);
    const fallback = characterSelectItems(sheets, 'No character', 'ghost');
    expect(fallback[fallback.length - 1]).toEqual({ label: 'ghost (unavailable)', value: 'ghost' });

    expect(characterSelectValue(' char-1 ')).toBe('char-1');
    expect(characterSelectValue('')).toBe(NO_CHARACTER_VALUE);
    expect(characterValueFromSelect(NO_CHARACTER_VALUE)).toBe('');
    expect(characterValueFromSelect(' char-2 ')).toBe('char-2');
    expect(characterValueFromSelect(null)).toBe('');

    const draft = emptyPartyDraft();
    draft.user.characterId = 'char-1';
    draft.members.push(freshMember({ characterId: 'char-2' }));
    expect(addableCharacters(sheets, draft).map((sheet) => sheet.id)).toEqual(['char-3']);
  });
});
