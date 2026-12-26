import { afterEach, describe, expect, it } from 'vitest';
import type {
  Book,
  Card,
  PromptbookEntry,
  QuickReply,
  Sheet,
} from '@/contracts/wire.generated';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import { openLibraryImport } from '@/surfaces/openers';
import {
  LIBRARY_ADAPTERS,
  LIBRARY_KIND_LABELS,
  LIBRARY_ROUTE_KINDS,
  buildLibraryCreateBody,
  defaultLibraryCreateDraft,
  entityKindForLibraryKind,
  libraryAdapter,
  libraryCreateTitle,
  libraryEditorContext,
  libraryEntitiesForKind,
  libraryEntityLabel,
  libraryKindForEntityKind,
  libraryListItems,
  libraryMatchesSearch,
  normalizeLibraryEditorContext,
  normalizeLibraryEntityKind,
  validateLibraryCreate,
} from '../library-helpers';
import type { LibraryCollectionsSnapshot } from '../library-helpers';

function base(id: string, label: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    tags: [],
    created_at: 1,
    updated_at: 1,
    created_by: 'admin',
    version: '1.0',
    revision: 1,
    ...overrides,
  };
}

function card(id: string, label: string, overrides: Record<string, unknown> = {}): Card {
  return {
    ...base(id, label, overrides),
    fingerprint: `fp-${id}`,
    created_date: '2026-01-01',
    data: {},
    ...(overrides.data !== undefined ? { data: overrides.data } : {}),
    tags: (overrides.tags as string[] | undefined) ?? [],
    created_at: Number(overrides.created_at ?? 1),
    updated_at: Number(overrides.updated_at ?? 1),
  } as unknown as Card;
}

function sheet(id: string, label: string, overrides: Record<string, unknown> = {}): Sheet {
  return {
    ...base(id, label, overrides),
    fingerprint: `fp-${id}`,
    created_date: '2026-01-01',
    persona: overrides.persona === true,
    data: {
      description: { description: String(overrides.description ?? '') },
      notes: { description: String(overrides.notes ?? '') },
    },
    tags: (overrides.tags as string[] | undefined) ?? [],
    created_at: Number(overrides.created_at ?? 1),
    updated_at: Number(overrides.updated_at ?? 1),
  } as unknown as Sheet;
}

function book(id: string, label: string, overrides: Record<string, unknown> = {}): Book {
  return {
    ...base(id, label, overrides),
    created_date: '2026-01-01',
    home: 'user',
    tags: (overrides.tags as string[] | undefined) ?? [],
    created_at: Number(overrides.created_at ?? 1),
    updated_at: Number(overrides.updated_at ?? 1),
  } as unknown as Book;
}

function promptbook(
  id: string,
  label: string,
  overrides: Record<string, unknown> = {},
): PromptbookEntry {
  return {
    ...base(id, label, overrides),
    fingerprint: `fp-${id}`,
    placement: String(overrides.placement ?? 'instruction'),
    scope: (overrides.scope as string[] | undefined) ?? [],
    text: String(overrides.text ?? 'Be a narrator.'),
    tags: (overrides.tags as string[] | undefined) ?? [],
    created_at: Number(overrides.created_at ?? 1),
    updated_at: Number(overrides.updated_at ?? 1),
  } as unknown as PromptbookEntry;
}

function quickReply(
  id: string,
  label: string,
  overrides: Record<string, unknown> = {},
): QuickReply {
  return {
    ...base(id, label, overrides),
    shortcut: String(overrides.shortcut ?? ''),
    category: String(overrides.category ?? ''),
    position: Number(overrides.position ?? 0),
    text: String(overrides.text ?? 'Hello'),
    tags: (overrides.tags as string[] | undefined) ?? [],
    created_at: Number(overrides.created_at ?? 1),
    updated_at: Number(overrides.updated_at ?? 1),
  } as unknown as QuickReply;
}

afterEach(() => {
  closeOverlay();
});

