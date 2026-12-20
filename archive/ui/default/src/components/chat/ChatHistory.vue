<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Button, Toolbar, useConfirm, useToast } from 'openvue';
import { AngleDoubleDownIcon, RefreshIcon, TrashIcon } from '@/design';
import { useChatStore } from '@/stores';
import type { TurnVM } from '@/stores';
import TurnBlock from './TurnBlock.vue';
import TurnErrorNotice from './TurnErrorNotice.vue';
import { groupImagesByTurn, rangeBetween, selectionInfo } from './chatHelpers';

const props = defineProps<{
  selectionMode: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:selectionMode', value: boolean): void;
}>();

const chat = useChatStore();
const route = useRoute();
const confirm = useConfirm();
const toast = useToast();

const scroller = ref<HTMLElement | null>(null);
const topSentinel = ref<HTMLElement | null>(null);
const pinned = ref(true);
// New-content counter for the unpinned jump-to-latest pill: counts appended
// turns/rows/images (and live streaming growth as one item until committed).
const newBelowCount = ref(0);
let seenRows = 0;
let seenImages = 0;
let seenLiveLen = 0;
let liveCounted = false;
const selectedIds = ref<string[]>([]);
const missingTarget = ref<string | null>(null);
const activeTurnKey = ref<string | null>(null);

let observer: IntersectionObserver | null = null;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;
let highlightedEl: HTMLElement | null = null;
let lastScrolledKey = '';

const imagesByTurn = computed(() => groupImagesByTurn(chat.images, chat.turns));

function imagesForTurnKey(key: string) {
  return imagesByTurn.value[key] ?? [];
}

const showJump = computed(() => !pinned.value && newBelowCount.value > 0);

function tailTextLength(): number {
  const turns = chat.turns;
  const last = turns[turns.length - 1];
  if (!last) return 0;
  return last.liveStages.reduce((sum, stage) => sum + stage.text.length, 0);
}

function snapshotCounted(): void {
  seenRows = chat.rows.length;
  seenImages = chat.images.length;
  seenLiveLen = tailTextLength();
  liveCounted = false;
}

// Track content changes to auto-follow when pinned or show the jump pill.
const contentKey = computed(() => {
  const turns = chat.turns;
  const last = turns[turns.length - 1];
  let lastRowKey = '';
  if (last) {
    const sorted = [...last.rows].sort((a, b) => a.position - b.position);
    const lastRow = sorted[sorted.length - 1];
    if (lastRow) lastRowKey = `${lastRow.id}:${lastRow.text.length}:${lastRow.updated_at}`;
  }
  const liveLen = last
    ? last.liveStages.reduce((sum, stage) => sum + stage.text.length, 0)
    : 0;
  // Keyed on the tail only so prepending older history does not trigger the
  // "new content below" pill or auto-follow.
  return `${last?.key ?? ''}:${lastRowKey}:${liveLen}:${chat.images.length}`;
});

function isPinnedAtBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
}

function scrollToBottom(): void {
  const el = scroller.value;
  if (!el) return;
  el.scrollTop = el.scrollHeight;
}

function onScroll(): void {
  const el = scroller.value;
  if (!el) return;
  const atBottom = isPinnedAtBottom(el);
  const wasPinned = pinned.value;
  pinned.value = atBottom;
  if (atBottom) {
    newBelowCount.value = 0;
    snapshotCounted();
  } else if (wasPinned) {
    // Unpinned immediately on upward scroll: start counting from here.
    snapshotCounted();
  }
  if (el.scrollTop <= 120 && chat.hasMoreRows && !chat.olderRowsLoading) {
    void loadOlder();
  }
}

async function loadOlder(): Promise<void> {
  if (!chat.hasMoreRows || chat.olderRowsLoading) return;
  const el = scroller.value;
  const prevHeight = el?.scrollHeight ?? 0;
  const prevTop = el?.scrollTop ?? 0;
  await chat.loadOlderRows();
  await nextTick();
  if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
}

function pinToLatest(): void {
  pinned.value = true;
  newBelowCount.value = 0;
  snapshotCounted();
  void nextTick(() => {
    scrollToBottom();
  });
}

function jumpToLatest(): void {
  const turns = chat.turns;
  activeTurnKey.value = turns[turns.length - 1]?.key ?? null;
  pinToLatest();
}

function lastTurn(): TurnVM | null {
  const turns = chat.turns;
  return turns[turns.length - 1] ?? null;
}

