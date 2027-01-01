<script setup lang="ts">
// Chat timeline: single scroll owner (never nested vertical scroll in turns,
// media, or reasoning). Pure math lives in composables/scroll.ts. Pinned on
// mount; auto-follow only while pinned; upward scroll unpins immediately;
// sendSeq re-pins; concurrent prepends share a gate refcount, preserve a
// captured visual anchor across measured layout flushes and never raise the
// pill; new-below counting merges live growth into the committed rows; route
// turn/row targets center-scroll with a highlight and a missing-target notice
// gated on chat hydration. Long histories (> VIRTUALIZE_THRESHOLD turns)
// render through one @tanstack/vue-virtual owner attached to the same scroller
// with dynamic measureElement; below the threshold the plain DOM list stays in
// place with stable turn/image props.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { NavigationFailureType, isNavigationFailure, useRouter } from 'vue-router';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/vue-virtual';
import type { Range } from '@tanstack/vue-virtual';
import { useChatRoute } from '@/app/chat-route';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import ReadingWidthHandles from './ReadingWidthHandles.vue';
import { icons } from '@/design/icons';
import { useChatRowUiStore, useChatStore } from '@/stores';
import { rowVariants } from '@/stores/chat-core';
import type { FocusContext, ImageRow, TurnVM } from '@/stores';
import {
  VIRTUAL_TURN_GAP_PX,
  beginPrepend,
  capturePrependAnchor,
  classifyAddedImages,
  classifyRowIdentity,
  createPrependGate,
  endPrepend,
  findTurnIndexByTarget,
  isNearTop,
  isPinnedAtBottom,
  isPrependPending,
  resolvePrependScrollTop,
  settlePrependBaseline,
  shouldVirtualizeTurns,
  snapshotBelowTracker,
  snapshotRowIds,
  tailContentKey,
  tailLiveLength,
  trackNewBelow,
  trackNewBelowGated,
  type BelowTracker,
  type PrependAnchor,
  type PrependGateState,
  type PrependOperation,
} from '@/composables/scroll';
import {
  groupImagesByTurn,
  stabilizeTurns,
  turnImagePartitionKey,
} from './helpers';
import TurnCard from './TurnCard.vue';
import TurnErrorNotice from './TurnErrorNotice.vue';
import ChatRowUiHost from './ChatRowUiHost.vue';

const VIRTUAL_TURN_ESTIMATE_PX = 160;
const VIRTUAL_OVERSCAN = 4;
const VIRTUAL_TARGET_RENDER_TICKS = 3;
const EMPTY_IMAGES: ImageRow[] = [];
const EMPTY_PINNED_INDEXES: number[] = [];

const props = withDefaults(
  defineProps<{
    selectionMode?: boolean;
    selectedIds?: string[];
  }>(),
  {
    selectionMode: false,
    selectedIds: () => [],
  },
);

const emit = defineEmits<{
  'toggle-select': [rowId: string];
}>();

const chat = useChatStore();
const rowUi = useChatRowUiStore();
const { chatRoute } = useChatRoute();
const router = useRouter();

const chatId = computed(() => chat.activeChatId ?? '');

// Native scroll root is intentional: UChatMessages also owns scroll/log state;
// UScrollArea adds an intervening viewport and its scroll event is virtualizer
// state, not a native event. The direct children anchor/measure this timeline.
const scroller = ref<HTMLElement | null>(null);
const topSentinel = ref<HTMLElement | null>(null);
const virtualList = ref<HTMLElement | null>(null);
const pinned = ref(true);
const newBelowCount = ref(0);
const missingTarget = ref<string | null>(null);
const activeTurnKey = ref<string | null>(null);
const scrollMargin = ref(0);
const pendingVirtualTarget = ref<{
  index: number;
  lookup: { row?: string; turn?: string };
  key: string;
} | null>(null);

let tracker: BelowTracker = snapshotBelowTracker(0, 0, 0);
let lastObservedContentKey = '';
let observer: IntersectionObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
const observedMarginEls = new Set<Element>();
let fontsListener: (() => void) | null = null;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;
let highlightedEl: HTMLElement | null = null;
let lastScrolledKey = '';
let unmounted = false;

// --- Prepend gate + anchor guard ---------------------------------------------

let prependGate: PrependGateState = createPrependGate();
let pendingRowBaselineIds: string[] | null = null;
let pendingAppendedImages = 0;
let trackedRowIds: string[] = [];
let activePrependAnchor: ActivePrependAnchor | null = null;
let applyingProgrammaticScroll = false;
let lastProgrammaticScrollTop = -1;
// Last observed scroller metrics: distinguishes a layout-growth scroll echo
// (offset unchanged since our last write/observation while scrollHeight grew)
// from a user scroll that unpins.
let lastObservedScrollTop = -1;
let lastObservedScrollHeight = -1;
let lastObservedClientHeight = -1;

interface ActivePrependAnchor {
  key: string;
  measurable: boolean;
  anchor: PrependAnchor;
}

// Tail image tracking: prepended older-history images never raise the key or
// new-below count and preserve the visual anchor; only new tail images advance
// `tailImageSeq`.
const tailImageSeq = ref(0);
let trackedImageChatId: string | null = null;
let knownImageIds = new Set<string>();

function baselineImageTracking(list: readonly ImageRow[], chatId: string | null): void {
  knownImageIds = new Set(list.map((image) => image.id));
  tailImageSeq.value = list.length;
  trackedImageChatId = chatId;
}

function baselineRowTracking(): void {
  trackedRowIds = snapshotRowIds(rows.value);
}

const turns = computed<TurnVM[]>(() => chat.turns ?? []);
const rows = computed(() => chat.rows ?? []);
// Backgrounds stand behind the messages, and in the Media panel.
const images = computed<ImageRow[]>(() => (chat.images ?? []).filter((image) => !image.background && !image.removed));
const turnsLength = computed(() => turns.value.length);

// Hold stable TurnVM references per key so unchanged rows keep prop identity
// across live tokens (only the changed tail row re-renders).
let stableTurnByKey = new Map<string, TurnVM>();
let stableTurnsList: TurnVM[] = [];
const stableTurns = computed<TurnVM[]>(() => {
  const next = turns.value;
  const { list, byKey } = stabilizeTurns(stableTurnByKey, next);
  let identical = list.length === stableTurnsList.length;
  if (identical) {
    for (let index = 0; index < list.length; index += 1) {
      if (list[index] !== stableTurnsList[index]) {
        identical = false;
        break;
      }
    }
  }
  stableTurnByKey = byKey;
  if (!identical) stableTurnsList = list;
  return stableTurnsList;
});

// Image buckets regroup only when the image list identity or the turn
// partition changes, never per live token.
let groupedImagesSource: readonly ImageRow[] | null = null;
let groupedImagesPartition = '';
let groupedImages: Record<string, ImageRow[]> = {};
const imagesByTurn = computed(() => {
  const list = images.value;
  const partition = turnImagePartitionKey(turns.value);
  if (groupedImagesSource !== list || groupedImagesPartition !== partition) {
    groupedImages = groupImagesByTurn(list, turns.value);
    groupedImagesSource = list;
    groupedImagesPartition = partition;
  }
  return groupedImages;
});

const virtualized = computed(() => shouldVirtualizeTurns(turnsLength.value));

baselineImageTracking(
  images.value,
  typeof chat.activeChatId === 'string' ? chat.activeChatId : null,
);
baselineRowTracking();

// --- Active-row pinning (store markers -> virtual range) ---------------------

const activeRowIds = computed(() => rowUi.activeRowIds(chatId.value));
const activeTurnKeys = computed(() => rowUi.activeTurnKeys(chatId.value));

/**
 * Pinned turn indexes: active rows resolved through the current turn
 * projection plus active turn-key markers (popovers, focus, pending greeting).
 * A pinned row far from the viewport is still rendered at its core position.
 */