describe('library kind/entity mapping and editor context', () => {
  it('maps route kinds to collection/entity kinds and back', () => {
    expect(LIBRARY_ROUTE_KINDS).toEqual([
      'universes',
      'characters',
      'lorebooks',
      'promptbook',
      'quick-replies',
    ]);
    expect(entityKindForLibraryKind('quick-replies')).toBe('quick_reply');
    expect(libraryKindForEntityKind('quick_reply')).toBe('quick-replies');
    expect(LIBRARY_ADAPTERS['quick-replies'].collectionKind).toBe('quickReplies');
    expect(LIBRARY_ADAPTERS.lorebooks.collectionKind).toBe('lorebooks');
    expect(LIBRARY_ADAPTERS.promptbook.collectionKind).toBe('promptbook');
    expect(LIBRARY_KIND_LABELS['quick-replies']).toBe('Quick replies');
    expect(normalizeLibraryEntityKind('lorebook')).toBe('lorebook');
    expect(normalizeLibraryEntityKind('unknown')).toBeNull();
    expect(normalizeLibraryEntityKind(['universe'])).toBe('universe');
  });

  it('builds and normalizes the shared library.editor context', () => {
    expect(libraryEditorContext('universe', 'u1')).toEqual({
      surfaceId: 'library.editor',
      entityKind: 'universe',
      entityId: 'u1',
    });
    const normalized = normalizeLibraryEditorContext({
      surfaceId: 'library.editor',
      entityKind: 'quick_reply',
      entityId: 'q1',
      extra: { flow: 'edit' },
    });
    expect(normalized).toEqual({
      surfaceId: 'library.editor',
      entityKind: 'quick_reply',
      entityId: 'q1',
      extra: { flow: 'edit' },
    });
    expect(
      normalizeLibraryEditorContext({ surfaceId: 'library.editor', entityKind: 'bad', entityId: 'x' }),
    ).toBeNull();
    expect(normalizeLibraryEditorContext({ surfaceId: 'library.editor', entityKind: 'universe' })).toBeNull();
  });

  it('reads entities from the collections snapshot by kind', () => {
    const snapshot: LibraryCollectionsSnapshot = {
      universes: [card('u1', 'Universe')],
      characters: [sheet('c1', 'Character')],
      lorebooks: [book('b1', 'Book')],
      promptbookEntries: [promptbook('p1', 'Prompt')],
      quickReplies: [quickReply('q1', 'Reply')],
    };
    expect(libraryEntitiesForKind('universes', snapshot).map((e) => e.id)).toEqual(['u1']);
    expect(libraryEntitiesForKind('characters', snapshot).map((e) => e.id)).toEqual(['c1']);
    expect(libraryEntitiesForKind('lorebooks', snapshot).map((e) => e.id)).toEqual(['b1']);
    expect(libraryEntitiesForKind('promptbook', snapshot).map((e) => e.id)).toEqual(['p1']);
    expect(libraryEntitiesForKind('quick-replies', snapshot).map((e) => e.id)).toEqual(['q1']);
  });
});

