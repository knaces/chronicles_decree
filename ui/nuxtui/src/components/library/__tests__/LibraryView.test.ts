// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { Card, Sheet } from '@/contracts/wire.generated';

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
    path: '/library/universes',
    params: { kind: 'universes' } as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  mocks.route = route;
  const push = vi.fn(async (target: { params?: Record<string, unknown>; query?: Record<string, unknown> }) => {
    const kind = String(target.params?.kind ?? 'universes');
    const id = typeof target.params?.id === 'string' && target.params.id.length > 0 ? target.params.id : undefined;
    route.name = 'library';
    route.params = { kind, ...(id ? { id } : {}) };
    route.query = target.query ?? {};
    route.path = `/library/${kind}${id ? `/${id}` : ''}`;
    return undefined;
  });
  mocks.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ currentRoute: { value: route }, push, replace: vi.fn(async () => undefined) }),
  };
});

vi.mock('@/sync', async () => (await import('./sync-harness')).createSyncModule());

vi.mock('@/surfaces/SurfaceHost.vue', async () => {
  const { defineComponent, h: createElement, inject } = await import('vue');
  const { EDITOR_CLOSE_KEY } = await import('@/components/container/editor-host');
  return {
    default: defineComponent({
      name: 'SurfaceHostStub',
      props: {
        surfaceId: { type: String, default: '' },
        context: { type: Object, default: undefined },
      },
      setup(props) {
        // EditorBar draws Close from this key; its own test covers the drawing.
        const close = inject(EDITOR_CLOSE_KEY, null);
        return () =>
          createElement(
            'div',
            {
              'data-surface-stub': props.surfaceId,
              'data-surface-entity-kind': (props.context as { entityKind?: string })?.entityKind ?? '',
              'data-surface-entity-id': (props.context as { entityId?: string })?.entityId ?? '',
            },
            close?.value
              ? [createElement('button', { 'data-editor-close': '', onClick: close.value })]
              : [],
          );
      },
    }),
  };
});

vi.mock('@nuxt/ui/components/DropdownMenu.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  return {
    default: defineComponent({
      name: 'DropdownMenuStub',
      props: { items: { type: Array, default: () => [] } },
      setup(props, { slots }) {
        return () =>
          createElement('div', { 'data-dropdown-stub': '' }, [
            slots.default?.(),
            ...(props.items as Array<{ label?: string; onSelect?: () => void }>).map((item) =>
              createElement(
                'button',
                {
                  type: 'button',
                  'data-overflow-item': item.label ?? '',
                  onClick: () => item.onSelect?.(),
                },
                item.label ?? '',
              ),
            ),
          ]);
      },
    }),
  };
});

import LibraryView from '@/views/LibraryView.vue';
import { harness, resetSyncHarness } from './sync-harness';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import { useDraftsStore, useLibraryStore } from '@/stores';

enableAutoUnmount(afterEach);

function card(id: string, label: string): Card {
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
  };
}