const pinnedTurnIndexes = computed<number[]>(() => {
  const list = stableTurns.value;
  if (list.length === 0) return EMPTY_PINNED_INDEXES;
  const indexes = new Set<number>();
  const turnKeys = activeTurnKeys.value;
  if (turnKeys.length > 0) {
    const wantedKeys = new Set(turnKeys);
    for (let index = 0; index < list.length; index += 1) {
      const turn = list[index];
      if (turn && wantedKeys.has(turn.key)) indexes.add(index);
    }
  }
  const rowIds = activeRowIds.value;
  if (rowIds.length > 0) {
    const wantedRows = new Set(rowIds);
    for (let index = 0; index < list.length; index += 1) {
      if (indexes.has(index)) continue;
      const turn = list[index];
      if (!turn) continue;
      for (const row of turn.rows) {
        if (wantedRows.has(row.id)) {
          indexes.add(index);
          break;
        }
      }
    }
  }
  return indexes.size === 0 ? EMPTY_PINNED_INDEXES : [...indexes].sort((a, b) => a - b);
});

const pinnedSignature = computed(() => pinnedTurnIndexes.value.join(','));

function mergePinnedRange(range: Range, pinned: readonly number[]): number[] {
  const base = defaultRangeExtractor(range);
  if (pinned.length === 0) return base;
  const merged = new Set<number>(base);
  for (const index of pinned) {
    if (index >= 0 && index < range.count) merged.add(index);
  }
  return [...merged].sort((a, b) => a - b);
}

// A new rangeExtractor identity per pinned signature invalidates the
// virtualizer's memoized virtual index list and calls setOptions; unrelated
// live token churn keeps the same signature and the same function identity.
const pinnedRangeExtractor = computed<(range: Range) => number[]>(() => {
  const signature = pinnedSignature.value;
  if (signature === '') return (range: Range) => mergePinnedRange(range, EMPTY_PINNED_INDEXES);
  return (range: Range) => mergePinnedRange(range, pinnedTurnIndexes.value);
});

// --- Virtualizer options (stable closures; recompute only on scalars) --------

const getScrollerElement = (): HTMLElement | null => scroller.value;
const estimateTurnSize = (): number => VIRTUAL_TURN_ESTIMATE_PX;
const getTurnKey = (index: number): string | number => turns.value[index]?.key ?? index;

function measureTurnElement(element: Element, entry?: ResizeObserverEntry): number {
  const el = element as HTMLElement;
  const borderBox = entry?.borderBoxSize?.[0];
  if (borderBox) {
    const size = Math.round(borderBox.blockSize);
    if (size > 0) return size;
  }
  const height = typeof el.offsetHeight === 'number' ? el.offsetHeight : 0;
  return height > 0 ? height : VIRTUAL_TURN_ESTIMATE_PX;
}

function handleVirtualizerLayoutChange(): void {
  // Measurement flushes update the virtualized geometry after DOM layout;
  // keep a pending/carry-over prepend anchor pinned while the guard is armed.
  if (activePrependAnchor) applyPrependAnchor();
  if (pendingVirtualTarget.value && virtualized.value) applyPendingVirtualHighlight();
}

const virtualizerOptions = computed(() => ({
  count: turnsLength.value,
  getScrollElement: getScrollerElement,
  estimateSize: estimateTurnSize,
  gap: VIRTUAL_TURN_GAP_PX,
  overscan: VIRTUAL_OVERSCAN,
  scrollMargin: scrollMargin.value,
  enabled: virtualized.value,
  getItemKey: getTurnKey,
  rangeExtractor: pinnedRangeExtractor.value,
  measureElement: measureTurnElement,
  onChange: handleVirtualizerLayoutChange,
}));
const virtualizer = useVirtualizer(virtualizerOptions);

const virtualRows = computed(() => {
  if (!virtualized.value) return [];
  const list = stableTurns.value;
  const count = list.length;
  return virtualizer.value
    .getVirtualItems()
    .filter((item) => item.index >= 0 && item.index < count)
    .map((item) => ({
      item,
      turn: list[item.index] as TurnVM,
      offset: item.start - scrollMargin.value,
    }));
});

const totalVirtualSize = computed(() =>
  virtualized.value ? virtualizer.value.getTotalSize() : 0,
);

function imagesForTurnKey(key: string): ImageRow[] {
  return imagesByTurn.value[key] ?? EMPTY_IMAGES;
}

// --- Focus capture/restore + measurement refresh -----------------------------

function focusContextFromElement(el: HTMLElement): FocusContext | null {
  const rowEl = el.closest<HTMLElement>('[data-row-id]');
  const turnEl = el.closest<HTMLElement>('[data-turn-key]');
  const rowId = rowEl?.getAttribute('data-row-id') ?? null;
  const turnKey = turnEl?.getAttribute('data-turn-key') ?? null;
  if (!rowId && !turnKey) return null;
  const fieldEl = el.closest<HTMLElement>('[data-focus-field]');
  const field = fieldEl?.getAttribute('data-focus-field') ?? el.getAttribute('aria-label') ?? null;
  let selectionStart: number | null = null;
  let selectionEnd: number | null = null;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    try {
      selectionStart = el.selectionStart;
      selectionEnd = el.selectionEnd;
    } catch {
      selectionStart = null;
      selectionEnd = null;
    }
  }
  return { rowId, turnKey, field, selectionStart, selectionEnd };
}

function onScrollerFocusIn(event: FocusEvent): void {
  const id = chatId.value;
  if (!id) return;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const ctx = focusContextFromElement(target);
  if (!ctx) {
    // Focus moved to a timeline control outside any row/turn (e.g., loader).
    rowUi.clearFocus(id);
    return;
  }
  rowUi.setFocus(id, ctx);
}

