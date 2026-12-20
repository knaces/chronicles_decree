import { describe, expect, it } from 'vitest';
import {
  COLLECTION_KINDS,
  COLLECTION_KIND_BY_OWNER_KIND,
  COLLECTION_KIND_BY_VIEW_KIND,
  ENTITY_KIND_BY_OWNER_KIND,
  ENTITY_KIND_BY_VIEW_KIND,
  ENTITY_KIND_TABLE,
  LIBRARY_ENTITY_KINDS,
  LIBRARY_VIEW_KINDS,
  MEDIA_KIND_BY_IMAGE_KIND,
  VIEW_KIND_BY_COLLECTION_KIND,
  VIEW_KIND_BY_ENTITY_KIND,
  WIRE_RECORD_KINDS,
  collectionKindForViewKind,
  entityKindForCollectionKind,
  entityKindForOwnerKind,
  entityKindForViewKind,
  imageKindForEntityKind,
  mediaKindForImageKind,
  ownerKindForEntityKind,
  recordKindForEntityKind,
  viewKindForEntityKind,
} from '../entity-kinds';

describe('entity kind vocabulary', () => {
  it('preserves public library view and collection ordering', () => {
    expect(LIBRARY_VIEW_KINDS).toEqual([
      'universes',
      'characters',
      'lorebooks',
      'promptbook',
      'quick-replies',
    ]);
    expect(COLLECTION_KINDS).toEqual([
      'universes',
      'characters',
      'promptbook',
      'lorebooks',
      'quickReplies',
    ]);
    expect(LIBRARY_ENTITY_KINDS).toEqual([
      'universe',
      'character',
      'lorebook',
      'promptbook',
      'quick_reply',
    ]);
  });

  it('round-trips view, entity, collection, record, and owner mappings', () => {
    for (const viewKind of LIBRARY_VIEW_KINDS) {
      const entityKind = entityKindForViewKind(viewKind);
      expect(viewKindForEntityKind(entityKind)).toBe(viewKind);
      expect(ENTITY_KIND_BY_VIEW_KIND[viewKind]).toBe(entityKind);
      expect(VIEW_KIND_BY_ENTITY_KIND[entityKind]).toBe(viewKind);
      expect(recordKindForEntityKind(entityKind)).toBe(entityKind);
      const collectionKind = collectionKindForViewKind(viewKind);
      expect(COLLECTION_KIND_BY_VIEW_KIND[viewKind]).toBe(collectionKind);
      expect(VIEW_KIND_BY_COLLECTION_KIND[collectionKind]).toBe(viewKind);
      expect(entityKindForCollectionKind(collectionKind)).toBe(entityKind);
      const row = ENTITY_KIND_TABLE[entityKind];
      expect(row.viewKind).toBe(viewKind);
      expect(row.collectionKind).toBe(collectionKind);
      expect(WIRE_RECORD_KINDS).toContain(row.recordKind);
    }
  });

  it('maps media, image, and owner kinds for character and universe only', () => {
    expect(MEDIA_KIND_BY_IMAGE_KIND).toEqual({
      character: 'characters',
      universe: 'universes',
    });
    expect(mediaKindForImageKind('character')).toBe('characters');
    expect(mediaKindForImageKind('universe')).toBe('universes');
    for (const entityKind of ['universe', 'character'] as const) {
      const imageKind = imageKindForEntityKind(entityKind);
      const ownerKind = ownerKindForEntityKind(entityKind);
      expect(imageKind).toBe(entityKind);
      expect(ownerKind).toBe(entityKind);
      expect(entityKindForOwnerKind(ownerKind!)).toBe(entityKind);
      expect(ENTITY_KIND_BY_OWNER_KIND[ownerKind!]).toBe(entityKind);
    }
    for (const entityKind of ['lorebook', 'promptbook', 'quick_reply'] as const) {
      expect(imageKindForEntityKind(entityKind)).toBeNull();
      expect(ownerKindForEntityKind(entityKind)).toBeNull();
    }
    expect(COLLECTION_KIND_BY_OWNER_KIND).toEqual({
      universe: 'universes',
      character: 'characters',
    });
    expect(COLLECTION_KIND_BY_VIEW_KIND['quick-replies']).toBe('quickReplies');
  });

  it('lists entity wire record kinds alongside chat-scoped record kinds', () => {
    for (const kind of [
      'universe',
      'character',
      'lorebook',
      'lorebook_entry',
      'promptbook',
      'quick_reply',
      'party',
      'chat_actions',
      'chat_stages',
      'chat_extensions',
      'starred',
      'chat_lorebook',
      'chat_lorebook_entry',
    ]) {
      expect(WIRE_RECORD_KINDS).toContain(kind);
    }
  });
});
