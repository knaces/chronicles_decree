// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import type { Component } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import { VIRTUALIZE_THRESHOLD } from '@/composables/scroll';
import type { ImageRow, Row, TurnVM } from '@/stores';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  route: null as any,
  afterEach: null as null | ((to: unknown, from: unknown, failure?: unknown) => void),
  turnCardRenders: [] as Array<{ key: string; turn: unknown; images: unknown }>,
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

vi.mock('../TurnCard.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'TurnCard',
      props: ['turn', 'images', 'selectionMode', 'selectedIds'],
      emits: ['toggle-select'],
      setup(props, { emit }) {
        return () => {
          const turn = props.turn as TurnVM;
          mocks.turnCardRenders.push({ key: turn.key, turn, images: props.images });
          const rows = Array.isArray(turn.rows) ? turn.rows : [];
          return h(
            'div',
            {
              role: 'group',
              'aria-label': `Turn ${turn.turnOrdinal}`,
              'data-turn-key': turn.key,
              'data-turn-ordinal': String(turn.turnOrdinal),
              'data-boundary-id': turn.boundary ? turn.boundary.id : undefined,
            },
            [
              h(
                'span',
                { 'data-card-images': '' },
                Array.isArray(props.images) ? (props.images as unknown[]).length : 0,
              ),
              ...rows.map((row) => h('span', { 'data-row-id': row.id })),
              h(
                'button',
                {
                  type: 'button',
                  'data-test-toggle': '',
                  onClick: () =>
                    emit('toggle-select', rows[0] ? rows[0].id : 'row-none'),
                },
                'toggle',
              ),
            ],
          );
        };
      },
    }),
  };
});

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
    images: [] as unknown[],
    hasMoreRows: false,
    olderRowsLoading: false,
    resyncing: false,
    error: null as { message: string } | null,
    actionError: null as { message: string; code?: string } | null,
    sendSeq: 0,
    loadOlderRows: vi.fn(async () => []),
    resyncChat: vi.fn(async () => null),
    nextVariantIndex: vi.fn(() => null as number | null),
    selectVariant: vi.fn(async () => true),
  });
  mocks.chat = chat;
  const { useChatRowUiStore } = await import('@/stores/chatRowUi');
  return { useChatStore: () => chat, useChatRowUiStore };
});

import ChatTimeline from '../ChatTimeline.vue';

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
    revision: 1,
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

function makeImage(overrides: Partial<ImageRow> & { id: string; position: number }): ImageRow {
  return {
    status: 'ready',
    origin: 'scene',
    prompt: `Prompt ${overrides.id}`,
    anchor_turn_id: null,
    cfg: 0,
    error: '',
    focus: '',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: '',
    provider: '',
    revision: 1,
    seed: 0,
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    short_id: 'picture-1',
    tags: [],
    width: 512,
    created_at: TIMESTAMP,
    ...overrides,
  } as ImageRow;
}

class NoopIntersectionObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

const originalScrollIntoView = Element.prototype.scrollIntoView;
const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
let scrollIntoViewSpy: ReturnType<typeof vi.fn>;

function mountTimeline(props: Record<string, unknown> = {}) {
  const liveProps = reactive({
    selectionMode: false,
    selectedIds: [] as string[],
    ...props,
  });
  const pinia = createPinia();
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(ChatTimeline as Component, liveProps as never) },
    attachTo: document.body,
  });
  const child = app.findComponent(ChatTimeline);
  return { app, child, props: liveProps, pinia };
}

function defineScroller(
  el: Element,
  options: {
    scrollHeight?: number | (() => number);
    clientHeight?: number;
    scrollTop?: number;
  },
): void {
  const height = options.scrollHeight ?? 1000;
  Object.defineProperty(el, 'scrollHeight', {
    get: typeof height === 'function' ? height : () => height,
    configurable: true,
  });
  Object.defineProperty(el, 'clientHeight', {
    value: options.clientHeight ?? 300,
    configurable: true,
  });
  Object.defineProperty(el, 'scrollTop', {
    value: options.scrollTop ?? 0,
    writable: true,
    configurable: true,
  });
}

function jumpButton(child: ReturnType<typeof mountTimeline>['child']) {
  return child.find('button[aria-label^="Jump to latest messages"]');
}

/** Scrolled away from the tail with nothing new below: a plain jump, no count. */
function expectNothingNew(child: ReturnType<typeof mountTimeline>['child']): void {
  expect(jumpButton(child).attributes('aria-label')).toBe('Jump to latest messages');
}

function renderedImageCount(root: HTMLElement): number {
  return Array.from(root.querySelectorAll('[data-card-images]')).reduce(
    (sum, node) => sum + Number(node.textContent ?? '0'),
    0,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  scrollIntoViewSpy = vi.fn();
  Element.prototype.scrollIntoView =
    scrollIntoViewSpy as unknown as typeof Element.prototype.scrollIntoView;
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
    sendSeq: 0,
    loadOlderRows: vi.fn(async () => []),
    resyncChat: vi.fn(async () => null),
    nextVariantIndex: vi.fn(() => null),
    selectVariant: vi.fn(async () => true),
  });
  mocks.route.query = {};
  mocks.turnCardRenders.length = 0;
  vi.stubGlobal('IntersectionObserver', NoopIntersectionObserver);
});

afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
  Element.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
}

function makeManyTurns(
  count: number,
  options: { startOrdinal?: number; prefix?: string } = {},
): { turns: TurnVM[]; rows: Row[] } {
  const startOrdinal = options.startOrdinal ?? 1;
  const prefix = options.prefix ?? 'row';
  const rows: Row[] = [];
  const turns: TurnVM[] = [];
  for (let i = 0; i < count; i++) {
    const ordinal = startOrdinal + i;
    const row = makeRow({ id: `${prefix}-${ordinal}`, position: ordinal });
    rows.push(row);
    turns.push(
      makeTurn(`turn-${ordinal}`, [row], {
        turnOrdinal: ordinal,
        isTail: i === count - 1,
      }),
    );
  }
  return { turns, rows };
}

interface VirtualScrollerView {
  el: HTMLElement;
  scrollHeight: () => number;
  maxScrollTop: () => number;
  setScrollTop: (value: number) => void;
}

/**
 * Layout-less happy-dom stand-in for a virtualized scroll element: derived
 * scrollHeight from the virtual list's inline height, browser-like scrollTop
 * clamping, and synchronous scroll notifications when the offset changes.
 */
function defineVirtualScroller(
  el: HTMLElement,
  options: { clientHeight?: number; headerHeight?: number } = {},
): VirtualScrollerView {
  const clientHeight = options.clientHeight ?? 300;
  const headerHeight = options.headerHeight ?? 0;
  let top = 0;
  const readScrollHeight = () => {
    const list = el.querySelector<HTMLElement>('[role="list"]');
    const listHeight = list ? Number.parseFloat(list.style.height || '0') || 0 : 0;
    return headerHeight + listHeight;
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
    setScrollTop: (value: number) => write(value),
  };
}

interface LongTimelineOptions {
  count: number;
  query?: Record<string, unknown>;
  hasMoreRows?: boolean;
  startOrdinal?: number;
  prefix?: string;
  headerHeight?: number;
  viewportHeight?: number;
  props?: Record<string, unknown>;
}

async function mountLongTimeline(options: LongTimelineOptions) {
  const viewportHeight = options.viewportHeight ?? 300;
  // happy-dom has no layout engine; supply the viewport height before attach
  // (and keep it for prototype reads); the per-element override below adds
  // scrollHeight + scroll notifications.
  const heightSpy = vi
    .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
    .mockReturnValue(viewportHeight);
  const data = makeManyTurns(options.count, {
    startOrdinal: options.startOrdinal ?? 1,
    prefix: options.prefix ?? 'row',
  });
  mocks.chat.rows = data.rows;
  mocks.chat.turns = data.turns;
  mocks.chat.hasMoreRows = options.hasMoreRows ?? false;
  if (options.query) mocks.route.query = options.query;
  const mounted = mountTimeline(options.props ?? {});
  const scrollerEl = mounted.child.find('[role="log"]').element as HTMLElement;
  const view = defineVirtualScroller(scrollerEl, {
    clientHeight: viewportHeight,
    headerHeight: options.headerHeight ?? 0,
  });
  await settle();
  await settle();
  return { ...mounted, scrollerEl, view, heightSpy, ...data };
}