describe('library collection adapters', () => {
  it('searches display name, name, id, tags and kind-specific fields', () => {
    const universes = libraryAdapter('universes');
    const scenarioCard = card('u1', 'Ember Tavern', {
      tags: ['tavern'],
      data: {
        scenarios: [{ name: 'Rainy Cellar' }],
        note: 'A warm refuge',
      },
    });
    expect(libraryMatchesSearch(universes, scenarioCard, 'ember')).toBe(true);
    expect(libraryMatchesSearch(universes, scenarioCard, 'rainy cellar')).toBe(true);
    expect(libraryMatchesSearch(universes, scenarioCard, 'tavern refuge')).toBe(true);
    expect(libraryMatchesSearch(universes, scenarioCard, 'missing')).toBe(false);

    const characters = libraryAdapter('characters');
    const hero = sheet('c1', 'Mara', { description: 'A careful archivist', tags: ['scholar'] });
    expect(libraryMatchesSearch(characters, hero, 'archivist')).toBe(true);
    expect(libraryMatchesSearch(characters, hero, 'scholar')).toBe(true);

    const prompt = promptbook('p1', 'Director', { text: 'Keep pacing steady', placement: 'post' });
    expect(libraryMatchesSearch(libraryAdapter('promptbook'), prompt, 'pacing post')).toBe(true);

    const reply = quickReply('q1', 'Greet', { shortcut: '/greet', category: 'actions' });
    expect(libraryMatchesSearch(libraryAdapter('quick-replies'), reply, '/greet actions')).toBe(true);
  });

  it('computes filter options from real fields and matches tag/placement/category filters', () => {
    const universes = [
      card('u1', 'Alpha', { tags: ['tavern', 'city'] }),
      card('u2', 'Beta', { tags: ['tavern'] }),
      card('u3', 'Gamma', { tags: ['wild'] }),
    ];
    const uAdapter = libraryAdapter('universes');
    expect(uAdapter.filterOptions(universes)).toEqual([
      { value: 'tag:city', label: 'Tag: city' },
      { value: 'tag:tavern', label: 'Tag: tavern' },
      { value: 'tag:wild', label: 'Tag: wild' },
    ]);
    expect(uAdapter.matchesFilter(universes[0]!, 'tag:tavern')).toBe(true);
    expect(uAdapter.matchesFilter(universes[2]!, 'tag:tavern')).toBe(false);
    expect(uAdapter.matchesFilter(universes[0]!, '')).toBe(true);

    const prompts = [
      promptbook('p1', 'A', { placement: 'instruction' }),
      promptbook('p2', 'B', { placement: 'post' }),
    ];
    const pAdapter = libraryAdapter('promptbook');
    expect(pAdapter.filterOptions(prompts)).toEqual([
      { value: 'placement:instruction', label: 'Placement: Instruction' },
      { value: 'placement:post', label: 'Placement: Post' },
    ]);
    expect(pAdapter.matchesFilter(prompts[1]!, 'placement:post')).toBe(true);
    expect(pAdapter.matchesFilter(prompts[0]!, 'placement:post')).toBe(false);

    const replies = [
      quickReply('q1', 'A', { category: 'actions' }),
      quickReply('q2', 'B', { category: '' }),
      quickReply('q3', 'C', { category: 'narration' }),
    ];
    const rAdapter = libraryAdapter('quick-replies');
    expect(rAdapter.filterOptions(replies)).toEqual([
      { value: 'category:actions', label: 'Category: actions' },
      { value: 'category:narration', label: 'Category: narration' },
    ]);
    expect(rAdapter.matchesFilter(replies[0]!, 'category:actions')).toBe(true);
    expect(rAdapter.matchesFilter(replies[2]!, 'category:actions')).toBe(false);
  });

  it('filters and sorts list items per kind', () => {
    const universes = [
      card('u1', 'Zeta', { created_at: 5, updated_at: 10, tags: ['tavern'] }),
      card('u2', 'Alpha', { created_at: 10, updated_at: 5, tags: ['city'] }),
      card('u3', 'Beta', { created_at: 7, updated_at: 7, tags: ['tavern'] }),
    ];
    expect(
      libraryListItems('universes', universes, { search: '', filter: '', sort: 'name' }).map(
        (e) => e.id,
      ),
    ).toEqual(['u2', 'u3', 'u1']);
    expect(
      libraryListItems('universes', universes, { search: '', filter: '', sort: 'updated' }).map(
        (e) => e.id,
      ),
    ).toEqual(['u1', 'u3', 'u2']);
    expect(
      libraryListItems('universes', universes, { search: '', filter: '', sort: 'created' }).map(
        (e) => e.id,
      ),
    ).toEqual(['u2', 'u3', 'u1']);
    expect(
      libraryListItems('universes', universes, { search: '', filter: 'tag:tavern', sort: 'name' }).map(
        (e) => e.id,
      ),
    ).toEqual(['u3', 'u1']);
    expect(
      libraryListItems('universes', universes, { search: 'alpha', filter: '', sort: 'name' }).map(
        (e) => e.id,
      ),
    ).toEqual(['u2']);
    expect(
      libraryListItems('universes', universes, { search: 'nope', filter: '', sort: 'name' }),
    ).toEqual([]);

    const replies = [
      quickReply('q1', 'Second', { position: 1 }),
      quickReply('q2', 'First', { position: 0 }),
      quickReply('q3', 'Third', { position: 2 }),
    ];
    expect(
      libraryListItems('quick-replies', replies, { search: '', filter: '', sort: 'position' }).map(
        (e) => e.id,
      ),
    ).toEqual(['q2', 'q1', 'q3']);
    expect(libraryAdapter('quick-replies').sortOptions.map((o) => o.value)).toEqual([
      'position',
      'name',
      'updated',
      'created',
    ]);
    expect(libraryAdapter('universes').sortOptions.map((o) => o.value)).toEqual([
      'name',
      'updated',
      'created',
    ]);
  });

  it('builds labels and metadata for rows', () => {
    const adapter = libraryAdapter('promptbook');
    const entry = promptbook('p1', 'Director', { placement: 'post', scope: ['user', 'party'] });
    expect(adapter.label(entry)).toBe('Director');
    expect(adapter.metaText(entry)).toContain('Post');
    expect(adapter.metaText(entry)).toContain('user, party');
    expect(adapter.rowAccessibleLabel(entry)).toContain('Director');
    expect(libraryAdapter('quick-replies').metaText(quickReply('q1', 'Greet', { shortcut: '/greet', category: 'actions' }))).toContain('/greet');
    const lore = { ...book('b1', 'Velmere', { tags: ['sea'] }), size: { entries: 3, tokens: 1234 } } as Book;
    expect(libraryAdapter('lorebooks').metaText(lore)).toBe('3 entries, about 1.2k tokens - sea');
  });

  it('derives entity labels via entityDisplayName with id fallback parity', () => {
    const stripped = card('u1', '', { display_name: '', name: '7L7_Alpha' });
    expect(libraryEntityLabel(stripped)).toBe('Alpha');
    expect(libraryAdapter('universes').label(stripped)).toBe('Alpha');
    const display = sheet('c1', ' Display Name ', { name: '7L7_Raw' });
    expect(libraryEntityLabel(display)).toBe('Display Name');
    const fallback = book('b1', '', { display_name: '   ', name: '' });
    expect(libraryEntityLabel(fallback)).toBe('b1');
    expect(libraryAdapter('lorebooks').label(fallback)).toBe('b1');
  });
});

