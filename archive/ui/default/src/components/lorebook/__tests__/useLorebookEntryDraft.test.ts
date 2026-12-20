import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryRecord } from '@/contracts/wire.generated';

const h = vi.hoisted(() => ({
  lorebook: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const lorebook = reactive({
    errors: {} as Record<string, unknown>,
    loading: {} as Record<string, boolean>,
    entryById: vi.fn(),
    loadEntries: vi.fn(),
    createEntry: vi.fn(),
    updateEntry: vi.fn(),
  });
  h.lorebook = lorebook;
  return { useLorebookStore: () => lorebook };
});

import { useLorebookEntryDraft } from '../useLorebookEntryDraft';
import type { LorebookEntryDraftBackend } from '../useLorebookEntryDraft';
import type { CollectionEntity } from '@/stores';

function makeEntry(overrides: Partial<EntryRecord> = {}): EntryRecord {
  return {
    id: 'e1',
    book_id: 'b1',
    key: 'Old key',
    position: 2,
    revision: 4,
    spec: {
      description: 'Old body',
      enabled: true,
      match: { keyword: { list: [] } },
      scope: { recursion_max: 1, recursion_only: 0 },
    },
    created_at: 1,
    updated_at: 2,
    ...overrides,
  };
}

beforeEach(() => {
  h.lorebook.errors = {};
  h.lorebook.loading = {};
  h.lorebook.entryById.mockReset();
  h.lorebook.loadEntries.mockReset();
  h.lorebook.createEntry.mockReset();
  h.lorebook.updateEntry.mockReset();
});

describe('useLorebookEntryDraft default profile backend', () => {
  it('delegates edits, validation, and saves to the lorebook store', async () => {
    const entry = makeEntry();
    const saved = makeEntry({ key: 'New key', revision: 5 });
    h.lorebook.entryById.mockReturnValue(entry);
    h.lorebook.updateEntry.mockResolvedValue(saved);
    const ctl = useLorebookEntryDraft();

    expect(ctl.beginEdit('b1', 'e1')).toBe(true);
    expect(h.lorebook.entryById).toHaveBeenCalledWith('b1', 'e1');
    expect(ctl.draft.value?.value.key).toBe('Old key');
    expect(ctl.draft.value?.dirty).toBe(false);

    ctl.setField('key', 'New key');
    expect(ctl.draft.value?.dirty).toBe(true);
    const result = await ctl.save('b1');
    expect(result.ok).toBe(true);
    expect(h.lorebook.updateEntry).toHaveBeenCalledWith('b1', 'e1', {
      expected_revision: 4,
      key: 'New key',
    });
    expect(ctl.draft.value?.dirty).toBe(false);
    expect(ctl.draft.value?.entityId).toBe('e1');
  });

  it('surfaces validation without calling the store', async () => {
    const entry = makeEntry();
    h.lorebook.entryById.mockReturnValue(entry);
    const ctl = useLorebookEntryDraft();
    ctl.beginEdit('b1', 'e1');
    ctl.setField('spec', { description: '', enabled: true, match: { keyword: { list: [] } } });
    const result = await ctl.save('b1');
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('validation');
    expect(h.lorebook.updateEntry).not.toHaveBeenCalled();
  });

  it('captures 409 conflicts with current and reloads from the store', async () => {
    const entry = makeEntry();
    const server = makeEntry({ key: 'Server key', revision: 6 });
    h.lorebook.entryById.mockReturnValue(entry);
    h.lorebook.updateEntry.mockImplementation(async () => null);
    h.lorebook.errors.b1 = {
      message: 'entry changed elsewhere',
      code: 'conflict',
      status: 409,
      current: server,
    };
    const ctl = useLorebookEntryDraft();
    ctl.beginEdit('b1', 'e1');
    ctl.setField('key', 'Mine');
    const result = await ctl.save('b1');
    expect(result.ok).toBe(false);
    expect(ctl.draft.value?.error?.message).toBe('entry changed elsewhere');
    expect((ctl.draft.value?.conflict?.current as unknown as EntryRecord | null)?.revision).toBe(6);

    h.lorebook.errors.b1 = null;
    h.lorebook.entryById.mockReturnValue(server);
    h.lorebook.loadEntries.mockResolvedValue([server]);
    const reloaded = await ctl.reload('b1');
    expect(reloaded).toBe(true);
    expect(h.lorebook.loadEntries).toHaveBeenCalledWith('b1', true);
    expect(ctl.draft.value?.value.key).toBe('Server key');
    expect(ctl.draft.value?.dirty).toBe(false);
  });

  it('overwrites with the conflict current version and retries the update', async () => {
    const entry = makeEntry();
    const server = makeEntry({ key: 'Server key', revision: 6 });
    h.lorebook.entryById.mockReturnValue(entry);
    const ctl = useLorebookEntryDraft();
    ctl.beginEdit('b1', 'e1');
    ctl.setField('key', 'Mine');
    ctl.draft.value = {
      ...(ctl.draft.value as NonNullable<typeof ctl.draft.value>),
      conflict: { current: server as unknown as CollectionEntity },
    };
    h.lorebook.updateEntry.mockResolvedValue(makeEntry({ key: 'Mine', revision: 7 }));
    const result = await ctl.overwrite('b1');
    expect(result.ok).toBe(true);
    expect(h.lorebook.updateEntry).toHaveBeenCalledWith('b1', 'e1', {
      expected_revision: 6,
      key: 'Mine',
    });
  });
});

describe('useLorebookEntryDraft custom backend', () => {
  it('supports a concrete creation position while keeping the draft clean', async () => {
    const entry = makeEntry({ id: 'ce1', book_id: 'cb1' });
    const backend: LorebookEntryDraftBackend = {
      entryById: vi.fn(() => entry),
      loadEntries: vi.fn(async () => ({ book: null, entries: [] })),
      getError: vi.fn(() => null),
      createEntry: vi.fn(async (_bookId, body) =>
        makeEntry({
          id: 'ce2',
          book_id: 'cb1',
          key: body.key,
          position: body.position ?? 0,
          revision: 1,
        }),
      ),
      updateEntry: vi.fn(async () => entry),
    };
    const ctl = useLorebookEntryDraft(backend);
    ctl.startCreate({ position: 3 });
    expect(ctl.draft.value?.value.position).toBe(3);
    expect(ctl.draft.value?.dirty).toBe(false);
    ctl.setField('key', 'Next');
    ctl.setField('spec', {
      description: 'Next body',
      enabled: true,
      match: { keyword: { list: [] } },
      scope: { recursion_max: 1, recursion_only: 0 },
    });
    const created = await ctl.save('cb1');
    expect(created.ok).toBe(true);
    expect(backend.createEntry).toHaveBeenCalledWith('cb1', {
      key: 'Next',
      position: 3,
      spec: {
        description: 'Next body',
        enabled: true,
        match: { keyword: { list: [] } },
        scope: { recursion_max: 1, recursion_only: 0 },
      },
    });
  });

  it('routes all persistence through the supplied backend', async () => {
    const entry = makeEntry({ id: 'ce1', book_id: 'cb1' });
    const backend: LorebookEntryDraftBackend = {
      entryById: vi.fn(() => entry),
      loadEntries: vi.fn(async () => ({ book: null, entries: [] })),
      getError: vi.fn(() => null),
      createEntry: vi.fn(async (_bookId, body) =>
        makeEntry({ id: 'ce2', book_id: 'cb1', key: body.key, revision: 1 }),
      ),
      updateEntry: vi.fn(async (_bookId, _entryId, body) =>
        makeEntry({ ...entry, key: body.key ?? entry.key, revision: 5 }),
      ),
    };
    const ctl = useLorebookEntryDraft(backend);
    expect(ctl.beginEdit('cb1', 'ce1')).toBe(true);
    expect(backend.entryById).toHaveBeenCalledWith('cb1', 'ce1');
    ctl.setField('key', 'Chat key');
    const saved = await ctl.save('cb1');
    expect(saved.ok).toBe(true);
    expect(backend.updateEntry).toHaveBeenCalledWith('cb1', 'ce1', {
      expected_revision: 4,
      key: 'Chat key',
    });
    expect(h.lorebook.updateEntry).not.toHaveBeenCalled();

    ctl.startCreate();
    ctl.setField('key', 'Brand new');
    ctl.setField('spec', {
      description: 'New entry body',
      enabled: true,
      match: { keyword: { list: [] } },
      scope: { recursion_max: 1, recursion_only: 0 },
    });
    const created = await ctl.save('cb1');
    expect(created.ok).toBe(true);
    expect(backend.createEntry).toHaveBeenCalledWith('cb1', {
      key: 'Brand new',
      spec: {
        description: 'New entry body',
        enabled: true,
        match: { keyword: { list: [] } },
        scope: { recursion_max: 1, recursion_only: 0 },
      },
    });
  });
});
