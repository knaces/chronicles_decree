// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, defineComponent, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import type { Book, EntryRecord } from '@/contracts/wire.generated';
import type { LorebookEntryUpdateRequestStrict } from '@/contracts/wire.generated';

const routerMocks = vi.hoisted(() => ({
  push: null as null | ReturnType<typeof vi.fn>,
}));

vi.mock('vue-router', async () => {
  const push = vi.fn(async () => undefined);
  routerMocks.push = push;
  return {
    useRoute: () => ({
      name: 'library',
      path: '/library/lorebooks',
      params: { kind: 'lorebooks' },
      query: {},
    }),
    useRouter: () => ({ push, replace: vi.fn(async () => undefined) }),
  };
});

vi.mock('@/stores/compressPreview', () => ({
  previewCompression: vi.fn(),
  useManualCompression: () => ({ method: 'preview', hint: '' }),
}));

vi.mock('@/sync', async () => (await import('../../__tests__/sync-harness')).createSyncModule());

vi.mock('@/components/panels/EntryEditor.vue', async () => {
  const { defineComponent, h: createElement, ref, watch } = await import('vue');
  return {
    default: defineComponent({
      name: 'EntryEditorStub',
      props: {
        value: { type: Object, required: true },
        variant: { type: String, default: '' },
        readonly: { type: Boolean, default: false },
      },
      emits: ['save', 'cancel'],
      setup(props, { emit }) {
        const key = ref((props.value as { key: string }).key);
        const spec = ref({ ...((props.value as { spec: Record<string, unknown> }).spec ?? {}) });
        watch(
          () => props.value,
          (value) => {
            const next = value as { key: string; spec: Record<string, unknown> };
            key.value = next.key;
            spec.value = { ...(next.spec ?? {}) };
          },
          { deep: true },
        );
        const setDescription = (description: string) => {
          spec.value = { ...spec.value, description };
        };
        return () =>
          createElement(
            'div',
            {
              'data-entry-editor-stub': '',
              'data-stub-key': key.value,
              'data-stub-description': String(spec.value.description ?? ''),
              'data-stub-variant': props.variant,
            },
            [
              createElement(
                'button',
                {
                  type: 'button',
                  'data-stub-edit-description': '',
                  onClick: () => setDescription(`${String(spec.value.description ?? '')}!`),
                },
                'edit',
              ),
              createElement(
                'button',
                {
                  type: 'button',
                  'data-stub-save': '',
                  onClick: () => emit('save', { key: key.value, spec: { ...spec.value } }),
                },
                'save',
              ),
              createElement(
                'button',
                {
                  type: 'button',
                  'data-stub-cancel': '',
                  onClick: () => emit('cancel'),
                },
                'cancel',
              ),
            ],
          );
      },
    }),
  };
});

import LorebookEditor from '../LorebookEditor.vue';
import { previewCompression } from '@/stores/compressPreview';
import LorebookBookDialog from '../LorebookBookDialog.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { harness, emitRecords, resetSyncHarness } from '../../__tests__/sync-harness';
import { sortEntryRecords, useDraftsStore, useLibraryStore } from '@/stores';
import { entryDraftKey } from '../lorebook-helpers';
import { toastText } from '@/composables/__tests__/toast-text';
import { setTags } from '@/components/library/editors/__tests__/tag-field';

enableAutoUnmount(afterEach);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function conflictError(current: unknown, message = 'revision conflict') {
  return { status: 409, code: 'conflict', message, current };
}

function bookFixture(id: string, label: string, revision: number): Book {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    note: '',
    home: 'user',
    created_at: 1,
    updated_at: 1,
    revision,
  };
}

function entryFixture(
  id: string,
  key: string,
  position: number,
  overrides: { revision?: number; description?: string; enabled?: boolean; extra?: Record<string, unknown> } = {},
): EntryRecord {
  return {
    book_id: 'b1',
    id,
    key,
    position,
    revision: overrides.revision ?? 2,
    spec: {
      enabled: overrides.enabled ?? true,
      description: overrides.description ?? `${key} description`,
      transient: false,
      priority: 1000,
      ignore_budget: false,
      surfaces: [],
      scope: {
        chat: true,
        instructions: false,
        active_party: true,
        lorebooks: false,
        recursion_max: 1,
        recursion_only: 0,
      },
      turn_type: 'user',
      match: {
        match_turns: 4,
        match_token_window: 2000,
        keyword: { list: [], fuzzy: false },
      },
      ...(overrides.extra ?? {}),
    },
    created_at: 1,
    updated_at: 1,
  };
}