function rectOf(top: number, bottom: number, left = 0, right = 500): DOMRect {
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return { top, bottom, left, right, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

function stubElementRects(compute: (el: Element) => DOMRect | null): void {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return compute(this) ?? rectOf(0, 0, 0, 0);
  } as typeof Element.prototype.getBoundingClientRect;
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  disconnected = false;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  observe(el: Element): void {
    if (!this.observed.includes(el)) this.observed.push(el);
  }
  unobserve(el: Element): void {
    this.observed = this.observed.filter((target) => target !== el);
  }
  disconnect(): void {
    this.disconnected = true;
  }
  trigger(): void {
    const entries = this.observed.map(
      (target) => ({ target, contentRect: target.getBoundingClientRect() }) as unknown as ResizeObserverEntry,
    );
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

function stubResizeObserver(): typeof MockResizeObserver {
  MockResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  return MockResizeObserver;
}

function triggerResizeObservers(): void {
  for (const instance of MockResizeObserver.instances) {
    if (!instance.disconnected) instance.trigger();
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function virtualizerOf(
  child: ReturnType<typeof mountTimeline>['child'],
): {
  options: {
    scrollMargin?: number;
    count?: number;
    getItemKey?: unknown;
    estimateSize?: unknown;
  };
  setOptions: (options: unknown) => void;
  scrollToIndex: (index: number, options?: unknown) => void;
} | null {
  const internal = (
    child.vm as unknown as {
      $?: { setupState?: Record<string, unknown> };
    }
  ).$;
  const state = internal?.setupState;
  if (!state) return null;
  const raw = state.virtualizer;
  const value =
    raw && typeof raw === 'object' && 'value' in raw
      ? (raw as { value: unknown }).value
      : raw;
  return (value as ReturnType<typeof virtualizerOf>) ?? null;
}

interface FontsStub {
  fonts: {
    ready: Promise<void>;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
  };
  resolveReady: () => void;
  triggerLoadingDone: () => void;
  restore: () => void;
}

function stubDocumentFonts(): FontsStub {
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const listeners: Array<() => void> = [];
  const fonts = {
    ready,
    addEventListener: vi.fn((type: string, callback: () => void) => {
      if (type === 'loadingdone') listeners.push(callback);
    }),
    removeEventListener: vi.fn((type: string, callback: () => void) => {
      if (type !== 'loadingdone') return;
      const index = listeners.indexOf(callback);
      if (index >= 0) listeners.splice(index, 1);
    }),
  };
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
  return {
    fonts,
    resolveReady: () => resolveReady(),
    triggerLoadingDone: () => {
      for (const listener of listeners.slice()) listener();
    },
    restore: () => {
      if (original) Object.defineProperty(document, 'fonts', original);
      else delete (document as unknown as { fonts?: unknown }).fonts;
    },
  };
}

function defineClampedScroller(
  el: HTMLElement,
  readHeight: () => number,
  clientHeight = 300,
) {
  let top = 0;
  const maxTop = () => Math.max(0, readHeight() - clientHeight);
  const write = (value: number): void => {
    const finite = Number.isFinite(value) ? value : 0;
    const next = Math.min(Math.max(0, finite), maxTop());
    if (next === top) return;
    top = next;
    el.dispatchEvent(new Event('scroll'));
  };
  Object.defineProperty(el, 'scrollHeight', { get: readHeight, configurable: true });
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
    scrollHeight: readHeight,
    maxScrollTop: maxTop,
    setScrollTop: write,
    getScrollTop: () => top,
  };
}

function stubReducedMotion(isReduced: () => boolean): () => void {
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? isReduced() : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
  return () => {
    if (original) Object.defineProperty(window, 'matchMedia', original);
    else delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  };
}

interface HybridTimelineOptions {
  count: number;
  query?: Record<string, unknown>;
  plainHeight: number | (() => number);
  clientHeight?: number;
  startOrdinal?: number;
  props?: Record<string, unknown>;
}

async function mountHybridTimeline(options: HybridTimelineOptions) {
  const clientHeight = options.clientHeight ?? 300;
  const data = makeManyTurns(options.count, { startOrdinal: options.startOrdinal ?? 1 });
  mocks.chat.rows = data.rows;
  mocks.chat.turns = data.turns;
  if (options.query) mocks.route.query = options.query;
  const mounted = mountTimeline(options.props ?? {});
  const scrollerEl = mounted.child.find('[role="log"]').element as HTMLElement;
  const readHeight = (): number => {
    const virtualListEl = scrollerEl.querySelector<HTMLElement>('[data-chat-timeline-list="virtual"]');
    if (virtualListEl) return Number.parseFloat(virtualListEl.style.height || '0') || 0;
    return typeof options.plainHeight === 'function' ? options.plainHeight() : options.plainHeight;
  };
  const view = defineClampedScroller(scrollerEl, readHeight, clientHeight);
  await settle();
  await settle();
  return { ...mounted, scrollerEl, view, ...data };
}

function stage(text: string) {
  return {
    id: 'stage-1',
    jobId: 'job-1',
    kind: 'main',
    state: 'streaming' as const,
    role: 'assistant',
    memberId: null,
    position: null,
    text,
    reasoning: '',
    error: null,
    code: null,
    provisional: true as const,
    author: 'Assistant',
    origin: '',
    phase: 'reply',
    index: 0,
  };
}

describe('ChatTimeline scroll owner', () => {
  it('exposes a labelled chat log with aria-live off and no aria-busy (live tails own busy)', async () => {
    const { child } = mountTimeline();
    await flushPromises();
    const log = child.find('[role="log"]');
    expect(log.exists()).toBe(true);
    expect(log.attributes('aria-label')).toBe('Chat history');
    expect(log.attributes('aria-live')).toBe('off');
    expect(log.attributes('aria-busy')).toBeUndefined();

    mocks.chat.isGenerating = true;
    await nextTick();
    expect(log.attributes('aria-busy')).toBeUndefined();

    mocks.chat.isGenerating = false;
    await nextTick();
    expect(log.attributes('aria-busy')).toBeUndefined();
  });

  it('bottom-aligns short turn lists in both list paths without implicit log live announcements', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    const plain = mountTimeline();
    await flushPromises();
    const scroller = plain.child.find('[data-chat-timeline-scroller]');
    expect(scroller.classes()).toContain('flex-col');
    expect(scroller.classes()).toContain('overflow-y-auto');
    expect(scroller.attributes('aria-live')).toBe('off');
    const plainList = plain.child.find('[data-chat-timeline-list="plain"]');
    expect(plainList.exists()).toBe(true);
    expect(plainList.attributes('data-bottom-align')).toBeUndefined();
    expect(plainList.classes()).toContain('mt-auto');
    expect(plainList.classes()).toContain('shrink-0');

    const virtual = await mountLongTimeline({ count: VIRTUALIZE_THRESHOLD + 1 });
    const virtualList = virtual.child.find('[data-chat-timeline-list="virtual"]');
    expect(virtualList.exists()).toBe(true);
    expect(virtualList.attributes('data-bottom-align')).toBeUndefined();
    expect(virtualList.classes()).toContain('mt-auto');
    expect(virtualList.classes()).toContain('shrink-0');
    expect(virtual.child.find('[data-chat-timeline-scroller]').classes()).toContain('flex-col');
  });

  it('preserves the anchor on older-image prepends and counts only new tail images', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    const tailImage = makeImage({ id: 'img-tail', position: 10, anchor_turn_id: 'row-1' });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    mocks.chat.images = [tailImage];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    const el = scroller.element as HTMLElement;
    defineScroller(el, {
      scrollHeight: () => 1000 + renderedImageCount(el) * 100,
      clientHeight: 300,
      scrollTop: 100,
    });
    await scroller.trigger('scroll');
    expectNothingNew(child);

    // Older history page prepended (position below the previous minimum):
    // anchor preserved and never counted as new below.
    const olderImage = makeImage({ id: 'img-old', position: 2, anchor_turn_id: 'row-1' });
    mocks.chat.images = [olderImage, tailImage];
    await settle();
    expectNothingNew(child);
    expect(el.scrollTop).toBe(200);

    // New tail image after the prepend counts as one new-below item while unpinned.
    const newerImage = makeImage({ id: 'img-new', position: 20, anchor_turn_id: 'row-1' });
    mocks.chat.images = [olderImage, tailImage, newerImage];
    await settle();
    const pill = child.find('button[aria-label="Jump to latest messages (1 new)"]');
    expect(pill.exists()).toBe(true);
    expect(el.scrollTop).toBe(200);
  });

  it('keeps pinned bottom on older-image prepends and follows new tail images while pinned', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    const tailImage = makeImage({ id: 'img-tail', position: 10, anchor_turn_id: 'row-1' });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    mocks.chat.images = [tailImage];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    const el = scroller.element as HTMLElement;
    defineScroller(el, {
      scrollHeight: () => 1000 + renderedImageCount(el) * 100,
      clientHeight: 300,
      scrollTop: 800,
    });
    await scroller.trigger('scroll');
    expect(jumpButton(child).exists()).toBe(false);

    const olderImage = makeImage({ id: 'img-old', position: 2, anchor_turn_id: 'row-1' });
    mocks.chat.images = [olderImage, tailImage];
    await settle();
    expect(jumpButton(child).exists()).toBe(false);
    expect(el.scrollTop).toBe(900);

    const newerImage = makeImage({ id: 'img-new', position: 20, anchor_turn_id: 'row-1' });
    mocks.chat.images = [olderImage, tailImage, newerImage];
    await settle();
    expect(jumpButton(child).exists()).toBe(false);
    expect(el.scrollTop).toBe(1300);
  });

  it('grows the jump pill count while unpinned and jumps to bottom on click', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    defineScroller(scroller.element, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    await scroller.trigger('scroll');
    expectNothingNew(child);

    const row2 = makeRow({ id: 'row-2', position: 2 });
    mocks.chat.rows = [row1, row2];
    mocks.chat.turns = [makeTurn('turn-1', [row1], { isTail: false }), makeTurn('turn-2', [row2])];
    await nextTick();
    await nextTick();

    const pill = child.find('button[aria-label="Jump to latest messages (1 new)"]');
    expect(pill.exists()).toBe(true);
    expect(pill.text()).toContain('Jump to latest');
    expect(pill.text()).toContain('1');

    await pill.trigger('click');
    await nextTick();
    await flushPromises();
    expect(jumpButton(child).exists()).toBe(false);
    expect((scroller.element as HTMLElement).scrollTop).toBe(1000);
  });

  it('keeps the reader position through a live retraction and counts subsequent growth once', async () => {
    const row = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row];
    mocks.chat.turns = [makeTurn('turn-1', [row])];
    const { child } = mountTimeline();
    await flushPromises();
    const scroller = child.find('[role="log"]');
    defineScroller(scroller.element, { scrollHeight: 1000, clientHeight: 300, scrollTop: 250 });
    await scroller.trigger('scroll');

    const setStage = async (text: string) => {
      const stage = { id: 'stage-1', jobId: 'job-1', state: 'streaming', text } as never;
      mocks.chat.turns = [makeTurn('turn-1', [row], { liveStages: [stage], hasLive: true })];
      await nextTick();
      await nextTick();
    };
    await setStage('streamed reply');
    expect(child.find('button[aria-label="Jump to latest messages (1 new)"]').exists()).toBe(true);
    await setStage('stream');
    expectNothingNew(child);
    await setStage('stream retry');
    await setStage('stream retry grows');
    expect(child.find('button[aria-label="Jump to latest messages (1 new)"]').exists()).toBe(true);
    expect((scroller.element as HTMLElement).scrollTop).toBe(250);
  });

  it('keeps the jump pill across split commit updates (rows commit before the live retreat)', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    defineScroller(scroller.element, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    await scroller.trigger('scroll');
    await nextTick();
    expectNothingNew(child);

    // Unpinned live growth raises the pill with one provisional item.
    const stage = { id: 'stage-1', jobId: 'job-1', state: 'streaming', text: 'streamed reply' } as never;
    mocks.chat.turns = [makeTurn('turn-1', [row1], { liveStages: [stage], hasLive: true })];
    await nextTick();
    await nextTick();
    expect(child.find('button[aria-label="Jump to latest messages (1 new)"]').exists()).toBe(true);

    // Rows projection commits first while the live stage is still projected.
    const row2 = makeRow({ id: 'row-2', position: 2 });
    mocks.chat.rows = [row1, row2];
    mocks.chat.turns = [
      makeTurn('turn-1', [row1, row2], { liveStages: [stage], hasLive: true }),
    ];
    await nextTick();
    await nextTick();
    expect(child.find('button[aria-label="Jump to latest messages (1 new)"]').exists()).toBe(true);

    // Deferred live retreat (the separate live projection update) keeps the
    // committed count and the pill; only the provisional item merges away.
    mocks.chat.turns = [makeTurn('turn-1', [row1, row2])];
    await nextTick();
    await nextTick();
    const pill = child.find('button[aria-label="Jump to latest messages (1 new)"]');
    expect(pill.exists()).toBe(true);

    await pill.trigger('click');
    await nextTick();
    await flushPromises();
    expect(jumpButton(child).exists()).toBe(false);
    expect((scroller.element as HTMLElement).scrollTop).toBe(1000);
  });

  it('re-pins and hides the jump pill when sendSeq bumps', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    defineScroller(scroller.element, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    await scroller.trigger('scroll');

    const row2 = makeRow({ id: 'row-2', position: 2 });
    mocks.chat.rows = [row1, row2];
    mocks.chat.turns = [makeTurn('turn-1', [row1], { isTail: false }), makeTurn('turn-2', [row2])];
    await nextTick();
    await nextTick();
    expect(jumpButton(child).exists()).toBe(true);

    mocks.chat.sendSeq = 1;
    await nextTick();
    await flushPromises();
    expect(jumpButton(child).exists()).toBe(false);
    expect((scroller.element as HTMLElement).scrollTop).toBe(1000);
  });

  it('keeps the bottom on a height-only resize before observer delivery', async () => {
    const row = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row];
    mocks.chat.turns = [makeTurn('turn-1', [row])];
    const { child } = mountTimeline();
    await settle();
    const log = child.get('[role="log"]');
    const scroll = async (clientHeight: number, scrollTop: number) => {
      defineScroller(log.element, { scrollHeight: 1200, clientHeight, scrollTop });
      await log.trigger('scroll');
    };
    await scroll(500, 700);
    await scroll(250, 700);
    expect(jumpButton(child).exists()).toBe(false);
    await scroll(250, 350);
    await scroll(350, 350);
    expect(jumpButton(child).exists()).toBe(true);
    expect((log.element as HTMLElement).scrollTop).toBe(350);
  });

  it.each([30, 80])('keeps following when a taller viewport clamps the offset and content grows by %i', async (growth) => {
    const row = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row];
    mocks.chat.turns = [makeTurn('turn-1', [row])];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    defineScroller(scroller.element, { scrollHeight: 1000, clientHeight: 280, scrollTop: 720 });
    await scroller.trigger('scroll');
    expect(jumpButton(child).exists()).toBe(false);

    // Sending empties the composer: the viewport is 20px taller, the browser
    // moves the offset to 700, and the sent message lands before the event.
    defineScroller(scroller.element, {
      scrollHeight: 1000 + growth,
      clientHeight: 300,
      scrollTop: 700,
    });
    await scroller.trigger('scroll');
    expect(jumpButton(child).exists()).toBe(false);

    defineScroller(scroller.element, { scrollHeight: 1100, clientHeight: 300, scrollTop: 600 });
    await scroller.trigger('scroll');
    expect(jumpButton(child).exists()).toBe(true);
  });

  it('keeps pinning through late layout growth echoes and still unpins on a genuine upward scroll', async () => {
    const { child } = mountTimeline();
    await settle();
    const scrollerEl = child.find('[role="log"]').element as HTMLElement;
    let scrollHeight = 207;
    const view = defineClampedScroller(scrollerEl, () => scrollHeight, 207);
    await settle();

    // Hydrated rows arrive after the empty mount: the pinned follow lands on
    // the pre-growth bottom.
    const row1 = makeRow({ id: 'row-1', position: 1 });
    scrollHeight = 313;
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    await settle();
    expect(scrollerEl.scrollTop).toBe(106);
    expect(jumpButton(child).exists()).toBe(false);

    // Late layout growth (e.g. the turn action bar mounting) raises scrollHeight
    // without a content change; the queued programmatic scroll echo still
    // reports the pre-growth bottom.
    scrollHeight = 385;
    scrollerEl.dispatchEvent(new Event('scroll'));
    await settle();
    expect(scrollerEl.scrollTop).toBe(178);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(jumpButton(child).exists()).toBe(false);

    // A genuine upward scroll still unpins immediately.
    view.setScrollTop(40);
    await settle();
    expect(scrollerEl.scrollTop).toBe(40);
    expectNothingNew(child);

    // Unpinned content growth counts below and raises the pill.
    const row2 = makeRow({ id: 'row-2', position: 2 });
    scrollHeight = 500;
    mocks.chat.rows = [row1, row2];
    mocks.chat.turns = [
      makeTurn('turn-1', [row1], { isTail: false }),
      makeTurn('turn-2', [row2]),
    ];
    await settle();
    expect(child.find('button[aria-label="Jump to latest messages (1 new)"]').exists()).toBe(true);
    expect(scrollerEl.scrollTop).toBe(40);
  });

  it('follows pure layout growth from the ResizeObserver while pinned and never fights an unpinned scroll', async () => {
    stubResizeObserver();
    const { child } = mountTimeline();
    await settle();
    const scrollerEl = child.find('[role="log"]').element as HTMLElement;
    let scrollHeight = 207;
    const view = defineClampedScroller(scrollerEl, () => scrollHeight, 207);
    await settle();

    const row1 = makeRow({ id: 'row-1', position: 1 });
    scrollHeight = 313;
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    await settle();
    expect(scrollerEl.scrollTop).toBe(106);
    expect(jumpButton(child).exists()).toBe(false);

    // Late layout growth with no scroll event at all: the observer follows
    // the new bottom and an idempotent observation leaves it there.
    scrollHeight = 385;
    triggerResizeObservers();
    await settle();
    expect(scrollerEl.scrollTop).toBe(178);
    expect(jumpButton(child).exists()).toBe(false);
    triggerResizeObservers();
    await settle();
    expect(scrollerEl.scrollTop).toBe(178);

    // After an upward scroll unpins the view, later layout growth must not
    // re-pin it or move the offset.
    view.setScrollTop(40);
    await settle();
    expectNothingNew(child);
    scrollHeight = 500;
    triggerResizeObservers();
    await settle();
    expect(scrollerEl.scrollTop).toBe(40);
    expectNothingNew(child);
  });

  it('announces a missing route target with a load-older action and clears when present', async () => {
    mocks.route.query = { turn: 'nonexistent-turn' };
    mocks.chat.hasMoreRows = true;
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1], { turnOrdinal: 1 })];
    const { child } = mountTimeline();
    await flushPromises();
    await nextTick();

    const notice = child
      .findAll('[role="status"]')
      .find((node) => node.text().includes('nonexistent-turn'));
    expect(notice).toBeDefined();
    expect(notice!.text()).toContain(
      'The requested position (nonexistent-turn) is not in the loaded history.',
    );
    const loadOlder = notice!.findAll('button').find((button) => button.text().includes('Load older messages'));
    expect(loadOlder).toBeDefined();
    expect(loadOlder!.classes()).toContain('touch-target');
    await loadOlder!.trigger('click');
    await flushPromises();
    expect(mocks.chat.loadOlderRows).toHaveBeenCalledTimes(1);

    mocks.route.query = {};
    await nextTick();
    await flushPromises();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);

    mocks.route.query = { turn: '1' };
    await nextTick();
    await flushPromises();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);
    expect(scrollIntoViewSpy).toHaveBeenCalled();

    // Asking for the turn already in the address goes there again.
    scrollIntoViewSpy.mockClear();
    mocks.afterEach?.(null, null, { type: 16 });
    await flushPromises();
    expect(scrollIntoViewSpy).toHaveBeenCalled();
  });

  it('loads older history and preserves the anchor scrollTop', async () => {
    mocks.chat.hasMoreRows = true;
    let scrollHeight = 1000;
    mocks.chat.loadOlderRows = vi.fn(async () => {
      scrollHeight = 1200;
      return [];
    });
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    defineScroller(scroller.element, {
      scrollHeight: () => scrollHeight,
      clientHeight: 300,
      scrollTop: 100,
    });
    const loadButton = child
      .findAll('button')
      .find((button) => button.text().trim() === 'Load older messages');
    expect(loadButton).toBeDefined();
    await loadButton!.trigger('click');
    await flushPromises();
    await nextTick();

    expect(mocks.chat.loadOlderRows).toHaveBeenCalledTimes(1);
    expect((scroller.element as HTMLElement).scrollTop).toBe(300);
    expect(jumpButton(child).exists()).toBe(false);
  });

  it('does not pill on prepends and counts only appended tail content afterwards', async () => {
    const row1 = makeRow({ id: 'row-1', position: 2 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    const { child } = mountTimeline();
    await flushPromises();

    const scroller = child.find('[role="log"]');
    defineScroller(scroller.element, { scrollHeight: 1000, clientHeight: 300, scrollTop: 100 });
    await scroller.trigger('scroll');

    const older = makeRow({ id: 'row-0', position: 1 });
    mocks.chat.rows = [older, row1];
    mocks.chat.turns = [
      makeTurn('turn-0', [older], { isTail: false }),
      makeTurn('turn-1', [row1]),
    ];
    await nextTick();
    await nextTick();
    expectNothingNew(child);

    const row2 = makeRow({ id: 'row-2', position: 3 });
    mocks.chat.rows = [older, row1, row2];
    mocks.chat.turns = [
      makeTurn('turn-0', [older], { isTail: false }),
      makeTurn('turn-1', [row1], { isTail: false }),
      makeTurn('turn-2', [row2]),
    ];
    await nextTick();
    await nextTick();
    expect(child.find('button[aria-label="Jump to latest messages (1 new)"]').exists()).toBe(true);
  });

  it('shows the empty state text when the chat has no turns', async () => {
    const { child } = mountTimeline();
    await flushPromises();
    expect(child.text()).toContain(
      'No messages yet. Send a message below to start the conversation.',
    );
  });

  it('emits toggle-select from row messages only while selection mode is active', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];

    const inactive = mountTimeline({ selectionMode: false });
    await flushPromises();
    await inactive.child.find('[data-test-toggle]').trigger('click');
    expect(inactive.child.emitted('toggle-select')).toBeUndefined();

    const active = mountTimeline({ selectionMode: true, selectedIds: ['row-1'] });
    await flushPromises();
    await active.child.find('[data-test-toggle]').trigger('click');
    expect(active.child.emitted('toggle-select')).toEqual([['row-1']]);
  });
});

