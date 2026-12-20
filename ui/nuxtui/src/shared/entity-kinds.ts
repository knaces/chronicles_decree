// Canonical entity vocabulary: ordered library view (route), collection, and
// wire record kinds plus one table mapping each library entity family across
// view, collection, record, media, image, and owner kinds. Pure and
// transport-free so stores, sync, app, and component helpers share one owner.

export const LIBRARY_VIEW_KINDS = [
  'universes',
  'characters',
  'lorebooks',
  'promptbook',
  'quick-replies',
] as const;
export type LibraryViewKind = (typeof LIBRARY_VIEW_KINDS)[number];

export const COLLECTION_KINDS = [
  'universes',
  'characters',
  'promptbook',
  'lorebooks',
  'quickReplies',
] as const;
export type CollectionKind = (typeof COLLECTION_KINDS)[number];

export const LIBRARY_ENTITY_KINDS = [
  'universe',
  'character',
  'lorebook',
  'promptbook',
  'quick_reply',
] as const;
export type LibraryEntityKind = (typeof LIBRARY_ENTITY_KINDS)[number];

/** Wire mirror record kinds stored in the sync `records` table. */
export const WIRE_RECORD_KINDS = [
  'universe',
  'character',
  'lorebook',
  'lorebook_entry',
  'promptbook',
  'quick_reply',
  'connection',
  'api',
  'secret',
  'backup',
  'account',
  'session',
  'profile_config',
  'profile_effective',
  'profile_regex',
  'defaults',
  'guided',
  'system_config',
  'models',
  'chat_extensions',
  'chat_actions',
  'chat_stages',
  'chat_lorebook',
  'chat_lorebook_entry',
  'party',
  'starred',
  'shared',
  'admin_audit',
  'backup_detail',
  'backup_restore',
] as const;
export type KnownRecordKind = (typeof WIRE_RECORD_KINDS)[number];

export type EntityImageKind = 'character' | 'universe';
export type EntityOwnerKind = 'universe' | 'character';
export type MediaKind = 'characters' | 'universes';

export interface EntityKindRow {
  entityKind: LibraryEntityKind;
  viewKind: LibraryViewKind;
  collectionKind: CollectionKind;
  /** Wire mirror record kind for the entity family. */
  recordKind: LibraryEntityKind;
  mediaKind: MediaKind | null;
  imageKind: EntityImageKind | null;
  ownerKind: EntityOwnerKind | null;
}

export const ENTITY_KIND_TABLE: Readonly<Record<LibraryEntityKind, EntityKindRow>> = {
  universe: {
    entityKind: 'universe',
    viewKind: 'universes',
    collectionKind: 'universes',
    recordKind: 'universe',
    mediaKind: 'universes',
    imageKind: 'universe',
    ownerKind: 'universe',
  },
  character: {
    entityKind: 'character',
    viewKind: 'characters',
    collectionKind: 'characters',
    recordKind: 'character',
    mediaKind: 'characters',
    imageKind: 'character',
    ownerKind: 'character',
  },
  lorebook: {
    entityKind: 'lorebook',
    viewKind: 'lorebooks',
    collectionKind: 'lorebooks',
    recordKind: 'lorebook',
    mediaKind: null,
    imageKind: null,
    ownerKind: null,
  },
  promptbook: {
    entityKind: 'promptbook',
    viewKind: 'promptbook',
    collectionKind: 'promptbook',
    recordKind: 'promptbook',
    mediaKind: null,
    imageKind: null,
    ownerKind: null,
  },
  quick_reply: {
    entityKind: 'quick_reply',
    viewKind: 'quick-replies',
    collectionKind: 'quickReplies',
    recordKind: 'quick_reply',
    mediaKind: null,
    imageKind: null,
    ownerKind: null,
  },
};

const ROWS: readonly EntityKindRow[] = LIBRARY_ENTITY_KINDS.map(
  (kind) => ENTITY_KIND_TABLE[kind],
);

function mapRows<K extends string, V extends string>(
  rows: readonly EntityKindRow[],
  keyOf: (row: EntityKindRow) => K,
  valueOf: (row: EntityKindRow) => V,
): Record<K, V> {
  const out = {} as Record<K, V>;
  for (const row of rows) out[keyOf(row)] = valueOf(row);
  return out;
}

export const ENTITY_KIND_BY_VIEW_KIND: Record<LibraryViewKind, LibraryEntityKind> = mapRows(
  ROWS,
  (row) => row.viewKind,
  (row) => row.entityKind,
);
export const VIEW_KIND_BY_ENTITY_KIND: Record<LibraryEntityKind, LibraryViewKind> = mapRows(
  ROWS,
  (row) => row.entityKind,
  (row) => row.viewKind,
);
export const COLLECTION_KIND_BY_VIEW_KIND: Record<LibraryViewKind, CollectionKind> = mapRows(
  ROWS,
  (row) => row.viewKind,
  (row) => row.collectionKind,
);
export const VIEW_KIND_BY_COLLECTION_KIND: Record<CollectionKind, LibraryViewKind> = mapRows(
  ROWS,
  (row) => row.collectionKind,
  (row) => row.viewKind,
);
export const COLLECTION_KIND_BY_ENTITY_KIND: Record<LibraryEntityKind, CollectionKind> = mapRows(
  ROWS,
  (row) => row.entityKind,
  (row) => row.collectionKind,
);
export const ENTITY_KIND_BY_COLLECTION_KIND: Record<CollectionKind, LibraryEntityKind> = mapRows(
  ROWS,
  (row) => row.collectionKind,
  (row) => row.entityKind,
);