function onScrollerFocusOut(event: FocusEvent): void {
  const id = chatId.value;
  if (!id) return;
  const related = event.relatedTarget as Node | null;
  const scrollerEl = scroller.value;
  if (related && scrollerEl && scrollerEl.contains(related)) return;
  const target = event.target as Node | null;
  const targetConnected =
    target !== null && typeof (target as Node).isConnected === 'boolean'
      ? (target as Node).isConnected
      : true;
  if (!targetConnected) {
    // The owner unmounted (virtualization/threshold/resync): keep the pinned
    // marker + captured context for restore after the next render.
    return;
  }
  if (target instanceof HTMLElement && (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) {
    const current = rowUi.focusContext(id);
    if (current) {
      try {
        rowUi.updateFocusSelection(
          id,
          current.rowId,
          null,
          target.selectionStart ?? 0,
          target.selectionEnd ?? 0,
        );
      } catch {
        // selection may be unavailable on detached inputs; ignore
      }
    }
  }
  rowUi.clearFocus(id);
}

function onDocumentFocusIn(event: FocusEvent): void {
  const target = event.target;
  if (!(target instanceof Node)) return;
  const scrollerEl = scroller.value;
  if (scrollerEl && scrollerEl.contains(target)) return;
  const id = chatId.value;
  if (!id) return;
  if (rowUi.focusContext(id)) rowUi.clearFocus(id);
}

function focusRootForContext(ctx: FocusContext): HTMLElement | null {
  const scrollerEl = scroller.value;
  if (!scrollerEl) return null;
  if (ctx.rowId) {
    const row = scrollerEl.querySelector<HTMLElement>(
      `[data-row-id="${escapeSelector(ctx.rowId)}"]`,
    );
    if (row) return row;
  }
  if (ctx.turnKey) {
    return scrollerEl.querySelector<HTMLElement>(
      `[data-turn-key="${escapeSelector(ctx.turnKey)}"]`,
    );
  }
  return null;
}

function focusFieldElement(root: HTMLElement, ctx: FocusContext): HTMLElement | null {
  if (!ctx.field) return null;
  const escaped = escapeSelector(ctx.field);
  return (
    root.querySelector<HTMLElement>(`[data-focus-field="${escaped}"]`) ??
    root.querySelector<HTMLElement>(`[aria-label="${escaped}"]`)
  );
}

/** Restore captured focus after a remount only while focus is still neutral. */
function tryRestoreFocus(): void {
  if (typeof document === 'undefined') return;
  const id = chatId.value;
  if (!id) return;
  const ctx = rowUi.focusContext(id);
  if (!ctx) return;
  const scrollerEl = scroller.value;
  if (!scrollerEl) return;
  const active = document.activeElement as HTMLElement | null;
  const activeConnected = active !== null && active.isConnected;
  if (activeConnected && scrollerEl.contains(active)) return;
  const neutral =
    !active ||
    !activeConnected ||
    active === document.body ||
    active === document.documentElement;
  if (!neutral) {
    // Somebody else deliberately owns focus; never steal it back.
    rowUi.clearFocus(id);
    return;
  }
  const root = focusRootForContext(ctx);
  if (!root) return; // not rendered yet; the focus pin keeps the row eligible
  const target = focusFieldElement(root, ctx);
  if (!target) {
    rowUi.clearFocus(id);
    return;
  }
  target.focus();
  if (
    (ctx.selectionStart !== null || ctx.selectionEnd !== null) &&
    (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)
  ) {
    try {
      const start = ctx.selectionStart ?? 0;
      const end = ctx.selectionEnd ?? start;
      target.setSelectionRange(start, end);
    } catch {
      // ignore selection restoration failures
    }
  }
  const restored = focusContextFromElement(target);
  if (restored) rowUi.setFocus(id, restored);
}

const rowErrorSignature = computed(() => {
  const errors = chat.rowErrors ?? {};
  return Object.keys(errors)
    .sort()
    .map((key) => `${key}=${String(errors[key])}`)
    .join('|');
});

const layoutSignature = computed(
  () =>
    `${chatId.value}|${pinnedSignature.value}|${rowUi.structureVersion}|${rowErrorSignature.value}`,
);

let measureRefreshToken = 0;

/** Re-measure mounted virtual rows after row UI state changes (edit/confirm/feedback). */
function refreshVirtualMeasurements(): void {
  tryRestoreFocus();
  if (!virtualized.value) return;
  const token = ++measureRefreshToken;
  void nextTick(() => {
    if (unmounted || token !== measureRefreshToken || !virtualized.value) return;
    const list = virtualList.value;
    if (list) {
      for (const el of Array.from(list.querySelectorAll<HTMLElement>('[data-index]'))) {
        virtualizer.value.measureElement(el);
      }
    }
    virtualizer.value.measure({ keepMeasured: true });
    tryRestoreFocus();
  });
}

watch(
  layoutSignature,
  () => {
    refreshVirtualMeasurements();
  },
  { flush: 'post' },
);

const scopeSignature = computed(() => {
  const rowIds: string[] = [];
  for (const row of rows.value) rowIds.push(row.id);
  const turnKeys: string[] = [];
  const stageIds: string[] = [];
  for (const turn of turns.value) {
    turnKeys.push(turn.key);
    for (const stage of turn.liveStages) stageIds.push(stage.id);
  }
  return `${chatId.value}|${rowIds.join(',')}|${turnKeys.join(',')}|${stageIds.join(',')}|${
    chat.loading === true ? '1' : '0'
  }|${chat.resyncing === true ? '1' : '0'}`;
});

watch(
  scopeSignature,
  () => {
    if (chat.loading === true || chat.resyncing === true) return;
    const stageIds: string[] = [];
    for (const turn of turns.value) {
      for (const stage of turn.liveStages) stageIds.push(stage.id);
    }
    rowUi.pruneScope(chatId.value, {
      rowIds: rows.value.map((row) => row.id),
      turnKeys: turns.value.map((turn) => turn.key),
      stageIds,
    });
  },
  { flush: 'post' },
);

const showJump = computed(() => turns.value.length > 0 && !pinned.value);

const contentKey = computed(() =>
  tailContentKey({
    turn: turns.value[turns.value.length - 1] ?? null,
    imageCount: tailImageSeq.value,
  }),
);

// --- Anchor measurement helpers ---------------------------------------------

function boxHasArea(rect: {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  width?: number;
  height?: number;
} | null | undefined): boolean {
  if (!rect) return false;
  const height =
    typeof rect.height === 'number' && Number.isFinite(rect.height)
      ? rect.height
      : Math.abs((rect.bottom ?? 0) - (rect.top ?? 0));
  const width =
    typeof rect.width === 'number' && Number.isFinite(rect.width)
      ? rect.width
      : Math.abs((rect.right ?? 0) - (rect.left ?? 0));
  return Number.isFinite(height) && Number.isFinite(width) && (height > 0 || width > 0);
}

interface MeasuredTurnElement {
  el: HTMLElement;
  key: string;
  offsetTop: number;
}

function firstMeasuredTurn(scrollerEl: HTMLElement): MeasuredTurnElement | null {
  const scrollerRect = scrollerEl.getBoundingClientRect();
  if (!boxHasArea(scrollerRect)) return null;
  const candidates = scrollerEl.querySelectorAll<HTMLElement>('[data-turn-key]');
  let fallback: MeasuredTurnElement | null = null;
  for (const el of Array.from(candidates)) {
    const key = el.getAttribute('data-turn-key');
    if (!key) continue;
    const rect = el.getBoundingClientRect();
    if (!boxHasArea(rect)) continue;
    const measured: MeasuredTurnElement = {
      el,
      key,
      offsetTop: rect.top - scrollerRect.top,
    };
    // First DOM-order turn whose bottom reaches past the viewport top.
    if ((rect.bottom ?? rect.top) > scrollerRect.top) return measured;
    fallback = measured;
  }
  return fallback;
}

function measurableViewportOffset(el: HTMLElement, scrollerEl: HTMLElement): number | null {
  const rect = el.getBoundingClientRect();
  const scrollerRect = scrollerEl.getBoundingClientRect();
  if (!boxHasArea(rect) || !boxHasArea(scrollerRect)) return null;
  return rect.top - scrollerRect.top;
}

function captureAnchorState(): ActivePrependAnchor | null {
  const scrollerEl = scroller.value;
  if (!scrollerEl) return null;
  const measured = firstMeasuredTurn(scrollerEl);
  const key = measured?.key ?? '';
  const offsetTop = measured?.offsetTop ?? 0;
  return {
    key,
    measurable: measured !== null,
    anchor: capturePrependAnchor({
      key,
      offsetTop,
      scrollTop: scrollerEl.scrollTop,
      scrollHeight: scrollerEl.scrollHeight,
    }),
  };
}

function armPrependAnchor(): void {
  if (activePrependAnchor) return;
  activePrependAnchor = captureAnchorState();
  lastProgrammaticScrollTop = -1;
}

function releasePrependAnchor(): void {
  activePrependAnchor = null;
  lastProgrammaticScrollTop = -1;
}

function escapeSelector(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

function locateAnchorElement(key: string): HTMLElement | null {
  if (!key) return null;
  const scrollerEl = scroller.value;
  if (!scrollerEl) return null;
  return scrollerEl.querySelector<HTMLElement>(`[data-turn-key="${escapeSelector(key)}"]`);
}

function setProgrammaticScrollTop(el: HTMLElement, top: number): void {
  applyingProgrammaticScroll = true;
  try {
    lastProgrammaticScrollTop = top;
    el.scrollTop = top;
  } finally {
    applyingProgrammaticScroll = false;
    lastProgrammaticScrollTop = el.scrollTop;
    recordObservedMetrics(el);
  }
}

/**
 * Re-apply the captured visual anchor after a layout flush (nextTick, RO,
 * virtualizer onChange) using the measured anchor delta with the scrollHeight
 * fallback; idempotent once layout settles.
 */
function applyPrependAnchor(): void {
  const active = activePrependAnchor;
  const el = scroller.value;
  if (!active || !el) return;
  let anchorOffsetTop: number | null = null;
  if (active.measurable && active.key) {
    const anchorEl = locateAnchorElement(active.key);
    if (anchorEl) anchorOffsetTop = measurableViewportOffset(anchorEl, el);
  }
  const nextTop = resolvePrependScrollTop(active.anchor, {
    anchorOffsetTop,
    scrollHeight: el.scrollHeight,
  });
  if (Math.abs(el.scrollTop - nextTop) > 0.5) setProgrammaticScrollTop(el, nextTop);
}

// --- Tracking + scroll snapshot ----------------------------------------------

function metricsOf(el: HTMLElement) {
  return {
    scrollHeight: el.scrollHeight,
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight,
  };
}

function recordObservedMetrics(el: HTMLElement): void {
  lastObservedScrollTop = el.scrollTop;
  lastObservedScrollHeight = el.scrollHeight;
  lastObservedClientHeight = el.clientHeight;
}

function resetObservedMetrics(): void {
  lastObservedScrollTop = -1;
  lastObservedScrollHeight = -1;
  lastObservedClientHeight = -1;
}

/**
 * Where the last observed offset sits in a viewport of this height. A taller
 * viewport (the composer shrinks after a send) moves the end up, and the
 * browser clamps the offset to it without the user scrolling.
 */
function unmovedScrollTop(clientHeight: number): number {
  return Math.min(lastObservedScrollTop, Math.max(0, lastObservedScrollHeight - clientHeight));
}

/**
 * True when content grew under the pinned viewport without the user moving:
 * the offset is still the last observed or clamped one and either content grew
 * or the visible area shrank before ResizeObserver delivery. Late layout (turn action bar mounting, markdown
 * settling) grows scrollHeight after the last bottom write; the queued scroll
 * echo or ResizeObserver callback follows the new bottom instead of unpinning.
 * Prepend operations own their anchor and are excluded.
 */
function shouldFollowLayoutGrowth(metrics: {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}): boolean {
  if (!pinned.value) return false;
  if (activePrependAnchor || isPrependPending(prependGate)) return false;
  if (lastObservedScrollTop < 0 || lastObservedScrollHeight < 0) return false;
  return (
    metrics.scrollTop <= lastObservedScrollTop &&
    metrics.scrollTop >= unmovedScrollTop(metrics.clientHeight) - 0.5 &&
    (metrics.scrollHeight > lastObservedScrollHeight || metrics.clientHeight < lastObservedClientHeight)
  );
}

/**
 * True when the user moved the viewport up since the last write/observation,
 * however little. Programmatic writes record their offset, so they never
 * match; a clamp (lower content, taller viewport, or still at the very bottom)
 * does not either.
 */
function userMovedUp(el: HTMLElement): boolean {
  if (lastObservedScrollTop < 0 || activePrependAnchor) return false;
  return (
    el.scrollTop < unmovedScrollTop(el.clientHeight) - 0.5 &&
    el.scrollHeight >= lastObservedScrollHeight &&
    el.scrollHeight - el.clientHeight - el.scrollTop > 0.5
  );
}

/** Pinned-follow gate: an upward move whose scroll event is still queued unpins. */
function stillPinned(): boolean {
  const el = scroller.value;
  if (pinned.value && el && userMovedUp(el)) pinned.value = false;
  return pinned.value;
}

function scrollToBottom(): void {
  const el = scroller.value;
  if (!el) return;
  el.scrollTop = el.scrollHeight;
  recordObservedMetrics(el);
}

function tailLive(): number {
  return tailLiveLength(turns.value[turns.value.length - 1] ?? null);
}

function snapshotCounted(): void {
  tracker = snapshotBelowTracker(rows.value.length, tailImageSeq.value, tailLive());
  newBelowCount.value = tracker.count;
  lastObservedContentKey = contentKey.value;
  trackedRowIds = snapshotRowIds(rows.value);
}

function updatePinnedFromMetrics(metrics: { scrollHeight: number; scrollTop: number; clientHeight: number }): void {
  const atBottom = isPinnedAtBottom(metrics);
  const wasPinned = pinned.value;
  pinned.value = atBottom;
  if (atBottom) {
    newBelowCount.value = 0;
    snapshotCounted();
  } else if (wasPinned) {
    // Upward scroll unpins immediately; count future content from here.
    snapshotCounted();
  }
}

function onScroll(): void {
  const el = scroller.value;
  if (!el) return;
  if (
    activePrependAnchor &&
    !applyingProgrammaticScroll &&
    lastProgrammaticScrollTop >= 0 &&
    Math.abs(el.scrollTop - lastProgrammaticScrollTop) > 1
  ) {
    // A user scroll while an anchor guard is active takes over.
    releasePrependAnchor();
  }
  const metrics = metricsOf(el);
  // Re-pin only on the way down (or at the very bottom), never while the user
  // is still inside the threshold on the way up.
  const atEnd = metrics.scrollHeight - metrics.clientHeight - metrics.scrollTop <= 0.5;
  const mayPin =
    pinned.value || atEnd || metrics.scrollTop > lastObservedScrollTop;
  if (userMovedUp(el)) {
    if (pinned.value) {
      pinned.value = false;
      snapshotCounted();
    }
  } else if (isPinnedAtBottom(metrics)) {
    if (mayPin) updatePinnedFromMetrics(metrics);
  } else if (shouldFollowLayoutGrowth(metrics)) {
    // Layout grew under the pinned viewport (late action bar / markdown
    // settle) and this event echoes the previous bottom write: follow the new
    // bottom instead of unpinning or raising the pill.
    scrollToBottom();
    newBelowCount.value = 0;
    snapshotCounted();
  } else {
    updatePinnedFromMetrics(metrics);
  }
  const settled = metricsOf(el);
  recordObservedMetrics(el);
  if (
    isNearTop(settled) &&
    chat.hasMoreRows &&
    !chat.olderRowsLoading &&
    !isPrependPending(prependGate)
  ) {
    void loadOlder();
  }
}

function beginPrependOp(): PrependOperation {
  if (!isPrependPending(prependGate)) {
    pendingRowBaselineIds = [...trackedRowIds];
    pendingAppendedImages = 0;
  }
  const op = beginPrepend(prependGate);
  prependGate = op.gate;
  return op;
}

async function followPinnedAfterPrependSettle(): Promise<void> {
  await nextTick();
  if (unmounted || !pinned.value) return;
  releasePrependAnchor();
  scrollToBottom();
  newBelowCount.value = 0;
  snapshotCounted();
}

function finalizePrependSettle(): void {
  applyPrependAnchor();
  const baseline = pendingRowBaselineIds ?? trackedRowIds;
  const split = classifyRowIdentity(baseline, rows.value);
  const appendedRows = split.appended.length;
  const appendedImages = pendingAppendedImages;
  pendingRowBaselineIds = null;
  pendingAppendedImages = 0;
  const liveLength = tailLive();
  let next = settlePrependBaseline(tracker, {
    rows: rows.value.length,
    images: tailImageSeq.value,
    liveLength,
    appendedRows,
    appendedImages,
  });
  const committed = appendedRows + appendedImages;
  if (liveLength < next.seenLiveLength) {
    if (committed > 0) {
      // Live retreat merged into the committed appended items on settle.
      next = { ...next, seenLiveLength: liveLength, liveCounted: false };
    } else {
      next = trackNewBelow(next, {
        rows: rows.value.length,
        images: tailImageSeq.value,
        liveLength,
      });
    }
  } else if (liveLength > next.seenLiveLength) {
    next = trackNewBelow(next, {
      rows: rows.value.length,
      images: tailImageSeq.value,
      liveLength,
    });
  }
  tracker = next;
  newBelowCount.value = tracker.count;
  lastObservedContentKey = contentKey.value;
  trackedRowIds = snapshotRowIds(rows.value);
  if (pinned.value && committed > 0) void followPinnedAfterPrependSettle();
}

function endPrependOp(token: number): void {
  const ended = endPrepend(prependGate, token);
  prependGate = ended.gate;
  if (!ended.settled) return;
  finalizePrependSettle();
}

async function loadOlder(): Promise<void> {
  if (!chat.hasMoreRows || chat.olderRowsLoading) return;
  armPrependAnchor();
  const op = beginPrependOp();
  try {
    await chat.loadOlderRows();
    await nextTick();
    applyPrependAnchor();
    if (virtualized.value) {
      // The virtualizer settles prepended estimates/measurements on a second
      // flush; re-apply the measured anchor delta after it.
      await nextTick();
      applyPrependAnchor();
    }
  } finally {
    endPrependOp(op.token);
  }
}

function pinToLatest(): void {
  releasePrependAnchor();
  pinned.value = true;
  newBelowCount.value = 0;
  snapshotCounted();
  void nextTick(() => {
    scrollToBottom();
  });
}

function jumpToLatest(): void {
  const list = turns.value;
  activeTurnKey.value = list[list.length - 1]?.key ?? null;
  pinToLatest();
}

function lastTurn(): TurnVM | null {
  const list = turns.value;
  return list[list.length - 1] ?? null;
}

/** Turn targeted by keyboard stepping without mutating the active key. */
function activeTurnForStep(): TurnVM | null {
  const list = turns.value;
  if (list.length === 0) return null;
  const key = activeTurnKey.value;
  const found = key ? list.find((turn) => turn.key === key) : undefined;
  return found ?? lastTurn();
}

/** Active turn for stepping; repairs to the last turn when missing. */
function resolveActiveTurn(): TurnVM | null {
  const resolved = activeTurnForStep();
  if (resolved && activeTurnKey.value !== resolved.key) activeTurnKey.value = resolved.key;
  return resolved;
}

/** The last turn's first reply with versions, and its index one step away. */
function variantTargetForTurn(
  turn: TurnVM,
  delta: -1 | 1,
): { rowId: string; index: number } | null {
  const row = turn.tailRows.find((candidate) => rowVariants(candidate).total > 1);
  if (!row) return null;
  const index = chat.nextVariantIndex(row.id, delta);
  return index === null ? null : { rowId: row.id, index };
}

const hasTurns = computed(() => turns.value.length > 0);

/** True when the last turn has a version in `delta`'s direction. */
function canStepVariant(delta: -1 | 1): boolean {
  const turn = turns.value.at(-1);
  if (!turn) return false;
  return variantTargetForTurn(turn, delta) !== null || swipeRowId(turn, delta) !== null;
}

/** Main reply whose "next" step generates a new variant (newest turn, last variant). */
function swipeRowId(turn: TurnVM, delta: -1 | 1): string | null {
  if (delta !== 1) return null;
  return (
    turn.tailRows.find((row) => row.origin === '' && chat.canSwipeVariant?.(row.id))?.id ?? null
  );
}

async function stepTurn(delta: -1 | 1): Promise<void> {
  const list = turns.value;
  if (list.length === 0) return;
  const active = resolveActiveTurn();
  const currentIndex = active ? list.findIndex((turn) => turn.key === active.key) : -1;
  const base = currentIndex >= 0 ? currentIndex : list.length - 1;
  const next = list[Math.min(list.length - 1, Math.max(0, base + delta))];
  if (!next) return;
  activeTurnKey.value = next.key;
  await scrollToHistoryTarget({ turn: next.key });
}

async function stepVariant(delta: -1 | 1): Promise<void> {
  const turn = turns.value.at(-1);
  if (!turn) return;
  const target = variantTargetForTurn(turn, delta);
  if (!target) {
    const rowId = swipeRowId(turn, delta);
    // Failures stay on the store actionError, as for variant selection.
    if (rowId) await chat.swipeVariant(rowId);
    return;
  }
  await chat.selectVariant(target.rowId, target.index);
}

defineExpose({
  jumpToLatest,
  stepTurn,
  stepVariant,
  hasTurns,
  canStepVariant,
  newCount: newBelowCount,
  loadOlder,
});

// Older-image paging (e.g. MediaPanel `chat.loadOlderImages`) inserts images
// below the previous page in the shared mirror. Those prepends preserve the
// visual anchor and never count as new tail content; only new tail images
// advance the tail key so pinned follow / the jump pill ignore older history.
watch(
  images,
  async (next, previous) => {
    const chatId = typeof chat.activeChatId === 'string' ? chat.activeChatId : null;
    if (trackedImageChatId !== chatId) {
      baselineImageTracking(next, chatId);
      if (!isPrependPending(prependGate)) {
        tracker = { ...tracker, seenImages: tailImageSeq.value };
        lastObservedContentKey = contentKey.value;
      }
      return;
    }
    const previousList = previous ?? [];
    const freshIds = new Set<string>();
    for (const image of next) {
      if (!knownImageIds.has(image.id)) freshIds.add(image.id);
    }
    if (freshIds.size === 0) return;
    for (const id of freshIds) knownImageIds.add(id);
    const classified = classifyAddedImages(previousList, next);
    const prepended = classified.prepended.filter((image) => freshIds.has(image.id));
    const tail = classified.tail.filter((image) => freshIds.has(image.id));
    // `classified.neutral` rows (equal/non-finite position) are no-ops: already
    // marked known above, never scroll, count, or advance the tail key.

    if (prepended.length > 0) {
      armPrependAnchor();
      const op = beginPrependOp();
      try {
        if (tail.length > 0) {
          pendingAppendedImages += tail.length;
          tailImageSeq.value += tail.length;
        }
        await nextTick();
        applyPrependAnchor();
        if (virtualized.value) {
          await nextTick();
          applyPrependAnchor();
        }
      } finally {
        endPrependOp(op.token);
      }
      return;
    }
    if (tail.length > 0) {
      tailImageSeq.value += tail.length;
      // The tail-only content key watcher handles counting/follow.
    }
  },
  { flush: 'pre' },
);

// Tail-only content key: prepending older history never changes it, so it
// never triggers auto-follow or the new-below pill. While a prepend operation
// is pending, counting is gated (growth absorbed; live state frozen) and the
// settled baseline applies identity-classified appended content.
watch(contentKey, async () => {
  if (isPrependPending(prependGate)) {
    tracker = trackNewBelowGated(
      tracker,
      {
        rows: rows.value.length,
        images: tailImageSeq.value,
        liveLength: tailLive(),
      },
      prependGate,
    );
    newBelowCount.value = tracker.count;
    return;
  }
  releasePrependAnchor();
  if (stillPinned()) {
    await nextTick();
    if (stillPinned() && !isPrependPending(prependGate)) {
      scrollToBottom();
      newBelowCount.value = 0;
      snapshotCounted();
    }
    return;
  }
  tracker = trackNewBelowGated(
    tracker,
    {
      rows: rows.value.length,
      images: tailImageSeq.value,
      liveLength: tailLive(),
    },
    prependGate,
  );
  newBelowCount.value = tracker.count;
  lastObservedContentKey = contentKey.value;
  trackedRowIds = snapshotRowIds(rows.value);
});

// Measured/estimated growth while pinned (skeleton, async markdown/media
// sizing, row measurement): follow the bottom after layout settles. Prepend
// measurements stay under the anchor guard until the pending gate settles.
watch(totalVirtualSize, async () => {
  if (!virtualized.value || isPrependPending(prependGate)) return;
  await nextTick();
  if (!virtualized.value || isPrependPending(prependGate)) return;
  // Bottom-aligned virtual lists shift their top offset when measured sizes
  // change; keep the virtualizer scroll margin aligned with the measured list
  // offset before following the bottom.
  if (syncScrollMargin()) await nextTick();
  if (!virtualized.value || isPrependPending(prependGate)) return;
  if (!stillPinned()) {
    applyPrependAnchor();
    return;
  }
  releasePrependAnchor();
  scrollToBottom();
  newBelowCount.value = 0;
  snapshotCounted();
});

// Length growth without a tail content change is a prepend: advance the
// baseline counters only (never count or pill). Pending prepends settle through
// the gate with identity classification.
watch(
  () => [rows.value.length, tailImageSeq.value] as const,
  ([rowLen, imageLen]) => {
    if (isPrependPending(prependGate)) return;
    if (rowLen <= tracker.seenRows && imageLen <= tracker.seenImages) return;
    if (contentKey.value !== lastObservedContentKey) return;
    tracker = { ...tracker, seenRows: rowLen, seenImages: imageLen };
    trackedRowIds = snapshotRowIds(rows.value);
  },
);

watch(
  () => chat.sendSeq,
  () => {
    pinToLatest();
  },
);

watch(
  () => chat.activeChatId,
  async () => {
    const nextChatId = typeof chat.activeChatId === 'string' ? chat.activeChatId : null;
    rowUi.switchChat(nextChatId);
    prependGate = createPrependGate();
    pendingRowBaselineIds = null;
    pendingAppendedImages = 0;
    releasePrependAnchor();
    resetObservedMetrics();
    activeTurnKey.value = null;
    pendingVirtualTarget.value = null;
    pinned.value = true;
    newBelowCount.value = 0;
    stableTurnByKey = new Map<string, TurnVM>();
    stableTurnsList = [];
    const chatId = typeof chat.activeChatId === 'string' ? chat.activeChatId : null;
    baselineImageTracking(images.value, chatId);
    baselineRowTracking();
    snapshotCounted();
    missingTarget.value = null;
    lastScrolledKey = '';
    await nextTick();
    scrollToBottom();
    void scrollToTarget();
  },
);

// --- Selection forward --------------------------------------------------------

function toggleRow(rowId: string): void {
  if (!props.selectionMode) return;
  emit('toggle-select', rowId);
}

// --- Route targets (turn/row) -------------------------------------------------

const targetKey = computed(() => {
  const query = chatRoute.value?.query ?? {};
  const turn = typeof query.turn === 'string' ? query.turn : '';
  const row = typeof query.row === 'string' ? query.row : '';
  return { turn, row, key: `${turn}|${row}` };
});

function highlightElement(el: HTMLElement): void {
  if (highlightedEl) highlightedEl.classList.remove('chat-target');
  if (highlightTimer !== null) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
  el.classList.add('chat-target');
  highlightedEl = el;
  highlightTimer = setTimeout(() => {
    el.classList.remove('chat-target');
    if (highlightedEl === el) highlightedEl = null;
    highlightTimer = null;
  }, 2600);
}

function findScrollTarget(
  root: HTMLElement,
  lookup: { row?: string; turn?: string },
): HTMLElement | null {
  const find = (attr: string, value: string | undefined): HTMLElement | null => {
    if (!value) return null;
    return root.querySelector<HTMLElement>(`[${attr}="${escapeSelector(value)}"]`);
  };
  let target = find('data-row-id', lookup.row);
  if (!target && lookup.turn) {
    target =
      find('data-turn-ordinal', lookup.turn) ??
      find('data-boundary-id', lookup.turn) ??
      find('data-turn-key', lookup.turn) ??
      find('data-row-id', lookup.turn);
  }
  return target;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function preferredRevealBehavior(): 'auto' | 'smooth' {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}

function syncPinnedFromScroller(): void {
  const el = scroller.value;
  if (!el) return;
  updatePinnedFromMetrics(metricsOf(el));
  recordObservedMetrics(el);
}

function highlightAndSync(target: HTMLElement): void {
  highlightElement(target);
  syncPinnedFromScroller();
}

/** Shared reveal: center-scroll, highlight, and sync the pinned state. */
function revealTarget(target: HTMLElement): void {
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({
      block: 'center',
      behavior: preferredRevealBehavior(),
    });
  }
  highlightAndSync(target);
}

function virtualRowElement(index: number): HTMLElement | null {
  const list = virtualList.value;
  if (!list) return null;
  return list.querySelector<HTMLElement>(`[data-index="${index}"]`);
}

function targetHydrationPending(): boolean {
  return chat.loading === true || chat.resyncing === true;
}

function findRowElement(root: HTMLElement, rowId: string | undefined): HTMLElement | null {
  if (!rowId) return null;
  return root.querySelector<HTMLElement>(`[data-row-id="${escapeSelector(rowId)}"]`);
}

/** Applies the pending virtual target once its row wrapper/row content exists. */
function applyPendingVirtualHighlight(): boolean {
  const pending = pendingVirtualTarget.value;
  if (!pending || !virtualized.value) return false;
  const wrapper = virtualRowElement(pending.index);
  if (!wrapper) return false;
  if (pending.lookup.row && !findRowElement(wrapper, pending.lookup.row) && targetHydrationPending()) {
    // The turn wrapper rendered before its row hydrated; keep waiting.
    return false;
  }
  const target = findScrollTarget(wrapper, pending.lookup) ?? wrapper;
  pendingVirtualTarget.value = null;
  highlightAndSync(target);
  if (pending.key && targetKey.value.key === pending.key) {
    lastScrolledKey = pending.key;
  }
  missingTarget.value = null;
  return true;
}

type TargetScrollOutcome = 'highlighted' | 'deferred' | 'missing';

async function scrollToHistoryTarget(
  lookup: { row?: string; turn?: string },
  targetRouteKey = '',
): Promise<TargetScrollOutcome> {
  await nextTick();
  const scrollerEl = scroller.value;
  if (!scrollerEl) return 'deferred';
  if (virtualized.value) {
    const index = findTurnIndexByTarget(turns.value, lookup);
    if (index < 0) {
      pendingVirtualTarget.value = null;
      return targetHydrationPending() ? 'deferred' : 'missing';
    }
    pendingVirtualTarget.value = {
      index,
      lookup: { row: lookup.row, turn: lookup.turn },
      key: targetRouteKey,
    };
    virtualizer.value.scrollToIndex(index, {
      align: 'center',
      behavior: preferredRevealBehavior(),
    });
    for (let attempt = 0; attempt < VIRTUAL_TARGET_RENDER_TICKS; attempt++) {
      await nextTick();
      if (applyPendingVirtualHighlight()) return 'highlighted';
    }
    return 'deferred';
  }
  const target = findScrollTarget(scrollerEl, lookup);
  if (lookup.row && !findRowElement(scrollerEl, lookup.row) && targetHydrationPending()) {
    return 'deferred';
  }
  if (!target) return targetHydrationPending() ? 'deferred' : 'missing';
  pendingVirtualTarget.value = null;
  revealTarget(target);
  return 'highlighted';
}

watch(
  () => [virtualRows.value, stableTurns.value, virtualized.value, chatId.value] as const,
  () => {
    if (pendingVirtualTarget.value) applyPendingVirtualHighlight();
    tryRestoreFocus();
  },
  { flush: 'post' },
);

function recordTargetOutcome(
  outcome: TargetScrollOutcome,
  queryKey: string,
  lookup: { row?: string; turn?: string },
): void {
  if (queryKey && targetKey.value.key !== queryKey) return;
  if (outcome === 'highlighted') {
    if (queryKey) lastScrolledKey = queryKey;
    missingTarget.value = null;
    return;
  }
  if (outcome === 'deferred') {
    // Hydration in flight: never flash the missing-target notice; the retry
    // watcher re-runs when rows/turns/loading settle.
    missingTarget.value = null;
    return;
  }
  if (queryKey) lastScrolledKey = '';
  pendingVirtualTarget.value = null;
  missingTarget.value = lookup.row || lookup.turn || null;
}

async function scrollToTarget(force = false): Promise<void> {
  const query = targetKey.value;
  if (!query.turn && !query.row) {
    missingTarget.value = null;
    pendingVirtualTarget.value = null;
    lastScrolledKey = '';
    return;
  }
  if (!force && lastScrolledKey === query.key) return;
  const outcome = await scrollToHistoryTarget({ row: query.row, turn: query.turn }, query.key);
  recordTargetOutcome(outcome, query.key, { row: query.row, turn: query.turn });
}

watch(targetKey, () => {
  void scrollToTarget();
});

// Asking for the same target again changes no route, but means: go there again.
const stopRepeatedTarget = router.afterEach((_to, _from, failure) => {
  if (isNavigationFailure(failure, NavigationFailureType.duplicated)) void scrollToTarget(true);
});

// Retry route targets when hydration changes turns/rows (including rows that
// hydrate inside an already-rendered turn) or loading/resyncing settles.
watch(
  () => [turnsLength.value, rows.value.length, chat.loading === true, chat.resyncing === true] as const,
  () => {
    const query = targetKey.value;
    if (!query.turn && !query.row) return;
    if (lastScrolledKey === query.key) return;
    if (targetHydrationPending()) missingTarget.value = null;
    void scrollToTarget(true);
  },
);

// --- Virtual layout helpers ---------------------------------------------------

function syncScrollMargin(): boolean {
  if (!virtualized.value) {
    if (scrollMargin.value === 0) return false;
    scrollMargin.value = 0;
    return true;
  }
  const margin = virtualList.value ? Math.max(0, Math.round(virtualList.value.offsetTop)) : 0;
  if (scrollMargin.value === margin) return false;
  scrollMargin.value = margin;
  return true;
}

function syncMarginObservations(): void {
  if (!resizeObserver) return;
  const targets = new Set<Element>();
  if (scroller.value) targets.add(scroller.value);
  if (topSentinel.value) targets.add(topSentinel.value);
  if (virtualList.value) targets.add(virtualList.value);
  const scrollerEl = scroller.value;
  const list = virtualList.value;
  if (scrollerEl) {
    for (const child of Array.from(scrollerEl.children)) {
      if (list && child === list) continue;
      targets.add(child);
    }
  }
  for (const el of Array.from(observedMarginEls)) {
    if (!targets.has(el)) {
      resizeObserver.unobserve(el);
      observedMarginEls.delete(el);
    }
  }
  for (const el of targets) {
    if (!observedMarginEls.has(el)) {
      resizeObserver.observe(el);
      observedMarginEls.add(el);
    }
  }
}

async function syncScrollMarginAfterRender(): Promise<void> {
  await nextTick();
  if (unmounted) return;
  syncMarginObservations();
  const changed = syncScrollMargin();
  if (changed) {
    await nextTick();
    if (!unmounted && activePrependAnchor) applyPrependAnchor();
  }
}

function attachFontSync(): void {
  if (typeof document === 'undefined') return;
  const fonts = document.fonts;
  if (!fonts) return;
  if (fonts.ready && typeof fonts.ready.then === 'function') {
    void fonts.ready.then(() => {
      if (!unmounted) void syncScrollMarginAfterRender();
    });
  }
  if (typeof fonts.addEventListener === 'function') {
    fontsListener = () => {
      void syncScrollMarginAfterRender();
    };
    fonts.addEventListener('loadingdone', fontsListener);
  }
}

watch(
  () =>
    [
      chat.loading,
      chat.olderRowsLoading,
      chat.hasMoreRows,
      missingTarget.value,
      turnsLength.value,
    ] as const,
  () => {
    void syncScrollMarginAfterRender();
  },
  { flush: 'post' },
);

watch(
  virtualList,
  () => {
    void syncScrollMarginAfterRender();
  },
  { flush: 'post' },
);

// --- Threshold crossing (60 <-> 61) -----------------------------------------

interface ThresholdAnchor {
  key: string;
  offsetTop: number;
  scrollTop: number;
  measurable: boolean;
}

function captureThresholdAnchor(): ThresholdAnchor | null {
  const el = scroller.value;
  if (!el) return null;
  const measured = firstMeasuredTurn(el);
  return {
    key: measured?.key ?? '',
    offsetTop: measured?.offsetTop ?? 0,
    scrollTop: el.scrollTop,
    measurable: measured !== null,
  };
}

let thresholdGeneration = 0;

async function restoreThresholdAnchor(
  generation: number,
  anchor: ThresholdAnchor,
  nowVirtualized: boolean,
): Promise<void> {
  const el = scroller.value;
  if (!el) return;
  if (!anchor.measurable) {
    if (nowVirtualized) {
      // Without measurable geometry keep the current offset aligned with the
      // virtualizer's estimated extent (the DOM scrollTop is retained).
      virtualizer.value.scrollToOffset(el.scrollTop, { behavior: 'auto' });
      await nextTick();
    }
    return;
  }
  let anchorEl = locateAnchorElement(anchor.key);
  if (!anchorEl && nowVirtualized) {
    const index = turns.value.findIndex((turn) => turn.key === anchor.key);
    if (index >= 0) {
      virtualizer.value.scrollToIndex(index, { align: 'start', behavior: 'auto' });
      await nextTick();
      if (generation !== thresholdGeneration) return;
      anchorEl = locateAnchorElement(anchor.key);
    }
  }
  if (!anchorEl) return;
  const currentOffset = measurableViewportOffset(anchorEl, el);
  if (currentOffset === null) return;
  const target = Math.max(0, anchor.scrollTop + (currentOffset - anchor.offsetTop));
  if (Math.abs(el.scrollTop - target) > 0.5) setProgrammaticScrollTop(el, target);
}

async function restoreAfterThresholdToggle(
  generation: number,
  wasPinned: boolean,
  anchor: ThresholdAnchor | null,
  pending: { lookup: { row?: string; turn?: string }; key: string } | null,
): Promise<void> {
  await nextTick();
  if (generation !== thresholdGeneration || unmounted) return;
  syncMarginObservations();
  if (syncScrollMargin()) {
    await nextTick();
    if (generation !== thresholdGeneration || unmounted) return;
  }
  if (wasPinned) {
    pinned.value = true;
    scrollToBottom();
    newBelowCount.value = 0;
    snapshotCounted();
  } else if (anchor) {
    await restoreThresholdAnchor(generation, anchor, virtualized.value);
    if (generation !== thresholdGeneration || unmounted) return;
    pinned.value = false;
  }
  await nextTick();
  if (generation !== thresholdGeneration || unmounted) return;
  tryRestoreFocus();
  if (pending) {
    if (!pending.key || pending.key === targetKey.value.key) {
      const outcome = await scrollToHistoryTarget(pending.lookup, pending.key);
      recordTargetOutcome(outcome, pending.key, pending.lookup);
      return;
    }
  }
  const query = targetKey.value;
  if (!query.turn && !query.row) return;
  if (lastScrolledKey === query.key) {
    // Keep an existing highlight across the DOM replacement; if the target
    // turn unmounted with the old list, reset and retry the reveal.
    const scrollerEl = scroller.value;
    const existing = scrollerEl
      ? findScrollTarget(scrollerEl, { row: query.row, turn: query.turn })
      : null;
    if (existing) {
      highlightAndSync(existing);
      return;
    }
    lastScrolledKey = '';
  }
  void scrollToTarget(true);
}

watch(
  virtualized,
  (nowVirtualized) => {
    releasePrependAnchor();
    const generation = ++thresholdGeneration;
    const wasPinned = pinned.value;
    const anchor = captureThresholdAnchor();
    const pendingTarget = pendingVirtualTarget.value
      ? {
          lookup: { ...pendingVirtualTarget.value.lookup },
          key: pendingVirtualTarget.value.key,
        }
      : null;
    // Never drop a pending target across the mode switch; it is re-resolved
    // against the new mode once the DOM/virtual layout settles.
    void restoreAfterThresholdToggle(generation, wasPinned, anchor, pendingTarget);
  },
  { flush: 'pre' },
);

function assignVirtualRowElement(target: Element | ComponentPublicInstance | null): void {
  if (target && typeof Element !== 'undefined' && target instanceof Element) {
    virtualizer.value.measureElement(target);
  }
}

// --- Lifecycle ----------------------------------------------------------------

onMounted(async () => {
  await nextTick();
  unmounted = false;
  rowUi.switchChat(typeof chat.activeChatId === 'string' ? chat.activeChatId : null);
  if (typeof document !== 'undefined') {
    document.addEventListener('focusin', onDocumentFocusIn);
  }
  const marginChanged = syncScrollMargin();
  if (marginChanged) await nextTick();
  if (typeof ResizeObserver !== 'undefined' && scroller.value) {
    // Width/zoom/header/font reflow above the virtual list: keep the scroll
    // margin aligned with its measured offset and re-apply a pending anchor.
    resizeObserver = new ResizeObserver(() => {
      if (unmounted) return;
      const el = scroller.value;
      if (!el) return;
      syncScrollMargin();
      syncMarginObservations();
      if (activePrependAnchor) applyPrependAnchor();
      if (stillPinned() && !activePrependAnchor && !isPrependPending(prependGate)) {
        // Any layout change under a pinned viewport (late growth or a viewport
        // resize/clamp) keeps the bottom anchored; already-at-bottom is a no-op.
        const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
        if (gap > 0.5) {
          scrollToBottom();
          newBelowCount.value = 0;
          snapshotCounted();
        }
      }
      // Leave a queued user scroll observable: its direction decides re-pinning.
      if (el.scrollTop === lastObservedScrollTop || lastObservedScrollTop < 0) {
        recordObservedMetrics(el);
      }
    });
    syncMarginObservations();
  }
  attachFontSync();
  if (typeof IntersectionObserver !== 'undefined' && scroller.value && topSentinel.value) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            chat.hasMoreRows &&
            !chat.olderRowsLoading &&
            !isPrependPending(prependGate) &&
            turns.value.length > 0
          ) {
            void loadOlder();
          }
        }
      },
      {
        root: scroller.value,
        rootMargin: '200px 0px 0px 0px',
        threshold: 0,
      },
    );
    observer.observe(topSentinel.value);
  }
  scrollToBottom();
  snapshotCounted();
  void scrollToTarget();
  void nextTick(() => {
    if (!unmounted) tryRestoreFocus();
  });
});

