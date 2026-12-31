// @vitest-environment happy-dom
// Real row components (TurnCard/TurnMessage/TurnActions/LiveStageRow) inside
// the virtualized ChatTimeline: durable row UI state, single confirm host,
// pinning of active rows (including far from the viewport), popover pinning,
// focus restore, and virtualizer measure refresh after row UI changes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import type { Component } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import type { Pinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { ImageRow, LiveStageVM, Row, TurnVM } from '@/stores';
import { useChatRowUiStore } from '@/stores/chatRowUi';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  route: null as any,
  afterEach: null as null | ((to: unknown, from: unknown, failure?: unknown) => void),
}));

vi.mock('vue-router', async () => {
  const { reactive: makeReactive } = await import('vue');
  const route = makeReactive({ name: 'chat', query: {} as Record<string, unknown> });
  mocks.route = route;
  return {
    useRoute: () => route,
    useRouter: () => ({ currentRoute: { value: route },
      push: vi.fn(async () => undefined),
      afterEach: (guard: typeof mocks.afterEach) => {
        mocks.afterEach = guard;
        return () => undefined;
      },
    }),
    NavigationFailureType: { duplicated: 16 },
    isNavigationFailure: (failure: unknown, type: number) =>
      (failure as { type?: number } | undefined)?.type === type,
  };
});

// Avoid remote Iconify queries / retry timers in happy-dom.
vi.mock('@nuxt/ui/components/Icon.vue', () => ({
  default: { name: 'Icon', template: '<span aria-hidden="true" />' },
}));

vi.mock('../TurnErrorNotice.vue', () => ({
  default: { name: 'TurnErrorNotice', template: '<div data-test-error-notice />' },
}));

vi.mock('@/stores', async () => {
  const { reactive: makeReactive } = await import('vue');
  const chat = makeReactive({
    activeChatId: 'c1' as string | null,
    loading: false,
    isGenerating: false,
    turns: [] as TurnVM[],
    rows: [] as Row[],
    images: [] as ImageRow[],
    hasMoreRows: false,
    olderRowsLoading: false,
    resyncing: false,
    error: null as { message: string } | null,
    actionError: null as { message: string; code?: string } | null,
    rowErrors: {} as Record<string, string>,
    saving: {} as Record<string, boolean>,
    sendSeq: 0,
    canContinue: false,
    canGenerateReply: false,
    greetingVariants: [] as string[],
    greetingIndex: 0,
    party: null as { members: { id: string; name: string }[] } | null,
    loadOlderRows: vi.fn(async () => []),
    resyncChat: vi.fn(async () => null),
    nextVariantIndex: vi.fn(() => null as number | null),
    selectVariant: vi.fn(async () => true),
    removeVariant: vi.fn(async () => true),
    updateRow: vi.fn(async () => null as Row | null),
    deleteRow: vi.fn(async () => true),
    moveRow: vi.fn(async () => null as Row | null),
    branchFrom: vi.fn(async () => null),
    setGreetingIndex: vi.fn(async () => true),
    regeneratePrimary: vi.fn(async () => ({ ok: true })),
    regenerateParty: vi.fn(async () => ({ ok: true })),
    regenerateTurn: vi.fn(async () => ({ ok: true })),
    generateReply: vi.fn(async () => ({ ok: true })),
    continueTail: vi.fn(async () => ({ ok: true })),
    deleteRowsRange: vi.fn(async () => true),
    clearError: vi.fn(() => (chat.error = null)),
  });
  mocks.chat = chat;
  const rowUiModule = await import('@/stores/chatRowUi');
  return {
    useChatStore: () => chat,
    useChatRowUiStore: rowUiModule.useChatRowUiStore,
    useUiStateStore: () => ({ prefs: { appearance: { pictureSide: 'under', pictureSize: 24 } } }),
    useSpeechStore: () => ({ current: null, available: false, play: vi.fn(), resume: vi.fn(), stop: vi.fn() }),
  };
});

import ChatTimeline from '../ChatTimeline.vue';
import { VIRTUALIZE_THRESHOLD } from '@/composables/scroll';

enableAutoUnmount(afterEach);

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Message ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 1,
    variants: [],
    variant_index: 0,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 5,
    ...overrides,
  } as Row;
}

