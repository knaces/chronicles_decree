// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { Book, EntryRecord } from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  route: null as null | {
    name: string;
    path: string;
    params: Record<string, unknown>;
    query: Record<string, unknown>;
  },
  push: null as null | ReturnType<typeof vi.fn>,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'library',
    path: '/library/lorebooks',
    params: { kind: 'lorebooks' } as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  mocks.route = route;
  const push = vi.fn(
    async (target: { params?: Record<string, unknown>; query?: Record<string, unknown> }) => {
      const kind = String(target.params?.kind ?? 'lorebooks');
      const id =
        typeof target.params?.id === 'string' && target.params.id.length > 0
          ? target.params.id
          : undefined;
      route.name = 'library';
      route.params = { kind, ...(id ? { id } : {}) };
      route.query = target.query ?? {};
      route.path = `/library/${kind}${id ? `/${id}` : ''}`;
      return undefined;
    },
  );
  mocks.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ push, replace: vi.fn(async () => undefined) }),
  };
});

vi.mock('@/sync', async () => (await import('./sync-harness')).createSyncModule());

vi.mock('@/surfaces/SurfaceHost.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  const { default: LorebookEditor } = await import(
    '@/components/library/lorebook/LorebookEditor.vue'
  );
  return {
    default: defineComponent({
      name: 'SurfaceHostStub',
      props: {
        surfaceId: { type: String, default: '' },
        context: { type: Object, default: undefined },
      },
      setup(props) {
        return () => {
          const context = props.context as { entityKind?: string; entityId?: string } | undefined;
          if (props.surfaceId === 'library.editor' && context?.entityKind === 'lorebook') {
            return createElement(LorebookEditor, {
              context: props.context as never,
              narrow: true,
            });
          }
          return createElement('div', {
            'data-surface-stub': props.surfaceId,
            'data-surface-entity-kind': context?.entityKind ?? '',
            'data-surface-entity-id': context?.entityId ?? '',
          });
        };
      },
    }),
  };
});

vi.mock('@/components/panels/EntryEditor.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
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
        return () =>
          createElement(
            'div',
            {
              'data-entry-editor-stub': '',
              'data-stub-key': (props.value as { key?: string }).key ?? '',
            },
            [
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

import LibraryView from '@/views/LibraryView.vue';
import { emitRecords, harness, resetSyncHarness } from './sync-harness';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import { useLibraryStore } from '@/stores';

vi.mock('@/stores/compressPreview', () => ({
  previewCompression: vi.fn(),
  useManualCompression: () => ({ method: 'preview', hint: '' }),
}));

enableAutoUnmount(afterEach);

function bookFixture(id: string, label: string): Book {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    home: 'user',
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function entryFixture(id: string, key: string, position: number): EntryRecord {
  return {
    book_id: 'b1',
    id,
    key,
    position,
    revision: 1,
    spec: {
      enabled: true,
      description: `${key} description`,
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
    },
    created_at: 1,
    updated_at: 1,
  };
}

function setupServer(): void {
  const book = bookFixture('b1', 'Nested Lore');
  const entries = [entryFixture('e1', 'Alpha', 0), entryFixture('e2', 'Beta', 1)];
  const emitEntries = () =>
    emitRecords(
      'lorebook_entry',
      entries.map((entry) => ({ id: entry.id, data: entry })),
    );
  const emitBook = () => emitRecords('lorebook', [{ id: book.id, data: book }]);
  emitBook();
  emitEntries();

  harness.library.lorebooks.list.mockImplementation(async () => {
    emitBook();
    return [book];
  });
  harness.library.lorebooks.get.mockImplementation(async (id: string) => {
    if (id !== book.id) throw { status: 404, code: 'not_found', message: 'not found' };
    emitBook();
    emitEntries();
    return { lorebook: book, entries };
  });
  harness.library.lorebooks.entries.list.mockImplementation(async () => {
    emitEntries();
    return entries;
  });
  harness.library.universes.list.mockResolvedValue([]);
  harness.library.characters.list.mockResolvedValue([]);
  harness.library.promptbook.list.mockResolvedValue([]);
  harness.library.quickReplies.list.mockResolvedValue([]);
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
}

function mountNested() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(LibraryView, { narrow: true }) },
    attachTo: document.body,
  });
  return { app, pinia };
}