onBeforeUnmount(() => {
  unmounted = true;
  stopRepeatedTarget();
  measureRefreshToken++;
  thresholdGeneration++;
  if (typeof document !== 'undefined') {
    document.removeEventListener('focusin', onDocumentFocusIn);
  }
  rowUi.clearLiveMarkers(chatId.value);
  observer?.disconnect();
  observer = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  observedMarginEls.clear();
  if (fontsListener) {
    if (typeof document !== 'undefined' && document.fonts) {
      document.fonts.removeEventListener('loadingdone', fontsListener);
    }
    fontsListener = null;
  }
  releasePrependAnchor();
  pendingVirtualTarget.value = null;
  if (highlightTimer !== null) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
  if (highlightedEl) {
    highlightedEl.classList.remove('chat-target');
    highlightedEl = null;
  }
});
</script>

<template>
  <div class="chat-timeline relative isolate flex min-h-0 flex-1 flex-col">
    <div
      ref="scroller"
      data-chat-timeline-scroller
      class="chat-timeline__scroller relative flex flex-1 min-h-0 flex-col overflow-y-auto chat-gutter-scroll pb-3 pt-3"
      role="log"
      aria-label="Chat history"
      aria-live="off"
      @scroll.passive="onScroll"
      @focusin="onScrollerFocusIn"
      @focusout="onScrollerFocusOut"
    >
      <div ref="topSentinel" class="h-px shrink-0" aria-hidden="true"></div>

      <div
        v-if="chat.olderRowsLoading"
        class="flex justify-center py-2 text-meta text-muted"
        role="status"
      >
        Loading older messages...
      </div>
      <div v-else-if="chat.hasMoreRows" class="flex justify-center py-2">
        <UButton
          :icon="icons.refreshCw"
          label="Load older messages"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="loadOlder"
        />
      </div>

      <div
        v-if="missingTarget"
        class="mx-auto mb-2 flex flex-wrap items-center justify-center gap-2 rounded-md border border-default bg-elevated p-2 text-meta text-muted"
        role="status"
      >
        <span>The requested position ({{ missingTarget }}) is not in the loaded history.</span>
        <UButton
          v-if="chat.hasMoreRows"
          label="Load older messages"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="loadOlder"
        />
      </div>

      <div
        v-if="turns.length === 0 && !chat.loading"
        class="mx-auto flex w-full flex-col items-center gap-2 px-4 py-8 text-center"
      >
        <p class="text-control text-muted">
          No messages yet. Send a message below to start the conversation.
        </p>
      </div>

      <div
        v-if="virtualized"
        ref="virtualList"
        role="list"
        aria-label="Turns"
        data-chat-timeline-list="virtual"
        class="chat-column chat-veil relative mt-auto shrink-0"
        :style="{ height: `${totalVirtualSize}px` }"
      >
        <div
          v-for="row in virtualRows"
          :key="row.turn.key"
          :ref="assignVirtualRowElement"
          role="listitem"
          :data-index="row.item.index"
          :aria-setsize="String(turns.length)"
          :aria-posinset="String(row.item.index + 1)"
          class="absolute left-0 top-0 w-full"
          :style="{ transform: `translateY(${row.offset}px)` }"
        >
          <TurnCard
            :turn="row.turn"
            :images="imagesForTurnKey(row.turn.key)"
            :selection-mode="props.selectionMode"
            :selected-ids="props.selectedIds"
            @toggle-select="toggleRow"
          />
        </div>
      </div>

      <div
        v-else
        role="list"
        aria-label="Turns"
        data-chat-timeline-list="plain"
        class="chat-column chat-veil mt-auto flex shrink-0 flex-col gap-4"
      >
        <div
          v-for="(turn, index) in stableTurns"
          :key="turn.key"
          role="listitem"
          :data-index="index"
          :aria-setsize="String(stableTurns.length)"
          :aria-posinset="String(index + 1)"
        >
          <TurnCard
            :turn="turn"
            :images="imagesForTurnKey(turn.key)"
            :selection-mode="props.selectionMode"
            :selected-ids="props.selectedIds"
            @toggle-select="toggleRow"
          />
        </div>
      </div>

      <TurnErrorNotice />
    </div>

    <ReadingWidthHandles />
    <ChatRowUiHost />

    <div
      v-if="showJump"
      class="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2"
    >
      <UButton
        color="neutral"
        variant="outline"
        size="sm"
        class="pointer-events-auto touch-target rounded-full shadow-md"
        :aria-label="newBelowCount > 0 ? `Jump to latest messages (${newBelowCount} new)` : 'Jump to latest messages'"
        data-jump-latest
        @click="jumpToLatest"
      >
        <UIcon :name="icons.chevronsDown" aria-hidden="true" />
        <span>Jump to latest</span>
        <span v-if="newBelowCount > 0" class="text-meta tabular-nums text-primary" aria-hidden="true">{{ newBelowCount }} new</span>
      </UButton>
    </div>
  </div>
</template>

<style scoped>
.chat-timeline__scroller {
  /* The timeline is the single scroll owner: never let browser scroll
     anchoring rewrite scrollTop during late layout growth (turn action bar /
     media / markdown settling); pinned follow and prepend anchor restoration
     own all programmatic positioning. */
  overflow-anchor: none;
}
.chat-timeline :deep(.chat-target) {
  outline: 2px solid var(--ui-primary);
  outline-offset: 2px;
  border-radius: var(--ui-radius);
}
</style>