/** Active turn for stepping; falls back to (and repairs to) the last turn. */
function resolveActiveTurn(): TurnVM | null {
  const turns = chat.turns;
  if (turns.length === 0) return null;
  const key = activeTurnKey.value;
  const found = key ? turns.find((turn) => turn.key === key) : undefined;
  const resolved = found ?? lastTurn();
  if (resolved && activeTurnKey.value !== resolved.key) activeTurnKey.value = resolved.key;
  return resolved;
}

function stepTurn(delta: -1 | 1): void {
  const turns = chat.turns;
  if (turns.length === 0) return;
  const active = resolveActiveTurn();
  const currentIndex = active ? turns.findIndex((turn) => turn.key === active.key) : -1;
  const base = currentIndex >= 0 ? currentIndex : turns.length - 1;
  const next = turns[Math.min(turns.length - 1, Math.max(0, base + delta))];
  if (!next) return;
  activeTurnKey.value = next.key;
  void scrollToHistoryTarget({ turn: next.key });
}

async function stepVariant(delta: -1 | 1): Promise<void> {
  const turn = resolveActiveTurn();
  if (!turn) return;
  for (const row of turn.tailRows) {
    const info = chat.variantsForTurnRow(turn, row.id);
    if (!info || info.total <= 1 || !info.group.stage) continue;
    const next = chat.nextVariantIndex(row.id, delta);
    if (next === null) return;
    const ok = await chat.selectStageCandidate(info.group.stage, next);
    if (!ok) {
      toast.add({
        severity: 'error',
        summary: 'Could not switch variant',
        detail: chat.actionError?.message ?? 'Unknown error',
        life: 4000,
      });
    }
    return;
  }
}

defineExpose({ jumpToLatest, stepTurn, stepVariant, newCount: newBelowCount });

watch(contentKey, async () => {
  if (pinned.value) {
    await nextTick();
    if (pinned.value) {
      scrollToBottom();
      newBelowCount.value = 0;
      snapshotCounted();
    }
    return;
  }
  const rowDelta = Math.max(0, chat.rows.length - seenRows);
  const imageDelta = Math.max(0, chat.images.length - seenImages);
  const liveLen = tailTextLength();
  const liveGrew = liveLen > seenLiveLen;
  if (rowDelta > 0 || imageDelta > 0) {
    if (liveCounted) {
      newBelowCount.value = Math.max(0, newBelowCount.value - 1);
      liveCounted = false;
    }
    newBelowCount.value += rowDelta + imageDelta;
    seenRows = chat.rows.length;
    seenImages = chat.images.length;
  }
  if (liveGrew) {
    if (!liveCounted) {
      liveCounted = true;
      newBelowCount.value += 1;
    }
    seenLiveLen = liveLen;
  }
  if (newBelowCount.value === 0) newBelowCount.value = 1;
});

watch(
  () => chat.sendSeq,
  () => {
    pinToLatest();
  },
);

watch(
  () => chat.activeChatId,
  async () => {
    clearSelection();
    activeTurnKey.value = null;
    pinned.value = true;
    newBelowCount.value = 0;
    snapshotCounted();
    missingTarget.value = null;
    lastScrolledKey = '';
    await nextTick();
    scrollToBottom();
    void scrollToTarget();
  },
);

// --- Selection mode (contiguous range) -------------------------------------

function clearSelection(): void {
  selectedIds.value = [];
}

function toggleRow(rowId: string): void {
  if (!props.selectionMode) return;
  if (selectedIds.value.length === 0) {
    selectedIds.value = [rowId];
    return;
  }
  if (selectedIds.value.includes(rowId)) {
    selectedIds.value = [];
    return;
  }
  const anchor = selectedIds.value[0];
  if (!anchor) {
    selectedIds.value = [rowId];
    return;
  }
  selectedIds.value = rangeBetween(chat.rows, anchor, rowId);
}

function exitSelection(): void {
  clearSelection();
  emit('update:selectionMode', false);
}

function deleteSelected(): void {
  if (selectedIds.value.length === 0) return;
  const ids = [...selectedIds.value];
  const info = selectionInfo(chat.rows, ids, chat.images);
  if (info.selectedCount === 0) return;
  confirm.require({
    header: 'Delete selected messages',
    message: `Delete ${info.selectedCount} selected message(s) (contiguous range of ${info.rangeRowIds.length} row(s)) and ${info.imageCount} image(s)? This cannot be undone.`,
    acceptProps: { label: 'Delete', severity: 'danger' },
    rejectProps: { label: 'Cancel', severity: 'secondary', text: true },
    accept: async () => {
      const ok = await chat.deleteRowsRange(ids);
      if (ok) {
        toast.add({
          severity: 'success',
          summary: `Deleted ${info.rangeRowIds.length} row(s) and ${info.imageCount} image(s)`,
          life: 2500,
        });
        selectedIds.value = [];
      } else {
        toast.add({
          severity: 'error',
          summary: 'Delete failed',
          detail: chat.error?.message ?? 'Unknown error',
          life: 5000,
        });
      }
    },
  });
}