beforeEach(() => {
  resetSyncHarness();
  mocks.route!.name = 'library';
  mocks.route!.path = '/library/lorebooks';
  mocks.route!.params = { kind: 'lorebooks' };
  mocks.route!.query = {};
  mocks.push!.mockClear();
  closeOverlay();
  setupServer();
});

afterEach(() => {
  closeOverlay();
  vi.restoreAllMocks();
});

describe('Narrow nested Lorebook-in-Library detail focus', () => {
  it('keeps outer/inner inert layers and restores the right layer on inner Back and outer Back', async () => {
    const { app } = mountNested();
    await settle();
    expect(overlayState.value).toBeNull();

    const outerList = app.find('[data-library-narrow-list]');
    expect(outerList.exists()).toBe(true);
    const outerRow = app.find('[data-library-row="b1"]');
    expect(outerRow.exists()).toBe(true);
    (outerRow.element as HTMLElement).focus();
    await outerRow.trigger('click');
    await settle();

    // Outer handoff focuses the Library detail root (hosting the real LorebookEditor).
    const outerDetail = app.find('[data-library-narrow-detail]');
    expect(outerDetail.exists()).toBe(true);
    expect(outerDetail.attributes('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(outerDetail.element);
    expect(outerList.attributes('inert')).toBeDefined();
    expect(outerList.attributes('aria-hidden')).toBe('true');

    // Inner entries list is visible and not yet inert (no entry detail).
    const innerList = app.find('[data-lorebook-narrow-list]');
    expect(innerList.exists()).toBe(true);
    expect(innerList.attributes('inert')).toBeUndefined();
    expect(innerList.attributes('aria-hidden')).toBeUndefined();

    const innerRow = app.find('[data-lorebook-entry-select="e1"]');
    expect(innerRow.exists()).toBe(true);
    (innerRow.element as HTMLElement).focus();
    await innerRow.trigger('click');
    await settle();

    // Two inert layers: outer Library list + inner entries list; focus on inner detail.
    const innerDetail = app.find('[data-lorebook-narrow-detail]');
    expect(innerDetail.exists()).toBe(true);
    expect(innerDetail.attributes('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(innerDetail.element);
    expect(app.find('[data-library-narrow-list]').attributes('inert')).toBeDefined();
    expect(app.find('[data-library-narrow-list]').attributes('aria-hidden')).toBe('true');
    expect(app.find('[data-lorebook-narrow-list]').attributes('inert')).toBeDefined();
    expect(app.find('[data-lorebook-narrow-list]').attributes('aria-hidden')).toBe('true');

    // Inner close restores only the inner row; outer detail stays open/inert.
    await app.find('[data-lorebook-entry-back]').trigger('click');
    await settle();
    expect(app.find('[data-lorebook-narrow-detail]').exists()).toBe(false);
    expect(document.activeElement).toBe(app.find('[data-lorebook-entry-select="e1"]').element);
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(true);
    expect(app.find('[data-library-narrow-list]').attributes('inert')).toBeDefined();

    // Reopen inner and close the outer detail while inner is open: outer restores
    // its own row and the unmounting inner layer does not steal/duplicate focus.
    const innerRowAgain = app.find('[data-lorebook-entry-select="e2"]');
    (innerRowAgain.element as HTMLElement).focus();
    await innerRowAgain.trigger('click');
    await settle();
    expect(document.activeElement).toBe(app.find('[data-lorebook-narrow-detail]').element);

    await app.find('[data-container-header] button[aria-label="Back"]').trigger('click');
    await settle();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(false);
    expect(app.find('[data-lorebook-editor]').exists()).toBe(false);
    expect(app.find('[data-library-narrow-list]').attributes('inert')).toBeUndefined();
    expect(app.find('[data-library-narrow-list]').attributes('aria-hidden')).toBeUndefined();
    expect(document.activeElement).toBe(app.find('[data-library-row="b1"]').element);
    expect(useLibraryStore().viewFor('lorebooks').selectedEntryId).toBeNull();
  });
});