function makeTurn(key: string, rows: Row[], overrides: Partial<TurnVM> = {}): TurnVM {
  return {
    key,
    turnOrdinal: 1,
    boundary: null,
    rows,
    tailRows: rows,
    isTail: true,
    orphan: false,
    liveStages: [],
    hasLive: false,
    ...overrides,
  };
}

function makeStage(overrides: Partial<LiveStageVM> & { id: string }): LiveStageVM {
  return {
    jobId: 'job-1',
    state: 'error',
    memberId: null,
    position: 0,
    text: '',
    reasoning: '',
    error: 'Boom',
    code: 'net',
    provisional: true,
    author: 'Aria',
    origin: '',
    phase: 'reply',
    index: 0,
    ...overrides,
  } as LiveStageVM;
}

function makeManyTurns(
  count: number,
  prefix = 'row',
  rowsFor?: (ordinal: number) => boolean,
): { turns: TurnVM[]; rows: Row[] } {
  const rows: Row[] = [];
  const turns: TurnVM[] = [];
  for (let i = 0; i < count; i += 1) {
    const ordinal = i + 1;
    const includeRow = rowsFor ? rowsFor(ordinal) : true;
    const turnRows: Row[] = [];
    if (includeRow) {
      const row = makeRow({ id: `${prefix}-${ordinal}`, position: ordinal, turn_ordinal: ordinal });
      turnRows.push(row);
      rows.push(row);
    }
    turns.push(
      makeTurn(`turn-${ordinal}`, turnRows, {
        turnOrdinal: ordinal,
        isTail: i === count - 1,
      }),
    );
  }
  return { turns, rows };
}

class NoopIntersectionObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalScrollIntoView = Element.prototype.scrollIntoView;

function stubClipboard(writeText: (text: string) => Promise<void>): () => void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return () => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  };
}

interface VirtualScrollerView {
  el: HTMLElement;
  scrollHeight: () => number;
  maxScrollTop: () => number;
  setScrollTop: (value: number) => void;
}

function defineVirtualScroller(
  el: HTMLElement,
  options: { clientHeight?: number } = {},
): VirtualScrollerView {
  const clientHeight = options.clientHeight ?? 300;
  let top = 0;
  const readScrollHeight = () => {
    const list = el.querySelector<HTMLElement>('[role="list"]');
    const listHeight = list ? Number.parseFloat(list.style.height || '0') || 0 : 0;
    return listHeight;
  };
  const maxTop = () => Math.max(0, readScrollHeight() - clientHeight);
  const write = (value: number): void => {
    const finite = Number.isFinite(value) ? value : 0;
    const next = Math.min(Math.max(0, finite), maxTop());
    if (next === top) return;
    top = next;
    el.dispatchEvent(new Event('scroll'));
  };
  Object.defineProperty(el, 'scrollHeight', { get: readScrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (value: number) => write(value),
    configurable: true,
  });
  Object.defineProperty(el, 'scrollTo', {
    value: (arg: { top?: number } | number) => {
      const next = typeof arg === 'number' ? arg : (arg.top ?? top);
      write(next);
    },
    configurable: true,
  });
  return {
    el,
    scrollHeight: readScrollHeight,
    maxScrollTop: maxTop,
    setScrollTop: write,
  };
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
  await nextTick();
}