function makeServer(initialEntries: EntryRecord[], bookRevision = 3) {
  const server = {
    entries: initialEntries.map((entry) => clone(entry)),
    book: bookFixture('b1', 'Lore One', bookRevision),
    nextId: 1,
    deleted: false,
  };
  const sorted = () => sortEntryRecords(server.entries).map((entry) => clone(entry));
  const emit = () => {
    emitRecords(
      'lorebook_entry',
      server.entries.map((entry) => ({ id: entry.id, data: clone(entry) })),
    );
  };
  const emitBook = () => {
    if (server.deleted) {
      emitRecords('lorebook', []);
      return;
    }
    emitRecords('lorebook', [{ id: server.book.id, data: clone(server.book) }]);
  };
  const find = (id: string) => server.entries.find((entry) => entry.id === id);

  const listBooks = async () => {
    if (server.deleted) return [];
    emitBook();
    return [clone(server.book)];
  };

  const updateBook = async (
    id: string,
    body: {
      expected_revision: number;
      name: string;
      created_by?: string;
      created_date?: string;
      version?: string;
      tags?: string[];
    },
  ) => {
    if (id !== server.book.id || server.deleted) {
      throw { status: 404, code: 'not_found', message: 'lorebook not found' };
    }
    if (body.expected_revision !== server.book.revision) {
      throw conflictError(clone(server.book), 'lorebook revision conflict');
    }
    const rawName = String(body.name ?? '').trim();
    if (rawName.length === 0) {
      throw { status: 400, code: 'validation', message: 'lorebook name is required' };
    }
    server.book = {
      ...server.book,
      name: `20260101_${rawName}`,
      display_name: rawName,
      created_by: body.created_by ?? server.book.created_by,
      created_date: body.created_date || server.book.created_date,
      version: body.version ?? server.book.version,
      tags: body.tags ? [...body.tags] : server.book.tags,
      revision: server.book.revision + 1,
      updated_at: server.book.updated_at + 1,
    };
    emitBook();
    return clone(server.book);
  };

  const deleteBook = async (id: string, body: { expected_revision: number }) => {
    if (id !== server.book.id || server.deleted) {
      throw { status: 404, code: 'not_found', message: 'lorebook not found' };
    }
    if (body.expected_revision !== server.book.revision) {
      throw conflictError(clone(server.book), 'lorebook revision conflict');
    }
    server.deleted = true;
    server.entries = [];
    emitBook();
    return {};
  };

  const getBook = async (id: string) => {
    if (id !== server.book.id) {
      throw { status: 404, code: 'not_found', message: 'lorebook not found' };
    }
    emitBook();
    emit();
    return { lorebook: clone(server.book), entries: sorted() };
  };

  const listEntries = async () => {
    emit();
    return sorted();
  };

  const createEntry = async (bookId: string, body: { key: string; position?: number | null; spec: unknown }) => {
    const key = String(body.key ?? '').trim();
    if (server.entries.some((entry) => entry.key === key)) {
      throw conflictError(clone(server.entries.find((entry) => entry.key === key)), 'duplicate key');
    }
    const position =
      typeof body.position === 'number'
        ? body.position
        : server.entries.reduce((max, entry) => Math.max(max, entry.position), -1) + 1;
    const created: EntryRecord = {
      book_id: bookId,
      id: `le-new-${server.nextId++}`,
      key,
      position,
      revision: 1,
      spec: clone(body.spec),
      created_at: 10,
      updated_at: 10,
    };
    server.entries.push(created);
    emit();
    return clone(created);
  };

  const updateEntry = async (
    _bookId: string,
    id: string,
    body: LorebookEntryUpdateRequestStrict,
  ) => {
    const current = find(id);
    if (!current) throw { status: 404, code: 'not_found', message: 'entry not found' };
    if (body.expected_revision !== current.revision) {
      throw conflictError(clone(current), 'entry revision conflict');
    }
    if (typeof body.key === 'string' && body.key.trim().length > 0) current.key = body.key.trim();
    if (body.spec !== undefined) current.spec = clone(body.spec);
    if (typeof body.position === 'number') current.position = body.position;
    current.revision += 1;
    current.updated_at += 1;
    emit();
    return clone(current);
  };

  const deleteEntry = async (
    _bookId: string,
    id: string,
    body: { expected_revision: number },
  ) => {
    const current = find(id);
    if (!current) throw { status: 404, code: 'not_found', message: 'entry not found' };
    if (body.expected_revision !== current.revision) {
      throw conflictError(clone(current), 'entry revision conflict');
    }
    server.entries = server.entries.filter((entry) => entry.id !== id);
    emit();
    return {};
  };

  const reorderEntries = async (
    _bookId: string,
    body: { entry_ids: string[]; expected_revision: number },
  ) => {
    if (body.expected_revision !== server.book.revision) {
      throw conflictError(clone(server.book), 'lorebook revision conflict');
    }
    if (body.entry_ids.length !== server.entries.length) {
      throw { status: 400, code: 'validation', message: 'entry_ids must list every entry id exactly once' };
    }
    const byId = new Map(server.entries.map((entry) => [entry.id, entry]));
    const ordered = body.entry_ids.map((id) => byId.get(id));
    if (ordered.some((entry) => !entry)) {
      throw { status: 400, code: 'validation', message: 'unknown entry id' };
    }
    let changed = false;
    ordered.forEach((entry, index) => {
      if (entry!.position !== index) {
        entry!.position = index;
        entry!.revision += 1;
        entry!.updated_at += 1;
        changed = true;
      }
    });
    if (changed) {
      server.book = { ...server.book, revision: server.book.revision + 1, updated_at: server.book.updated_at + 1 };
      emitBook();
    }
    emit();
    return sorted();
  };

  harness.library.lorebooks.list.mockImplementation(listBooks);
  harness.library.lorebooks.get.mockImplementation(getBook);
  harness.library.lorebooks.update.mockImplementation(updateBook);
  harness.library.lorebooks.delete.mockImplementation(deleteBook);
  harness.library.lorebooks.entries.list.mockImplementation(listEntries);
  harness.library.lorebooks.entries.create.mockImplementation(createEntry);
  harness.library.lorebooks.entries.update.mockImplementation(updateEntry);
  harness.library.lorebooks.entries.delete.mockImplementation(deleteEntry);
  harness.library.lorebooks.entries.reorder.mockImplementation(reorderEntries);

  return {
    server,
    sorted,
    emit,
    emitBook,
    getBook,
    listBooks,
    updateBook,
    deleteBook,
    createEntry,
    updateEntry,
    deleteEntry,
    reorderEntries,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mountEditor(
  options: { bulkDeleteCap?: number; narrow?: boolean; preselectEntryId?: string } = {},
) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const library = useLibraryStore();
  if (options.preselectEntryId) {
    library.selectEntry('lorebooks', options.preselectEntryId);
  }
  const bulkDeleteCap = ref<number | undefined>(options.bulkDeleteCap);
  const Host = defineComponent({
    name: 'LorebookEditorHost',
    setup() {
      return () =>
        h(LorebookEditor, {
          context: { surfaceId: 'library.editor', entityKind: 'lorebook', entityId: 'b1' },
          bulkDeleteCap: bulkDeleteCap.value,
          narrow: options.narrow,
        });
    },
  });
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(Host) },
    attachTo: document.body,
  });
  return {
    app,
    component: app.findComponent(LorebookEditor),
    library,
    drafts: useDraftsStore(),
    setBulkCap: (cap: number) => {
      bulkDeleteCap.value = cap;
    },
  };
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
}

function bodyButton(selector: string): HTMLButtonElement {
  const button = document.body.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull();
  return button!;
}

function setInput(selector: string, value: string): void {
  if (setTags(selector, value)) return;
  const element = document.body.querySelector<HTMLInputElement>(selector);
  expect(element, selector).not.toBeNull();
  element!.value = value;
  element!.dispatchEvent(new Event('input', { bubbles: true }));
}