function buildMediaKindMap(): Record<EntityImageKind, MediaKind> {
  const out = {} as Record<EntityImageKind, MediaKind>;
  for (const row of ROWS) {
    if (row.imageKind !== null && row.mediaKind !== null) {
      out[row.imageKind] = row.mediaKind;
    }
  }
  return out;
}

function buildImageKindByEntityKind(): Partial<Record<LibraryEntityKind, EntityImageKind>> {
  const out: Partial<Record<LibraryEntityKind, EntityImageKind>> = {};
  for (const row of ROWS) {
    if (row.imageKind !== null) out[row.entityKind] = row.imageKind;
  }
  return out;
}

function buildOwnerKindByEntityKind(): Partial<Record<LibraryEntityKind, EntityOwnerKind>> {
  const out: Partial<Record<LibraryEntityKind, EntityOwnerKind>> = {};
  for (const row of ROWS) {
    if (row.ownerKind !== null) out[row.entityKind] = row.ownerKind;
  }
  return out;
}

function buildEntityKindByOwnerKind(): Record<EntityOwnerKind, LibraryEntityKind> {
  const out = {} as Record<EntityOwnerKind, LibraryEntityKind>;
  for (const row of ROWS) {
    if (row.ownerKind !== null) out[row.ownerKind] = row.entityKind;
  }
  return out;
}

function buildCollectionKindByOwnerKind(): Record<EntityOwnerKind, CollectionKind> {
  const out = {} as Record<EntityOwnerKind, CollectionKind>;
  for (const row of ROWS) {
    if (row.ownerKind !== null) out[row.ownerKind] = row.collectionKind;
  }
  return out;
}

export const MEDIA_KIND_BY_IMAGE_KIND: Record<EntityImageKind, MediaKind> =
  buildMediaKindMap();
export const IMAGE_KIND_BY_ENTITY_KIND: Partial<Record<LibraryEntityKind, EntityImageKind>> =
  buildImageKindByEntityKind();
export const OWNER_KIND_BY_ENTITY_KIND: Partial<Record<LibraryEntityKind, EntityOwnerKind>> =
  buildOwnerKindByEntityKind();
export const ENTITY_KIND_BY_OWNER_KIND: Record<EntityOwnerKind, LibraryEntityKind> =
  buildEntityKindByOwnerKind();
export const COLLECTION_KIND_BY_OWNER_KIND: Record<EntityOwnerKind, CollectionKind> =
  buildCollectionKindByOwnerKind();

const RECORD_KIND_SET: ReadonlySet<string> = new Set(LIBRARY_ENTITY_KINDS);

export function isLibraryViewKind(value: unknown): value is LibraryViewKind {
  return typeof value === 'string' && (LIBRARY_VIEW_KINDS as readonly string[]).includes(value);
}

export function isLibraryEntityKind(value: unknown): value is LibraryEntityKind {
  return typeof value === 'string' && RECORD_KIND_SET.has(value);
}

export function isEntityOwnerKind(value: unknown): value is EntityOwnerKind {
  return value === 'universe' || value === 'character';
}

export function isEntityImageKind(value: unknown): value is EntityImageKind {
  return value === 'character' || value === 'universe';
}

export function entityKindForViewKind(viewKind: LibraryViewKind): LibraryEntityKind {
  return ENTITY_KIND_BY_VIEW_KIND[viewKind];
}

export function viewKindForEntityKind(entityKind: LibraryEntityKind): LibraryViewKind {
  return VIEW_KIND_BY_ENTITY_KIND[entityKind];
}

export function collectionKindForViewKind(viewKind: LibraryViewKind): CollectionKind {
  return COLLECTION_KIND_BY_VIEW_KIND[viewKind];
}

export function viewKindForCollectionKind(collectionKind: CollectionKind): LibraryViewKind {
  return VIEW_KIND_BY_COLLECTION_KIND[collectionKind];
}

export function entityKindForCollectionKind(collectionKind: CollectionKind): LibraryEntityKind {
  return ENTITY_KIND_BY_COLLECTION_KIND[collectionKind];
}

export function collectionKindForEntityKind(entityKind: LibraryEntityKind): CollectionKind {
  return COLLECTION_KIND_BY_ENTITY_KIND[entityKind];
}

export function recordKindForEntityKind(entityKind: LibraryEntityKind): LibraryEntityKind {
  return ENTITY_KIND_TABLE[entityKind].recordKind;
}

export function recordKindForViewKind(viewKind: LibraryViewKind): LibraryEntityKind {
  return recordKindForEntityKind(entityKindForViewKind(viewKind));
}

export function entityKindForRecordKind(recordKind: string): LibraryEntityKind | null {
  return RECORD_KIND_SET.has(recordKind) ? (recordKind as LibraryEntityKind) : null;
}

export function mediaKindForImageKind(kind: EntityImageKind): MediaKind {
  return MEDIA_KIND_BY_IMAGE_KIND[kind];
}

export function imageKindForEntityKind(entityKind: LibraryEntityKind): EntityImageKind | null {
  return ENTITY_KIND_TABLE[entityKind].imageKind;
}

export function ownerKindForEntityKind(entityKind: LibraryEntityKind): EntityOwnerKind | null {
  return ENTITY_KIND_TABLE[entityKind].ownerKind;
}

export function entityKindForOwnerKind(ownerKind: EntityOwnerKind): LibraryEntityKind {
  return ENTITY_KIND_BY_OWNER_KIND[ownerKind];
}

export function collectionKindForOwnerKind(ownerKind: EntityOwnerKind): CollectionKind {
  return COLLECTION_KIND_BY_OWNER_KIND[ownerKind];
}
