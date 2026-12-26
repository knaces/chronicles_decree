// Shared Library container contracts: route kind <-> collection kind <->
// entity kind mapping, per-kind collection adapters (search/filter/sort/meta),
// `library.editor` context building, and strict create defaults/validation.
// Pure helpers (no store/DOM access) reused by LibraryView, the collection
// list pane, the create dialog, LibraryEditorHost, and popout routes.

import type {
  Book,
  BookInputStrict,
  Card,
  CardInputStrict,
  PromptbookEntry,
  PromptbookInputStrict,
  QuickReply,
  QuickreplyInputStrict,
  Sheet,
  SheetInputStrict,
} from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import type { LibrarySort } from '@/stores';
import {
  COLLECTION_KIND_BY_VIEW_KIND,
  ENTITY_KIND_BY_VIEW_KIND,
  LIBRARY_VIEW_KINDS,
  VIEW_KIND_BY_ENTITY_KIND,
  isLibraryEntityKind,
} from '@/shared/entity-kinds';
import type {
  CollectionKind,
  LibraryEntityKind,
  LibraryViewKind,
} from '@/shared/entity-kinds';
import { bookSizeText } from '@/components/panels/lore-helpers';
import { entityDisplayName } from '@/shared/entities';

export type LibraryRouteKind = LibraryViewKind;
export type { LibraryEntityKind };

export type LibraryEntity = Card | Sheet | Book | PromptbookEntry | QuickReply;

export interface LibraryEntityBase {
  id: string;
  name: string;
  display_name: string;
  tags: string[];
  created_at: number;
  updated_at: number;
  created_by: string;
  version: string;
  revision: number;
}

export interface LibraryCollectionsSnapshot {
  universes: Card[];
  characters: Sheet[];
  lorebooks: Book[];
  promptbookEntries: PromptbookEntry[];
  quickReplies: QuickReply[];
}

export const LIBRARY_ROUTE_KINDS: readonly LibraryRouteKind[] = LIBRARY_VIEW_KINDS;

export const LIBRARY_KIND_LABELS: Record<LibraryRouteKind, string> = {
  universes: 'Universes',
  characters: 'Characters',
  lorebooks: 'Lorebooks',
  promptbook: 'Promptbook',
  'quick-replies': 'Quick replies',
};

/** Kinds with an import file format (quick replies have none). */
export function libraryKindImports(kind: LibraryRouteKind): boolean {
  return kind !== 'quick-replies';
}

export const LIBRARY_SINGULAR_LABELS: Record<LibraryRouteKind, string> = {
  universes: 'universe',
  characters: 'character',
  lorebooks: 'lorebook',
  promptbook: 'promptbook entry',
  'quick-replies': 'quick reply',
};

export const LIBRARY_ENTITY_KIND_BY_ROUTE: Record<LibraryRouteKind, LibraryEntityKind> =
  ENTITY_KIND_BY_VIEW_KIND;

export const LIBRARY_ROUTE_BY_ENTITY_KIND: Record<LibraryEntityKind, LibraryRouteKind> =
  VIEW_KIND_BY_ENTITY_KIND;

export const LIBRARY_COLLECTION_KIND_BY_ROUTE: Record<LibraryRouteKind, CollectionKind> =
  COLLECTION_KIND_BY_VIEW_KIND;

export function normalizeLibraryEntityKind(raw: unknown): LibraryEntityKind | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return isLibraryEntityKind(value) ? value : null;
}

export function entityKindForLibraryKind(kind: LibraryRouteKind): LibraryEntityKind {
  return LIBRARY_ENTITY_KIND_BY_ROUTE[kind];
}

export function libraryKindForEntityKind(entityKind: LibraryEntityKind): LibraryRouteKind {
  return LIBRARY_ROUTE_BY_ENTITY_KIND[entityKind];
}

export function entityKindLabel(entityKind: LibraryEntityKind): string {
  return LIBRARY_SINGULAR_LABELS[LIBRARY_ROUTE_BY_ENTITY_KIND[entityKind]];
}

/** Shared `library.editor` surface context builder (view pane + popout). */
export function libraryEditorContext(
  entityKind: LibraryEntityKind,
  entityId: string,
): SurfaceContext {
  return { surfaceId: 'library.editor', entityKind, entityId };
}

