import { describe, expect, it } from 'vitest';
import {
  ALL_SURFACES_VALUE,
  PROMPT_SCOPE_SELECT_OPTIONS,
  SAVED_FLASH_MS,
  SILLYTAVERN_LOREBOOK_TARGET_OPTIONS,
  SILLYTAVERN_MODE_OPTIONS,
  applyPromptScopeSelection,
  chatConnections,
  decisionActionLabel,
  deepEqualJson,
  fieldDomId,
  filterConnectionsByType,
  focusFirstInvalid,
  formatByteSize,
  formatImportTally,
  formatJson,
  formatPreviewExcerpt,
  formatTagList,
  getPathValue,
  imageConnections,
  importActionLabel,
  importActionSeverity,
  isRecentlySaved,
  isSillyTavernLorebookTarget,
  isSillyTavernMode,
  lorebookRefsFromProfile,
  mergeGuidedIntoCharacter,
  mergeGuidedIntoUniverse,
  moveListItem,
  normalizePromptScopes,
  parseBundleText,
  parseJsonObject,
  parseJsonText,
  parseTagList,
  promptScopeSelection,
  promptbookRefsFromProfile,
  removeListItem,
  requiredFieldIssues,
  resolveSillyTavernLorebookTarget,
  saveStatusFor,
  scopeSummary,
  selectionSummary,
  shouldWarnBeforeUnload,
  sillyTavernContentType,
  sillyTavernExistingKindLabel,
  sillyTavernFileKind,
  sillyTavernLorebookDefault,
  sillyTavernLorebookTargetLocked,
  sillyTavernLorebookTargetOptions,
  sillyTavernPreviewCounts,
  sillyTavernSourceLabel,
  sillyTavernSummaryLines,
  supportsArchive,
  supportsBundle,
  updateListItem,
  windowRange,
} from '../collection-helpers';
import type { SillyTavernPreviewResponse } from '@/contracts/wire.generated';
import type { CollectionDraft } from '@/stores';

function draft(partial: Partial<CollectionDraft>): CollectionDraft {
  return {
    entityId: 'uni:1',
    baseline: null,
    value: {},
    dirty: false,
    saving: false,
    savedAt: null,
    editSeq: 0,
    error: null,
    conflict: null,
    ...partial,
  };
}

describe('prompt scope picker helpers', () => {
  it('offers an explicit All surfaces sentinel alongside the surfaces', () => {
    expect(PROMPT_SCOPE_SELECT_OPTIONS[0]).toEqual({
      label: 'All surfaces',
      value: ALL_SURFACES_VALUE,
    });
    expect(PROMPT_SCOPE_SELECT_OPTIONS.map((option) => option.value)).toEqual([
      ALL_SURFACES_VALUE,
      'user',
      'party',
      'universe',
    ]);
  });

  it('normalizes empty and all-three scopes to [] (all surfaces)', () => {
    expect(normalizePromptScopes(undefined)).toEqual([]);
    expect(normalizePromptScopes([])).toEqual([]);
    expect(normalizePromptScopes(['user', 'party', 'universe'])).toEqual([]);
    expect(normalizePromptScopes([ALL_SURFACES_VALUE])).toEqual([]);
    expect(normalizePromptScopes(['user', 'bogus', 'user', 'party'])).toEqual(['user', 'party']);
    expect(promptScopeSelection([])).toEqual([ALL_SURFACES_VALUE]);
    expect(promptScopeSelection(['user', 'party', 'universe'])).toEqual([ALL_SURFACES_VALUE]);
    expect(promptScopeSelection(['user'])).toEqual(['user']);
  });

  it('maps MultiSelect updates to stored scopes with All surfaces semantics', () => {
    expect(applyPromptScopeSelection([ALL_SURFACES_VALUE])).toEqual([]);
    // Previous all surfaces (default []), picking a concrete surface selects it.
    expect(applyPromptScopeSelection([ALL_SURFACES_VALUE, 'user'], [])).toEqual(['user']);
    // Previous specific surface, picking All surfaces clears specifics.
    expect(applyPromptScopeSelection([ALL_SURFACES_VALUE, 'user'], ['user'])).toEqual([]);
    // Selecting all three concrete surfaces collapses to all surfaces.
    expect(applyPromptScopeSelection(['user', 'party', 'universe'], ['user'])).toEqual([]);
    expect(applyPromptScopeSelection(['user', 'party'], ['user'])).toEqual(['user', 'party']);
    expect(applyPromptScopeSelection([], ['user'])).toEqual([]);
  });

  it('summarizes scopes with an exact All surfaces label', () => {
    expect(scopeSummary([])).toMatch(/^All surfaces$/);
    expect(scopeSummary(undefined)).toBe('All surfaces');
    expect(scopeSummary(['user', 'party', 'universe'])).toBe('All surfaces');
    expect(scopeSummary(['user'])).toBe('User');
    expect(scopeSummary(['user', 'party'])).toBe('User, Party');
  });
});

