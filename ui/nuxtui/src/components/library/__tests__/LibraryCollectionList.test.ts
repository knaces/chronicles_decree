// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TagFilter from '@/components/library/TagFilter.vue';
import { h, nextTick, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import type { Card, QuickReply } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./sync-harness')).createSyncModule());

import LibraryCollectionList from '../LibraryCollectionList.vue';
import { emitRecords, harness, resetSyncHarness } from './sync-harness';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import { useCollectionsStore, useLibraryStore } from '@/stores';
import type { LibraryRouteKind } from '../library-helpers';

enableAutoUnmount(afterEach);

function card(id: string, label: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    data: {},
    fingerprint: `fp-${id}`,
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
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

let pinia: ReturnType<typeof createPinia>;

function mountList(initialKind: LibraryRouteKind = 'universes', selectedId: string | null = null) {
  pinia = createPinia();
  setActivePinia(pinia);
  const kind = ref<LibraryRouteKind>(initialKind);
  const selected = ref<string | null>(selectedId);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: {
      default: () =>
        h(LibraryCollectionList, {
          kind: kind.value,
          selectedId: selected.value,
          onSelect: (id: unknown) => {
            selected.value = String(id);
          },
        }),
    },
    attachTo: document.body,
  });
  return { app, component: app.findComponent(LibraryCollectionList), kind, selected };
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
}