function pressKey(target: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  resetSyncHarness();
  routerMocks.push?.mockClear();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LorebookEditor', () => {
  it('loads book detail + entries, searches/filters, selects entries, and cancels back to empty detail', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0, { description: 'First clue' }),
      entryFixture('e2', 'Beta', 1, { description: 'Second clue' }),
      entryFixture('e3', 'Gamma', 2, { description: 'Third clue', enabled: false }),
    ]);
    const { app, library, drafts } = mountEditor();
    await settle();

    expect(harness.library.lorebooks.get).toHaveBeenCalledWith('b1');
    expect(harness.library.lorebooks.entries.list).toHaveBeenCalledWith('b1');
    expect(app.find('[data-lorebook-editor]').attributes('data-lorebook-id')).toBe('b1');
    expect(app.find('[data-editor-bar] h2').text()).toContain('Lore One');
    expect(
      app.findAll('[data-lorebook-entry-select]').map((node) => node.attributes('data-lorebook-entry-select')),
    ).toEqual(['e1', 'e2', 'e3']);
    expect(app.find('[data-detail-empty]').text()).toBe('Select an entry to edit.');

    setInput('[data-lorebook-entry-search]', 'second');
    await settle();
    expect(
      app.findAll('[data-lorebook-entry-select]').map((node) => node.attributes('data-lorebook-entry-select')),
    ).toEqual(['e2']);
    expect(app.find('[data-lorebook-entries-summary]').text()).toBe('1 of 3 entries');

    setInput('[data-lorebook-entry-search]', '');
    await settle();
    const filterSelect = app.findComponent(USelect);
    expect(filterSelect.exists()).toBe(true);
    filterSelect.vm.$emit('update:modelValue', 'disabled');
    await settle();
    expect(
      app.findAll('[data-lorebook-entry-select]').map((node) => node.attributes('data-lorebook-entry-select')),
    ).toEqual(['e3']);

    // Reset filter back to all through the emitted value.
    filterSelect.vm.$emit('update:modelValue', 'all');
    await settle();

    await app.find('[data-lorebook-entry-select="e1"]').trigger('click');
    await settle();
    const stub = app.find('[data-entry-editor-stub]');
    expect(stub.exists()).toBe(true);
    expect(stub.attributes('data-stub-key')).toBe('Alpha');
    expect(stub.attributes('data-stub-description')).toBe('First clue');
    expect(stub.attributes('data-stub-variant')).toBe('lorebook');
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    expect(app.find('[data-lorebook-entry-select="e1"]').attributes('aria-selected')).toBe('true');

    await stub.find('[data-stub-cancel]').trigger('click');
    await settle();
    expect(library.viewFor('lorebooks').selectedEntryId).toBeNull();
    expect(app.find('[data-entry-editor-stub]').exists()).toBe(false);
    expect(app.find('[data-detail-empty]').exists()).toBe(true);
    expect(drafts.drafts[entryDraftKey('e1')]).toBeUndefined();
    expect(server.sorted().map((entry) => entry.id)).toEqual(['e1', 'e2', 'e3']);
  });

  it('shows the size of the book and follows the stored one after entry saves', async () => {
    const size = {
      entries: 1,
      tokens: 40,
      always_entries: 1,
      always_tokens: 40,
      ignore_budget_entries: 0,
      ignore_budget_tokens: 0,
    };
    const { server } = makeServer([entryFixture('e1', 'Alpha', 0)]);
    server.book.size = size;
    const { app } = mountEditor();
    await settle();
    expect(app.get('[data-lorebook-size]').text()).toBe(
      '1 entry, about 40 tokensEvery turn: 1 entry, about 40 tokens',
    );
    // An entry save changes the size but not the revision of the book.
    emitRecords('lorebook', [
      { id: 'b1', data: { ...clone(server.book), size: { ...size, entries: 2, tokens: 90 } } },
    ]);
    await settle();
    expect(app.get('[data-lorebook-size]').text()).toContain('2 entries, about 90 tokens, about 45 each');
  });

  it('toggles enable with normalized spec preserving unknown keys + CAS, and resolves 409 inline via Reload', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0, { revision: 2, extra: { custom_flag: 42 } }),
    ]);
    const { app, library } = mountEditor();
    await settle();

    const toggle = app.find('[data-lorebook-entry-enabled="e1"]');
    expect(toggle.exists()).toBe(true);
    await toggle.trigger('click');
    await settle();

    expect(harness.library.lorebooks.entries.update).toHaveBeenCalledTimes(1);
    const [, id, body] = harness.library.lorebooks.entries.update.mock.calls[0] as [
      string,
      string,
      LorebookEntryUpdateRequestStrict,
    ];
    expect(id).toBe('e1');
    expect(body.expected_revision).toBe(2);
    expect(body.key).toBe('Alpha');
    expect(body.position).toBe(0);
    const spec = body.spec as Record<string, unknown>;
    expect(spec.enabled).toBe(false);
    expect(spec.custom_flag).toBe(42);
    expect((server.server.entries[0]!.spec as Record<string, unknown>).enabled).toBe(false);
    expect(library.entriesForBook('b1')[0]!.revision).toBe(3);

    // 409 conflict on toggle surfaces inline with Reload; reload refreshes revision then toggle succeeds.
    server.server.entries[0]!.revision = 7;
    harness.library.lorebooks.entries.update.mockRejectedValueOnce(
      conflictError(clone(server.server.entries[0]), 'entry revision conflict'),
    );
    await app.find('[data-lorebook-entry-enabled="e1"]').trigger('click');
    await settle();
    const conflict = app.find('[data-lorebook-entries-conflict]');
    expect(conflict.exists()).toBe(true);
    expect(conflict.attributes('role')).toBe('alert');
    expect(conflict.attributes('data-lorebook-conflict-action')).toBe('update');
    expect(conflict.text()).toContain('entry revision conflict');
    expect(app.find('[data-lorebook-toggle-conflict-retry]').exists()).toBe(true);

    await app.find('[data-lorebook-entries-conflict-reload]').trigger('click');
    await settle();
    expect(harness.library.lorebooks.get).toHaveBeenCalledTimes(2);
    expect(app.find('[data-lorebook-entries-conflict]').exists()).toBe(false);

    await app.find('[data-lorebook-entry-enabled="e1"]').trigger('click');
    await settle();
    const lastCall = harness.library.lorebooks.entries.update.mock.calls.at(-1) as [
      string,
      string,
      LorebookEntryUpdateRequestStrict,
    ];
    expect(lastCall[2].expected_revision).toBe(7);
    expect((server.server.entries[0]!.spec as Record<string, unknown>).enabled).toBe(true);
    expect(app.find('[data-lorebook-entries-error]').exists()).toBe(false);
  });

  it('reorders with the complete permutation + book revision CAS and keeps an open entry draft on conflict', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0),
      entryFixture('e2', 'Beta', 1),
      entryFixture('e3', 'Gamma', 2),
    ]);
    const { app, drafts, library } = mountEditor();
    await settle();

    // Open e1 and make its draft dirty (save fails once).
    await app.find('[data-lorebook-entry-select="e1"]').trigger('click');
    await settle();
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    harness.library.lorebooks.entries.update.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'save offline',
    });
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    const draftKey = entryDraftKey('e1');
    expect(drafts.isDirty(draftKey)).toBe(true);
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'Alpha description!',
    );

    // A filtered list is not the whole order, so nothing can be dragged in it.
    setInput('[data-lorebook-entry-search]', 'alpha');
    await settle();
    expect(app.find('[data-drag-grip]').exists()).toBe(false);
    setInput('[data-lorebook-entry-search]', '');
    await settle();
    harness.library.lorebooks.entries.reorder.mockRejectedValueOnce(
      conflictError(clone(server.server.book), 'lorebook revision conflict'),
    );
    await app.find('[data-lorebook-entry-id="e1"] [data-drag-grip]').trigger('keydown', { key: 'ArrowDown' });
    await settle();

    const firstReorder = harness.library.lorebooks.entries.reorder.mock.calls[0] as [
      string,
      { entry_ids: string[]; expected_revision: number },
    ];
    expect(firstReorder[0]).toBe('b1');
    expect(firstReorder[1]).toEqual({
      entry_ids: ['e2', 'e1', 'e3'],
      expected_revision: 3,
    });
    const conflict = app.find('[data-lorebook-entries-conflict]');
    expect(conflict.exists()).toBe(true);
    expect(conflict.attributes('data-lorebook-conflict-action')).toBe('reorder');
    expect(conflict.text()).toContain('lorebook revision conflict');
    expect(app.find('[data-lorebook-reorder-conflict-retry]').exists()).toBe(true);
    // Entry draft + editor stay open/open content preserved across the reorder conflict.
    expect(drafts.isDirty(draftKey)).toBe(true);
    expect(app.find('[data-entry-editor-stub]').exists()).toBe(true);
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'Alpha description!',
    );

    // Server book revision moved to 4; Retry reorder refetches then retries with refreshed revision.
    server.server.book = { ...server.server.book, revision: 4 };
    await app.find('[data-lorebook-reorder-conflict-retry]').trigger('click');
    await settle();
    const secondReorder = harness.library.lorebooks.entries.reorder.mock.calls[1] as [
      string,
      { entry_ids: string[]; expected_revision: number },
    ];
    expect(secondReorder[1]).toEqual({
      entry_ids: ['e2', 'e1', 'e3'],
      expected_revision: 4,
    });
    expect(library.entriesForBook('b1').map((entry) => entry.id)).toEqual(['e2', 'e1', 'e3']);
    expect(app.find('[data-lorebook-entries-conflict]').exists()).toBe(false);
    expect(drafts.isDirty(draftKey)).toBe(true);
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'Alpha description!',
    );
  });

  it('creates an entry with a unique default key + non-blank spec, then selects it', async () => {
    makeServer([entryFixture('e1', 'Entry', 0)]);
    const { app, library } = mountEditor();
    await settle();

    await app.find('[data-lorebook-entry-create]').trigger('click');
    await settle();
    expect(harness.library.lorebooks.entries.create).toHaveBeenCalledTimes(1);
    const [bookId, body] = harness.library.lorebooks.entries.create.mock.calls[0] as [
      string,
      { key: string; position: number; spec: Record<string, unknown> },
    ];
    expect(bookId).toBe('b1');
    expect(body.key).toBe('Entry 2');
    expect(body.position).toBe(1);
    expect(String(body.spec.description).trim().length).toBeGreaterThan(0);
    expect(body.spec.enabled).toBe(true);
    const created = library.entriesForBook('b1').find((entry) => entry.key === 'Entry 2');
    expect(created).toBeDefined();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe(created!.id);
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-key')).toBe('Entry 2');
  });

  it('switches relevance on and off for every selected entry', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0), entryFixture('e2', 'Beta', 1)]);
    const { app } = mountEditor({});
    await settle();
    await app.find('[data-lorebook-select-shown]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-selected-count]').text()).toContain('2 selected');
    await app.find('[data-lorebook-bulk-relevance-on]').trigger('click');
    await settle();
    const relevance = () =>
      server.server.entries.map((entry) => (entry.spec as { match?: { relevance?: boolean } }).match?.relevance === true);
    expect(relevance()).toEqual([true, true]);
    expect(app.find('[data-lorebook-selected-count]').exists()).toBe(false);
    await app.find('[data-lorebook-select-shown]').trigger('click');
    await app.find('[data-lorebook-bulk-relevance-off]').trigger('click');
    await settle();
    expect(relevance()).toEqual([false, false]);
  });

  it('loops bulk delete (cap, progress, partial-failure summary + Retry remaining) and single delete confirm', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0),
      entryFixture('e2', 'Beta', 1),
      entryFixture('e3', 'Gamma', 2),
    ]);
    const { app, setBulkCap, library } = mountEditor({ bulkDeleteCap: 2 });
    await settle();

    const checkbox = (id: string) => app.find(`[data-lorebook-entry-checkbox="${id}"]`);
    await checkbox('e1').trigger('click');
    await checkbox('e2').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-selected-count]').text()).toContain('2 selected');
    expect(app.find('[data-lorebook-bulk-delete]').attributes('disabled')).toBeUndefined();

    await checkbox('e3').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-bulk-cap]').text()).toContain('at most 2');
    expect(app.find('[data-lorebook-bulk-delete]').attributes('disabled')).toBeDefined();
    await checkbox('e3').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-bulk-cap]').exists()).toBe(false);
    await checkbox('e3').trigger('click');
    await settle();

    // Allow 3 in the modal flow by raising cap on the component prop (test seam).
    setBulkCap(3);
    await settle();

    // First delete pauses (progress visible), second fails, third succeeds.
    const gate = deferred<void>();
    const failing = clone(server.server.entries.find((entry) => entry.id === 'e2')!);
    harness.library.lorebooks.entries.delete
      .mockImplementationOnce(async (bookId: string, id: string, body: { expected_revision: number }) => {
        await gate.promise;
        return server.deleteEntry(bookId, id, body);
      })
      .mockImplementationOnce(async () => {
        throw conflictError(failing, 'entry revision conflict');
      });

    await app.find('[data-lorebook-bulk-delete]').trigger('click');
    await settle();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).not.toBeNull();
    expect(document.body.textContent).toContain('Delete 3 selected entries');
    bodyButton('[data-confirm-dialog-confirm]').click();
    await nextTick();
    await nextTick();
    expect(app.find('[data-lorebook-delete-progress]').text()).toBe('Deleting 1/3');
    gate.resolve();
    await settle();

    const partial = app.find('[data-lorebook-delete-partial]');
    expect(partial.exists()).toBe(true);
    expect(partial.text()).toContain('e2');
    expect(partial.text()).toContain('entry revision conflict');
    expect(library.entriesForBook('b1').map((entry) => entry.id)).toEqual(['e2']);
    expect(app.find('[data-lorebook-delete-progress]').exists()).toBe(false);

    // Retry remaining reloads then deletes only the failed id.
    await app.find('[data-lorebook-delete-partial-retry]').trigger('click');
    await settle();
    expect(library.entriesForBook('b1')).toEqual([]);
    expect(app.find('[data-lorebook-delete-partial]').exists()).toBe(false);

    // Single delete confirm (fresh server entrant): failure keeps the confirm
    // open with an inline error before a successful retry.
    const fresh = entryFixture('e4', 'Delta', 0);
    server.server.entries.push(fresh);
    server.emit();
    await settle();
    await app.find('[data-lorebook-entry-delete="e4"]').trigger('click');
    await settle();
    expect(document.body.textContent).toContain('Delete entry "Delta"');
    harness.library.lorebooks.entries.delete.mockRejectedValueOnce(
      conflictError(clone(fresh), 'entry delete conflict'),
    );
    bodyButton('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent,
    ).toContain('entry delete conflict');
    expect(library.entriesForBook('b1').map((entry) => entry.id)).toEqual(['e4']);
    bodyButton('[data-confirm-dialog-cancel]').click();
    await settle();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();

    await app.find('[data-lorebook-entry-delete="e4"]').trigger('click');
    await settle();
    bodyButton('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(library.entriesForBook('b1')).toEqual([]);
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('saves the entry draft through the drafts store, keeps 409 conflict inline with Overwrite/Reload, and guards switching', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0, { revision: 2, description: 'First clue' }),
      entryFixture('e2', 'Beta', 1, { revision: 2, description: 'Second clue' }),
    ]);
    const { app, drafts, library } = mountEditor();
    await settle();

    await app.find('[data-lorebook-entry-select="e1"]').trigger('click');
    await settle();
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'First clue!',
    );

    // Successful save: expected_revision + key + spec (no position in PUT body).
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    const [bookId, entryId, body] = harness.library.lorebooks.entries.update.mock.calls[0] as [
      string,
      string,
      LorebookEntryUpdateRequestStrict,
    ];
    expect(bookId).toBe('b1');
    expect(entryId).toBe('e1');
    expect(body).toEqual({
      expected_revision: 2,
      key: 'Alpha',
      spec: { ...(body.spec as Record<string, unknown>), description: 'First clue!' },
    });
    expect(Object.keys(body).sort()).toEqual(['expected_revision', 'key', 'spec']);
    expect(server.server.entries[0]!.revision).toBe(3);
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(false);

    // 409 conflict: inline banner above editor; draft kept with edited content.
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'First clue!!',
    );
    const serverConflict = clone(server.server.entries[0]!);
    serverConflict.revision = 7;
    (serverConflict.spec as Record<string, unknown>).description = 'Server copy';
    harness.library.lorebooks.entries.update.mockRejectedValueOnce(
      conflictError(serverConflict, 'entry revision conflict'),
    );
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    const conflict = app.find('[data-lorebook-conflict]');
    expect(conflict.exists()).toBe(true);
    expect(conflict.attributes('role')).toBe('alert');
    expect(conflict.text()).toContain('entry revision conflict');
    expect(app.find('[data-lorebook-entries-conflict]').exists()).toBe(false);
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'First clue!!',
    );
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(true);

    // Overwrite resubmits with conflict current revision.
    server.server.entries[0] = serverConflict;
    server.emit();
    await settle();
    await app.find('[data-lorebook-conflict-overwrite]').trigger('click');
    await settle();
    const overwriteCall = harness.library.lorebooks.entries.update.mock.calls.at(-1) as [
      string,
      string,
      LorebookEntryUpdateRequestStrict,
    ];
    expect(overwriteCall[2].expected_revision).toBe(7);
    expect((overwriteCall[2].spec as Record<string, unknown>).description).toBe('First clue!!');
    expect(app.find('[data-lorebook-conflict]').exists()).toBe(false);
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(false);

    // Reload adopts conflict.current and clears local edits.
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    const serverCurrent = clone(server.server.entries[0]!);
    serverCurrent.revision = 10;
    (serverCurrent.spec as Record<string, unknown>).description = 'Server current';
    harness.library.lorebooks.entries.update.mockRejectedValueOnce(
      conflictError(serverCurrent, 'entry revision conflict'),
    );
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-conflict]').exists()).toBe(true);
    server.server.entries[0] = serverCurrent;
    server.emit();
    await settle();
    await app.find('[data-lorebook-conflict-reload]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-conflict]').exists()).toBe(false);
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'Server current',
    );
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(false);

    // Dirty draft blocks switching entries via requestLeave; Stay keeps selection, Save proceeds.
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    harness.library.lorebooks.entries.update.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'save offline',
    });
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(true);
    expect(app.find('[data-lorebook-entry-draft-error]').text()).toContain('save offline');

    await app.find('[data-lorebook-entry-select="e2"]').trigger('click');
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    drafts.guardStay();
    await settle();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(true);

    await app.find('[data-lorebook-entry-select="e2"]').trigger('click');
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    await expect(drafts.guardSave()).resolves.toBe(true);
    await settle();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e2');
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-key')).toBe('Beta');
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe(
      'Second clue',
    );
    expect(drafts.drafts[entryDraftKey('e1')]).toBeUndefined();
  });

  it('says that a name is taken without offering to load the entry that has it', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0, { revision: 2, description: 'First clue' }),
      entryFixture('e2', 'Beta', 1, { revision: 2, description: 'Second clue' }),
    ]);
    const { app, drafts } = mountEditor();
    await settle();
    await app.find('[data-lorebook-entry-select="e2"]').trigger('click');
    await settle();
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    harness.library.lorebooks.entries.update.mockRejectedValueOnce(
      conflictError(clone(server.server.entries[0]!), 'lore entry "Alpha" already exists'),
    );
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-conflict]').exists()).toBe(false);
    expect(app.find('[data-lorebook-entry-draft-error]').text()).toContain('already exists');
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-description')).toBe('Second clue!');
    expect(drafts.isDirty(entryDraftKey('e2'))).toBe(true);
  });

  it('shows inline load error with Retry and recovers', async () => {
    makeServer([entryFixture('e1', 'Alpha', 0)]);
    harness.library.lorebooks.get.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'lorebook offline',
    });
    const { app } = mountEditor();
    await settle();
    const alert = app.find('[data-lorebook-entries-load-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('lorebook offline');
    await app.find('[data-lorebook-entries-load-retry]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-entries-load-error]').exists()).toBe(false);
    expect(app.findAll('[data-lorebook-entry-select]').map((node) => node.attributes('data-lorebook-entry-select'))).toEqual([
      'e1',
    ]);
  });

  it('renders a narrow entries -> entry flow that keeps the entries list mounted with preserved state and Back', async () => {
    makeServer([entryFixture('e1', 'Alpha', 0), entryFixture('e2', 'Beta', 1)]);
    const { app, library, drafts } = mountEditor({ narrow: true });
    await settle();
    expect(app.find('[data-lorebook-editor]').attributes('data-lorebook-layout')).toBe('narrow');
    const narrowList = app.find('[data-pane-id="entries"]');
    expect(narrowList.exists()).toBe(true);
    expect(narrowList.attributes('aria-hidden')).toBeUndefined();
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(false);
    expect(app.find('[data-list-pane-full-width]').attributes('data-list-pane-full-width')).toBe('true');

    const search = document.body.querySelector<HTMLInputElement>('[data-lorebook-entry-search]')!;
    search.value = 'a';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(search.value).toBe('a');
    const entriesRows = app.find('[data-lorebook-entries-list] [data-list-pane-rows]');
    const rowsNode = entriesRows.element as HTMLElement;
    rowsNode.scrollTop = 96;

    await app.find('[data-lorebook-entry-select="e1"]').trigger('click');
    await settle();
    expect(app.find('[data-pane-id="entries"]').exists()).toBe(true);
    expect(app.find('[data-pane-id="entries"]').element).toBe(narrowList.element);
    expect(app.find('[data-pane-id="entries"]').attributes('aria-hidden')).toBe('true');
    expect(app.find('[data-pane-id="entries"]').attributes('inert')).toBeDefined();
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(true);
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-key')).toBe('Alpha');
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    expect(app.find('[data-lorebook-entries-list] [data-list-pane-rows]').element).toBe(rowsNode);
    expect(rowsNode.scrollTop).toBe(96);
    expect((document.body.querySelector('[data-lorebook-entry-search]') as HTMLInputElement).value).toBe('a');

    // Back still goes through the shared leave guard for a dirty entry draft.
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    harness.library.lorebooks.entries.update.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'save offline',
    });
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(true);

    await app.find('[data-lorebook-entry-back]').trigger('click');
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(true);
    expect(app.find('[data-pane-id="entries"]').attributes('aria-hidden')).toBe('true');
    drafts.guardStay();
    await settle();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(true);
    expect(drafts.isDirty(entryDraftKey('e1'))).toBe(true);

    await app.find('[data-lorebook-entry-back]').trigger('click');
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    drafts.guardDiscard();
    await settle();
    expect(library.viewFor('lorebooks').selectedEntryId).toBeNull();
    expect(app.find('[data-pane-id="entries"]').exists()).toBe(true);
    expect(app.find('[data-pane-id="entries"]').element).toBe(narrowList.element);
    expect(app.find('[data-pane-id="entries"]').attributes('aria-hidden')).toBeUndefined();
    expect(app.find('[data-entry-editor-stub]').exists()).toBe(false);
    expect((document.body.querySelector('[data-lorebook-entry-search]') as HTMLInputElement).value).toBe('a');
    expect(app.find('[data-lorebook-entries-list] [data-list-pane-rows]').element).toBe(rowsNode);
    expect(rowsNode.scrollTop).toBe(96);
    expect(app.findAll('[data-lorebook-entry-select]').map((node) => node.attributes('data-lorebook-entry-select'))).toEqual([
      'e1',
      'e2',
    ]);
  });

  it('hands focus into the narrow entry detail on row activation and restores the entry row on Back', async () => {
    makeServer([entryFixture('e1', 'Alpha', 0), entryFixture('e2', 'Beta', 1)]);
    const { app } = mountEditor({ narrow: true });
    await settle();
    const row = app.find('[data-lorebook-entry-select="e1"]');
    (row.element as HTMLElement).focus();
    await row.trigger('click');
    await settle();

    const detail = app.find('[data-lorebook-narrow-detail]');
    expect(detail.attributes('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(detail.element);
    expect(app.find('[data-pane-id="entries"]').attributes('inert')).toBeDefined();
    expect(app.find('[data-pane-id="entries"]').attributes('aria-hidden')).toBe('true');

    await app.find('[data-lorebook-entry-back]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(false);
    expect(app.find('[data-pane-id="entries"]').attributes('inert')).toBeUndefined();
    expect(app.find('[data-pane-id="entries"]').attributes('aria-hidden')).toBeUndefined();
    expect(document.activeElement).toBe(app.find('[data-lorebook-entry-select="e1"]').element);
  });

  it('does not steal focus on a pre-selected narrow entry detail mount or restore on its close', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0), entryFixture('e2', 'Beta', 1)]);
    server.emit();
    const outside = document.createElement('button');
    outside.setAttribute('data-outside', '');
    document.body.appendChild(outside);
    outside.focus();

    const { app } = mountEditor({ narrow: true, preselectEntryId: 'e1' });
    await settle();
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(true);
    expect(app.find('[data-pane-id="entries"]').attributes('inert')).toBeDefined();
    expect(app.find('[data-pane-id="entries"]').attributes('aria-hidden')).toBe('true');
    expect(document.activeElement).toBe(outside);

    await app.find('[data-lorebook-entry-back]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(false);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('edits book metadata (name/tags/fields), adopts the server echo, refreshes the list, and keeps entry navigation working', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0, { description: 'First clue' }),
      entryFixture('e2', 'Beta', 1),
    ]);
    const { app, library, drafts } = mountEditor();
    await settle();

    expect(app.find('[data-lorebook-book-edit]').exists()).toBe(true);
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    const nameInput = document.body.querySelector<HTMLInputElement>('[data-lorebook-book-name]');
    expect(nameInput?.value).toBe('Lore One');

    setInput('[data-lorebook-book-name]', 'Renamed Lore');
    setInput('[data-lorebook-book-created-by]', 'editor');
    setInput('[data-lorebook-book-version]', '2.0');
    setInput('[data-lorebook-book-tags]', 'alpha, beta');
    await settle();

    const save = bodyButton('[data-footer-save]');
    expect(save.disabled).toBe(false);
    expect(document.body.querySelector('[data-footer-dirty]')).not.toBeNull();
    save.click();
    await settle();

    const [id, body] = harness.library.lorebooks.update.mock.calls[0] as [
      string,
      {
        expected_revision: number;
        name: string;
        created_by: string;
        created_date: string;
        version: string;
        tags: string[];
        note: string;
      },
    ];
    expect(id).toBe('b1');
    expect(body).toEqual({
      expected_revision: 3,
      name: 'Renamed Lore',
      created_by: 'editor',
      created_date: '2026-01-01',
      version: '2.0',
      tags: ['alpha', 'beta'],
      note: '',
    });
    expect(server.server.book.display_name).toBe('Renamed Lore');
    expect(server.server.book.revision).toBe(4);
    expect(harness.library.lorebooks.list).toHaveBeenCalled();
    expect(drafts.isDirty('lorebook:b1')).toBe(false);
    expect(toastText()).toContain('Saved');
    // The bar's name adopts the server echo label.
    expect(app.find('[data-editor-bar] h2').text()).toContain('Renamed Lore');
    expect(server.server.book.revision).toBe(4);

    app.findComponent(LorebookBookDialog).vm.$emit('update:open', false);
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).toBeNull();
    expect(drafts.drafts['lorebook:b1']).toBeUndefined();

    // Entry navigation still works against the edited book.
    await app.find('[data-lorebook-entry-select="e1"]').trigger('click');
    await settle();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    expect(app.find('[data-entry-editor-stub]').attributes('data-stub-key')).toBe('Alpha');
    expect(app.find('[data-lorebook-editor]').attributes('data-lorebook-id')).toBe('b1');
  });

  it('guards dirty book metadata on cancel/close and resolves 409 conflicts inline with Reload/Overwrite', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0)]);
    const { app, drafts } = mountEditor();
    await settle();
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();

    // Dirty guard: Cancel opens the shared leave guard; Stay keeps the dialog open.
    setInput('[data-lorebook-book-name]', 'Dirty Name');
    await settle();
    bodyButton('[data-footer-cancel]').click();
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    drafts.guardStay();
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    expect(drafts.isDirty('lorebook:b1')).toBe(true);

    // 409 revision conflict keeps the draft dirty and shows Reload/Overwrite.
    const conflictCurrent = bookFixture('b1', 'Server Copy', 9);
    harness.library.lorebooks.update.mockRejectedValueOnce(
      conflictError(clone(conflictCurrent), 'lorebook revision conflict'),
    );
    bodyButton('[data-footer-save]').click();
    await settle();
    const conflict = document.body.querySelector('[data-footer-conflict]');
    expect(conflict).not.toBeNull();
    expect(conflict?.textContent).toContain('lorebook revision conflict');
    expect(document.body.querySelector('[data-footer-reload]')).not.toBeNull();
    expect(document.body.querySelector('[data-footer-overwrite]')).not.toBeNull();
    expect(drafts.isDirty('lorebook:b1')).toBe(true);

    // Reload adopts the conflict current snapshot and clears local edits.
    server.server.book = clone(conflictCurrent);
    server.emitBook();
    await settle();
    bodyButton('[data-footer-reload]').click();
    await settle();
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(drafts.isDirty('lorebook:b1')).toBe(false);
    expect(
      (document.body.querySelector<HTMLInputElement>('[data-lorebook-book-name]')!).value,
    ).toBe('Server Copy');

    // A second conflict can be overwritten with the conflict revision.
    setInput('[data-lorebook-book-name]', 'Overwrite Name');
    await settle();
    const overwriteCurrent = bookFixture('b1', 'Server Two', 10);
    harness.library.lorebooks.update.mockRejectedValueOnce(
      conflictError(clone(overwriteCurrent), 'lorebook revision conflict'),
    );
    bodyButton('[data-footer-save]').click();
    await settle();
    expect(document.body.querySelector('[data-footer-overwrite]')).not.toBeNull();
    server.server.book = clone(overwriteCurrent);
    bodyButton('[data-footer-overwrite]').click();
    await settle();
    const lastCall = harness.library.lorebooks.update.mock.calls.at(-1) as [
      string,
      { expected_revision: number; name: string },
    ];
    expect(lastCall[0]).toBe('b1');
    expect(lastCall[1].expected_revision).toBe(10);
    expect(lastCall[1].name).toBe('Overwrite Name');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(drafts.isDirty('lorebook:b1')).toBe(false);
    expect(toastText()).toContain('Saved');

    // Duplicate-name conflicts map to the name field (no Reload/Overwrite).
    const other = bookFixture('b-other', 'Taken Name', 1);
    setInput('[data-lorebook-book-name]', 'Taken Name');
    await settle();
    harness.library.lorebooks.update.mockRejectedValueOnce(
      conflictError(clone(other), 'lorebook "Taken Name" already exists'),
    );
    bodyButton('[data-footer-save]').click();
    await settle();
    const fieldError = document.body.querySelector('[data-lorebook-book-field-error="name"]');
    expect(fieldError?.textContent).toContain('already exists');
    expect(document.body.querySelector('[data-footer-overwrite]')).toBeNull();
    expect(bodyButton('[data-footer-save]').disabled).toBe(true);
    expect(drafts.isDirty('lorebook:b1')).toBe(true);

    // Discard closes the dialog through the shared guard.
    bodyButton('[data-footer-cancel]').click();
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    drafts.guardDiscard();
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).toBeNull();
    expect(drafts.drafts['lorebook:b1']).toBeUndefined();
  });

  it('deletes the book with a blast-radius confirm using live revision/name, closes drafts, clears selection, and navigates to the list', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0), entryFixture('e2', 'Beta', 1)]);
    const { app, library, drafts } = mountEditor();
    await settle();

    // Open + dirty an entry draft so deletion also cleans entry drafts.
    await app.find('[data-lorebook-entry-select="e1"]').trigger('click');
    await settle();
    const entryKey = entryDraftKey('e1');
    await app.find('[data-stub-edit-description]').trigger('click');
    await settle();
    harness.library.lorebooks.entries.update.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'save offline',
    });
    await app.find('[data-stub-save]').trigger('click');
    await settle();
    expect(drafts.isDirty(entryKey)).toBe(true);

    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    setInput('[data-lorebook-book-name]', 'Live Name');
    await settle();

    bodyButton('[data-footer-destructive-action]').click();
    await settle();
    expect(document.body.textContent).toContain(
      'Delete lorebook "Live Name" and its 2 entries?',
    );
    expect(document.body.textContent).toContain('All entries in the book are removed with it.');
    bodyButton('[data-confirm-dialog-confirm]').click();
    await settle();

    expect(harness.library.lorebooks.delete).toHaveBeenCalledWith('b1', {
      expected_revision: 3,
    });
    expect(harness.library.lorebooks.list).toHaveBeenCalled();
    expect(drafts.drafts['lorebook:b1']).toBeUndefined();
    expect(drafts.drafts[entryKey]).toBeUndefined();
    expect(library.viewFor('lorebooks').selectedEntryId).toBeNull();
    expect(library.viewFor('lorebooks').selectedId).toBeNull();
    expect(routerMocks.push).toHaveBeenCalledWith({
      name: 'library',
      params: { kind: 'lorebooks' },
    });
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).toBeNull();
    expect(app.find('[data-lorebook-book-deleted]').exists()).toBe(true);
    expect(server.server.deleted).toBe(true);
  });

  it('keeps the book delete confirm open with an inline error on failure and keeps the draft/selection', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0)]);
    const { app, library, drafts } = mountEditor();
    await settle();
    await app.find('[data-lorebook-entry-select="e1"]').trigger('click');
    await settle();
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    bodyButton('[data-footer-destructive-action]').click();
    await settle();

    harness.library.lorebooks.delete.mockRejectedValueOnce(
      conflictError(clone(server.server.book), 'lorebook revision conflict'),
    );
    bodyButton('[data-confirm-dialog-confirm]').click();
    await settle();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('lorebook revision conflict');
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    expect(drafts.drafts['lorebook:b1']).toBeDefined();
    expect(library.viewFor('lorebooks').selectedEntryId).toBe('e1');
    expect(server.server.deleted).toBe(false);
    expect(routerMocks.push).not.toHaveBeenCalled();

    bodyButton('[data-confirm-dialog-cancel]').click();
    await settle();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
    app.unmount();
  });

  it('exposes the book details action in narrow mode without disturbing the mounted entries list state', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0), entryFixture('e2', 'Beta', 1)]);
    const { app } = mountEditor({ narrow: true });
    await settle();
    const narrowList = app.find('[data-pane-id="entries"]');
    expect(app.find('[data-lorebook-book-edit]').exists()).toBe(true);
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    app.findComponent(LorebookBookDialog).vm.$emit('update:open', false);
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).toBeNull();
    expect(app.find('[data-pane-id="entries"]').element).toBe(narrowList.element);
    expect(app.find('[data-lorebook-book-edit]').exists()).toBe(true);
    expect(server.server.book.revision).toBe(3);
  });

  it('saves the book draft on Ctrl/Cmd+S through the shared editor hotkey contract and announces Saved', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0)]);
    const { app, drafts } = mountEditor();
    await settle();
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    const nameInput = () =>
      document.body.querySelector<HTMLInputElement>('[data-lorebook-book-name]')!;

    // Clean draft: Mod+S is consumed (browser save suppressed) but does not save.
    const clean = pressKey(nameInput(), { key: 's', ctrlKey: true });
    await settle();
    expect(clean.defaultPrevented).toBe(true);
    expect(harness.library.lorebooks.update).not.toHaveBeenCalled();

    // Dirty draft: wrong-platform modifier and IME composition stay inert.
    setInput('[data-lorebook-book-name]', 'Hotkey Name');
    await settle();
    const meta = pressKey(nameInput(), { key: 'S', metaKey: true });
    await settle();
    expect(meta.defaultPrevented).toBe(false);
    const ime = pressKey(nameInput(), { key: 's', ctrlKey: true, isComposing: true });
    await settle();
    expect(ime.defaultPrevented).toBe(false);
    expect(harness.library.lorebooks.update).not.toHaveBeenCalled();

    // Failed save: inline error with Retry, dirty kept, no Saved announcement.
    harness.library.lorebooks.update.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'save offline',
    });
    const failed = pressKey(nameInput(), { key: 's', ctrlKey: true });
    await settle();
    expect(failed.defaultPrevented).toBe(true);
    expect(
      document.body.querySelector('[data-lorebook-book-error]')?.textContent,
    ).toContain('save offline');
    expect(document.body.querySelector('[data-lorebook-book-error-retry]')).not.toBeNull();
    expect(drafts.isDirty('lorebook:b1')).toBe(true);

    // Successful retry via Mod+S saves once and announces Saved.
    const saved = pressKey(nameInput(), { key: 's', ctrlKey: true });
    await settle();
    expect(saved.defaultPrevented).toBe(true);
    expect(harness.library.lorebooks.update).toHaveBeenCalledTimes(2);
    const [id, body] = harness.library.lorebooks.update.mock.calls.at(-1) as [
      string,
      { expected_revision: number; name: string },
    ];
    expect(id).toBe('b1');
    expect(body.expected_revision).toBe(3);
    expect(body.name).toBe('Hotkey Name');
    expect(server.server.book.display_name).toBe('Hotkey Name');
    expect(drafts.isDirty('lorebook:b1')).toBe(false);
    expect(document.body.querySelector('[data-lorebook-book-error]')).toBeNull();
    expect(toastText()).toContain('Saved');

    // Validation-disabled dirty draft: Mod+S is consumed but save is blocked.
    setInput('[data-lorebook-book-name]', '   ');
    await settle();
    const disabled = pressKey(nameInput(), { key: 's', ctrlKey: true });
    await settle();
    expect(disabled.defaultPrevented).toBe(true);
    expect(harness.library.lorebooks.update).toHaveBeenCalledTimes(2);
    expect(drafts.isDirty('lorebook:b1')).toBe(true);
  });

  it('gates Ctrl+S repeats and closes after the save when closed while it is in flight', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0)]);
    const { app, drafts } = mountEditor();
    await settle();
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    setInput('[data-lorebook-book-name]', 'Pending Name');
    await settle();
    const pending = deferred<Book>();
    harness.library.lorebooks.update.mockReturnValueOnce(pending.promise);
    const input = document.body.querySelector<HTMLInputElement>('[data-lorebook-book-name]')!;
    const first = pressKey(input, { key: 's', ctrlKey: true });
    await settle();
    expect(first.defaultPrevented).toBe(true);
    expect(harness.library.lorebooks.update).toHaveBeenCalledTimes(1);
    expect(drafts.drafts['lorebook:b1']?.saving).toBe(true);

    const repeat = pressKey(input, { key: 's', ctrlKey: true });
    await settle();
    expect(repeat.defaultPrevented).toBe(true);
    expect(harness.library.lorebooks.update).toHaveBeenCalledTimes(1);

    // Closing waits for the running save instead of prompting or being ignored.
    const container = app.findComponent(LorebookBookDialog).findComponent(DialogContainer);
    container.vm.$emit('update:open', false);
    await settle();
    expect(drafts.pendingGuard?.waiting).toBe(true);
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    expect(harness.library.lorebooks.update).toHaveBeenCalledTimes(1);

    pending.resolve(bookFixture('b1', 'Pending Name', server.server.book.revision + 1));
    await settle();
    expect(drafts.isDirty('lorebook:b1')).toBe(false);
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).toBeNull();
  });

  it('routes Esc through the dialog close path once and guards dirty drafts with a single leave prompt', async () => {
    makeServer([entryFixture('e1', 'Alpha', 0)]);
    const { app, drafts } = mountEditor();
    await settle();
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    setInput('[data-lorebook-book-name]', 'Escaped Name');
    await settle();
    const dialog = app.findComponent(LorebookBookDialog);
    const container = dialog.findComponent(DialogContainer);
    const requestLeave = vi.spyOn(drafts, 'requestLeave');

    // Esc is not handled by the editor hotkeys (unit-covered): the vendor's
    // dialog dismissal emits update:open(false) on DialogContainer, which
    // routes onOpen -> requestClose -> one leave-guard request.
    const closePathOnce = () => {
      container.vm.$emit('update:open', false);
    };
    closePathOnce();
    await settle();
    expect(requestLeave).toHaveBeenCalledTimes(1);
    expect(requestLeave).toHaveBeenCalledWith(['lorebook:b1']);
    expect(drafts.pendingGuard).not.toBeNull();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    expect(drafts.isDirty('lorebook:b1')).toBe(true);
    expect(dialog.emitted('update:open')).toBeUndefined();

    // Stay keeps the draft and dialog open without emitting a close.
    drafts.guardStay();
    await settle();
    expect(drafts.pendingGuard).toBeNull();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    expect(drafts.isDirty('lorebook:b1')).toBe(true);
    expect(dialog.emitted('update:open')).toBeUndefined();

    // Second close-path prompt; Discard closes draft/dialog via one emit.
    closePathOnce();
    await settle();
    expect(requestLeave).toHaveBeenCalledTimes(2);
    expect(drafts.pendingGuard).not.toBeNull();
    drafts.guardDiscard();
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).toBeNull();
    expect(drafts.drafts['lorebook:b1']).toBeUndefined();
    expect(dialog.emitted('update:open')).toEqual([[false]]);
  });

  it('labels the lorebook through the shared entityDisplayName fallback (blank display name -> canonical name)', async () => {
    const server = makeServer([entryFixture('e1', 'Alpha', 0)]);
    server.server.book = {
      ...server.server.book,
      name: '7L7_Canonical Lore',
      display_name: '   ',
    };
    const { app } = mountEditor();
    await settle();
    const header = app.find('[data-editor-bar] h2');
    expect(header.text()).toContain('Canonical Lore');
    expect(header.text()).not.toContain('7L7_');
    await app.find('[data-lorebook-book-edit]').trigger('click');
    await settle();
    expect(document.body.querySelector('[data-lorebook-book-dialog]')).not.toBeNull();
    expect(
      document.body.querySelector<HTMLInputElement>('[data-lorebook-book-name]')?.value,
    ).toBe('Canonical Lore');
    expect(
      document.body.querySelector('[role="dialog"] h2')?.textContent,
    ).toContain('Canonical Lore');
  });

  it('compresses a whole book entry by entry, saving only the reviewed ones', async () => {
    const server = makeServer([
      entryFixture('e1', 'Alpha', 0, { description: 'First long clue' }),
      entryFixture('e2', 'Beta', 1, { description: 'Second long clue' }),
    ]);
    vi.mocked(previewCompression).mockImplementation(async (text) => ({
      ok: true,
      text: text.replace(' long', ''),
      model: 'm',
    }));
    const { app } = mountEditor();
    await settle();

    await app.find('[data-lorebook-compress-open]').trigger('click');
    await settle();
    expect(document.body.querySelector('[data-lorebook-compress-progress]')?.textContent).toContain(
      'Entry 1 of 2: Alpha',
    );
    expect(harness.library.lorebooks.entries.update).not.toHaveBeenCalled();

    bodyButton('[data-compress-apply]').click();
    await settle();
    expect(harness.library.lorebooks.entries.update).toHaveBeenCalledTimes(1);
    expect((server.server.entries[0]!.spec as { description: string }).description).toBe(
      'First clue',
    );
    expect((server.server.entries[0]!.spec as { priority: number }).priority).toBe(1000);

    expect(document.body.querySelector('[data-lorebook-compress-progress]')?.textContent).toContain(
      'Beta',
    );
    bodyButton('[data-compress-dismiss]').click();
    await settle();
    expect(document.body.querySelector('[data-lorebook-compress-summary]')?.textContent).toContain(
      'Replaced 1, skipped 1',
    );
    expect(harness.library.lorebooks.entries.update).toHaveBeenCalledTimes(1);
    bodyButton('[data-lorebook-compress-close]').click();
    await settle();
    expect(document.body.querySelector('[data-lorebook-compress]')).toBeNull();
  });
});