watch(
  () => props.selectionMode,
  (active) => {
    if (!active) clearSelection();
  },
);

// --- Scroll to turn/row targets --------------------------------------------

const targetKey = computed(() => {
  const turn = typeof route.query.turn === 'string' ? route.query.turn : '';
  const row = typeof route.query.row === 'string' ? route.query.row : '';
  return { turn, row, key: `${turn}|${row}` };
});

function escapeSelector(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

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

/** Shared reveal: center-scroll, highlight, and sync the pinned state. */
function revealTarget(target: HTMLElement): void {
  const reduce =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  highlightElement(target);
  const el = scroller.value;
  if (el) {
    pinned.value = isPinnedAtBottom(el);
    if (pinned.value) {
      newBelowCount.value = 0;
      snapshotCounted();
    }
  }
}

async function scrollToHistoryTarget(lookup: { row?: string; turn?: string }): Promise<boolean> {
  await nextTick();
  const root = scroller.value;
  if (!root) return false;
  const target = findScrollTarget(root, lookup);
  if (!target) return false;
  revealTarget(target);
  return true;
}

async function scrollToTarget(force = false): Promise<void> {
  const query = targetKey.value;
  if (!query.turn && !query.row) {
    missingTarget.value = null;
    return;
  }
  if (!force && lastScrolledKey === query.key) return;
  const found = await scrollToHistoryTarget({ row: query.row, turn: query.turn });
  lastScrolledKey = query.key;
  if (!found) {
    missingTarget.value = query.row || query.turn;
    return;
  }
  missingTarget.value = null;
}

watch(targetKey, () => {
  void scrollToTarget();
});

watch(
  () => chat.turns.length,
  () => {
    if (missingTarget.value) {
      lastScrolledKey = '';
      void scrollToTarget(true);
    }
  },
);

// --- Lifecycle -------------------------------------------------------------

onMounted(async () => {
  await nextTick();
  if (typeof IntersectionObserver !== 'undefined' && scroller.value && topSentinel.value) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            chat.hasMoreRows &&
            !chat.olderRowsLoading &&
            chat.turns.length > 0
          ) {
            void loadOlder();
          }
        }
      },
      { root: scroller.value, rootMargin: '200px 0px 0px 0px', threshold: 0 },
    );
    observer.observe(topSentinel.value);
  }
  scrollToBottom();
  snapshotCounted();
  void scrollToTarget();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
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
  <div class="chat-history-host u-col u-grow">
    <Toolbar v-if="props.selectionMode" class="selection-bar" aria-label="Selection actions">
      <template #start>
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <span class="selection-bar__count" role="status" aria-live="polite">
            {{ selectedIds.length }} selected
          </span>
          <Button
            size="small"
            severity="danger"
            :disabled="selectedIds.length === 0 || chat.isGenerating"
            label="Delete selected"
            @click="deleteSelected"
          >
            <template #icon>
              <TrashIcon width="14" height="14" aria-hidden="true" />
            </template>
          </Button>
          <Button
            size="small"
            text
            severity="secondary"
            :disabled="selectedIds.length === 0"
            label="Clear"
            @click="clearSelection"
          />
        </div>
      </template>
      <template #end>
        <Button size="small" text label="Exit selection" @click="exitSelection" />
      </template>
    </Toolbar>

    <div
      ref="scroller"
      class="chat-history u-scroll-y u-grow"
      role="log"
      aria-label="Chat history"
      :aria-busy="chat.isGenerating ? 'true' : 'false'"
      @scroll.passive="onScroll"
    >
      <div ref="topSentinel" class="chat-history__top" aria-hidden="true"></div>

      <div v-if="chat.olderRowsLoading" class="chat-history__older u-muted" role="status">
        Loading older messages...
      </div>
      <div v-else-if="chat.hasMoreRows" class="chat-history__older">
        <Button size="small" text label="Load older messages" @click="loadOlder">
          <template #icon>
            <RefreshIcon width="14" height="14" aria-hidden="true" />
          </template>
        </Button>
      </div>

      <div v-if="missingTarget" class="chat-history__missing" role="status">
        <span>
          The requested position ({{ missingTarget }}) is not in the loaded history.
        </span>
        <Button
          v-if="chat.hasMoreRows"
          size="small"
          text
          label="Load older messages"
          @click="loadOlder"
        />
      </div>

      <div v-if="chat.turns.length === 0 && !chat.loading" class="chat-history__empty u-col u-gap-2">
        <p class="u-muted">No messages yet. Send a message below to start the conversation.</p>
      </div>

      <div class="chat-history__turns u-col u-gap-3">
        <TurnBlock
          v-for="turn in chat.turns"
          :key="turn.key"
          :turn="turn"
          :images="imagesForTurnKey(turn.key)"
          :selection-mode="props.selectionMode"
          :selected-ids="selectedIds"
          @toggle-select="toggleRow"
        />
      </div>

      <TurnErrorNotice />
    </div>

    <div v-if="showJump" class="chat-history__jump">
      <Button
        size="small"
        rounded
        raised
        :aria-label="`Jump to latest messages (${newBelowCount} new)`"
        @click="jumpToLatest"
      >
        <template #icon>
          <AngleDoubleDownIcon width="14" height="14" aria-hidden="true" />
        </template>
        <span>Jump to latest</span>
        <span class="chat-history__jump-count" aria-hidden="true">{{ newBelowCount }}</span>
      </Button>
    </div>
  </div>