describe('library create defaults and strict bodies', () => {
  it('validates minimal per-kind fields', () => {
    const empty = defaultLibraryCreateDraft();
    expect(validateLibraryCreate('universes', empty)).toEqual({ name: 'Name is required' });
    expect(validateLibraryCreate('promptbook', empty)).toEqual({
      name: 'Name is required',
      text: 'Text is required',
    });
    expect(validateLibraryCreate('quick-replies', empty)).toEqual({
      name: 'Name is required',
      text: 'Text is required',
    });
    expect(
      validateLibraryCreate('universes', { name: ' World ', placement: 'instruction', text: '' }),
    ).toEqual({});
    expect(
      validateLibraryCreate('promptbook', { name: 'P', placement: 'instruction', text: 'Text' }),
    ).toEqual({});
    expect(
      validateLibraryCreate('quick-replies', { name: 'Q', placement: 'instruction', text: 'Hi' }),
    ).toEqual({});
  });

  it('builds strict create bodies verified against mock requirements', () => {
    const draft = { name: '  New Record  ', placement: 'post' as const, text: '  Body  ' };
    expect(buildLibraryCreateBody('universes', draft)).toEqual({ name: 'New Record', data: {} });
    expect(buildLibraryCreateBody('characters', draft)).toEqual({
      name: 'New Record',
      data: {
        description: { description: '' },
        notes: { description: '' },
      },
    });
    expect(buildLibraryCreateBody('lorebooks', draft)).toEqual({ name: 'New Record' });
    expect(buildLibraryCreateBody('promptbook', draft)).toEqual({
      name: 'New Record',
      placement: 'post',
      text: 'Body',
      scope: [],
    });
    expect(buildLibraryCreateBody('quick-replies', draft)).toEqual({
      name: 'New Record',
      text: 'Body',
    });
    expect(libraryCreateTitle('quick-replies')).toBe('New quick reply');
    expect(libraryCreateTitle('lorebooks')).toBe('New lorebook');
  });
});

describe('openLibraryImport opener', () => {
  it('opens library.import overlay with flow and optional canonical context', () => {
    expect(openLibraryImport('import')).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'library.import',
      context: { surfaceId: 'library.import', extra: { flow: 'import' } },
    });
    expect(
      openLibraryImport('export', {
        entityKind: 'universe',
        entityId: 'u1',
        extra: {
          mode: 'grid',
          chat: 'c9',
          tab: 'x',
          turn: '2',
          entity_kind: 'lorebook',
          entity_id: 'b1',
        },
      }),
    ).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'library.import',
      context: {
        surfaceId: 'library.import',
        entityKind: 'universe',
        entityId: 'u1',
        extra: { flow: 'export', mode: 'grid' },
      },
    });
    closeOverlay();
    expect(overlayState.value).toBeNull();
  });
});