describe('connection filters and profile promptbook refs', () => {
  it('filters connections by declared type', () => {
    const connections = [
      { id: 'c1', type: 'chat' },
      { id: 'i1', type: 'image' },
      { id: 'c2', type: ' CHAT ' },
      { id: 'x1', type: '' },
      { id: 'x2' },
    ];
    expect(filterConnectionsByType(connections, 'chat').map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(filterConnectionsByType(connections, 'image').map((c) => c.id)).toEqual(['i1']);
    expect(chatConnections(connections).map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(imageConnections(connections).map((c) => c.id)).toEqual(['i1']);
  });

  it('reads profile promptbook refs from prompting.promptbook only', () => {
    expect(promptbookRefsFromProfile({ prompting: { promptbook: ['pb1', 2, 'pb2'] } })).toEqual([
      'pb1',
      'pb2',
    ]);
    expect(promptbookRefsFromProfile({ promptbook: ['wrong-level'] })).toEqual([]);
    expect(promptbookRefsFromProfile({ prompting: { books: ['wrong-field'] } })).toEqual([]);
    expect(promptbookRefsFromProfile(null)).toEqual([]);
  });

  it('reads profile default lorebook refs from prompting.lorebook only', () => {
    expect(lorebookRefsFromProfile({ prompting: { lorebook: ['lb1', 2, 'lb2'] } })).toEqual([
      'lb1',
      'lb2',
    ]);
    expect(lorebookRefsFromProfile({ lorebook: ['wrong-level'] })).toEqual([]);
    expect(lorebookRefsFromProfile({ prompting: { promptbook: ['pb'] } })).toEqual([]);
    expect(lorebookRefsFromProfile(null)).toEqual([]);
  });
});

describe('JSON helpers', () => {
  it('parses objects and rejects malformed/non-object JSON', () => {
    expect(parseJsonObject('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonObject('[1,2]').ok).toBe(false);
    expect(parseJsonObject('"text"').ok).toBe(false);
    expect(parseJsonObject('{bad').ok).toBe(false);
    expect(parseJsonObject('   ').ok).toBe(false);
    expect(parseJsonText('[1,2]')).toEqual({ ok: true, value: [1, 2] });
  });

  it('formats JSON and compares structurally', () => {
    expect(formatJson({ b: 1, a: [2] })).toContain('"b": 1');
    expect(deepEqualJson({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(deepEqualJson({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqualJson([1], { 0: 1 })).toBe(false);
  });

  it('reads nested dotted paths through arrays and objects', () => {
    const value = { data: { scenarios: [{ name: 'A' }, { name: 'B' }], note: 'n' } };
    expect(getPathValue(value, 'data.note')).toBe('n');
    expect(getPathValue(value, 'data.scenarios.1.name')).toBe('B');
    expect(getPathValue(value, 'data.scenarios.5.name')).toBeUndefined();
    expect(getPathValue(value, 'data.missing.0')).toBeUndefined();
  });
});

describe('tag helpers', () => {
  it('parses comma/newline tags and formats arrays', () => {
    expect(parseTagList('fantasy, cozy\n fantasy , ')).toEqual(['fantasy', 'cozy', 'fantasy']);
    expect(parseTagList('fantasy, cozy, fantasy', true)).toEqual(['fantasy', 'cozy']);
    expect(formatTagList(['a', 'b'])).toBe('a, b');
    expect(formatTagList('nope')).toBe('');
  });
});

describe('list helpers', () => {
  it('updates, removes, and reorders immutably', () => {
    const list = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
    const updated = updateListItem(list, 1, { name: 'B' });
    expect(updated.map((item) => item.name)).toEqual(['a', 'B', 'c']);
    expect(list[1]?.name).toBe('b');
    expect(removeListItem(list, 0).map((item) => item.name)).toEqual(['b', 'c']);
    expect(moveListItem(list, 0, 1).map((item) => item.name)).toEqual(['b', 'a', 'c']);
    expect(moveListItem(list, 2, 1).map((item) => item.name)).toEqual(['a', 'b', 'c']);
  });
});

describe('selection summary', () => {
  it('keeps hidden selected ids counted when filters hide rows', () => {
    const visible = [{ id: '1' }, { id: '3' }];
    expect(selectionSummary(['1', '2', '3'], visible)).toEqual({ selected: 3, hidden: 1 });
    expect(selectionSummary([], visible)).toEqual({ selected: 0, hidden: 0 });
    expect(shouldWarnBeforeUnload(0)).toBe(false);
    expect(shouldWarnBeforeUnload(1)).toBe(true);
  });
});

describe('windowRange', () => {
  it('windows large lists with overscan and clamps bounds', () => {
    expect(windowRange(200, 0, 50, 300, 2)).toEqual({ start: 0, end: 10, offset: 0 });
    const mid = windowRange(200, 5000, 50, 300, 2);
    expect(mid.start).toBe(98);
    expect(mid.end).toBe(108);
    expect(mid.offset).toBe(98 * 50);
    const tail = windowRange(60, 10_000, 50, 300, 4);
    expect(tail.end).toBe(60);
    expect(windowRange(0, 0, 50, 300)).toEqual({ start: 0, end: 0, offset: 0 });
  });
});

describe('save status', () => {
  it('covers clean, dirty, saving, saved flash, and error', () => {
    expect(saveStatusFor(draft({}), 1000)).toEqual({ state: 'clean', label: 'Saved' });
    expect(saveStatusFor(draft({ dirty: true }), 1000)).toEqual({
      state: 'dirty',
      label: 'Unsaved changes',
    });
    expect(saveStatusFor(draft({ dirty: true, saving: true }), 1000)).toEqual({
      state: 'saving',
      label: 'Saving...',
    });
    expect(
      saveStatusFor(draft({ error: { message: 'boom', code: 'internal' } }), 1000),
    ).toEqual({ state: 'error', label: 'Save failed' });
    expect(saveStatusFor(draft({ savedAt: 1000 }), 1000 + SAVED_FLASH_MS - 1)).toEqual({
      state: 'saved',
      label: 'Saved',
    });
    expect(saveStatusFor(draft({ savedAt: 1000 }), 1000 + SAVED_FLASH_MS).state).toBe('clean');
    expect(isRecentlySaved(null, 1000)).toBe(false);
    expect(isRecentlySaved(2000, 1500)).toBe(false);
  });
});

describe('validation helpers', () => {
  it('reports required fields over dotted paths', () => {
    const issues = requiredFieldIssues(
      { name: '  ', scenarios: [{ name: 'ok' }, { name: '' }], nested: { value: 'x' } },
      [
        { path: 'name', label: 'Name' },
        { path: 'scenarios.1.name', label: 'Scenario name' },
        { path: 'nested.value', label: 'Nested' },
      ],
    );
    expect(issues).toEqual([
      { path: 'name', message: 'Name is required' },
      { path: 'scenarios.1.name', message: 'Scenario name is required' },
    ]);
  });

  it('focuses the first invalid control by stable field id', () => {
    expect(fieldDomId('scenarios.0.name')).toBe('field-scenarios-0-name');
    expect(fieldDomId('data.lorebook.0.spec.description')).toBe('field-data-lorebook-0-spec-description');
    const focused: string[] = [];
    const input = { focus: () => focused.push('input') };
    const elements: Record<string, unknown> = {
      'field-name': { querySelector: () => input },
    };
    const root = { getElementById: (id: string) => elements[id] ?? null };
    expect(focusFirstInvalid([], root)).toBe(false);
    expect(focusFirstInvalid([{ path: 'name', message: 'required' }], root)).toBe(true);
    expect(focused).toEqual(['input']);
    expect(focusFirstInvalid([{ path: 'missing', message: 'required' }], root)).toBe(false);
  });
});

describe('bundle import/export helpers', () => {
  it('parses real JSON bundles and validates kind/items', () => {
    const text = JSON.stringify({
      format: 'chronicles-decree.bundle',
      version: 1,
      kind: 'universe',
      items: [{ name: 'Tavern' }],
    });
    const parsed = parseBundleText(text, 'universe');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.bundle.items).toEqual([{ name: 'Tavern' }]);
    expect(parseBundleText(text, 'character').ok).toBe(false);
    expect(parseBundleText('{"format":"x","version":1,"kind":"universe","items":{}}').ok).toBe(false);
    expect(parseBundleText('{"format":"x","version":"1","kind":"universe","items":[]}').ok).toBe(false);
    expect(parseBundleText('{"kind":"universe","items":[]}').ok).toBe(false);
    expect(parseBundleText('nope').ok).toBe(false);
  });

  it('formats server tallies and catalog actions', () => {
    expect(
      formatImportTally({ added: 2, updated: 1, overwritten: 0, renamed: 1, duplicate: 0, skipped: 1 }),
    ).toBe('Total 5: added 2, updated 1, renamed 1, skipped 1');
    expect(
      formatImportTally({ added: 0, updated: 0, overwritten: 1, renamed: 0, duplicate: 0, skipped: 0 }),
    ).toBe('Total 1: overwritten 1');
    expect(
      formatImportTally({ added: 0, updated: 0, overwritten: 0, renamed: 0, duplicate: 0, skipped: 0 }),
    ).toBe('No item changes');
    expect(formatImportTally(null)).toBe('No import result');
    expect(importActionLabel('overwritten')).toBe('Overwritten');
    expect(decisionActionLabel('added')).toBe('Added');
    expect(importActionLabel('custom')).toBe('custom');
    expect(importActionSeverity('error')).toBe('danger');
    expect(importActionSeverity('skipped')).toBe('secondary');
    expect(importActionSeverity('renamed')).toBe('warn');
    expect(importActionSeverity('updated')).toBe('info');
    expect(importActionSeverity('added')).toBe('success');
  });

  it('reports which kinds have server bundle/archive adapters', () => {
    expect(supportsBundle('universes')).toBe(true);
    expect(supportsBundle('characters')).toBe(true);
    expect(supportsBundle('lorebooks')).toBe(true);
    expect(supportsBundle('promptbook')).toBe(true);
    expect(supportsBundle('quickReplies')).toBe(false);
    expect(supportsArchive('universes')).toBe(true);
    expect(supportsArchive('characters')).toBe(true);
    expect(supportsArchive('lorebooks')).toBe(false);
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2 KB');
    expect(formatByteSize(1536)).toBe('1.5 KB');
    expect(formatByteSize(5 * 1024 * 1024)).toBe('5 MB');
    expect(formatByteSize(Number.NaN)).toBe('');
  });
});

describe('guided merge helpers', () => {
  it('replaces the universe shell, appends scenarios, and targets greetings by scenario name', () => {
    const card = {
      id: 'u1',
      name: '7L7_Mira',
      tags: ['old'],
      data: {
        note: 'n',
        scenarios: [{ name: 'Base', greetings: ['hi'], image_style: 'kept' }],
        lorebook: [{ key: 'legacy', spec: {} }],
      },
    };
    const outcome = mergeGuidedIntoUniverse(
      card,
      [
        {
          kind: 'universe',
          artifact: {
            name: 'Ember',
            tags: ['fantasy', 'cozy'],
            note: 'A note',
            example: 'Example',
            party_example: 'Party',
            instructions: [{ name: 'core', instructions: 'Stay in voice' }],
            post_instructions: [{ name: 'post', instructions: 'Never speak for user' }],
            created_by: 'guided',
            version: '1.0',
          },
        },
        {
          kind: 'scenario',
          artifact: {
            name: 'Tavern',
            note: 'n',
            instruction: 'Warm room',
            post_instruction: 'late',
            image_style: 'oil',
            tags: ['dropped'],
          },
        },
        { kind: 'greeting', artifact: { greetings: ['Hello', 'Welcome'] } },
        { kind: 'character', artifact: { name: 'Ada' } },
      ],
      { greetingTarget: 'Tavern', greetingMode: 'replace' },
    );
    expect(outcome).not.toBeNull();
    if (!outcome) return;
    expect(outcome.applied).toEqual(['universe', 'scenario', 'greeting']);
    expect(outcome.ignored).toEqual(['character']);
    expect(outcome.errors).toEqual([]);
    const next = outcome.value as Record<string, unknown>;
    expect(next.name).toBe('Ember');
    expect(next.tags).toEqual(['fantasy', 'cozy']);
    expect(next.created_by).toBe('guided');
    expect(next.version).toBe('1.0');
    const data = next.data as Record<string, unknown>;
    expect(data.note).toBe('A note');
    expect(data.example).toBe('Example');
    expect(data.party_example).toBeUndefined();
    expect(data.instructions).toEqual([{ name: 'core', instructions: 'Stay in voice' }]);
    expect(data.post_instructions).toEqual([{ name: 'post', instructions: 'Never speak for user' }]);
    expect(data.lorebook).toEqual([{ key: 'legacy', spec: {} }]);
    const scenarios = data.scenarios as Array<Record<string, unknown>>;
    expect(scenarios).toHaveLength(2);
    expect(scenarios[0]).toEqual({ name: 'Base', greetings: ['hi'], image_style: 'kept' });
    expect(scenarios[1]).toEqual({
      name: 'Tavern',
      greetings: ['Hello', 'Welcome'],
      note: 'n',
      instruction: 'Warm room',
      post_instruction: 'late',
      image_style: 'oil',
    });
    expect(card.tags).toEqual(['old']);
  });

  it('supports greeting append targeting a host scenario', () => {
    const card = {
      name: 'U',
      data: { scenarios: [{ name: 'Base', greetings: ['hi'] }] },
    };
    const outcome = mergeGuidedIntoUniverse(
      card,
      [{ kind: 'greeting', artifact: { greetings: ['Hello', 'Welcome'] } }],
      { greetingTarget: 'Base', greetingMode: 'append' },
    );
    expect(outcome?.applied).toEqual(['greeting']);
    const scenarios = (outcome?.value.data as Record<string, unknown>).scenarios as Array<
      Record<string, unknown>
    >;
    expect(scenarios[0]?.greetings).toEqual(['hi', 'Hello', 'Welcome']);
  });

  it('validates names, duplicate sections, greeting targets, and bad payloads', () => {
    const outcome = mergeGuidedIntoUniverse(
      {
        name: '',
        data: {
          instructions: [{ name: 'core', instructions: 'x' }],
          scenarios: [{ name: 'Existing', greetings: ['a'] }],
        },
      },
      [
        { kind: 'scenario', artifact: { name: 'core' } },
        { kind: 'scenario', artifact: { name: 'Existing' } },
        { kind: 'scenario', artifact: { name: '' } },
        { kind: 'scenario', artifact: { name: 'New', instruction: 'fresh' } },
        { kind: 'scenario', artifact: { name: 'New' } },
        { kind: 'greeting', artifact: { greetings: ['Hi'] } },
        { kind: 'greeting', artifact: { greetings: 'bad' } },
        { kind: 'universe', artifact: { name: '' } },
      ],
    );
    expect(outcome).not.toBeNull();
    if (!outcome) return;
    expect(outcome.applied).toEqual(['scenario']);
    expect(outcome.ignored).toEqual([
      'universe',
      'scenario',
      'scenario',
      'scenario',
      'scenario',
      'greeting',
      'greeting',
    ]);
    expect(outcome.errors).toEqual(
      expect.arrayContaining([
        'Universe result requires a name',
        'Scenario name "core" already exists in the universe draft',
        'Scenario name "Existing" already exists in the universe draft',
        'Scenario result requires a name',
        'Scenario name "New" already exists in the universe draft',
        'Select a target scenario for greetings',
        'Greeting result requires a non-empty greeting list',
      ]),
    );
    const data = outcome.value.data as Record<string, unknown>;
    const scenarios = data.scenarios as Array<Record<string, unknown>>;
    expect(scenarios).toHaveLength(2);
    expect(scenarios[1]).toEqual({ name: 'New', instruction: 'fresh', greetings: [] });
    expect(mergeGuidedIntoUniverse({ name: '', data: {} }, [])).toBeNull();
  });

  it('reports missing greeting targets and invalid artifact objects', () => {
    const outcome = mergeGuidedIntoUniverse(
      { name: '', data: { scenarios: [{ name: 'Base', greetings: [] }] } },
      [
        { kind: 'greeting', artifact: { greetings: ['Hi'] } },
        { kind: 'scenario', artifact: 'not-object' },
      ],
      { greetingTarget: 'Missing' },
    );
    expect(outcome?.applied).toEqual([]);
    expect(outcome?.ignored).toEqual(['scenario', 'greeting']);
    expect(outcome?.errors).toEqual([
      'Guided scenario result is not a JSON object',
      'Target scenario "Missing" was not found in the universe draft',
    ]);
  });

  it('merges character artifacts preserving created_by/version and block triggers', () => {
    const sheet = {
      name: '',
      tags: [],
      persona: false,
      data: {
        description: { description: 'old', match: { keyword: { list: ['k'] } } },
        notes: { description: 'old notes' },
        personality: '',
      },
    };
    const outcome = mergeGuidedIntoCharacter(sheet, [
      {
        kind: 'character',
        artifact: {
          name: 'Mira',
          tags: ['rogue'],
          persona: true,
          personality: 'Dry',
          example: 'Line',
          description: { content: 'New description' },
          notes: { content: 'New notes' },
          note: 'dropped',
          created_by: 'guided',
          version: '2',
        },
      },
      { kind: 'universe', artifact: { name: 'X' } },
    ]);
    expect(outcome).not.toBeNull();
    if (!outcome) return;
    expect(outcome.applied).toEqual(['character']);
    expect(outcome.ignored).toEqual(['universe']);
    expect(outcome.errors).toEqual([]);
    const next = outcome.value;
    expect(next.name).toBe('Mira');
    expect(next.tags).toEqual(['rogue']);
    expect(next.persona).toBe(true);
    expect(next.created_by).toBe('guided');
    expect(next.version).toBe('2');
    expect(next.note).toBeUndefined();
    const data = next.data as Record<string, unknown>;
    expect(data.personality).toBe('Dry');
    expect(data.example).toBe('Line');
    expect(data.description).toEqual({
      description: 'New description',
      match: { keyword: { list: ['k'] } },
    });
    expect(data.notes).toEqual({ description: 'New notes' });
    expect(sheet.name).toBe('');
  });

  it('requires a character name and rejects non-character artifacts', () => {
    const outcome = mergeGuidedIntoCharacter(
      { name: '', data: {} },
      [
        { kind: 'character', artifact: { name: '   ' } },
        { kind: 'scenario', artifact: { name: 'S' } },
        { kind: 'character', artifact: 'bad' },
      ],
    );
    expect(outcome?.applied).toEqual([]);
    expect(outcome?.ignored).toEqual(['character', 'scenario', 'character']);
    expect(outcome?.errors).toEqual([
      'Character result requires a name',
      'Guided character result is not a JSON object',
    ]);
    expect(mergeGuidedIntoCharacter({ name: '', data: {} }, [])).toBeNull();
  });
});

describe('SillyTavern import helpers', () => {
  it('detects supported upload kinds and request content types', () => {
    expect(sillyTavernFileKind({ name: 'card.PNG', type: '' })).toBe('png');
    expect(sillyTavernFileKind({ name: 'world.json', type: '' })).toBe('json');
    expect(sillyTavernFileKind({ name: 'card', type: 'image/png' })).toBe('png');
    expect(sillyTavernFileKind({ name: 'card', type: 'application/json' })).toBe('json');
    expect(sillyTavernFileKind({ name: 'card.txt', type: 'text/plain' })).toBeNull();
    expect(sillyTavernFileKind(null)).toBeNull();
    expect(sillyTavernContentType('png')).toBe('image/png');
    expect(sillyTavernContentType('json')).toBe('application/json');
  });

  it('validates mode and lorebook target options with world-info lock defaults', () => {
    expect(SILLYTAVERN_MODE_OPTIONS.map((option) => option.value)).toEqual([
      'skip',
      'overwrite',
      'copy',
    ]);
    expect(isSillyTavernMode('copy')).toBe(true);
    expect(isSillyTavernMode('bogus')).toBe(false);
    expect(isSillyTavernMode(3)).toBe(false);
    expect(isSillyTavernLorebookTarget('user')).toBe(true);
    expect(isSillyTavernLorebookTarget('other')).toBe(false);
    expect(SILLYTAVERN_LOREBOOK_TARGET_OPTIONS.map((option) => option.value)).toEqual([
      'embedded',
      'user',
      'none',
    ]);
    expect(sillyTavernLorebookDefault('character_card')).toBe('embedded');
    expect(sillyTavernLorebookDefault('world_info')).toBe('user');
    expect(sillyTavernLorebookTargetLocked('world_info')).toBe(true);
    expect(sillyTavernLorebookTargetLocked('character_card')).toBe(false);
    expect(sillyTavernLorebookTargetOptions('character_card').map((option) => option.value)).toEqual(
      ['embedded', 'user', 'none'],
    );
    expect(sillyTavernLorebookTargetOptions('world_info')).toEqual([
      { label: 'User lorebook', value: 'user' },
    ]);
    expect(resolveSillyTavernLorebookTarget('world_info', 'embedded')).toBe('user');
    expect(resolveSillyTavernLorebookTarget('character_card', 'none')).toBe('none');
    expect(resolveSillyTavernLorebookTarget('character_card', 'bogus')).toBe('embedded');
    expect(resolveSillyTavernLorebookTarget(null, undefined)).toBe('embedded');
  });

  it('formats source labels and preview counts/summary lines', () => {
    const preview = {
      source: { format: 'png', spec: 'v2', kind: 'character_card' },
      display_name: 'Mira',
      canonical_name: '7L7_Mira',
      universe: {
        name: '7L7_Mira',
        data: {
          instructions: [
            { name: 'character', instructions: 'A scout.' },
            { name: 'system_prompt', instructions: 'Stay in character.' },
          ],
          post_instructions: [{ name: 'post_history', instructions: 'Short.' }],
          scenarios: [
            { name: 'default', greetings: ['Hello.', 'Alt.'] },
            { name: 'second', greetings: ['Third.'] },
          ],
          lorebook: [{ key: 'Sword', position: 0, spec: { description: 'Sword lore' } }],
          note: 'Card note.',
          example: '<START> example',
        },
      },
      lorebook: {
        name: '7L7_Mira Lore',
        entries: [
          { key: 'Entry', position: 0, spec: { description: 'One' } },
          { key: 'Other', position: 1, spec: { description: 'Two' } },
        ],
      },
      existing: [
        {
          kind: 'universe',
          id: 'u1',
          name: '7L7_Mira',
          revision: 2,
          action: 'renamed',
        },
      ],
      warnings: ['ignored field "position"', 'blank tag ignored'],
      unresolved: [],
    } as unknown as SillyTavernPreviewResponse;

    expect(sillyTavernSourceLabel(preview.source)).toBe('PNG character card (v2)');
    expect(sillyTavernSourceLabel({ format: 'json', spec: 'world_info', kind: 'world_info' })).toBe(
      'JSON world-info (world_info)',
    );
    expect(sillyTavernPreviewCounts(preview)).toEqual({
      instructions: 2,
      postInstructions: 1,
      scenarios: 2,
      greetings: 3,
      embeddedLore: 1,
      lorebookEntries: 2,
      warnings: 2,
      existing: 1,
    });
    expect(sillyTavernSummaryLines(preview)).toEqual([
      'Instruction sets: 2',
      'Post instructions: 1',
      'Scenarios: 2',
      'Greetings: 3',
      'Embedded lore entries: 1',
      'User lorebook entries: 2',
    ]);
    const worldOnly = {
      ...preview,
      source: { format: 'json', spec: 'world_info', kind: 'world_info' },
      universe: null,
      lorebook: preview.lorebook,
    } as unknown as SillyTavernPreviewResponse;
    expect(sillyTavernSummaryLines(worldOnly)).toEqual(['User lorebook entries: 2']);
    expect(sillyTavernExistingKindLabel('universe')).toBe('Universe');
    expect(sillyTavernExistingKindLabel('lorebook')).toBe('Lorebook');
    expect(formatPreviewExcerpt('  a   b\n c  ', 50)).toBe('a b c');
    expect(formatPreviewExcerpt('abcdefghij', 7)).toBe('abcd...');
    expect(formatPreviewExcerpt(undefined)).toBe('');
  });
});
