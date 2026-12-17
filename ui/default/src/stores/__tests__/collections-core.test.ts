import { describe, expect, it } from 'vitest';
import {
  MAX_BULK,
  applyDraftField,
  applyDraftPatch,
  applyReloadFromCurrent,
  applySaveConflict,
  applySaveSuccess,
  createDraft,
  diffPatch,
  filterEntities,
  hiddenSelectedCount,
  isDraftDirty,
  rebaseDraftOnCurrent,
  resetDraftField,
  runBulk,
  stripReadonly,
} from '../collections-core';
import type { CollectionEntity } from '../types';

const entity = {
  id: 'uni:1',
  name: 'Tavern',
  display_name: 'The Silver Key',
  description: 'A warm tavern',
  tags: ['fantasy', 'cozy'],
  revision: 1,
  updated_at: 2_000,
  created_at: 1_000,
  nested: { a: 1, b: 2 },
} as CollectionEntity;

describe('draft model', () => {
  it('starts clean from baseline and becomes dirty on edits', () => {
    const draft = createDraft('uni:1', entity);
    expect(draft.dirty).toBe(false);
    expect(draft.editSeq).toBe(0);
    const edited = applyDraftField(draft, 'name', 'New Name');
    expect(edited.dirty).toBe(true);
    expect(edited.value.name).toBe('New Name');
    expect(edited.editSeq).toBe(1);
    expect(draft.value.name).toBe('Tavern');
    const nested = applyDraftField(edited, 'nested.b', 9);
    expect((nested.value.nested as Record<string, unknown>).b).toBe(9);
    expect((edited.value.nested as Record<string, unknown>).a).toBe(1);
  });

  it('resets a field to baseline and clears dirty when reverted', () => {
    const draft = createDraft('uni:1', entity);
    const edited = applyDraftField(draft, 'name', 'Other');
    const reset = resetDraftField(edited, 'name');
    expect(reset.value.name).toBe('Tavern');
    expect(reset.dirty).toBe(false);
    const nestedField = resetDraftField(applyDraftField(draft, 'nested.a', 42), 'nested.b');
    expect(nestedField.value.nested).toEqual({ a: 42, b: 2 });
    expect(nestedField.dirty).toBe(true);
    const nestedWhole = resetDraftField(applyDraftField(draft, 'nested.a', 42), 'nested');
    expect(nestedWhole.value.nested).toEqual({ a: 1, b: 2 });
    expect(nestedWhole.dirty).toBe(false);
  });

  it('applyDraftPatch ignores readonly keys and merges fields', () => {
    const draft = createDraft('uni:1', entity);
    const edited = applyDraftPatch(draft, { id: 'hacked', name: 'Changed', tags: ['x'] });
    expect(edited.value.id).toBe('uni:1');
    expect(edited.value.name).toBe('Changed');
    expect(edited.value.tags).toEqual(['x']);
    expect(edited.dirty).toBe(true);
  });

  it('diffPatch and stripReadonly drop server-owned keys', () => {
    const stripped = stripReadonly({
      ...entity,
      fingerprint: 'fp',
      revision: 3,
      display_name: 'Derived',
      home: 'user',
      book_id: 'book:1',
      secret_name: 'sec',
    });
    for (const key of ['id', 'created_at', 'updated_at', 'fingerprint', 'revision', 'display_name', 'home', 'book_id']) {
      expect(stripped).not.toHaveProperty(key);
    }
    expect(stripped.secret_name).toBe('sec');
    expect(stripped).toMatchObject({ name: 'Tavern', tags: ['fantasy', 'cozy'] });

    const draft = createDraft('uni:1', entity);
    const edited = applyDraftField(draft, 'name', 'Changed');
    expect(diffPatch(edited.value, edited.baseline as unknown as Record<string, unknown>)).toEqual({
      name: 'Changed',
    });
    const removed = { ...(edited.value as Record<string, unknown>) };
    delete removed.description;
    expect(diffPatch(removed, edited.baseline as unknown as Record<string, unknown>)).toEqual({
      name: 'Changed',
      description: null,
    });
  });

  it('adopts server echo on clean save and keeps concurrent edits dirty', () => {
    const draft = applyDraftField(createDraft('uni:1', entity), 'name', 'Changed');
    const echo = { ...entity, name: 'Changed', revision: 2, updated_at: 3_000 } as CollectionEntity;

    const clean = applySaveSuccess(draft, echo, draft.editSeq, 1000);
    expect(clean.dirty).toBe(false);
    expect(clean.value.name).toBe('Changed');
    expect(clean.baseline?.updated_at).toBe(3_000);
    expect(clean.savedAt).toBe(1000);

    // User types again while the save request is in flight.
    const editedDuring = applyDraftField(draft, 'name', 'Changed again');
    const afterSave = applySaveSuccess(editedDuring, echo, draft.editSeq, 1000);
    expect(afterSave.dirty).toBe(true);
    expect(afterSave.value.name).toBe('Changed again');
    expect(afterSave.baseline?.name).toBe('Changed');
  });

  it('creates new entity drafts with clean baseline snapshot', () => {
    const draft = createDraft(null, null, { name: '', description: '' });
    expect(draft.entityId).toBeNull();
    expect(draft.dirty).toBe(false);
    const edited = applyDraftField(draft, 'name', 'Fresh');
    expect(edited.dirty).toBe(true);
    const saved = applySaveSuccess(
      edited,
      { id: 'uni:2', name: 'Fresh', revision: 1, updated_at: 1_000 } as CollectionEntity,
      edited.editSeq,
      2000,
    );
    expect(saved.entityId).toBe('uni:2');
    expect(saved.dirty).toBe(false);
    expect(saved.value).toMatchObject({ id: 'uni:2', name: 'Fresh' });
  });

  it('conflict keeps draft dirty with current snapshot; reload adopts; overwrite rebases', () => {
    const draft = applyDraftField(createDraft('uni:1', entity), 'name', 'Mine');
    const current = { ...entity, name: 'Theirs', revision: 4, updated_at: 4_000 } as CollectionEntity;
    const conflicted = applySaveConflict(
      draft,
      { status: 409, code: 'conflict', message: 'changed elsewhere', current },
      current,
    );
    expect(conflicted.saving).toBe(false);
    expect(conflicted.dirty).toBe(true);
    expect(conflicted.conflict?.current?.name).toBe('Theirs');
    expect(conflicted.error?.message).toBe('changed elsewhere');

    const reloaded = applyReloadFromCurrent(conflicted, current);
    expect(reloaded.dirty).toBe(false);
    expect(reloaded.value.name).toBe('Theirs');
    expect(reloaded.conflict).toBeNull();

    const rebased = rebaseDraftOnCurrent(conflicted, current);
    expect(rebased.conflict).toBeNull();
    expect(rebased.dirty).toBe(true);
    expect(rebased.value.name).toBe('Mine');
    expect(rebased.baseline?.updated_at).toBe(4_000);
    expect(diffPatch(rebased.value, rebased.baseline as unknown as Record<string, unknown>)).toEqual({
      name: 'Mine',
    });
  });

  it('isDraftDirty compares values structurally', () => {
    expect(isDraftDirty({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] })).toBe(false);
    expect(isDraftDirty({ a: 1, b: [1, 3] }, { a: 1, b: [1, 2] })).toBe(true);
  });
});