function menuItems(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

async function openRowActionMenu(child: VueWrapper, rowId: string): Promise<void> {
  await child
    .find(`[data-row-id="${rowId}"] button[aria-label="More message actions"]`)
    .trigger('click');
  await settle();
}

async function chooseRowAction(child: VueWrapper, rowId: string, labelPart: string): Promise<void> {
  await openRowActionMenu(child, rowId);
  const item = menuItems().find((entry) => (entry.textContent ?? '').includes(labelPart));
  expect(item, `row menu item ${labelPart}`).toBeDefined();
  (item as HTMLElement).click();
  await settle();
}

/** Bounded promise/tick wait for a render condition (never wall-clock). */
async function settleUntil(predicate: () => boolean, maxPasses = 20): Promise<void> {
  for (let pass = 0; pass < maxPasses; pass += 1) {
    await settle();
    if (predicate()) return;
  }
}

interface MountedReal {
  app: ReturnType<typeof mount>;
  child: VueWrapper;
  pinia: Pinia;
  rowUi: ReturnType<typeof useChatRowUiStore>;
  scrollerEl: HTMLElement;
  view: VirtualScrollerView;
  turns: TurnVM[];
  rows: Row[];
}

async function mountRealTimeline(
  options: {
    count?: number;
    pinia?: Pinia;
    prefix?: string;
    clientHeight?: number;
    /** Only create a row for ordinals where the predicate is true (threshold fixtures). */
    rowsFor?: (ordinal: number) => boolean;
    mutate?: (turns: TurnVM[], rows: Row[]) => void;
  } = {},
): Promise<MountedReal> {
  const count = options.count ?? VIRTUALIZE_THRESHOLD + 10;
  const data = makeManyTurns(count, options.prefix ?? 'row', options.rowsFor);
  if (options.mutate) options.mutate(data.turns, data.rows);
  mocks.chat.rows = data.rows;
  mocks.chat.turns = data.turns;
  const pinia = options.pinia ?? createPinia();
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(ChatTimeline as Component) },
    attachTo: document.body,
  });
  const child = app.findComponent(ChatTimeline) as unknown as VueWrapper;
  const rowUi = useChatRowUiStore(pinia);
  const rowUiValue = rowUi as unknown as MountedReal['rowUi'];
  const scrollerEl = child.find('[role="log"]').element as HTMLElement;
  const view = defineVirtualScroller(scrollerEl, { clientHeight: options.clientHeight ?? 300 });
  await settle();
  await settle();
  return { app, child, pinia, rowUi: rowUiValue, scrollerEl, view, ...data };
}

function dialogQuery(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"]');
}

function dialogButtons(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'));
}

function virtualizerOf(child: MountedReal['child']) {
  const internal = (
    child.vm as unknown as { $?: { setupState?: Record<string, unknown> } }
  ).$;
  const state = internal?.setupState;
  if (!state) return null;
  const raw = state.virtualizer;
  const value = raw && typeof raw === 'object' && 'value' in raw ? (raw as { value: unknown }).value : raw;
  return (value as {
    options: Record<string, unknown>;
    measure: (options?: unknown) => void;
    measureElement: (node: Element | null) => void;
    getTotalSize: () => number;
  } | null) ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView;
  Object.assign(mocks.chat, {
    activeChatId: 'c1',
    loading: false,
    isGenerating: false,
    turns: [],
    rows: [],
    images: [],
    hasMoreRows: false,
    olderRowsLoading: false,
    resyncing: false,
    error: null,
    actionError: null,
    rowErrors: {},
    saving: {},
    sendSeq: 0,
    canContinue: false,
    canGenerateReply: false,
    greetingVariants: [],
    greetingIndex: 0,
    party: null,
    loadOlderRows: vi.fn(async () => []),
    resyncChat: vi.fn(async () => null),
    nextVariantIndex: vi.fn(() => null),
    selectVariant: vi.fn(async () => true),
    removeVariant: vi.fn(async () => true),
    updateRow: vi.fn(async () => null),
    deleteRow: vi.fn(async () => true),
    moveRow: vi.fn(async () => null),
    branchFrom: vi.fn(async () => null),
    setGreetingIndex: vi.fn(async () => true),
    regeneratePrimary: vi.fn(async () => ({ ok: true })),
    regenerateParty: vi.fn(async () => ({ ok: true })),
    regenerateTurn: vi.fn(async () => ({ ok: true })),
    generateReply: vi.fn(async () => ({ ok: true })),
    continueTail: vi.fn(async () => ({ ok: true })),
    deleteRowsRange: vi.fn(async () => true),
  });
  mocks.route.query = {};
  vi.stubGlobal('IntersectionObserver', NoopIntersectionObserver);
});

afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ChatTimeline real row UI survival', () => {
  it('keeps far-row inline edit draft/error/base revision across scroll and timeline remount', async () => {
    const mounted = await mountRealTimeline({ count: 70 });
    const { child, view, rowUi } = mounted;

    const editButton = child.find('[data-row-id="row-70"] button[aria-label="Edit message"]');
    expect(editButton.exists()).toBe(true);
    await editButton.trigger('click');
    await settle();

    expect(rowUi.rowEntry('c1', 'row-70')?.edit).toEqual({
      draft: 'Message row-70',
      baseRevision: 5,
      error: null,
    });
    const textarea = child.find('[data-row-id="row-70"] textarea[aria-label="Edit message text"]');
    expect(textarea.exists()).toBe(true);
    expect((textarea.element as HTMLTextAreaElement).value).toBe('Message row-70');

    await textarea.setValue('Edited far draft');
    await settle();
    expect(rowUi.rowEntry('c1', 'row-70')?.edit?.draft).toBe('Edited far draft');

    // Scroll far away from row-70 (turn 70): the edit pins it into the virtual
    // window at its core position (last index) instead of unmounting it.
    view.setScrollTop(0);
    await settle();
    const pinnedRow = child.find('[data-row-id="row-70"]');
    expect(pinnedRow.exists()).toBe(true);
    const wrapper = pinnedRow.element.closest('[role="listitem"]');
    expect(wrapper?.getAttribute('data-index')).toBe('69');
    expect((wrapper as HTMLElement).style.transform).toContain('translateY(');
    const pinnedTextarea = child.find('[data-row-id="row-70"] textarea[aria-label="Edit message text"]');
    expect((pinnedTextarea.element as HTMLTextAreaElement).value).toBe('Edited far draft');

    // Save failure keeps the editor and its inline error in the store.
    mocks.chat.updateRow = vi.fn(async () => {
      mocks.chat.rowErrors = { ...mocks.chat.rowErrors, 'row-70': 'Edit conflict' };
      return null;
    });
    await child.find('[data-row-id="row-70"] button[data-focus-field="edit-save"]').trigger('click');
    await settle();
    expect(rowUi.rowEntry('c1', 'row-70')?.edit?.error).toBe('Edit conflict');
    expect(child.find('[data-row-id="row-70"] [role="alert"]').text()).toContain('Edit conflict');

    // Remount the timeline with the same store: draft/error survive.
    mounted.app.unmount();
    const remounted = await mountRealTimeline({ count: 70, pinia: mounted.pinia });
    expect(remounted.rowUi.rowEntry('c1', 'row-70')?.edit?.error).toBe('Edit conflict');
    const remountedTextarea = remounted.child.find(
      '[data-row-id="row-70"] textarea[aria-label="Edit message text"]',
    );
    expect(remountedTextarea.exists()).toBe(true);
    expect((remountedTextarea.element as HTMLTextAreaElement).value).toBe('Edited far draft');
    expect(remounted.child.find('[data-row-id="row-70"] [role="alert"]').text()).toContain(
      'Edit conflict',
    );

    // The row revision changed externally while unmounted: saving is blocked
    // until the user keeps their text (rebase) or discards it.
    const revised = mocks.chat.rows.map((row: Row) =>
      row.id === 'row-70' ? { ...row, revision: 9 } : row,
    );
    mocks.chat.rows = revised;
    mocks.chat.turns = mocks.chat.turns.map((turn: TurnVM) =>
      turn.key === 'turn-70'
        ? {
            ...turn,
            rows: turn.rows.map((row) => (row.id === 'row-70' ? { ...row, revision: 9 } : row)),
            tailRows: turn.tailRows.map((row) =>
              row.id === 'row-70' ? { ...row, revision: 9 } : row,
            ),
          }
        : turn,
    );
    await settle();
    mocks.chat.updateRow = vi.fn(async () => ({ ...revised[69] }));
    const save = () =>
      remounted.child.find('[data-row-id="row-70"] button[data-focus-field="edit-save"]');
    expect(save().attributes('disabled')).toBeDefined();
    expect(
      remounted.child.find('[data-row-id="row-70"] button[data-focus-field="edit-discard"]').exists(),
    ).toBe(true);
    await remounted.child
      .find('[data-row-id="row-70"] button[data-focus-field="edit-rebase"]')
      .trigger('click');
    await settle();
    await save().trigger('click');
    await settle();
    expect(mocks.chat.updateRow).toHaveBeenCalledWith('row-70', 'Edited far draft', 9);
    expect(remounted.rowUi.rowEntry('c1', 'row-70')).toBeNull();
    expect(
      remounted.child.find('[data-row-id="row-70"] textarea[aria-label="Edit message text"]').exists(),
    ).toBe(false);
  });

  it('hosts one move/delete confirm dialog that survives scroll and keeps busy/error state', async () => {
    const mounted = await mountRealTimeline({ count: 70 });
    const { child, view, rowUi } = mounted;

    await chooseRowAction(child, 'row-70', 'Delete message');
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(dialogQuery()?.textContent).toContain('Delete this message?');

    // Scroll far away: the confirm state pins row-70 and the host keeps the
    // single open dialog alive.
    view.setScrollTop(0);
    await settle();
    expect(child.find('[data-row-id="row-70"]').exists()).toBe(true);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(rowUi.activeRowConfirm('c1')?.rowId).toBe('row-70');

    // Delete failure keeps the dialog open with the inline error.
    mocks.chat.deleteRow = vi.fn(async () => {
      mocks.chat.rowErrors = { ...mocks.chat.rowErrors, 'row-70': 'Delete failed' };
      return false;
    });
    dialogQuery()!.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await settle();
    expect(dialogQuery()).not.toBeNull();
    expect(dialogQuery()!.querySelector('[role="alert"]')?.textContent).toContain('Delete failed');
    expect(rowUi.rowConfirm('c1', 'row-70')?.busy).toBe(false);
    expect(rowUi.rowConfirm('c1', 'row-70')?.error).toBe('Delete failed');

    dialogQuery()!.querySelector<HTMLButtonElement>('[data-confirm-dialog-cancel]')!.click();
    await settle();
    expect(dialogQuery()).toBeNull();
    expect(rowUi.activeRowConfirm('c1')).toBeNull();
    expect(child.find('[data-row-id="row-70"]').exists()).toBe(false);

    // Return to row-70 (unpinned confirm removal unmounted it at the top) and
    // open the move dialog.
    view.setScrollTop(view.maxScrollTop());
    await settle();
    await chooseRowAction(child, 'row-70', 'Move message');
    expect(dialogQuery()?.textContent).toContain('Move message');
    rowUi.setRowConfirmDestination('c1', 'row-70', 'end');
    await settle();
    let resolveMove!: (row: Row | null) => void;
    mocks.chat.moveRow = vi.fn(
      () =>
        new Promise<Row | null>((resolve) => {
          resolveMove = resolve;
        }),
    );
    const moveButton = dialogButtons().find((button) => button.textContent?.trim() === 'Move');
    expect(moveButton).toBeDefined();
    moveButton!.click();
    await nextTick();
    expect(rowUi.rowConfirm('c1', 'row-70')?.busy).toBe(true);
    expect(dialogQuery()).not.toBeNull();
    const cancelButton = dialogButtons().find((button) => button.textContent?.trim() === 'Cancel');
    expect(cancelButton?.disabled).toBe(true);
    mocks.chat.rowErrors = { ...mocks.chat.rowErrors, 'row-70': 'Move failed' };
    resolveMove(null);
    await settle();
    expect(dialogQuery()!.querySelector('[role="alert"]')?.textContent).toContain('Move failed');
    expect(rowUi.rowConfirm('c1', 'row-70')?.busy).toBe(false);
    expect(rowUi.rowConfirm('c1', 'row-70')?.error).toBe('Move failed');

    mocks.chat.moveRow = vi.fn(async () => ({ ...mocks.chat.rows[69] }));
    dialogButtons().find((button) => button.textContent?.trim() === 'Move')!.click();
    await settle();
    expect(dialogQuery()).toBeNull();
    expect(rowUi.activeRowConfirm('c1')).toBeNull();

    // Delete success clears the row state; only the focus may be back on the row already.
    mocks.chat.deleteRow = vi.fn(async () => true);
    await chooseRowAction(child, 'row-70', 'Delete message');
    dialogQuery()!.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await settle();
    expect(dialogQuery()).toBeNull();
    const { focused: _, ...left } = rowUi.rowEntry('c1', 'row-70') ?? {};
    expect([{}, { edit: null, confirm: null, popovers: {}, copyFeedback: '', inlineError: '' }]).toContainEqual(left);
  });

  it('deletes everything after a message, and keeps the dialog open when the server refuses', async () => {
    const { child, rowUi } = await mountRealTimeline({ count: 70 });
    await chooseRowAction(child, 'row-68', 'Delete everything after this');
    expect(dialogQuery()?.textContent).toContain('Deletes the 2 messages after this one.');
    const confirm = () =>
      dialogQuery()!.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();

    mocks.chat.deleteRowsRange = vi.fn(async () => {
      mocks.chat.error = { message: 'The chat has grown' };
      return false;
    });
    confirm();
    await settle();
    expect(dialogQuery()!.querySelector('[role="alert"]')?.textContent).toContain('The chat has grown');

    mocks.chat.deleteRowsRange = vi.fn(async () => true);
    confirm();
    await settle();
    expect(mocks.chat.deleteRowsRange).toHaveBeenCalledWith(['row-69', 'row-70']);
    expect(dialogQuery()).toBeNull();
    expect(rowUi.activeRowConfirm('c1')).toBeNull();

    await openRowActionMenu(child, 'row-70');
    expect(menuItems().some((item) => item.textContent?.includes('Delete everything after'))).toBe(false);
  });

  it('pins a row with an active row-UI marker or open dropdown so it survives far-away scroll', async () => {
    const mounted = await mountRealTimeline({ count: 70 });
    const { child, view, rowUi } = mounted;

    // Dropdown open markers pin the row through the store contract.
    const dropdowns = child.findAllComponents({ name: 'DropdownMenu' });
    const rowDropdown = dropdowns.find((component) =>
      (component.element as HTMLElement | undefined)?.closest('[data-row-id="row-70"]'),
    );
    expect(rowDropdown).toBeDefined();
    rowDropdown!.vm.$emit('update:open', true);
    await settle();
    expect(rowUi.rowEntry('c1', 'row-70')?.popovers.actions).toBe(true);

    // Generic row popover markers (e.g., hidden badges) pin the same way.
    rowUi.setRowPopover('c1', 'row-70', 'details', true);
    await settle();
    expect(rowUi.rowEntry('c1', 'row-70')?.popovers.details).toBe(true);

    view.setScrollTop(0);
    await settle();
    // Pinned: still mounted far from the viewport.
    expect(child.find('[data-row-id="row-70"]').exists()).toBe(true);
    expect(rowUi.activeRowIds('c1')).toContain('row-70');

    rowDropdown!.vm.$emit('update:open', false);
    await settle();
    expect(rowUi.rowEntry('c1', 'row-70')?.popovers.actions).toBeUndefined();
    // Still pinned by the remaining row-UI marker.
    expect(child.find('[data-row-id="row-70"]').exists()).toBe(true);

    // Closing the marker releases its pin; focus still pins while inside.
    rowUi.setRowPopover('c1', 'row-70', 'details', false);
    await settle();
    expect(rowUi.rowEntry('c1', 'row-70')?.popovers.details).toBeUndefined();
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body) active.blur();
    await settle();
    await settle();
    expect(rowUi.focusContext('c1')).toBeNull();
    expect(child.find('[data-row-id="row-70"]').exists()).toBe(false);
  });

  it('keeps TurnActions feedback, greeting error, and LiveStageRow copy feedback durable', async () => {
    const restoreClipboard = stubClipboard(vi.fn(async () => undefined));
    const mounted = await mountRealTimeline({
      count: 70,
      mutate: (turns) => {
        const last = turns[turns.length - 1] as TurnVM;
        const greetingRow = makeRow({
          id: 'row-greeting',
          position: 1000,
          origin: 'greeting',
          turn_ordinal: 70,
        });
        turns[turns.length - 1] = {
          ...last,
          boundary: greetingRow,
          rows: [greetingRow],
          tailRows: [],
          liveStages: [makeStage({ id: 'stage-70' })],
        };
        mocks.chat.greetingVariants = ['g1', 'g2'];
        mocks.chat.greetingIndex = 0;
        mocks.chat.setGreetingIndex = vi.fn(async () => false);
        mocks.chat.error = { message: 'Greeting not found' };
      },
    });
    const { child, view, rowUi } = mounted;
    void restoreClipboard;
    // Copy feedback uses a 2s store timer; keep it deterministic instead of
    // letting wall-clock time under full-suite load expire the pin mid-test.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // TurnActions copy feedback lives in the turn store entry.
      await child
        .find('[data-turn-key="turn-70"] button[aria-label="More turn actions"]')
        .trigger('click');
      await settle();
      const copyTurnItem = menuItems().find((entry) =>
        (entry.textContent ?? '').includes('Copy turn text'),
      );
      expect(copyTurnItem).toBeDefined();
      (copyTurnItem as HTMLElement).click();
      await settle();
      expect(rowUi.turnEntry('c1', 'turn-70')?.actionFeedback).toBe('Turn copied');
      expect(child.find('[data-turn-key="turn-70"]').text()).toContain('Turn copied');

      // Greeting error persists in the store even when the turn unmounts.
      await child
        .find('[data-turn-key="turn-70"] button[aria-label="Next greeting"]')
        .trigger('click');
      await settle();
      expect(rowUi.turnEntry('c1', 'turn-70')?.greetingError).toBe('Greeting not found');
      expect(child.find('[data-turn-key="turn-70"] [role="alert"]').text()).toContain(
        'Greeting not found',
      );

      // LiveStageRow copy feedback uses the store timer/text and pins its turn.
      const copyCode = child
        .findAll('[data-stage-id="stage-70"] button')
        .find((button) => button.text().includes('Copy code'));
      expect(copyCode).toBeDefined();
      await copyCode!.trigger('click');
      await settle();
      expect(rowUi.stageCopyFeedback('c1', 'stage-70')).toBe('Code copied');
      expect(child.find('[data-stage-id="stage-70"]').text()).toContain('Code copied');

      // Scroll far away: the live-stage copy feedback pins turn-70.
      view.setScrollTop(0);
      await settle();
      expect(child.find('[data-turn-key="turn-70"]').exists()).toBe(true);
      expect(child.find('[data-stage-id="stage-70"]').text()).toContain('Code copied');

      // Greeting error + action feedback also survive when turn-70 finally
      // unmounts after its live-stage copy pin is cleared.
      rowUi.clearStageCopyFeedback('c1', 'stage-70');
      await settle();
      expect(child.find('[data-turn-key="turn-70"]').exists()).toBe(false);
      expect(rowUi.turnEntry('c1', 'turn-70')?.greetingError).toBe('Greeting not found');
      expect(rowUi.turnEntry('c1', 'turn-70')?.actionFeedback).toBe('Turn copied');

      view.setScrollTop(view.maxScrollTop());
      await settle();
      expect(child.find('[data-turn-key="turn-70"]').text()).toContain('Greeting not found');
      expect(child.find('[data-turn-key="turn-70"]').text()).toContain('Turn copied');
    } finally {
      vi.useRealTimers();
    }
  });

  it('captures focus and restores it across a threshold remount when still relevant', async () => {
    const mounted = await mountRealTimeline({
      count: VIRTUALIZE_THRESHOLD + 1,
      rowsFor: (ordinal) => ordinal === 60,
    });
    const { child, scrollerEl, view, rowUi } = mounted;
    // Focus an action button on row-60 (rendered in the virtual tail window).
    const copyButton = child.find('[data-row-id="row-60"] button[aria-label="More message actions"]');
    expect(copyButton.exists()).toBe(true);
    (copyButton.element as HTMLElement).focus();
    await settle();
    expect(document.activeElement).toBe(copyButton.element);
    expect(rowUi.focusContext('c1')?.rowId).toBe('row-60');

    // Cross 61 -> 60: the virtual list is replaced by the plain list; row-60
    // remounts and focus restores to the same field. (The sparse fixture only
    // attaches a row to turn 60, so removing the empty turn 61 leaves rows as-is.)
    mocks.chat.turns = mocks.chat.turns.slice(0, -1);
    await settleUntil(() => {
      if (!child.find('[data-chat-timeline-list="plain"]').exists()) return false;
      const restored = child.find(
        '[data-row-id="row-60"] button[aria-label="More message actions"]',
      );
      return restored.exists() && document.activeElement === restored.element;
    });
    expect(child.find('[data-chat-timeline-list="plain"]').exists()).toBe(true);
    const restoredButton = child.find(
      '[data-row-id="row-60"] button[aria-label="More message actions"]',
    );
    expect(restoredButton.exists()).toBe(true);
    expect(document.activeElement).toBe(restoredButton.element);
    expect(rowUi.focusContext('c1')?.rowId).toBe('row-60');

    // Intentional focus elsewhere is never stolen: focus an external control
    // while a captured context exists; the timeline clears the context.
    const external = document.createElement('button');
    document.body.appendChild(external);
    external.focus();
    await settle();
    expect(rowUi.focusContext('c1')).toBeNull();
    external.remove();
    void scrollerEl;
    void view;
  });

  it('captures and restores inline edit focus/draft across a threshold remount', async () => {
    const mounted = await mountRealTimeline({
      count: VIRTUALIZE_THRESHOLD + 1,
      rowsFor: (ordinal) => ordinal === 60,
    });
    const { child, rowUi } = mounted;
    await child.find('[data-row-id="row-60"] button[aria-label="Edit message"]').trigger('click');
    await settle();
    const textarea = child.find('[data-row-id="row-60"] textarea[aria-label="Edit message text"]');
    expect(textarea.exists()).toBe(true);
    expect(document.activeElement).toBe(textarea.element);
    await textarea.setValue('Threshold draft');
    await settle();

    mocks.chat.turns = mocks.chat.turns.slice(0, -1);
    await settleUntil(() => {
      if (!child.find('[data-chat-timeline-list="plain"]').exists()) return false;
      const restored = child.find('[data-row-id="row-60"] textarea[aria-label="Edit message text"]');
      return restored.exists() && document.activeElement === restored.element;
    });
    expect(child.find('[data-chat-timeline-list="plain"]').exists()).toBe(true);
    const restoredTextarea = child.find('[data-row-id="row-60"] textarea[aria-label="Edit message text"]');
    expect(restoredTextarea.exists()).toBe(true);
    expect((restoredTextarea.element as HTMLTextAreaElement).value).toBe('Threshold draft');
    expect(document.activeElement).toBe(restoredTextarea.element);
    expect(rowUi.rowEntry('c1', 'row-60')?.edit?.draft).toBe('Threshold draft');
  });

  it('refreshes virtualizer measurements after edit toggle/pin changes without per-token churn', async () => {
    // The virtualizer defers sync measurement during active scrolling; happy-dom
    // does not deliver real layout observations. Settle the synthetic initial
    // scroll using its public debounce clock before measuring row edits.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const offsetDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.getAttribute('role') === 'listitem') {
          return this.querySelector('[data-row-id="row-10"] textarea') ? 260 : 160;
        }
        return 0;
      },
    });
    try {
      const mounted = await mountRealTimeline({ count: 70 });
      const { child, rowUi } = mounted;
      await vi.advanceTimersByTimeAsync(150);
      await settle();
      const virtualizer = virtualizerOf(child);
      expect(virtualizer).not.toBeNull();
      const measureSpy = vi.spyOn(virtualizer!, 'measure');
      const measureElementSpy = vi.spyOn(virtualizer!, 'measureElement');
      const beforeHeight = virtualizer!.getTotalSize();

      // Open edit on a far row via the store (pin changes range + row height).
      rowUi.beginEdit('c1', 'row-10', { text: 'Message row-10', baseRevision: 5 });
      await settle();
      await settle();
      expect(child.find('[data-row-id="row-10"] textarea').exists()).toBe(true);
      expect(measureSpy).toHaveBeenCalled();
      expect(measureElementSpy).toHaveBeenCalled();
      expect(virtualizer!.getTotalSize()).toBeGreaterThan(beforeHeight);
      expect(
        (child.find('[data-row-id="row-10"]').element.closest('[role="listitem"]') as HTMLElement)
          .style.transform,
      ).toContain('translateY(');

      // Streaming/token churn (new stable turn projection, no row UI change)
      // does not trigger the row-UI measurement refresh (no extra
      // virtualizer.measure call and no store structural bump).
      measureSpy.mockClear();
      const versionBefore = rowUi.structureVersion;
      const turns = mocks.chat.turns.map((turn: TurnVM, index: number) =>
        index === mocks.chat.turns.length - 1
          ? { ...turn, rows: [...turn.rows], tailRows: [...turn.tailRows] }
          : turn,
      );
      mocks.chat.turns = turns;
      await settle();
      expect(rowUi.structureVersion).toBe(versionBefore);
      expect(measureSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      if (offsetDescriptor) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetDescriptor);
      else delete (HTMLElement.prototype as unknown as { offsetHeight?: unknown }).offsetHeight;
    }
  });
});