describe('ChatTimeline long-history virtualization', () => {
  it('keeps the plain DOM list at the threshold with list semantics on every turn wrapper', async () => {
    const { turns, rows } = makeManyTurns(VIRTUALIZE_THRESHOLD);
    mocks.chat.turns = turns;
    mocks.chat.rows = rows;
    const { child } = mountTimeline();
    await flushPromises();

    const list = child.find('[role="list"]');
    expect(list.exists()).toBe(true);
    expect(list.attributes('aria-label')).toBe('Turns');
    expect((list.element as HTMLElement).style.height).toBe('');
    expect(child.findAll('[data-test-toggle]')).toHaveLength(VIRTUALIZE_THRESHOLD);

    const wrappers = child.findAll('[role="listitem"]');
    expect(wrappers).toHaveLength(VIRTUALIZE_THRESHOLD);
    expect(wrappers[0]!.attributes('data-index')).toBe('0');
    expect(wrappers[0]!.attributes('data-turn-index')).toBeUndefined();
    expect(wrappers[0]!.attributes('aria-setsize')).toBe(String(VIRTUALIZE_THRESHOLD));
    expect(wrappers[0]!.attributes('aria-posinset')).toBe('1');
    expect(wrappers[wrappers.length - 1]!.attributes('aria-posinset')).toBe(
      String(VIRTUALIZE_THRESHOLD),
    );
    // Existing data anchors remain inside the wrapper for DOM lookups.
    expect(wrappers[0]!.find('[data-turn-key="turn-1"]').exists()).toBe(true);
    expect(child.find('[data-turn-key="turn-60"]').exists()).toBe(true);
  });

  it('virtualizes histories above the threshold with a window of measured rows and aria positions', async () => {
    const count = VIRTUALIZE_THRESHOLD + 1;
    const { child, scrollerEl, view } = await mountLongTimeline({ count });

    const log = child.find('[role="log"]');
    expect(log.exists()).toBe(true);
    expect(log.attributes('aria-busy')).toBeUndefined();
    expect(child.findAll('[role="log"]')).toHaveLength(1);

    const virtualList = child.find('[role="list"]');
    expect(virtualList.exists()).toBe(true);
    expect(virtualList.attributes('data-chat-timeline-list')).toBe('virtual');
    const listHeight = Number.parseFloat((virtualList.element as HTMLElement).style.height || '0');
    expect(listHeight).toBeGreaterThan(0);

    const toggles = child.findAll('[data-test-toggle]');
    expect(toggles.length).toBeGreaterThan(0);
    expect(toggles.length).toBeLessThan(count);
    const wrappers = child.findAll('[role="listitem"]');
    expect(wrappers.length).toBe(toggles.length);
    for (const wrapper of wrappers) {
      const index = Number(wrapper.attributes('data-index'));
      expect(Number.isInteger(index)).toBe(true);
      expect(wrapper.attributes('data-turn-index')).toBeUndefined();
      expect(wrapper.attributes('aria-setsize')).toBe(String(count));
      expect(wrapper.attributes('aria-posinset')).toBe(String(index + 1));
      const transform = (wrapper.element as HTMLElement).style.transform;
      expect(transform).toContain('translateY(');
      expect(wrapper.find(`[data-turn-key="turn-${index + 1}"]`).exists()).toBe(true);
    }

    // Pinned on mount: the window is the tail of the history, not its head.
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(child.find('[data-turn-key="turn-61"]').exists()).toBe(true);
    expect(child.find('[data-turn-key="turn-1"]').exists()).toBe(false);
    expect(child.findAll('[role="listitem"]').some((node) => node.attributes('aria-posinset') === '61')).toBe(true);
  });

  it('stays pinned on pinned growth, counts new content after unpinning, and re-pins on jump/send', async () => {
    const mounted = await mountLongTimeline({ count: VIRTUALIZE_THRESHOLD + 10 });
    const { child, scrollerEl, view } = mounted;
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(child.find('[data-turn-key="turn-70"]').exists()).toBe(true);

    // Pinned growth: a new turn follows the bottom without raising the pill.
    const pinnedAppend = makeManyTurns(1, { startOrdinal: 71 });
    mocks.chat.rows = [...mocks.chat.rows, ...pinnedAppend.rows];
    mocks.chat.turns = [...mocks.chat.turns, ...pinnedAppend.turns];
    await settle();
    expect(jumpButton(child).exists()).toBe(false);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(child.find('[data-turn-key="turn-71"]').exists()).toBe(true);

    // Upward scroll unpins immediately and counts appended tail content.
    view.setScrollTop(400);
    await settle();
    expect(scrollerEl.scrollTop).toBe(400);
    expect(child.find('[data-turn-key="turn-71"]').exists()).toBe(false);
    const unpinnedAppend = makeManyTurns(1, { startOrdinal: 72 });
    mocks.chat.rows = [...mocks.chat.rows, ...unpinnedAppend.rows];
    mocks.chat.turns = [...mocks.chat.turns, ...unpinnedAppend.turns];
    await settle();
    expect(scrollerEl.scrollTop).toBe(400);
    expect(child.find('[data-turn-key="turn-72"]').exists()).toBe(false);
    const pill = child.find('button[aria-label="Jump to latest messages (1 new)"]');
    expect(pill.exists()).toBe(true);

    // Jump pill re-pins to the virtualized tail.
    await pill.trigger('click');
    await settle();
    expect(jumpButton(child).exists()).toBe(false);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(child.find('[data-turn-key="turn-72"]').exists()).toBe(true);

    // sendSeq re-pins a second unpinned window.
    view.setScrollTop(400);
    await settle();
    const secondAppend = makeManyTurns(1, { startOrdinal: 73 });
    mocks.chat.rows = [...mocks.chat.rows, ...secondAppend.rows];
    mocks.chat.turns = [...mocks.chat.turns, ...secondAppend.turns];
    await settle();
    expect(jumpButton(child).exists()).toBe(true);
    mocks.chat.sendSeq = 1;
    await settle();
    expect(jumpButton(child).exists()).toBe(false);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(child.find('[data-turn-key="turn-73"]').exists()).toBe(true);
  });

  it('preserves the prepend anchor and counts only subsequent tail appends', async () => {
    const mounted = await mountLongTimeline({
      count: 65,
      startOrdinal: 10,
      hasMoreRows: true,
    });
    const { child, scrollerEl, view } = mounted;
    view.setScrollTop(500);
    await settle();
    expect(scrollerEl.scrollTop).toBe(500);
    const beforeHeight = view.scrollHeight();

    const older = makeManyTurns(2, { startOrdinal: 8, prefix: 'older' });
    mocks.chat.loadOlderRows = vi.fn(async () => {
      mocks.chat.rows = [...older.rows, ...mocks.chat.rows];
      mocks.chat.turns = [...older.turns, ...mocks.chat.turns];
      return older.rows;
    });
    const loadButton = child
      .findAll('button')
      .find((button) => button.text().trim() === 'Load older messages');
    expect(loadButton).toBeDefined();
    await loadButton!.trigger('click');
    await settle();
    await settle();

    expect(mocks.chat.loadOlderRows).toHaveBeenCalledTimes(1);
    const afterHeight = view.scrollHeight();
    expect(afterHeight).toBeGreaterThan(beforeHeight);
    expect(scrollerEl.scrollTop).toBe(500 + (afterHeight - beforeHeight));
    expectNothingNew(child);

    // Appended tail content after a prepend counts as one item, not the prepend.
    const tail = makeManyTurns(1, { startOrdinal: 75 });
    mocks.chat.rows = [...mocks.chat.rows, ...tail.rows];
    mocks.chat.turns = [...mocks.chat.turns, ...tail.turns];
    await settle();
    expect(child.find('button[aria-label="Jump to latest messages (1 new)"]').exists()).toBe(true);
  });

  it('scrolls to an offscreen long-history turn via the virtualizer and highlights it', async () => {
    const mounted = await mountLongTimeline({ count: 100, query: { turn: '50' } });
    const { child, scrollerEl, view } = mounted;

    expect(
      child
        .findAll('[role="status"]')
        .some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);
    expect(scrollerEl.scrollTop).toBeGreaterThan(1000);
    expect(scrollerEl.scrollTop).toBeLessThan(view.maxScrollTop() - 1000);

    const target = child.find('[data-turn-key="turn-50"]');
    expect(target.exists()).toBe(true);
    expect(target.classes()).toContain('chat-target');
    const wrapper = target.element.closest('[role="listitem"]');
    expect(wrapper?.getAttribute('aria-posinset')).toBe('50');
    expect(wrapper?.getAttribute('aria-setsize')).toBe('100');
    // Offscreen ends are not mounted while the target window is active.
    expect(child.find('[data-turn-key="turn-1"]').exists()).toBe(false);
    expect(child.find('[data-turn-key="turn-100"]').exists()).toBe(false);
  });

  it('keeps the missing-target notice and load-older action for a virtualized history', async () => {
    const mounted = await mountLongTimeline({
      count: 80,
      query: { turn: '999' },
      hasMoreRows: true,
    });
    const { child } = mounted;
    const notice = child
      .findAll('[role="status"]')
      .find((node) => node.text().includes('999'));
    expect(notice).toBeDefined();
    expect(notice!.text()).toContain(
      'The requested position (999) is not in the loaded history.',
    );
    const loadOlder = notice!
      .findAll('button')
      .find((button) => button.text().includes('Load older messages'));
    expect(loadOlder).toBeDefined();
    await loadOlder!.trigger('click');
    await flushPromises();
    expect(mocks.chat.loadOlderRows).toHaveBeenCalledTimes(1);
  });

  it('resets virtualized scroll and new-below state on an active chat switch', async () => {
    const mounted = await mountLongTimeline({ count: 70 });
    const { child, scrollerEl, view } = mounted;
    view.setScrollTop(400);
    await settle();
    const extra = makeManyTurns(1, { startOrdinal: 71 });
    mocks.chat.rows = [...mocks.chat.rows, ...extra.rows];
    mocks.chat.turns = [...mocks.chat.turns, ...extra.turns];
    await settle();
    expect(jumpButton(child).exists()).toBe(true);

    const nextChat = makeManyTurns(80, { startOrdinal: 1000 });
    mocks.chat.activeChatId = 'c2';
    mocks.chat.rows = nextChat.rows;
    mocks.chat.turns = nextChat.turns;
    await settle();
    await settle();

    expect(jumpButton(child).exists()).toBe(false);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(child.find('[data-turn-key="turn-1079"]').exists()).toBe(true);
    expect(child.find('[data-turn-key="turn-1000"]').exists()).toBe(false);
  });

  it('keeps the pinned bottom across a resync snapshot replacement', async () => {
    const mounted = await mountLongTimeline({ count: 70 });
    const { child, scrollerEl, view } = mounted;
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());

    mocks.chat.resyncing = true;
    await nextTick();
    const snapshot = makeManyTurns(90, { prefix: 'snap' });
    mocks.chat.turns = snapshot.turns;
    mocks.chat.rows = snapshot.rows;
    mocks.chat.resyncing = false;
    await settle();
    await settle();

    expect(jumpButton(child).exists()).toBe(false);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(child.find('[data-turn-key="turn-90"]').exists()).toBe(true);
  });
});