function sheet(id: string, label: string): Sheet {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    persona: false,
    data: { description: { description: '' }, notes: { description: '' } },
    fingerprint: `fp-${id}`,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

let pinia: ReturnType<typeof createPinia>;

function resetRoute(): void {
  mocks.route!.name = 'library';
  mocks.route!.path = '/library/universes';
  mocks.route!.params = { kind: 'universes' };
  mocks.route!.query = {};
  mocks.push!.mockClear();
}

function mountView(props: Record<string, unknown> = {}) {
  pinia = createPinia();
  setActivePinia(pinia);
  return mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(LibraryView, props) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
}

function setupCatalogs(): void {
  harness.library.universes.list.mockResolvedValue([card('u1', 'Alpha World'), card('u2', 'Beta World')]);
  harness.library.characters.list.mockResolvedValue([sheet('c1', 'Mara Vell')]);
  harness.library.lorebooks.list.mockResolvedValue([]);
  harness.library.promptbook.list.mockResolvedValue([]);
  harness.library.quickReplies.list.mockResolvedValue([]);
}

async function clickRow(app: ReturnType<typeof mountView>, id: string): Promise<void> {
  const row = app.find(`[data-library-row="${id}"]`);
  expect(row.exists(), `row ${id}`).toBe(true);
  await row.trigger('click');
  await settle();
}

async function clickTab(app: ReturnType<typeof mountView>, label: string): Promise<void> {
  const tab = app.findAll('[role="tab"]').find((node) => node.text().trim() === label);
  expect(tab, `tab ${label}`).toBeDefined();
  await tab!.trigger('mousedown', { ctrlKey: false, button: 0 });
  await settle();
}

beforeEach(() => {
  resetSyncHarness();
  resetRoute();
  closeOverlay();
  setupCatalogs();
});

afterEach(() => {
  closeOverlay();
  vi.restoreAllMocks();
});

describe('LibraryView', () => {
  it('renders kind tabs, list -> flex detail split, and route-driven selection', async () => {
    const app = mountView();
    await settle();

    expect(app.find('[data-view="library"]').exists()).toBe(true);
    expect(app.find('[data-library-layout]').attributes('data-library-layout')).toBe('split');
    expect(app.find('[data-container-header] h1').text()).toBe('Library');
    expect(app.find('[data-container-title]').text()).toBe('Library');
    const tabs = app.findAll('[role="tab"]');
    expect(tabs.map((tab) => tab.text().trim())).toEqual([
      'Universes',
      'Characters',
      'Lorebooks',
      'Promptbook',
      'Quick replies',
      'Music',
    ]);
    expect(app.findAll('[data-split-pane-layout]')).toHaveLength(1);
    expect(app.find('[data-pane-id="list"]').exists()).toBe(true);
    expect(app.find('[data-pane-id="detail"]').attributes('data-flex')).toBe('true');
    // Nothing is open yet: the list has the whole page.
    expect(app.find('[data-library-show-all]').exists()).toBe(false);
    expect(app.find('[data-surface-stub]').exists()).toBe(false);

    await clickRow(app, 'u1');
    expect(mocks.push).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'library', params: { kind: 'universes', id: 'u1' } }),
    );
    const stub = app.find('[data-surface-stub]');
    expect(stub.exists()).toBe(true);
    expect(stub.attributes('data-surface-stub')).toBe('library.editor');
    expect(stub.attributes('data-surface-entity-kind')).toBe('universe');
    expect(stub.attributes('data-surface-entity-id')).toBe('u1');
    expect(useLibraryStore().viewFor('universes').selectedId).toBe('u1');
    expect(app.find('[data-library-row="u1"]').attributes('aria-selected')).toBe('true');

    // Clicking the open row again leaves it open, without navigating.
    const pushes = mocks.push!.mock.calls.length;
    await clickRow(app, 'u1');
    expect(mocks.push).toHaveBeenCalledTimes(pushes);
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('u1');

    // Close in the editor is the way back to the whole list.
    await app.find('[data-editor-close]').trigger('click');
    await settle();
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'library', params: { kind: 'universes' } }),
    );
    expect(app.find('[data-surface-stub]').exists()).toBe(false);
    expect(useLibraryStore().viewFor('universes').selectedId).toBeNull();
  });

  it('preserves selection/state across kind tabs and guards dirty drafts before switching', async () => {
    const app = mountView();
    await settle();
    await clickRow(app, 'u1');
    expect(useLibraryStore().viewFor('universes').selectedId).toBe('u1');

    await clickTab(app, 'Characters');
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'library', params: { kind: 'characters' } }),
    );
    expect(app.find('[data-library-list]').attributes('data-library-kind')).toBe('character');
    expect(app.findAll('[data-library-row]').map((row) => row.attributes('data-library-row'))).toEqual([
      'c1',
    ]);
    expect(app.find('[data-surface-stub]').exists()).toBe(false);
    expect(harness.library.characters.list).toHaveBeenCalledTimes(1);

    // Tab switch back restores the saved universes selection.
    await clickTab(app, 'Universes');
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'library', params: { kind: 'universes', id: 'u1' } }),
    );
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('u1');
    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);

    // A dirty draft opens the shared guard and blocks the navigation until resolved.
    const drafts = useDraftsStore();
    const key = drafts.open({
      kind: 'universe',
      id: 'u1',
      value: { name: 'a' },
      revision: 1,
      save: vi.fn(async (payload: { name: string }, expected: number) => ({
        value: payload,
        revision: expected + 1,
      })),
    });
    drafts.setValue(key, { name: 'local edit' });
    mocks.push!.mockClear();
    const row = app.find('[data-library-row="u2"]');
    await row.trigger('click');
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('u1');

    // Stay cancels and keeps the selection/draft.
    drafts.guardStay();
    await settle();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(drafts.isDirty(key)).toBe(true);

    await app.find('[data-library-row="u2"]').trigger('click');
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    drafts.guardDiscard();
    await settle();
    expect(mocks.push).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'library', params: { kind: 'universes', id: 'u2' } }),
    );
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('u2');
    expect(drafts.drafts).toEqual({});
  });

  it('keeps selection across search filtering and guards Create -> select through requestLeave', async () => {
    const app = mountView();
    await settle();
    await clickRow(app, 'u1');
    const search = document.body.querySelector<HTMLInputElement>('[data-library-search]')!;
    search.value = 'beta';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(app.find('[data-library-row="u1"]').exists()).toBe(false);
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('u1');
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(app.find('[data-library-row="u1"]').attributes('aria-selected')).toBe('true');

    // Create -> select is guarded like any other navigation away from a dirty draft.
    const drafts = useDraftsStore();
    const key = drafts.open({
      kind: 'universe',
      id: 'u1',
      value: { name: 'a' },
      revision: 1,
      save: vi.fn(),
    });
    drafts.setValue(key, { name: 'dirty' });
    mocks.push!.mockClear();
    await app.find('[data-library-create]').trigger('click');
    await settle();
    const nameInput = document.body.querySelector<HTMLInputElement>('[data-library-create-name]')!;
    nameInput.value = 'Fresh World';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    harness.library.universes.create.mockResolvedValueOnce(card('u-new', 'Fresh World'));
    (document.body.querySelector('[data-library-create-submit]') as HTMLButtonElement).click();
    await settle();
    expect(harness.library.universes.create).toHaveBeenCalledWith({
      name: 'Fresh World',
      data: {},
    });
    expect(drafts.pendingGuard).not.toBeNull();
    expect(mocks.push).not.toHaveBeenCalled();

    drafts.guardDiscard();
    await settle();
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'library', params: { kind: 'universes', id: 'u-new' } }),
    );
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('u-new');
  });

  it('wires the single header overflow menu to library.import overlay flows', async () => {
    const app = mountView();
    await settle();
    await clickRow(app, 'u1');

    expect(app.findAll('[data-library-overflow-trigger]')).toHaveLength(1);
    const flowItem = (label: string) => app.find(`[data-overflow-item="${label}"]`);

    // Import is a visible header button, not a second overflow entry.
    expect(flowItem('Import').exists()).toBe(false);
    await app.find('[data-library-import-open]').trigger('click');
    expect(overlayState.value).toEqual({
      surfaceId: 'library.import',
      context: { surfaceId: 'library.import', extra: { flow: 'import' } },
    });
    closeOverlay();

    await flowItem('Export').trigger('click');
    expect(overlayState.value).toEqual({
      surfaceId: 'library.import',
      context: {
        surfaceId: 'library.import',
        entityKind: 'universe',
        entityId: 'u1',
        extra: { flow: 'export' },
      },
    });
    expect(overlayState.value?.context?.extra).not.toHaveProperty('entity_kind');
    expect(overlayState.value?.context?.extra).not.toHaveProperty('entity_id');
    closeOverlay();

    await flowItem('Templates').trigger('click');
    expect(overlayState.value?.context?.extra).toEqual({ flow: 'templates' });
    closeOverlay();

    await flowItem('SillyTavern import').trigger('click');
    expect(overlayState.value?.context?.extra).toEqual({ flow: 'sillytavern' });
    closeOverlay();

    // No duplicate export button in the record's own pane.
    expect(app.find('[data-pane-id="detail"]').text()).not.toContain('Export');
  });

  it('scopes overflow actions per kind and omits the overflow for quick replies', async () => {
    const app = mountView();
    await settle();
    expect(app.findAll('[data-overflow-item]').map((item) => item.attributes('data-overflow-item'))).toEqual([
      'Export',
      'Templates',
      'SillyTavern import',
    ]);

    await clickTab(app, 'Characters');
    expect(app.findAll('[data-overflow-item]').map((item) => item.attributes('data-overflow-item'))).toEqual([
      'Export',
      'Templates',
    ]);
    await app.find('[data-overflow-item="Export"]').trigger('click');
    expect(overlayState.value).toEqual({
      surfaceId: 'library.import',
      context: {
        surfaceId: 'library.import',
        entityKind: 'character',
        extra: { flow: 'export' },
      },
    });
    expect(overlayState.value?.context?.extra).toEqual({ flow: 'export' });
    closeOverlay();

    await clickTab(app, 'Lorebooks');
    expect(app.findAll('[data-overflow-item]').map((item) => item.attributes('data-overflow-item'))).toEqual([
      'Export',
      'Templates',
      'SillyTavern import',
    ]);

    await clickTab(app, 'Promptbook');
    expect(app.findAll('[data-overflow-item]').map((item) => item.attributes('data-overflow-item'))).toEqual([
      'Export',
    ]);

    await clickTab(app, 'Quick replies');
    expect(app.find('[data-library-import-open]').exists()).toBe(false);
    expect(app.findAll('[data-overflow-item]').map((item) => item.attributes('data-overflow-item'))).toEqual([
      'Export',
    ]);
  });

  it('renders a narrow single-pane list/detail flow that keeps the list mounted with preserved state and header Back', async () => {
    const app = mountView({ narrow: true });
    await settle();
    expect(app.find('[data-library-layout]').attributes('data-library-layout')).toBe('narrow');
    const narrowList = app.find('[data-pane-id="list"]');
    expect(narrowList.exists()).toBe(true);
    expect(narrowList.attributes('aria-hidden')).toBeUndefined();
    expect(app.find('[data-list-pane-full-width]').attributes('data-list-pane-full-width')).toBe('true');
    expect(app.find('button[aria-label="Back"]').exists()).toBe(false);

    const search = document.body.querySelector<HTMLInputElement>('[data-library-search]')!;
    search.value = 'a';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(search.value).toBe('a');
    const listRows = app.find('[data-list-pane-rows]');
    const rowsNode = listRows.element as HTMLElement;
    rowsNode.scrollTop = 120;

    await clickRow(app, 'u1');
    expect(app.find('[data-pane-id="list"]').exists()).toBe(true);
    expect(app.find('[data-pane-id="list"]').element).toBe(narrowList.element);
    expect(app.find('[data-pane-id="list"]').attributes('aria-hidden')).toBe('true');
    expect(app.find('[data-pane-id="list"]').attributes('inert')).toBeDefined();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(true);
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('u1');
    expect(useLibraryStore().viewFor('universes').selectedId).toBe('u1');
    expect(useLibraryStore().viewFor('universes').search).toBe('a');
    expect(app.find('[data-list-pane-rows]').element).toBe(rowsNode);
    expect((app.find('[data-list-pane-rows]').element as HTMLElement).scrollTop).toBe(120);
    expect((document.body.querySelector('[data-library-search]') as HTMLInputElement).value).toBe('a');

    const back = app.find('[data-editor-close]');
    expect(back.exists()).toBe(true);
    await back.trigger('click');
    await settle();
    expect(mocks.push).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'library', params: { kind: 'universes' } }),
    );
    expect(app.find('[data-pane-id="list"]').exists()).toBe(true);
    expect(app.find('[data-pane-id="list"]').element).toBe(narrowList.element);
    expect(app.find('[data-pane-id="list"]').attributes('aria-hidden')).toBeUndefined();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(false);
    expect((document.body.querySelector('[data-library-search]') as HTMLInputElement).value).toBe('a');
    expect(app.find('[data-list-pane-rows]').element).toBe(rowsNode);
    expect((app.find('[data-list-pane-rows]').element as HTMLElement).scrollTop).toBe(120);
    expect(useLibraryStore().viewFor('universes').selectedId).toBeNull();
  });

  it('hands focus into the narrow detail on row activation and restores the opener or Create fallback on Back', async () => {
    const app = mountView({ narrow: true });
    await settle();
    const row = app.find('[data-library-row="u1"]');
    (row.element as HTMLElement).focus();

    await row.trigger('click');
    await settle();
    const detail = app.find('[data-library-narrow-detail]');
    expect(detail.attributes('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(detail.element);
    expect(app.find('[data-pane-id="list"]').attributes('inert')).toBeDefined();
    expect(app.find('[data-pane-id="list"]').attributes('aria-hidden')).toBe('true');

    await app.find('[data-editor-close]').trigger('click');
    await settle();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(false);
    expect(app.find('[data-pane-id="list"]').attributes('inert')).toBeUndefined();
    expect(app.find('[data-pane-id="list"]').attributes('aria-hidden')).toBeUndefined();
    expect(document.activeElement).toBe(app.find('[data-library-row="u1"]').element);

    // Create -> select handoff uses the Create fallback when the new row is not rendered yet.
    const create = app.find('[data-library-create]');
    (create.element as HTMLElement).focus();
    await create.trigger('click');
    await settle();
    const nameInput = document.body.querySelector<HTMLInputElement>('[data-library-create-name]')!;
    nameInput.value = 'Fresh World';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    harness.library.universes.create.mockResolvedValueOnce(card('u-new', 'Fresh World'));
    (document.body.querySelector('[data-library-create-submit]') as HTMLButtonElement).click();
    await settle();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(true);
    expect(document.activeElement).toBe(app.find('[data-library-narrow-detail]').element);

    await app.find('[data-editor-close]').trigger('click');
    await settle();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(false);
    expect(document.activeElement).toBe(app.find('[data-library-create]').element);
  });

  it('does not steal focus or restore on a pre-selected narrow detail mount', async () => {
    mocks.route!.path = '/library/universes/u1';
    mocks.route!.params = { kind: 'universes', id: 'u1' };
    const outside = document.createElement('button');
    outside.setAttribute('data-outside', '');
    document.body.appendChild(outside);
    outside.focus();

    const app = mountView({ narrow: true });
    await settle();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(true);
    expect(app.find('[data-pane-id="list"]').attributes('inert')).toBeDefined();
    expect(app.find('[data-pane-id="list"]').attributes('aria-hidden')).toBe('true');
    expect(document.activeElement).toBe(outside);

    // Closing a pre-selected (never user-activated) detail does not steal focus.
    await app.find('[data-editor-close]').trigger('click');
    await settle();
    expect(app.find('[data-library-narrow-detail]').exists()).toBe(false);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});