/** Reuse a surface context unchanged when it already carries a library entity. */
export function normalizeLibraryEditorContext(context?: SurfaceContext): SurfaceContext | null {
  const kind = normalizeLibraryEntityKind(context?.entityKind);
  const id = typeof context?.entityId === 'string' ? context.entityId : '';
  if (!kind || id.length === 0) return null;
  return {
    ...(context ?? {}),
    surfaceId: 'library.editor',
    entityKind: kind,
    entityId: id,
  };
}

export function libraryEntitiesForKind(
  kind: LibraryRouteKind,
  snapshot: LibraryCollectionsSnapshot,
): LibraryEntity[] {
  switch (kind) {
    case 'universes':
      return snapshot.universes;
    case 'characters':
      return snapshot.characters;
    case 'lorebooks':
      return snapshot.lorebooks;
    case 'promptbook':
      return snapshot.promptbookEntries;
    case 'quick-replies':
      return snapshot.quickReplies;
  }
}

function base(entity: LibraryEntity): LibraryEntityBase {
  return entity as unknown as LibraryEntityBase;
}

export function libraryEntityLabel(entity: LibraryEntity): string {
  const record = base(entity);
  return entityDisplayName(record) || record.id;
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asRecord(value: unknown): Record<string, unknown> {
  return recordOf(value);
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function placementLabel(placement: string): string {
  if (placement === 'post') return 'Post';
  if (placement === 'instruction') return 'Instruction';
  return placement || 'Unspecified';
}

function metaFor(kind: LibraryEntityKind, entity: LibraryEntity): string {
  const record = base(entity);
  const tags = Array.isArray(record.tags) ? record.tags.filter(Boolean) : [];
  if (kind === 'universe') {
    const card = entity as Card;
    const parts: string[] = [];
    const scenarioCount = Array.isArray(card.data?.scenarios) ? card.data.scenarios.length : 0;
    if (scenarioCount > 0) parts.push(`${scenarioCount} scenario${scenarioCount === 1 ? '' : 's'}`);
    if (tags.length > 0) parts.push(tags.join(', '));
    return parts.join(' - ');
  }
  if (kind === 'character') {
    const sheet = entity as Sheet;
    const parts: string[] = [];
    if (sheet.persona === true) parts.push('Persona');
    if (tags.length > 0) parts.push(tags.join(', '));
    return parts.join(' - ');
  }
  if (kind === 'lorebook') {
    const book = entity as Book;
    const parts: string[] = [];
    if (book.size) parts.push(bookSizeText(book.size.entries, book.size.tokens));
    if (tags.length > 0) parts.push(tags.join(', '));
    return parts.join(' - ');
  }
  if (kind === 'promptbook') {
    const entry = entity as PromptbookEntry;
    const parts = [placementLabel(entry.placement)];
    if (entry.scope.length > 0) parts.push(entry.scope.join(', '));
    if (tags.length > 0) parts.push(tags.join(', '));
    return parts.join(' - ');
  }
  const reply = entity as QuickReply;
  const parts: string[] = [];
  if (reply.shortcut) parts.push(reply.shortcut);
  if (reply.category) parts.push(reply.category);
  if (tags.length > 0) parts.push(tags.join(', '));
  return parts.join(' - ');
}

function searchTextFor(kind: LibraryEntityKind, entity: LibraryEntity): string {
  const record = base(entity);
  const parts: string[] = [
    record.display_name,
    record.name,
    record.id,
    record.created_by,
    record.version,
    ...(record.tags ?? []),
  ];
  if (kind === 'universe') {
    const data = (entity as Card).data ?? {};
    parts.push(stringField(data.note), stringField(data.example));
    for (const scenario of data.scenarios ?? []) parts.push(scenario.name ?? '');
  } else if (kind === 'character') {
    const sheet = entity as Sheet;
    const data = sheet.data;
    parts.push(
      stringField(data?.description?.description),
      stringField(data?.notes?.description),
      stringField(data?.appearance),
      stringField(data?.personality),
      stringField(data?.example),
    );
  } else if (kind === 'lorebook') {
    const book = entity as Book;
    parts.push(book.home ?? '');
  } else if (kind === 'promptbook') {
    const entry = entity as PromptbookEntry;
    parts.push(entry.placement ?? '', entry.text ?? '', ...(entry.scope ?? []));
  } else {
    const reply = entity as QuickReply;
    parts.push(reply.shortcut ?? '', reply.category ?? '', reply.text ?? '');
  }
  return parts.filter((part) => typeof part === 'string' && part.length > 0).join(' ');
}

function filterOptionsFor(kind: LibraryEntityKind, entities: readonly LibraryEntity[]): LibraryFilterOption[] {
  const options: LibraryFilterOption[] = [];
  if (kind === 'promptbook') {
    const placements = new Set<string>();
    for (const entity of entities) {
      const placement = (entity as PromptbookEntry).placement;
      if (typeof placement === 'string' && placement.length > 0) placements.add(placement);
    }
    for (const placement of [...placements].sort()) {
      options.push({
        value: `placement:${placement}`,
        label: `Placement: ${placementLabel(placement)}`,
      });
    }
  }
  if (kind === 'quick_reply') {
    const categories = new Set<string>();
    for (const entity of entities) {
      const category = (entity as QuickReply).category;
      if (typeof category === 'string' && category.trim().length > 0) categories.add(category.trim());
    }
    for (const category of [...categories].sort((a, b) => a.localeCompare(b))) {
      options.push({ value: `category:${category}`, label: `Category: ${category}` });
    }
  }
  return options;
}

function matchesFilterFor(entity: LibraryEntity, filter: string): boolean {
  const token = filter.trim();
  if (token.length === 0) return true;
  const separator = token.indexOf(':');
  if (separator <= 0) return true;
  const prefix = token.slice(0, separator);
  const value = token.slice(separator + 1);
  if (prefix === 'placement') {
    return stringField((entity as PromptbookEntry).placement) === value;
  }
  if (prefix === 'category') {
    return stringField((entity as QuickReply).category).trim() === value;
  }
  return true;
}

function hasTag(entity: LibraryEntity, wanted: string): boolean {
  const name = wanted.trim().toLowerCase();
  return (base(entity).tags ?? []).some((tag) => tag.trim().toLowerCase() === name);
}

function compareName(a: LibraryEntity, b: LibraryEntity): number {
  const aLabel = libraryEntityLabel(a).toLowerCase();
  const bLabel = libraryEntityLabel(b).toLowerCase();
  if (aLabel !== bLabel) return aLabel < bLabel ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareUpdated(a: LibraryEntity, b: LibraryEntity): number {
  const diff = base(b).updated_at - base(a).updated_at;
  return diff !== 0 ? diff : compareName(a, b);
}

/** The created date of the card itself; without one, the day it came into the library. */
function createdDay(entity: LibraryEntity): string {
  const date = stringField(asRecord(entity).created_date);
  return date || new Date(base(entity).created_at).toISOString().slice(0, 10);
}

function compareCreated(a: LibraryEntity, b: LibraryEntity): number {
  return (
    createdDay(b).localeCompare(createdDay(a)) ||
    base(b).created_at - base(a).created_at ||
    compareName(a, b)
  );
}

function comparePosition(a: LibraryEntity, b: LibraryEntity): number {
  const aPos = Number((a as QuickReply).position ?? 0);
  const bPos = Number((b as QuickReply).position ?? 0);
  if (aPos !== bPos) return aPos - bPos;
  return compareName(a, b);
}

export interface LibrarySortOption {
  value: LibrarySort;
  label: string;
}

export interface LibraryFilterOption {
  value: string;
  label: string;
}

export interface LibraryKindAdapter {
  routeKind: LibraryRouteKind;
  collectionKind: CollectionKind;
  entityKind: LibraryEntityKind;
  pluralLabel: string;
  singularLabel: string;
  /** "3 lorebooks", "1 promptbook entry". */
  countText(count: number): string;
  sortOptions: LibrarySortOption[];
  filterOptions(entities: readonly LibraryEntity[]): LibraryFilterOption[];
  searchText(entity: LibraryEntity): string;
  metaText(entity: LibraryEntity): string;
  label(entity: LibraryEntity): string;
  rowAccessibleLabel(entity: LibraryEntity): string;
  matchesFilter(entity: LibraryEntity, filter: string): boolean;
  compare(a: LibraryEntity, b: LibraryEntity, sort: LibrarySort): number;
}

const BASE_SORT_OPTIONS: LibrarySortOption[] = [
  { value: 'name', label: 'Name' },
  { value: 'updated', label: 'Updated newest' },
  { value: 'created', label: 'Created newest' },
];

function makeAdapter(routeKind: LibraryRouteKind, extraSort: LibrarySortOption[] = []): LibraryKindAdapter {
  const entityKind = LIBRARY_ENTITY_KIND_BY_ROUTE[routeKind];
  const label = LIBRARY_SINGULAR_LABELS[routeKind];
  return {
    routeKind,
    collectionKind: LIBRARY_COLLECTION_KIND_BY_ROUTE[routeKind],
    entityKind,
    pluralLabel: LIBRARY_KIND_LABELS[routeKind],
    singularLabel: label,
    countText: (count) => `${count} ${count === 1 ? label : label.replace(/y$/, 'ie')}${count === 1 ? '' : 's'}`,
    sortOptions: [...extraSort, ...BASE_SORT_OPTIONS],
    filterOptions: (entities) => filterOptionsFor(entityKind, entities),
    searchText: (entity) => searchTextFor(entityKind, entity),
    metaText: (entity) => metaFor(entityKind, entity),
    label: libraryEntityLabel,
    rowAccessibleLabel: (entity) => {
      const name = libraryEntityLabel(entity);
      const meta = metaFor(entityKind, entity);
      return `${label.charAt(0).toUpperCase()}${label.slice(1)}: ${name}${meta ? `, ${meta}` : ''}`;
    },
    matchesFilter: matchesFilterFor,
    compare: (a, b, sort) => {
      if (sort === 'updated') return compareUpdated(a, b);
      if (sort === 'created') return compareCreated(a, b);
      if (sort === 'position' && entityKind === 'quick_reply') return comparePosition(a, b);
      return compareName(a, b);
    },
  };
}

export const LIBRARY_ADAPTERS: Record<LibraryRouteKind, LibraryKindAdapter> = {
  universes: makeAdapter('universes'),
  characters: makeAdapter('characters'),
  lorebooks: makeAdapter('lorebooks'),
  promptbook: makeAdapter('promptbook'),
  'quick-replies': makeAdapter('quick-replies', [{ value: 'position', label: 'Position' }]),
};

export function libraryAdapter(kind: LibraryRouteKind): LibraryKindAdapter {
  return LIBRARY_ADAPTERS[kind];
}

export function libraryMatchesSearch(
  adapter: LibraryKindAdapter,
  entity: LibraryEntity,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  const haystack = adapter.searchText(entity).toLowerCase();
  return needle.split(/\s+/).every((token) => haystack.includes(token));
}

export interface LibraryListQuery {
  search: string;
  filter: string;
  sort: LibrarySort;
  /** Keep only what carries every one of these tags. */
  tags?: readonly string[];
  /** Favorite ids: `favoritesOnly` and the `favorite` sort read them. */
  favorites?: ReadonlySet<string>;
  favoritesOnly?: boolean;
}

/** Tags in use, the most used first; spellings that differ only in case count as one. */
export function tagsInUse(entities: readonly LibraryEntity[]): string[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const entity of entities) {
    const own = new Map((base(entity).tags ?? []).map((raw) => [raw.trim().toLowerCase(), raw.trim()]));
    for (const [key, tag] of own) {
      if (!key) continue;
      const known = counts.get(key);
      if (known) known.count += 1;
      else counts.set(key, { tag, count: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .map(({ tag }) => tag);
}

/** Filter + sort entities for a library kind (pure; input untouched). */
export function libraryListItems(
  kind: LibraryRouteKind,
  entities: readonly LibraryEntity[],
  query: LibraryListQuery,
): LibraryEntity[] {
  const adapter = LIBRARY_ADAPTERS[kind];
  const favorite = (entity: LibraryEntity): boolean =>
    query.favorites?.has(base(entity).id) === true;
  return entities
    .filter(
      (entity) =>
        libraryMatchesSearch(adapter, entity, query.search) &&
        (query.tags ?? []).every((tag) => hasTag(entity, tag)) &&
        (!query.favoritesOnly || favorite(entity)) &&
        adapter.matchesFilter(entity, query.filter),
    )
    .sort(
      (a, b) =>
        (query.sort === 'favorite' ? Number(favorite(b)) - Number(favorite(a)) : 0) ||
        adapter.compare(a, b, query.sort),
    );
}

export function findLibraryEntity(
  kind: LibraryRouteKind,
  entities: readonly LibraryEntity[],
  id: string | null | undefined,
): LibraryEntity | null {
  if (!id) return null;
  const adapter = LIBRARY_ADAPTERS[kind];
  return entities.find((entity) => base(entity).id === id) ?? null;
}

// --- Create dialog defaults + strict bodies --------------------------------

export interface LibraryCreateDraft {
  name: string;
  placement: 'instruction' | 'post';
  text: string;
}

export type LibraryCreateField = 'name' | 'placement' | 'text';

export function defaultLibraryCreateDraft(): LibraryCreateDraft {
  return { name: '', placement: 'instruction', text: '' };
}

export function validateLibraryCreate(
  kind: LibraryRouteKind,
  draft: LibraryCreateDraft,
): Partial<Record<LibraryCreateField, string>> {
  const errors: Partial<Record<LibraryCreateField, string>> = {};
  if (draft.name.trim().length === 0) errors.name = 'Name is required';
  if (kind === 'promptbook') {
    if (draft.placement !== 'instruction' && draft.placement !== 'post') {
      errors.placement = 'Placement must be instruction or post';
    }
    if (draft.text.trim().length === 0) errors.text = 'Text is required';
  }
  if (kind === 'quick-replies' && draft.text.trim().length === 0) {
    errors.text = 'Text is required';
  }
  return errors;
}

export function buildLibraryCreateBody(
  kind: 'universes',
  draft: LibraryCreateDraft,
): CardInputStrict;
export function buildLibraryCreateBody(
  kind: 'characters',
  draft: LibraryCreateDraft,
): SheetInputStrict;
export function buildLibraryCreateBody(
  kind: 'lorebooks',
  draft: LibraryCreateDraft,
): BookInputStrict;
export function buildLibraryCreateBody(
  kind: 'promptbook',
  draft: LibraryCreateDraft,
): PromptbookInputStrict;
export function buildLibraryCreateBody(
  kind: 'quick-replies',
  draft: LibraryCreateDraft,
): QuickreplyInputStrict;
export function buildLibraryCreateBody(
  kind: LibraryRouteKind,
  draft: LibraryCreateDraft,
): CardInputStrict | SheetInputStrict | BookInputStrict | PromptbookInputStrict | QuickreplyInputStrict;
export function buildLibraryCreateBody(
  kind: LibraryRouteKind,
  draft: LibraryCreateDraft,
): CardInputStrict | SheetInputStrict | BookInputStrict | PromptbookInputStrict | QuickreplyInputStrict {
  const name = draft.name.trim();
  switch (kind) {
    case 'universes':
      return { name, data: {} } satisfies CardInputStrict;
    case 'characters':
      return {
        name,
        data: {
          description: { description: '' },
          notes: { description: '' },
        },
      } satisfies SheetInputStrict;
    case 'lorebooks':
      return { name } satisfies BookInputStrict;
    case 'promptbook':
      return {
        name,
        placement: draft.placement,
        text: draft.text.trim(),
        scope: [],
      } satisfies PromptbookInputStrict;
    case 'quick-replies':
      return { name, text: draft.text.trim() } satisfies QuickreplyInputStrict;
  }
}

/** A character the user plays, with `text` as its description. */
export function buildPersonaCreateBody(draft: LibraryCreateDraft): SheetInputStrict {
  return {
    name: draft.name.trim(),
    persona: true,
    data: {
      description: { description: draft.text.trim() },
      notes: { description: '' },
    },
  };
}

export function libraryCreateTitle(kind: LibraryRouteKind): string {
  return `New ${LIBRARY_SINGULAR_LABELS[kind]}`;
}

/** Small helper for testing/host code: cast a generic entity result. */
export function libraryEntityId(entity: LibraryEntity): string {
  return base(entity).id;
}

// --- Quick-reply list reorder (complete `{ids}` permutation, no CAS) --------

/** Full quick-reply ordering used for reorder permutations: position then id. */
export function sortQuickRepliesForReorder(entities: readonly QuickReply[]): QuickReply[] {
  return [...entities].sort((a, b) => {
    const aPos = Number(a.position ?? 0);
    const bPos = Number(b.position ?? 0);
    if (aPos !== bPos) return aPos - bPos;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Complete `{ids}` permutation moving one quick reply up/down one slot in the
 * server position order across ALL quick replies; null at boundaries/unknown.
 */
export function moveQuickReplyIds(
  entities: readonly QuickReply[],
  id: string,
  direction: 'up' | 'down',
): string[] | null {
  const ordered = sortQuickRepliesForReorder(entities);
  const index = ordered.findIndex((entry) => entry.id === id);
  if (index < 0) return null;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= ordered.length) return null;
  const ids = ordered.map((entry) => entry.id);
  const moved = ids[index]!;
  ids[index] = ids[target]!;
  ids[target] = moved;
  return ids;
}