describe('ChatTimeline prepends, options, and cleanup', () => {
  it('gates concurrent loadOlder + image prepend + tail same flush: no early pill, appended content counted once on settle', async () => {
    const row1 = makeRow({ id: 'row-1', position: 2 });
    const tailImage = makeImage({ id: 'img-tail', position: 10, anchor_turn_id: 'row-1' });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    mocks.chat.images = [tailImage];
    mocks.chat.hasMoreRows = true;
    const pendingLoad = deferred();
    mocks.chat.loadOlderRows = vi.fn(async () => {
      await pendingLoad.promise;
      const older = makeRow({ id: 'row-0', position: 1 });
      mocks.chat.rows = [older, ...mocks.chat.rows];
      mocks.chat.turns = [makeTurn('turn-0', [older], { isTail: false }), ...mocks.chat.turns];
      return [older];
    });
    const { child } = mountTimeline();
    await flushPromises();
    const scroller = child.find('[role="log"]');
    const el = scroller.element as HTMLElement;
    defineScroller(el, {
      scrollHeight: () => 1000 + renderedImageCount(el) * 100,
      clientHeight: 300,
      scrollTop: 200,
    });
    await scroller.trigger('scroll');
    expect(el.scrollTop).toBe(200);

    const loadButton = child
      .findAll('button')
      .find((button) => button.text().trim() === 'Load older messages');
    await loadButton!.trigger('click');
    await nextTick();
    expectNothingNew(child);

    // Concurrent image prepend + tail image + appended tail row in one flush.
    const olderImage = makeImage({ id: 'img-old', position: 2, anchor_turn_id: 'row-1' });
    const newerImage = makeImage({ id: 'img-new', position: 20, anchor_turn_id: 'row-1' });
    const tailRow = makeRow({ id: 'row-tail', position: 3 });
    mocks.chat.images = [olderImage, tailImage, newerImage];
    mocks.chat.rows = [row1, tailRow];
    mocks.chat.turns = [
      makeTurn('turn-1', [row1], { isTail: false }),
      makeTurn('turn-tail', [tailRow]),
    ];
    await settle();
    // Image op settled out of order while loadOlder is still pending: gate stays
    // active, so neither the prepended images nor the tail row raise the pill.
    expectNothingNew(child);
    expect(el.scrollTop).toBe(400);

    pendingLoad.resolve();
    await settle();
    await settle();
    expect(mocks.chat.loadOlderRows).toHaveBeenCalledTimes(1);
    // Settle at refcount 0: one appended row + one appended image count once.
    const pill = child.find('button[aria-label="Jump to latest messages (2 new)"]');
    expect(pill.exists()).toBe(true);
    expect(child.find('button[aria-label="Jump to latest messages (3 new)"]').exists()).toBe(false);
    expect(el.scrollTop).toBe(400);
  });

  it('ignores neutral added images without scrolling, counting, or advancing the tail key', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    const tailImage = makeImage({ id: 'img-tail', position: 10, anchor_turn_id: 'row-1' });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    mocks.chat.images = [tailImage];
    const { child } = mountTimeline();
    await flushPromises();
    const scroller = child.find('[role="log"]');
    const el = scroller.element as HTMLElement;
    defineScroller(el, {
      scrollHeight: () => 1000 + renderedImageCount(el) * 100,
      clientHeight: 300,
      scrollTop: 100,
    });
    await scroller.trigger('scroll');
    expectNothingNew(child);

    const neutral = makeImage({ id: 'img-neutral', position: 10, anchor_turn_id: 'row-1' });
    mocks.chat.images = [tailImage, neutral];
    await settle();
    expectNothingNew(child);
    expect(el.scrollTop).toBe(100);

    const newerImage = makeImage({ id: 'img-new', position: 20, anchor_turn_id: 'row-1' });
    mocks.chat.images = [tailImage, neutral, newerImage];
    await settle();
    expect(
      child.find('button[aria-label="Jump to latest messages (1 new)"]').exists(),
    ).toBe(true);
    expect(el.scrollTop).toBe(100);
  });

  it('re-applies the captured anchor after measured layout flushes (ResizeObserver) beyond the height fallback', async () => {
    stubResizeObserver();
    let turn1Top = 150;
    let scrollerHeight = 1000;
    stubElementRects((el) => {
      if (el.hasAttribute('data-chat-timeline-scroller')) return rectOf(0, 300, 0, 500);
      if (el.getAttribute('data-turn-key') === 'turn-1') return rectOf(turn1Top, turn1Top + 20);
      return null;
    });
    const row1 = makeRow({ id: 'row-1', position: 2 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1])];
    mocks.chat.hasMoreRows = true;
    const { child } = mountTimeline();
    await flushPromises();
    const scrollerEl = child.find('[role="log"]').element as HTMLElement;
    defineScroller(scrollerEl, {
      scrollHeight: () => scrollerHeight,
      clientHeight: 300,
      scrollTop: 100,
    });
    await child.find('[role="log"]').trigger('scroll');

    mocks.chat.loadOlderRows = vi.fn(async () => {
      turn1Top = 280; // measured shift +130 while height grows by only +100
      scrollerHeight = 1100;
      const older = makeRow({ id: 'row-0', position: 1 });
      mocks.chat.rows = [older, row1];
      mocks.chat.turns = [makeTurn('turn-0', [older], { isTail: false }), makeTurn('turn-1', [row1])];
      return [older];
    });
    const loadButton = child
      .findAll('button')
      .find((button) => button.text().trim() === 'Load older messages');
    await loadButton!.trigger('click');
    await settle();
    // Measured anchor delta (100 + 130) wins over scrollHeight delta (100 + 100).
    expect(scrollerEl.scrollTop).toBe(230);

    // A later ResizeObserver measurement shifts layout again after the prepend
    // operation settled; the anchor guard re-applies the measured delta.
    turn1Top = 330;
    scrollerHeight = 1200;
    triggerResizeObservers();
    await nextTick();
    expect(scrollerEl.scrollTop).toBe(280);
  });

  it('keeps virtualizer options stable across live tokens and hoists getItemKey/estimateSize', async () => {
    const mounted = await mountLongTimeline({ count: VIRTUALIZE_THRESHOLD + 1 });
    await settle();
    const virtualizer = virtualizerOf(mounted.child);
    expect(virtualizer).not.toBeNull();
    const initialOptions = { ...virtualizer!.options };
    expect(initialOptions.count).toBe(VIRTUALIZE_THRESHOLD + 1);
    const setOptionsSpy = vi.spyOn(virtualizer!, 'setOptions');

    // Store-style re-projection: fresh TurnVM + array objects for every turn,
    // only the live tail changes.
    const churned = mounted.turns.map((turn, index) =>
      index === mounted.turns.length - 1
        ? {
            ...turn,
            rows: [...turn.rows],
            tailRows: [...turn.tailRows],
            liveStages: [stage('hello')],
          }
        : {
            ...turn,
            rows: [...turn.rows],
            tailRows: [...turn.tailRows],
            liveStages: [],
          },
    );
    mocks.chat.turns = churned;
    await settle();
    expect(setOptionsSpy).not.toHaveBeenCalled();

    const appended = makeManyTurns(1, { startOrdinal: VIRTUALIZE_THRESHOLD + 2 });
    mocks.chat.rows = [...mounted.rows, ...appended.rows];
    mocks.chat.turns = [...mocks.chat.turns, ...appended.turns];
    await settle();
    expect(setOptionsSpy).toHaveBeenCalled();
    const nextOptions = virtualizer!.options;
    expect(nextOptions.count).toBe(VIRTUALIZE_THRESHOLD + 2);
    expect(nextOptions.getItemKey).toBe(initialOptions.getItemKey);
    expect(nextOptions.estimateSize).toBe(initialOptions.estimateSize);
  });

  it('plain list re-renders only the changed tail row per token and keeps stable image buckets', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    const row2 = makeRow({ id: 'row-2', position: 2 });
    const img1 = makeImage({ id: 'img-1', position: 1, anchor_turn_id: 'row-1' });
    const img2 = makeImage({ id: 'img-2', position: 2, anchor_turn_id: 'row-2' });
    const turn1 = makeTurn('turn-1', [row1], { isTail: false });
    const turn2 = makeTurn('turn-2', [row2], { liveStages: [stage('hel')] });
    mocks.chat.rows = [row1, row2];
    mocks.chat.turns = [turn1, turn2];
    mocks.chat.images = [img1, img2];
    const { child } = mountTimeline();
    await flushPromises();
    await settle();
    const beforeRenders = mocks.turnCardRenders.slice();
    const turn2ImagesBefore = beforeRenders.filter((entry) => entry.key === 'turn-2').at(-1)
      ?.images;
    expect(turn2ImagesBefore).toBeDefined();
    mocks.turnCardRenders.length = 0;

    const projected = [
      { ...turn1, rows: [...turn1.rows], tailRows: [...turn1.tailRows], liveStages: [] },
      {
        ...turn2,
        rows: [...turn2.rows],
        tailRows: [...turn2.tailRows],
        liveStages: [stage('hello')],
      },
    ];
    mocks.chat.turns = projected;
    await nextTick();
    await nextTick();
    expect(mocks.turnCardRenders.map((entry) => entry.key)).toEqual(['turn-2']);
    expect(mocks.turnCardRenders[0]!.images).toBe(turn2ImagesBefore);
    expect(child.find('[data-turn-key="turn-1"]').exists()).toBe(true);

    // Another token keeps the tail image bucket stable and the non-tail row unrendered.
    mocks.turnCardRenders.length = 0;
    mocks.chat.turns = [
      { ...turn1, rows: [...turn1.rows], tailRows: [...turn1.tailRows], liveStages: [] },
      {
        ...turn2,
        rows: [...turn2.rows],
        tailRows: [...turn2.tailRows],
        liveStages: [stage('hello!')],
      },
    ];
    await nextTick();
    await nextTick();
    expect(mocks.turnCardRenders.map((entry) => entry.key)).toEqual(['turn-2']);
    expect(mocks.turnCardRenders[0]!.images).toBe(turn2ImagesBefore);

    // Image identity change regroups and passes the new bucket.
    mocks.turnCardRenders.length = 0;
    const img3 = makeImage({ id: 'img-3', position: 3, anchor_turn_id: 'row-2' });
    mocks.chat.images = [img1, img2, img3];
    await settle();
    const latestTurn2 = mocks.turnCardRenders.filter((entry) => entry.key === 'turn-2').at(-1)!;
    expect(latestTurn2.images).not.toBe(turn2ImagesBefore);
    expect((latestTurn2.images as unknown[]).length).toBe(2);
  });

  it('re-syncs the virtual scroll margin on resize observations and document.fonts changes and cleans up', async () => {
    const ro = stubResizeObserver();
    const fonts = stubDocumentFonts();
    const offsetDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop');
    let headerOffset = 0;
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        return this.getAttribute('data-chat-timeline-list') === 'virtual' ? headerOffset : 0;
      },
    });
    try {
      const mounted = await mountLongTimeline({ count: VIRTUALIZE_THRESHOLD + 1 });
      await settle();
      expect(mounted.child.find('[data-chat-timeline-list="virtual"]').exists()).toBe(true);
      const virtualizer = virtualizerOf(mounted.child);
      expect(virtualizer).not.toBeNull();
      const setOptionsSpy = vi.spyOn(virtualizer!, 'setOptions');
      expect(virtualizer!.options.scrollMargin).toBe(0);

      headerOffset = 48;
      triggerResizeObservers();
      await settle();
      expect(virtualizer!.options.scrollMargin).toBe(48);
      expect(setOptionsSpy).toHaveBeenCalled();

      headerOffset = 72;
      fonts.triggerLoadingDone();
      await settle();
      expect(virtualizer!.options.scrollMargin).toBe(72);

      headerOffset = 96;
      fonts.resolveReady();
      await settle();
      expect(virtualizer!.options.scrollMargin).toBe(96);

      mounted.app.unmount();
      expect(ro.instances.length).toBeGreaterThan(0);
      // The component-level observer (observes the scroller + surrounding
      // elements) disconnects on unmount.
      const componentObservers = ro.instances.filter(
        (instance) => instance.observed.includes(mounted.scrollerEl) && instance.observed.length > 1,
      );
      expect(componentObservers.length).toBeGreaterThan(0);
      expect(componentObservers.every((instance) => instance.disconnected)).toBe(true);
      expect(fonts.fonts.removeEventListener).toHaveBeenCalled();
    } finally {
      if (offsetDescriptor) Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetDescriptor);
      else delete (HTMLElement.prototype as unknown as { offsetTop?: unknown }).offsetTop;
      fonts.restore();
    }
  });
});