function setInput(selector: string, value: string): void {
  const element = document.body.querySelector<HTMLInputElement>(selector);
  expect(element, selector).not.toBeNull();
  element!.value = value;
  element!.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  resetSyncHarness();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LibraryCollectionList', () => {
  it('loads the catalog, renders selectable rows with accessible state, and emits selection', async () => {
    harness.library.universes.list.mockResolvedValueOnce([
      card('u2', 'Zeta World'),
      card('u1', 'Alpha World', { tags: ['tavern'] }),
    ]);
    const { app, component } = mountList('universes', 'u1');
    await settle();

    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
    expect(app.find('[data-list-pane-header] h2').text()).toBe('Universes');
    expect(app.find('[data-library-list]').attributes('data-library-kind')).toBe('universe');

    let rows = app.findAll('[data-library-row]');
    expect(rows.map((row) => row.attributes('data-library-row'))).toEqual(['u1', 'u2']);
    expect(rows[0]!.attributes('data-library-selected')).toBe('true');
    expect(rows[0]!.attributes('aria-selected')).toBe('true');
    expect(rows[1]!.attributes('aria-selected')).toBe('false');
    expect(rows[0]!.attributes('aria-label')).toContain('Alpha World');
    expect(rows[0]!.attributes('data-library-kind')).toBe('universe');
    expect(rows[0]!.text()).toContain('Alpha World');
    expect(rows[0]!.text()).not.toContain('20260101_u1');
    expect(app.findAll('[role="listitem"]')).toHaveLength(2);
    expect(app.find('[data-library-summary]').text()).toBe('2 universes');

    await rows[1]!.trigger('click');
    expect(component.emitted('select')?.[0]).toEqual(['u2']);
    await settle();
    rows = app.findAll('[data-library-row]');
    expect(rows[1]!.attributes('aria-selected')).toBe('true');
    expect(rows[0]!.attributes('aria-selected')).toBe('false');
  });

  it('filters/sorts through the persisted per-kind view state and survives kind switches', async () => {
    harness.library.universes.list.mockResolvedValueOnce([
      card('u1', 'Zeta', { created_at: 1, updated_at: 30, tags: ['tavern'] }),
      card('u2', 'Alpha', { created_at: 5, updated_at: 10, tags: ['city'] }),
      card('u3', 'Beta', { created_at: 9, updated_at: 20, tags: ['tavern'] }),
    ]);
    harness.library.characters.list.mockResolvedValueOnce([]);
    const { app, kind } = mountList('universes');
    await settle();

    setInput('[data-library-search]', 'tav');
    await settle();
    expect(useLibraryStore().viewFor('universes').search).toBe('tav');
    expect(app.findAll('[data-library-row]').map((row) => row.attributes('data-library-row'))).toEqual([
      'u3',
      'u1',
    ]);
    expect(app.find('[data-library-summary]').text()).toBe('Showing 2 of 3');

    app.findComponent(TagFilter).vm.$emit('update:modelValue', ['tavern']);
    await settle();
    expect(useLibraryStore().viewFor('universes').tags).toEqual(['tavern']);
    expect(app.findAll('[data-library-row]').map((row) => row.attributes('data-library-row'))).toEqual([
      'u3',
      'u1',
    ]);

    setInput('[data-library-search]', '');
    await settle();
    app.findAllComponents(USelect)[0]!.vm.$emit('update:modelValue', 'updated');
    await settle();
    expect(useLibraryStore().viewFor('universes').sort).toBe('updated');
    expect(app.findAll('[data-library-row]').map((row) => row.attributes('data-library-row'))).toEqual([
      'u1',
      'u3',
    ]);

    // Switch to another kind: its own view state is empty, then switch back restores.
    kind.value = 'characters';
    await settle();
    expect(
      (document.body.querySelector('[data-library-search]') as HTMLInputElement).value,
    ).toBe('');
    expect(harness.library.characters.list).toHaveBeenCalledTimes(1);
    kind.value = 'universes';
    await settle();
    expect(
      (document.body.querySelector('[data-library-search]') as HTMLInputElement).value,
    ).toBe('');
    expect(useLibraryStore().viewFor('universes').tags).toEqual(['tavern']);
    expect(useLibraryStore().viewFor('universes').sort).toBe('updated');
    // Switching back does not re-fetch an already loaded catalog.
    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
  });

  it('keeps selection across search/filter changes and shows distinct filter-empty/empty states', async () => {
    harness.library.universes.list.mockResolvedValueOnce([
      card('u1', 'Alpha World', { tags: ['tavern'] }),
      card('u2', 'Beta World', { tags: ['city'] }),
    ]);
    const { app } = mountList('universes', 'u1');
    await settle();

    setInput('[data-library-search]', 'zzz');
    await settle();
    expect(app.find('[data-library-filter-empty]').exists()).toBe(true);
    expect(app.find('[data-library-filter-empty]').text()).toContain('match the current search');
    expect(app.find('[data-library-empty]').exists()).toBe(false);
    expect(app.find('[data-library-summary]').text()).toBe('Showing 0 of 2');

    setInput('[data-library-search]', '');
    await settle();
    expect(app.find('[data-library-filter-empty]').exists()).toBe(false);
    const selected = app.find('[data-library-row="u1"]');
    expect(selected.attributes('data-library-selected')).toBe('true');
    expect(selected.attributes('aria-selected')).toBe('true');
  });

  it('shows loading first load, inline error with Retry, and empty text', async () => {
    const pending = deferred<Card[]>();
    harness.library.universes.list.mockReturnValueOnce(pending.promise);
    const loading = mountList('universes');
    await nextTick();
    await nextTick();
    expect(loading.app.find('[data-library-loading]').exists()).toBe(true);
    expect(loading.app.find('[data-library-loading]').attributes('aria-busy')).toBe('true');
    pending.resolve([card('u1', 'Alpha World')]);
    await settle();
    expect(loading.app.find('[data-library-loading]').exists()).toBe(false);
    expect(loading.app.findAll('[data-library-row]')).toHaveLength(1);
    loading.app.unmount();

    resetSyncHarness();
    document.body.innerHTML = '';
    harness.library.universes.list
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'library offline' })
      .mockResolvedValueOnce([card('u1', 'Alpha World')]);
    const errored = mountList('universes');
    await settle();
    const alert = errored.app.find('[data-library-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('library offline');
    expect(errored.app.find('[data-library-empty]').exists()).toBe(false);
    await alert.find('[data-library-error-retry]').trigger('click');
    await settle();
    expect(errored.app.find('[data-library-error]').exists()).toBe(false);
    expect(errored.app.findAll('[data-library-row]')).toHaveLength(1);
    expect(harness.library.universes.list).toHaveBeenCalledTimes(2);
    errored.app.unmount();

    resetSyncHarness();
    document.body.innerHTML = '';
    harness.library.universes.list.mockResolvedValueOnce([]);
    const empty = mountList('universes');
    await settle();
    expect(empty.app.find('[data-library-empty]').text()).toContain('No universes yet');
    expect(empty.app.find('[data-library-filter-empty]').exists()).toBe(false);
    // The bar above the list has every way to add one, empty or not.
    await empty.app.find('[data-library-import-open]').trigger('click');
    expect(overlayState.value).toEqual({
      surfaceId: 'library.import',
      context: { surfaceId: 'library.import', extra: { flow: 'import' } },
    });
    closeOverlay();
    await empty.app.find('[data-library-create]').trigger('click');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('offers no Import for a kind without import files', async () => {
    harness.library.quickReplies.list.mockResolvedValueOnce([]);
    const { app } = mountList('quick-replies');
    await settle();
    expect(app.find('[data-library-create]').exists()).toBe(true);
    expect(app.find('[data-library-import-open]').exists()).toBe(false);
  });

  it('keeps the loaded empty state (no skeleton) during a refresh', async () => {
    harness.library.universes.list.mockResolvedValueOnce([]);
    const { app } = mountList('universes');
    await settle();
    expect(app.find('[data-library-empty]').exists()).toBe(true);

    const pendingEmpty = deferred<Card[]>();
    harness.library.universes.list.mockReturnValueOnce(pendingEmpty.promise);
    const emptyRefresh = useCollectionsStore().refresh('universes');
    await settle();
    expect(app.find('[data-library-empty]').exists()).toBe(true);
    expect(app.find('[data-library-loading]').exists()).toBe(false);
    expect(app.find('[data-library-refreshing]').exists()).toBe(false);
    pendingEmpty.resolve([]);
    await emptyRefresh;
    await settle();
    expect(app.find('[data-library-empty]').exists()).toBe(true);
    expect(app.find('[data-library-loading]').exists()).toBe(false);
  });

  it('keeps rows visible with a Refreshing indicator during a populated refresh', async () => {
    harness.library.universes.list.mockResolvedValueOnce([card('u1', 'Alpha')]);
    const { app } = mountList('universes');
    await settle();
    expect(app.findAll('[data-library-row]')).toHaveLength(1);

    const pendingRows = deferred<Card[]>();
    harness.library.universes.list.mockReturnValueOnce(pendingRows.promise);
    const rowsRefresh = useCollectionsStore().refresh('universes');
    await settle();
    expect(app.findAll('[data-library-row]')).toHaveLength(1);
    expect(app.find('[data-library-refreshing]').text()).toBe('Refreshing...');
    expect(app.find('[data-library-loading]').exists()).toBe(false);
    pendingRows.resolve([card('u2', 'Beta')]);
    await rowsRefresh;
    await settle();
    expect(app.find('[data-library-refreshing]').exists()).toBe(false);
    expect(
      app.findAll('[data-library-row]').map((row) => row.attributes('data-library-row')),
    ).toEqual(['u2']);
  });

  it('reorders quick replies from the list pane via a complete ids permutation and adopts the mirrored response', async () => {
    const qr = (id: string, position: number, revision = 1): QuickReply => ({
      id,
      name: id,
      display_name: `Reply ${id}`,
      shortcut: '',
      text: 'text',
      category: '',
      scope: [],
      position,
      created_by: 'admin',
      version: '1.0',
      tags: [],
      created_at: 1,
      updated_at: 1,
      revision,
    });
    harness.library.quickReplies.list.mockResolvedValueOnce([
      qr('q1', 0),
      qr('q2', 1),
      qr('q3', 2),
    ]);
    const { app } = mountList('quick-replies', 'q1');
    await settle();
    useLibraryStore().setSort('quick-replies', 'position');
    await settle();

    expect(app.findAll('[data-library-row]').map((row) => row.attributes('data-library-row'))).toEqual([
      'q1',
      'q2',
      'q3',
    ]);
    const grip = (id: string) => app.find(`[data-drag-item$="|${id}"] [data-drag-grip]`);
    await grip('q1').trigger('keydown', { key: 'ArrowUp' });
    await grip('q3').trigger('keydown', { key: 'ArrowDown' });
    expect(harness.library.quickReplies.reorder).not.toHaveBeenCalled();

    const reordered = [qr('q2', 0, 2), qr('q1', 1, 2), qr('q3', 2, 1)];
    harness.library.quickReplies.reorder.mockResolvedValueOnce(reordered);
    await grip('q2').trigger('keydown', { key: 'ArrowUp' });
    await settle();
    expect(harness.library.quickReplies.reorder).toHaveBeenCalledWith({
      ids: ['q2', 'q1', 'q3'],
    });
    // The sync facade mirrors the reorder response via replaceRecords; simulate
    // the liveQuery mirror emission the catalog reacts to.
    emitRecords('quick_reply', reordered.map((entry) => ({ id: entry.id, data: entry })));
    await settle();
    expect(app.findAll('[data-library-row]').map((row) => row.attributes('data-library-row'))).toEqual([
      'q2',
      'q1',
      'q3',
    ]);

    // Move down emits the next complete permutation.
    harness.library.quickReplies.reorder.mockResolvedValueOnce([
      qr('q2', 0, 3),
      qr('q3', 1, 2),
      qr('q1', 2, 3),
    ]);
    await grip('q1').trigger('keydown', { key: 'ArrowDown' });
    await settle();
    expect(harness.library.quickReplies.reorder).toHaveBeenLastCalledWith({
      ids: ['q2', 'q3', 'q1'],
    });

    // Failure surfaces an inline error alert.
    harness.library.quickReplies.reorder.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'quick reply reorder failed',
    });
    await grip('q3').trigger('keydown', { key: 'ArrowUp' });
    await settle();
    expect(app.find('[data-library-reorder-error]').text()).toContain(
      'quick reply reorder failed',
    );
    await app.find('[data-library-reorder-error-dismiss]').trigger('click');
    await settle();
    expect(app.find('[data-library-reorder-error]').exists()).toBe(false);

    // By name there is no order to change.
    useLibraryStore().setSort('quick-replies', 'name');
    await settle();
    expect(app.find('[data-drag-grip]').exists()).toBe(false);
  });

  it('opens the create dialog from the ListPane actions slot and emits select with the created id', async () => {
    harness.library.universes.list.mockResolvedValueOnce([]);
    const { component } = mountList('universes');
    await settle();
    await (document.body.querySelector('[data-library-create]') as HTMLButtonElement).click();
    await settle();
    expect(document.body.querySelector('[data-library-create-kind="universes"]')).not.toBeNull();
    const nameInput = document.body.querySelector<HTMLInputElement>('[data-library-create-name]')!;
    nameInput.value = 'Created World';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    harness.library.universes.create.mockResolvedValueOnce(card('u-new', 'Created World'));
    (document.body.querySelector('[data-library-create-submit]') as HTMLButtonElement).click();
    await settle();
    expect(harness.library.universes.create).toHaveBeenCalledWith({
      name: 'Created World',
      data: {},
    });
    expect(component.emitted('select')?.at(-1)).toEqual(['u-new']);
  });
});