describe('filterEntities', () => {
  const entities: CollectionEntity[] = [
    { id: '1', name: 'Alpha', description: 'first item', tags: ['red'], section: 'request', enabled: true },
    { id: '2', name: 'Beta', description: 'second item', tags: ['blue'], section: 'response', enabled: false },
    { id: '3', display_name: 'Gamma', tags: ['red', 'blue'], section: 'request', enabled: true },
  ];

  it('searches name/display/description/tags', () => {
    expect(filterEntities(entities, { search: 'gamma', filters: {}, sort: null }).map((e) => e.id)).toEqual(['3']);
    expect(filterEntities(entities, { search: 'second', filters: {}, sort: null }).map((e) => e.id)).toEqual(['2']);
    expect(filterEntities(entities, { search: 'blue', filters: {}, sort: null }).map((e) => e.id)).toEqual(['2', '3']);
  });

  it('applies filter chips including tags and booleans', () => {
    expect(
      filterEntities(entities, { search: '', filters: { tag: 'red' }, sort: null }).map((e) => e.id),
    ).toEqual(['1', '3']);
    expect(
      filterEntities(entities, { search: '', filters: { section: 'request', enabled: 'true' }, sort: null }).map(
        (e) => e.id,
      ),
    ).toEqual(['1', '3']);
    expect(
      filterEntities(entities, { search: '', filters: { section: 'response' }, sort: null }).map((e) => e.id),
    ).toEqual(['2']);
  });

  it('sorts asc/desc with undefined last', () => {
    expect(
      filterEntities(entities, { search: '', filters: {}, sort: { key: 'name', dir: 'asc' } }).map((e) => e.id),
    ).toEqual(['1', '2', '3']);
    expect(
      filterEntities(entities, { search: '', filters: {}, sort: { key: 'name', dir: 'desc' } }).map((e) => e.id),
    ).toEqual(['2', '1', '3']);
  });

  it('selection hidden count survives filters', () => {
    const visible = filterEntities(entities, { search: 'alpha', filters: {}, sort: null });
    expect(hiddenSelectedCount(['1', '2', '3'], visible)).toBe(2);
  });
});

describe('runBulk', () => {
  it('runs serially with progress and keeps partial failures', async () => {
    const order: string[] = [];
    const progress: Array<[number, number]> = [];
    const result = await runBulk({
      ids: ['a', 'b', 'c', 'd', 'b'],
      run: async (id) => {
        order.push(id);
        if (id === 'b') throw { status: 400, code: 'validation', message: 'bad b' };
        if (id === 'c') throw new Error('boom');
      },
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(order).toEqual(['a', 'b', 'c', 'd']);
    expect(result.overLimit).toBe(false);
    expect(result.total).toBe(4);
    expect(result.attempted).toBe(4);
    expect(result.succeeded).toEqual(['a', 'd']);
    expect(result.failures.map((failure) => failure.id)).toEqual(['b', 'c']);
    expect(result.failures[0]?.error.code).toBe('validation');
    expect(result.failures[1]?.error.message).toBe('boom');
    expect(progress).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
  });

  it('rejects over-cap input without running anything', async () => {
    let ran = 0;
    const ids = Array.from({ length: MAX_BULK + 1 }, (_, index) => `id:${index}`);
    const result = await runBulk({
      ids,
      run: async () => {
        ran += 1;
      },
    });
    expect(result.overLimit).toBe(true);
    expect(result.attempted).toBe(0);
    expect(ran).toBe(0);
    expect(MAX_BULK).toBe(100);
  });

  it('runs exactly at the cap', async () => {
    const ids = Array.from({ length: MAX_BULK }, (_, index) => `id:${index}`);
    const result = await runBulk({ ids, run: async () => undefined });
    expect(result.overLimit).toBe(false);
    expect(result.succeeded).toHaveLength(MAX_BULK);
  });
});