describe('ChatTimeline history targets, hydration, and reveal parity', () => {
  it('records the scrolled key only when actually highlighted and resets it on query clear', async () => {
    mocks.route.query = { turn: '999' };
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1], { turnOrdinal: 1 })];
    const { child } = mountTimeline();
    await flushPromises();
    await settle();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('999')),
    ).toBe(true);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Clear then re-issue the same missing query: still not sticky.
    mocks.route.query = {};
    await flushPromises();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);
    mocks.route.query = { turn: '999' };
    await flushPromises();
    await settle();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('999')),
    ).toBe(true);

    mocks.route.query = { turn: '1' };
    await flushPromises();
    await settle();
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    // Clearing the query resets the recorded key, so returning to the same
    // target highlights it again.
    mocks.route.query = {};
    await flushPromises();
    mocks.route.query = { turn: '1' };
    await flushPromises();
    await settle();
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(2);
  });

  it('defers missingTarget while loading/resyncing and retries when rows hydrate inside a turn', async () => {
    mocks.chat.loading = true;
    mocks.route.query = { row: 'row-late' };
    const row1 = makeRow({ id: 'row-1', position: 1 });
    mocks.chat.rows = [row1];
    mocks.chat.turns = [makeTurn('turn-1', [row1], { turnOrdinal: 1 })];
    const { child } = mountTimeline();
    await flushPromises();
    await settle();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    const late = makeRow({ id: 'row-late', position: 2 });
    mocks.chat.rows = [row1, late];
    mocks.chat.turns = [makeTurn('turn-1', [row1, late], { turnOrdinal: 1 })];
    await settle();
    await settle();
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);

    mocks.chat.loading = false;
    mocks.chat.resyncing = true;
    mocks.route.query = { turn: '404' };
    await flushPromises();
    await settle();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('404')),
    ).toBe(false);
    mocks.chat.resyncing = false;
    await flushPromises();
    await settle();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('404')),
    ).toBe(true);
  });

  it('uses center-scroll with reduced-motion-aware reveal behavior for plain and virtual targets', async () => {
    let reduced = false;
    const restoreMatchMedia = stubReducedMotion(() => reduced);
    try {
      mocks.route.query = { turn: '1' };
      const row1 = makeRow({ id: 'row-1', position: 1 });
      mocks.chat.rows = [row1];
      mocks.chat.turns = [makeTurn('turn-1', [row1], { turnOrdinal: 1 })];
      const plain = mountTimeline();
      await flushPromises();
      await settle();
      expect(scrollIntoViewSpy).toHaveBeenCalled();
      expect(scrollIntoViewSpy.mock.calls.at(-1)?.[0]).toMatchObject({
        block: 'center',
        behavior: 'smooth',
      });
      plain.app.unmount();

      reduced = true;
      scrollIntoViewSpy.mockClear();
      const plainReduced = mountTimeline();
      await flushPromises();
      await settle();
      expect(scrollIntoViewSpy.mock.calls.at(-1)?.[0]).toMatchObject({
        block: 'center',
        behavior: 'auto',
      });
      plainReduced.app.unmount();

      reduced = false;
      mocks.route.query = {};
      const virtual = await mountLongTimeline({ count: VIRTUALIZE_THRESHOLD + 1 });
      await settle();
      const virtualizer = virtualizerOf(virtual.child);
      expect(virtualizer).not.toBeNull();
      const scrollToIndexSpy = vi.spyOn(virtualizer!, 'scrollToIndex');
      mocks.route.query = { turn: '30' };
      await settle();
      await settle();
      expect(scrollToIndexSpy).toHaveBeenCalled();
      expect(scrollToIndexSpy.mock.calls.at(-1)?.[1]).toMatchObject({
        align: 'center',
        behavior: 'smooth',
      });
      virtual.app.unmount();

      reduced = true;
      mocks.route.query = {};
      const virtualReduced = await mountLongTimeline({ count: VIRTUALIZE_THRESHOLD + 1 });
      await settle();
      const virtualizerReduced = virtualizerOf(virtualReduced.child);
      expect(virtualizerReduced).not.toBeNull();
      const scrollToIndexReducedSpy = vi.spyOn(virtualizerReduced!, 'scrollToIndex');
      mocks.route.query = { turn: '30' };
      await settle();
      await settle();
      expect(scrollToIndexReducedSpy).toHaveBeenCalled();
      expect(scrollToIndexReducedSpy.mock.calls.at(-1)?.[1]).toMatchObject({
        align: 'center',
        behavior: 'auto',
      });
      virtualReduced.app.unmount();
    } finally {
      restoreMatchMedia();
    }
  });
});