</template>

<style scoped>
.chat-history-host {
  position: relative;
  min-height: 0;
}
.chat-history {
  padding: 0.75rem 0.75rem 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.chat-history__top {
  height: 1px;
  flex: none;
}
.chat-history__older {
  display: flex;
  justify-content: center;
  font-size: 0.8rem;
}
.chat-history__missing {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  padding: 0.4rem 0.6rem;
  border-radius: 6px;
  border: 1px solid var(--p-message-warn-border-color, rgba(202, 138, 4, 0.45));
  background: var(--p-message-warn-background, rgba(234, 179, 8, 0.12));
  font-size: 0.82rem;
}
.chat-history__empty {
  width: 100%;
  max-width: 82ch;
  margin-inline: auto;
  align-items: center;
  text-align: center;
  padding: 2rem 1rem;
}
.chat-history__turns {
  width: 100%;
  max-width: 82ch;
  margin-inline: auto;
}
.chat-history__jump {
  position: absolute;
  left: 50%;
  bottom: 0.75rem;
  transform: translateX(-50%);
  z-index: 5;
}
.chat-history__jump-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1rem;
  margin-left: 0.25rem;
  padding: 0 0.25rem;
  border-radius: 999px;
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.2));
  font-size: 0.7rem;
}
.selection-bar {
  flex-wrap: wrap;
  padding: 0.4rem 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.05));
  font-size: 0.85rem;
}
.selection-bar__count {
  font-weight: 600;
}

/* Shared markdown body + target highlight (rendered inside child components). */
.chat-history :deep(.chat-md) {
  font-size: 0.925rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.chat-history :deep(.chat-md p) {
  margin: 0 0 0.5rem;
}
.chat-history :deep(.chat-md p:last-child) {
  margin-bottom: 0;
}
.chat-history :deep(.chat-md h1),
.chat-history :deep(.chat-md h2),
.chat-history :deep(.chat-md h3),
.chat-history :deep(.chat-md h4),
.chat-history :deep(.chat-md h5),
.chat-history :deep(.chat-md h6) {
  margin: 0.5rem 0 0.35rem;
  font-size: 1.02rem;
  font-weight: 600;
}
.chat-history :deep(.chat-md ul),
.chat-history :deep(.chat-md ol) {
  margin: 0 0 0.5rem;
  padding-left: 1.4rem;
}
.chat-history :deep(.chat-md pre) {
  margin: 0 0 0.5rem;
  padding: 0.5rem 0.65rem;
  border-radius: 4px;
  overflow-x: auto;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.1));
}
.chat-history :deep(.chat-md code) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.85em;
}
.chat-history :deep(.chat-md blockquote) {
  margin: 0 0 0.5rem;
  padding-left: 0.65rem;
  border-left: 3px solid var(--p-content-border-color, rgba(127, 127, 127, 0.35));
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.chat-history :deep(.chat-target) {
  outline: 2px solid var(--p-primary-color, #3b82f6);
  outline-offset: 2px;
  border-radius: 8px;
}
</style>
