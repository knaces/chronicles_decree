import { describe, expect, it } from 'vitest';
import type { ChatSettings, Party } from '@/contracts/wire.generated';
import {
  CHAT_GENERAL_KEYS,
  CHAT_HISTORY_KEYS,
  CHAT_IMAGE_KEYS,
  CHAT_PARTY_KEYS,
  CHAT_SETTING_DEFS,
  IMAGE_OVERRIDE_FIELDS,
  buildChatSettingsPatch,
  buildPartyPutInput,
  chatSettingDef,
  chatSettingKind,
  chatSettingValues,
  clearOverrideField,
  createChatSettingsDraft,
  createPartyRosterDraft,
  formatTriggerList,
  inputValueToString,
  isChatSettingsDraftDirty,
  isPartyDraftDirty,
  parseChatSettingInput,
  parseSectionInput,
  parseTriggerList,
  resolvedSectionHint,
  setOverrideField,
} from '../chat-settings-helpers';

describe('chat settings draft and patch', () => {
  it('builds a sparse draft and emits an empty patch when clean', () => {
    const baseline: ChatSettings = {
      values: {
        connection_id: 'c1',
        'promptbook.refs': ['pb1'],
        'regex.disabled': ['r1'],
        'image.width': 512,
        'history.main_turns': 40,
      },
      revision: 3,
      updated_at: 1,
    };
    const draft = createChatSettingsDraft(baseline);
    expect(draft.connectionId).toBe('c1');
    expect(draft.promptbookRefs).toEqual(['pb1']);
    expect(draft.disabledRegexIds).toEqual(['r1']);
    expect(draft.overrides).toEqual({ 'image.width': 512, 'history.main_turns': 40 });
    expect(buildChatSettingsPatch(baseline, draft)).toEqual({ patch: {}, clear: [] });
    expect(isChatSettingsDraftDirty(baseline, draft)).toBe(false);
    expect(chatSettingValues(baseline)).toEqual(baseline.values);
  });

  it('encodes connection override and clear-to-inherit the profile Normal chat default', () => {
    const baseline: ChatSettings = { values: { connection_id: 'c1' }, revision: 1, updated_at: 1 };
    const draft = createChatSettingsDraft(baseline);
    draft.connectionId = '';
    expect(buildChatSettingsPatch(baseline, draft)).toEqual({ patch: {}, clear: ['connection_id'] });

    draft.connectionId = 'c2';
    expect(buildChatSettingsPatch(baseline, draft)).toEqual({ patch: { connection_id: 'c2' }, clear: [] });

    const emptyBaseline: ChatSettings = { values: {}, revision: 0, updated_at: 0 };
    const noBaseline = createChatSettingsDraft(emptyBaseline);
    expect(buildChatSettingsPatch(emptyBaseline, noBaseline)).toEqual({ patch: {}, clear: [] });
    expect(isChatSettingsDraftDirty(emptyBaseline, noBaseline)).toBe(false);
    // Clearing an override that never existed leaves inheritance untouched.
    expect(isChatSettingsDraftDirty(emptyBaseline, noBaseline)).toBe(false);
  });

  it('edits creation-snapshot promptbook refs directly and clears regex ids', () => {
    const baseline: ChatSettings = {
      values: { 'promptbook.refs': ['a'], 'regex.disabled': ['r'] },
      revision: 1,
      updated_at: 1,
    };
    const draft = createChatSettingsDraft(baseline);
    draft.promptbookRefs = ['a', 'b'];
    draft.disabledRegexIds = ['r', 'r2'];
    expect(buildChatSettingsPatch(baseline, draft)).toEqual({
      patch: { 'promptbook.refs': ['a', 'b'], 'regex.disabled': ['r', 'r2'] },
      clear: [],
    });
    // promptbook.refs is a creation snapshot: clearing the list writes [] and
    // never clears the key back to profile inheritance.
    draft.promptbookRefs = [];
    draft.disabledRegexIds = null;
    const cleared = buildChatSettingsPatch(baseline, draft);
    expect(cleared.patch['promptbook.refs']).toEqual([]);
    expect(cleared.clear).toEqual(['regex.disabled']);
  });

  it('treats an explicit promptbook list change over no baseline as a patch', () => {
    const baseline: ChatSettings = { values: {}, revision: 0, updated_at: 0 };
    const empty = createChatSettingsDraft(baseline);
    expect(empty.promptbookRefs).toEqual([]);
    expect(buildChatSettingsPatch(baseline, empty)).toEqual({ patch: {}, clear: [] });
    empty.promptbookRefs = ['pb1'];
    expect(buildChatSettingsPatch(baseline, empty)).toEqual({
      patch: { 'promptbook.refs': ['pb1'] },
      clear: [],
    });
  });

  it('computes flat override patches with clears for removed keys', () => {
    const baseline: ChatSettings = {
      values: { 'image.width': 512, 'image.height': 512, 'toggles.instructions': true },
      revision: 2,
      updated_at: 1,
    };
    const draft = createChatSettingsDraft(baseline);
    draft.overrides = clearOverrideField(draft.overrides, 'image.height');
    draft.overrides = setOverrideField(draft.overrides, 'image.width', 1024);
    draft.overrides = setOverrideField(draft.overrides, 'history.main_turns', 20);
    expect(buildChatSettingsPatch(baseline, draft)).toEqual({
      patch: { 'image.width': 1024, 'history.main_turns': 20 },
      clear: ['image.height'],
    });
    draft.overrides = clearOverrideField(draft.overrides, 'image.width');
    expect(buildChatSettingsPatch(baseline, draft).clear).toContain('image.width');
  });

  it('supports immutable field set/clear and resolved hints', () => {
    const original = { 'image.width': 512 };
    const set = setOverrideField(original, 'image.height', 512);
    expect(original).toEqual({ 'image.width': 512 });
    expect(set).toEqual({ 'image.width': 512, 'image.height': 512 });
    expect(clearOverrideField(set, 'image.width')).toEqual({ 'image.height': 512 });
    expect(setOverrideField(set, 'image.height', undefined)).toEqual({ 'image.width': 512 });

    expect(resolvedSectionHint('image.width', { 'image.width': 1024 }, { 'image.width': 512 })).toBe(1024);
    expect(resolvedSectionHint('image.width', {}, { 'image.width': 512 })).toBe(512);
    expect(resolvedSectionHint('image.width', {}, {})).toBeUndefined();
  });

  it('parses typed section inputs with blank meaning clear', () => {
    expect(parseSectionInput('number', '')).toEqual({ ok: true, value: undefined });
    expect(parseSectionInput('number', '512')).toEqual({ ok: true, value: 512 });
    expect(parseSectionInput('number', 'abc').ok).toBe(false);
    expect(parseSectionInput('boolean', 'true')).toEqual({ ok: true, value: true });
    expect(parseSectionInput('boolean', 'nope').ok).toBe(false);
    expect(parseSectionInput('json', '{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseSectionInput('json', '{bad').ok).toBe(false);
    expect(parseSectionInput('string', 'hello')).toEqual({ ok: true, value: 'hello' });
    expect(parseSectionInput('string', '')).toEqual({ ok: true, value: undefined });
    expect(inputValueToString(512)).toBe('512');
    expect(inputValueToString({ a: 1 })).toContain('"a": 1');
    expect(inputValueToString(undefined)).toBe('');
  });

  it('exposes real chat settings key groups', () => {
    expect(CHAT_GENERAL_KEYS).toContain('toggles.instructions');
    expect(CHAT_GENERAL_KEYS).toContain('actions.toggles.db');
    expect(CHAT_IMAGE_KEYS).toContain('image.width');
    expect(CHAT_IMAGE_KEYS).not.toContain('image.prompt_template');
    expect(CHAT_HISTORY_KEYS).toContain('history.main_turns');
    expect(CHAT_PARTY_KEYS).toEqual([
      'party.enabled',
      'party.response_connection_id',
      'party.generation_connection_id',
    ]);
    expect(IMAGE_OVERRIDE_FIELDS).toEqual(CHAT_IMAGE_KEYS);
  });

  it('treats lifecycle keys as reserved and leaves unknown keys untouched', () => {
    const baseline: ChatSettings = {
      values: {
        universe_id: 'u1',
        scenario: 'night',
        greetings: ['hi'],
        greeting_index: 0,
        'future.unknown': { nested: true },
        'context.settings.max_tokens': 1024,
      },
      revision: 1,
      updated_at: 1,
    };
    const draft = createChatSettingsDraft(baseline);
    expect(draft.overrides).toEqual({
      'future.unknown': { nested: true },
      'context.settings.max_tokens': 1024,
    });
    draft.overrides = setOverrideField(draft.overrides, 'context.settings.max_tokens', 2048);
    expect(buildChatSettingsPatch(baseline, draft)).toEqual({
      patch: { 'context.settings.max_tokens': 2048 },
      clear: [],
    });
  });

  it('maps every registered server key to an explicit value kind', () => {
    expect(chatSettingKind('context.settings.max_tokens')).toBe('integer');
    expect(chatSettingKind('context.settings.rebuild_turns')).toBe('integer');
    expect(chatSettingKind('toggles.instructions')).toBe('boolmap');
    expect(chatSettingKind('toggles.promptbook')).toBe('boolmap');
    expect(chatSettingKind('actions.toggles.db')).toBe('boolean');
    expect(chatSettingKind('party.enabled')).toBe('boolean');
    expect(chatSettingKind('party.response_connection_id')).toBe('connection');
    expect(chatSettingKind('party.generation_connection_id')).toBe('connection');
    expect(chatSettingKind('image.connection_id')).toBe('image-connection');
    expect(chatSettingKind('image.text_connection_id')).toBe('connection');
    expect(chatSettingKind('image.style')).toBe('string');
    expect(chatSettingKind('image.cfg')).toBe('number');
    expect(chatSettingKind('image.width')).toBe('integer');
    expect(chatSettingKind('history.main_turns')).toBe('integer');
    expect(chatSettingKind('history.older_images')).toBe('integer');
    expect(chatSettingKind('greeting_index')).toBe('integer');
    expect(chatSettingKind('promptbook.refs')).toBe('string-array');
    expect(chatSettingKind('connection_id')).toBe('connection');
    expect(chatSettingKind('regex.disabled')).toBe('string-array');
    expect(chatSettingDef('connection_id')?.help).toContain('chat.connection_id');
    expect(chatSettingDef('promptbook.refs')?.help).toContain('Creation snapshot');
    expect(chatSettingKind('unknown.key')).toBeUndefined();
    for (const def of CHAT_SETTING_DEFS) {
      expect(chatSettingDef(def.key)).toBe(def);
    }
    for (const key of [
      ...CHAT_GENERAL_KEYS,
      ...CHAT_PARTY_KEYS,
      ...CHAT_IMAGE_KEYS,
      ...CHAT_HISTORY_KEYS,
    ]) {
      expect(chatSettingDef(key)?.editable).toBe(true);
    }
  });

  it('parses override inputs to exact JSON types and rejects mismatches', () => {
    expect(parseChatSettingInput('context.settings.max_tokens', 2048)).toEqual({
      ok: true,
      value: 2048,
    });
    expect(parseChatSettingInput('context.settings.max_tokens', '2048')).toEqual({
      ok: true,
      value: 2048,
    });
    expect(parseChatSettingInput('context.settings.max_tokens', 0).ok).toBe(false);
    expect(parseChatSettingInput('context.settings.max_tokens', 1.5).ok).toBe(false);
    expect(parseChatSettingInput('context.settings.max_tokens', '').ok).toBe(true);
    expect(parseChatSettingInput('context.settings.rebuild_turns', 0)).toEqual({
      ok: true,
      value: 0,
    });
    expect(parseChatSettingInput('actions.toggles.db', true)).toEqual({ ok: true, value: true });
    expect(parseChatSettingInput('actions.toggles.db', 'false')).toEqual({
      ok: true,
      value: false,
    });
    expect(parseChatSettingInput('actions.toggles.db', 'yes').ok).toBe(false);
    expect(parseChatSettingInput('toggles.instructions', '{"intro": false}')).toEqual({
      ok: true,
      value: { intro: false },
    });
    expect(parseChatSettingInput('toggles.instructions', '{"intro": 1}').ok).toBe(false);
    expect(parseChatSettingInput('toggles.instructions', '[]').ok).toBe(false);
    expect(parseChatSettingInput('image.cfg', 6.5)).toEqual({ ok: true, value: 6.5 });
    expect(parseChatSettingInput('image.cfg', 0).ok).toBe(false);
    expect(parseChatSettingInput('party.response_connection_id', 'c1')).toEqual({
      ok: true,
      value: 'c1',
    });
    expect(parseChatSettingInput('party.response_connection_id', '')).toEqual({
      ok: true,
      value: undefined,
    });
    expect(parseChatSettingInput('party.response_connection_id', 5).ok).toBe(false);
    expect(parseChatSettingInput('unknown.key', 1).ok).toBe(false);
  });
});

describe('party roster draft and put input', () => {
  const party: Party = {
    created_at: 1,
    updated_at: 1,
    revision: 4,
    user: { name: 'Me', character_id: 'ch1' },
    members: [
      {
        id: 'm1',
        character_id: 'ch2',
        connection_id: '',
        name: 'Mara',
        enabled: true,
        present: false,
        trigger_mode: 'normal',
        triggers: ['always'],
        toggles: {},
        toggle_state: {},
        overrides: {},
        last_spoke_turn: 0,
        created_at: 1,
        updated_at: 1,
        revision: 1,
      },
    ],
    order: 'roster',
    response_mode: 'individual',
    universe_reaction: 'grouped',
  };

  it('creates a draft and emits no change when unchanged', () => {
    const draft = createPartyRosterDraft(party);
    expect(draft.members.length).toBe(1);
    expect(draft.user).toEqual({ name: 'Me', character_id: 'ch1' });
    expect(isPartyDraftDirty(party, draft)).toBe(false);
    const input = buildPartyPutInput(draft, party.revision);
    expect(input.expected_revision).toBe(4);
    expect(input.user).toEqual({ name: 'Me', character_id: 'ch1' });
    expect(input.members[0]?.connection_id).toBe('');
  });

  it('encodes response-mode, member, order, and persona changes', () => {
    const draft = createPartyRosterDraft(party);
    draft.response_mode = 'grouped';
    draft.universe_reaction = 'off';
    draft.order = 'random';
    draft.members[0]!.enabled = false;
    draft.members[0]!.trigger_mode = 'sticky';
    draft.members.push({
      id: 'm2',
      character_id: 'ch3',
      connection_id: '',
      name: 'Bram',
      enabled: true,
      present: false,
      trigger_mode: 'normal',
      triggers: [],
      toggles: {},
      toggle_state: {},
      overrides: {},
    });
    draft.user.name = 'Traveler';
    const input = buildPartyPutInput(draft);
    expect(input.response_mode).toBe('grouped');
    expect(input.universe_reaction).toBe('off');
    expect(input.order).toBe('random');
    expect(input.user).toEqual({ name: 'Traveler', character_id: 'ch1' });
    expect(input.members.length).toBe(2);
    expect(input.members[0]?.trigger_mode).toBe('sticky');
    expect(isPartyDraftDirty(party, draft)).toBe(true);
  });

  it('handles empty rosters and trigger lists', () => {
    const draft = createPartyRosterDraft(null);
    expect(draft.members).toEqual([]);
    expect(draft.user).toEqual({ name: '', character_id: '' });
    expect(draft.response_mode).toBe('individual');
    expect(draft.order).toBe('roster');
    expect(isPartyDraftDirty(null, draft)).toBe(false);
    expect(parseTriggerList('always, keyword:hi , ')).toEqual(['always', 'keyword:hi']);
    expect(formatTriggerList(['always', 'keyword:hi'])).toBe('always, keyword:hi');
    expect(formatTriggerList(undefined)).toBe('');
  });
});