describe('ChatTimeline virtualization threshold crossings', () => {
  it('restores pinned bottom across the 60 -> 61 threshold', async () => {
    const mounted = await mountHybridTimeline({ count: VIRTUALIZE_THRESHOLD, plainHeight: 900 });
    const { child, scrollerEl, view } = mounted;
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    const extra = makeManyTurns(1, { startOrdinal: VIRTUALIZE_THRESHOLD + 1 });
    mocks.chat.rows = [...mounted.rows, ...extra.rows];
    mocks.chat.turns = [...mounted.turns, ...extra.turns];
    await settle();
    await settle();
    expect(child.find('[data-chat-timeline-list="virtual"]').exists()).toBe(true);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(jumpButton(child).exists()).toBe(false);
    expect(child.find('[data-turn-key="turn-61"]').exists()).toBe(true);
  });

  it('restores pinned bottom across the 61 -> 60 threshold', async () => {
    const mounted = await mountHybridTimeline({ count: VIRTUALIZE_THRESHOLD + 1, plainHeight: 900 });
    const { child, scrollerEl, view } = mounted;
    expect(child.find('[data-chat-timeline-list="virtual"]').exists()).toBe(true);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    mocks.chat.rows = mounted.rows.slice(0, -1);
    mocks.chat.turns = mounted.turns.slice(0, -1);
    await settle();
    await settle();
    expect(child.find('[data-chat-timeline-list="plain"]').exists()).toBe(true);
    expect(scrollerEl.scrollTop).toBe(view.maxScrollTop());
    expect(jumpButton(child).exists()).toBe(false);
  });

  it('preserves the visual anchor across an unpinned 60 -> 61 crossing', async () => {
    stubElementRects((el) => {
      if (el.hasAttribute('data-chat-timeline-scroller')) return rectOf(0, 300, 0, 500);
      if (el.getAttribute('data-turn-key') === 'turn-6') {
        const virtualizedNow = document.querySelector('[data-chat-timeline-list="virtual"]') !== null;
        const top = virtualizedNow ? 100 : 60;
        return rectOf(top, top + 40);
      }
      return null;
    });
    const mounted = await mountHybridTimeline({ count: VIRTUALIZE_THRESHOLD, plainHeight: 1000 });
    const { child, scrollerEl } = mounted;
    mounted.view.setScrollTop(200);
    await settle();
    expectNothingNew(child);

    const extra = makeManyTurns(1, { startOrdinal: VIRTUALIZE_THRESHOLD + 1 });
    mocks.chat.rows = [...mounted.rows, ...extra.rows];
    mocks.chat.turns = [...mounted.turns, ...extra.turns];
    await settle();
    await settle();
    expect(child.find('[data-chat-timeline-list="virtual"]').exists()).toBe(true);
    expect(scrollerEl.scrollTop).toBe(240);
  });

  it('preserves the visual anchor across an unpinned 61 -> 60 crossing', async () => {
    const mounted = await mountHybridTimeline({ count: VIRTUALIZE_THRESHOLD + 1, plainHeight: 6000 });
    const { child, scrollerEl, view } = mounted;
    view.setScrollTop(4800);
    await settle();
    await settle();
    const renderedKeys = child
      .findAll('[data-turn-key]')
      .map((wrapper) => wrapper.attributes('data-turn-key'));

    const anchorKey = renderedKeys[Math.floor(renderedKeys.length / 2)]!;
    stubElementRects((el) => {
      if (el.hasAttribute('data-chat-timeline-scroller')) return rectOf(0, 300, 0, 500);
      if (el.getAttribute('data-turn-key') === anchorKey) {
        const virtualizedNow = document.querySelector('[data-chat-timeline-list="virtual"]') !== null;
        const top = virtualizedNow ? 50 : 90;
        return rectOf(top, top + 40);
      }
      return null;
    });
    const beforeTop = scrollerEl.scrollTop;
    expectNothingNew(child);

    mocks.chat.rows = mounted.rows.slice(0, -1);
    mocks.chat.turns = mounted.turns.slice(0, -1);
    await settle();
    await settle();
    expect(child.find('[data-chat-timeline-list="plain"]').exists()).toBe(true);
    expect(scrollerEl.scrollTop).toBe(beforeTop + 40);
  });

  it('re-highlights a target across a threshold crossing or retries when its turn unmounts', async () => {
    mocks.route.query = { turn: '1' };
    const mounted = await mountHybridTimeline({ count: VIRTUALIZE_THRESHOLD, plainHeight: 1000 });
    const { child } = mounted;
    await settle();
    expect(child.find('[data-turn-key="turn-1"]').classes()).toContain('chat-target');
    const extra = makeManyTurns(1, { startOrdinal: VIRTUALIZE_THRESHOLD + 1 });
    mocks.chat.rows = [...mounted.rows, ...extra.rows];
    mocks.chat.turns = [...mounted.turns, ...extra.turns];
    await settle();
    await settle();
    await settle();
    expect(child.find('[data-chat-timeline-list="virtual"]').exists()).toBe(true);
    expect(child.find('[data-turn-key="turn-1"]').exists()).toBe(true);
    expect(child.find('[data-turn-key="turn-1"]').classes()).toContain('chat-target');
  });

  it('retains a deferred row target across a threshold crossing and retries when its row hydrates', async () => {
    mocks.chat.loading = true;
    const mounted = await mountHybridTimeline({
      count: VIRTUALIZE_THRESHOLD + 1,
      plainHeight: 20000,
      query: { row: 'row-late', turn: '50' },
    });
    const { child, scrollerEl } = mounted;
    // Virtual target index is known (turn 50) but the requested row has not
    // hydrated: deferred, no missing notice, no highlight yet.
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Cross down to plain while the row is still missing: pending target kept.
    mocks.chat.rows = mounted.rows.slice(0, -1);
    mocks.chat.turns = mounted.turns.slice(0, -1);
    await settle();
    await settle();
    expect(child.find('[data-chat-timeline-list="plain"]').exists()).toBe(true);
    expect(scrollerEl.scrollTop).toBeLessThanOrEqual(mounted.view.maxScrollTop());
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);

    // Hydrate the row inside the existing turn: the retained target resolves.
    const late = makeRow({ id: 'row-late', position: 52 });
    const turns = mocks.chat.turns as TurnVM[];
    mocks.chat.turns = turns.map((turn) =>
      turn.turnOrdinal === 50
        ? { ...turn, rows: [...turn.rows, late], tailRows: [...turn.tailRows, late] }
        : turn,
    );
    mocks.chat.rows = [...mocks.chat.rows, late];
    await settle();
    await settle();
    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);
    mocks.chat.loading = false;
    await settle();
    expect(
      child.findAll('[role="status"]').some((node) => node.text().includes('is not in the loaded history')),
    ).toBe(false);
  });
});








