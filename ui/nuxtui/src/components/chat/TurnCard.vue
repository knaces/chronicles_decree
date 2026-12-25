<script setup lang="ts">
// Per-turn container variant (committed, current/live, greeting carousel,
// media, user boundary): body renders boundary + tail rows through TurnMessage,
// anchored images, and the live overlay; one closing rule line carries the turn
// label, greeting swipe, and TurnActions and doubles as the turn separator. Greeting error/pending markers live in the
// chatRowUi store keyed (chatId,turnKey) so they survive virtual unmounts.
// Never owns an internal vertical scroll.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import { useDisposed } from '@/composables/use-disposed';
import { useChatRowUiStore, useChatStore } from '@/stores';
import type { ImageRow, LiveStageVM, TurnVM } from '@/stores';
import { rowVariants } from '@/stores/chat-core';
import LiveTurn from './LiveTurn.vue';
import TurnActions from './TurnActions.vue';
import TurnChoices from './TurnChoices.vue';
import TurnImages from './TurnImages.vue';
import TurnMessage from './TurnMessage.vue';

const props = withDefaults(
  defineProps<{
    turn: TurnVM;
    images?: ImageRow[];
    selectionMode?: boolean;
    selectedIds?: string[];
  }>(),
  {
    images: () => [],
    selectionMode: false,
    selectedIds: () => [],
  },
);

const emit = defineEmits<{
  'toggle-select': [rowId: string];
}>();

const chat = useChatStore();
const rowUi = useChatRowUiStore();
const guard = useDisposed();

const chatId = computed(() => chat.activeChatId ?? '');
const selectedSet = computed(() => new Set(props.selectedIds ?? []));
const greetingTurn = computed(() => props.turn.boundary?.origin === 'greeting');
const isUserBoundary = computed(() => props.turn.boundary?.role === 'user');
const greetingTotal = computed(() => chat.greetingVariants?.length ?? 0);
const greetingIndex = computed(() => chat.greetingIndex ?? 0);

const showPendingTail = computed(
  () =>
    props.turn.isTail &&
    props.turn.liveStages.length === 0 &&
    chat.isGenerating === true,
);
// A continue that extends a committed reply streams inside that message. A
// failed stage keeps its own card, which carries the error.
const continuations = computed(() => {
  const out = new Map<string, LiveStageVM>();
  for (const stage of props.turn.liveStages) {
    const rowId = stage.extendRowId;
    if (!rowId || stage.state === 'error' || stage.error) continue;
    if (props.turn.tailRows.some((row) => row.id === rowId)) out.set(rowId, stage);
  }
  return out;
});
const separateStages = computed(() =>
  props.turn.liveStages.filter(
    (stage) => continuations.value.get(stage.extendRowId ?? '') !== stage,
  ),
);
const showLive = computed(() => separateStages.value.length > 0 || showPendingTail.value);

const tailItems = computed(() =>
  props.turn.tailRows.map((row) => {
    const info = rowVariants(row);
    return {
      row,
      variantInfo: info.total > 1 || chat.canSwipeVariant?.(row.id) ? info : null,
    };
  }),
);

const turnLabel = computed(() => {
  if (props.turn.orphan) return 'Ungrouped messages';
  if (greetingTurn.value) return `Greeting (turn ${props.turn.turnOrdinal})`;
  return `Turn ${props.turn.turnOrdinal}`;
});

const greetingError = computed(
  () => rowUi.turnEntry(chatId.value, props.turn.key)?.greetingError ?? '',
);

async function stepGreeting(delta: -1 | 1): Promise<void> {
  if (chat.isGenerating || chat.loading) return;
  const id = chatId.value;
  const turnKey = props.turn.key;
  rowUi.setGreetingError(id, turnKey, '');
  rowUi.setGreetingPending(id, turnKey, true);
  try {
    const ok = await chat.stepGreeting(delta);
    if (guard.disposed) return;
    if (!ok) {
      rowUi.setGreetingError(
        id,
        turnKey,
        chat.error?.message ?? 'Could not switch greeting',
      );
      return;
    }
    try {
      await chat.resyncChat();
    } catch {
      if (guard.disposed) return;
      rowUi.setGreetingError(id, turnKey, 'Could not refresh the greeting.');
    }
  } finally {
    rowUi.setGreetingPending(id, turnKey, false);
  }
}

function onToggleSelect(rowId: string): void {
  emit('toggle-select', rowId);
}
</script>

<template>
  <div
    class="turn-card flex flex-col gap-3"
    role="group"
    :data-turn-key="props.turn.key"
    :data-turn-ordinal="String(props.turn.turnOrdinal)"
    :data-boundary-id="props.turn.boundary?.id"
    :data-live="showLive ? 'true' : undefined"
    :data-greeting="greetingTurn ? 'true' : undefined"
    :data-media="props.images.length > 0 ? 'true' : undefined"
    :data-user-boundary="isUserBoundary ? 'true' : undefined"
    :aria-label="turnLabel"
  >
    <UAlert
      v-if="greetingError"
      color="error"
      variant="subtle"
      :title="greetingError"
      role="alert"
    />

    <TurnMessage
      v-if="props.turn.boundary"
      :row="props.turn.boundary"
      :selection-mode="props.selectionMode"
      :selected="selectedSet.has(props.turn.boundary.id)"
      @toggle-select="onToggleSelect"
    />

    <TurnMessage
      v-for="item in tailItems"
      :key="item.row.id"
      :row="item.row"
      :selection-mode="props.selectionMode"
      :selected="selectedSet.has(item.row.id)"
      :variant-info="item.variantInfo"
      :continuation="continuations.get(item.row.id) ?? null"
      @toggle-select="onToggleSelect"
    />

    <TurnImages v-if="props.images.length > 0" :images="props.images" />

    <LiveTurn
      v-if="showLive"
      :stages="separateStages"
      :pending="showPendingTail"
      :turn-key="props.turn.key"
    />

    <TurnChoices :turn="props.turn" />

    <div class="flex min-h-7 items-center gap-2" data-turn-footer>
      <span class="shrink-0 text-meta text-muted">
        {{ turnLabel }}
      </span>

      <div
        v-if="greetingTurn && greetingTotal > 1"
        class="flex shrink-0 items-center gap-1 max-md:gap-3"
        role="group"
        aria-label="Greeting variants"
      >
        <UTooltip :text="chat.isGenerating ? 'Unavailable during generation' : 'Previous greeting'">
          <UButton
            :icon="icons.chevronLeft"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            class="hit-target size-7 justify-center"
            aria-label="Previous greeting variant"
            data-focus-field="greeting-prev"
            :disabled="chat.isGenerating || chat.loading"
            @click="stepGreeting(-1)"
          />
        </UTooltip>
        <span class="text-meta text-muted tabular-nums">
          {{ greetingIndex + 1 }} / {{ greetingTotal }}
        </span>
        <UTooltip :text="chat.isGenerating ? 'Unavailable during generation' : 'Next greeting'">
          <UButton
            :icon="icons.chevronRight"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            class="hit-target size-7 justify-center"
            aria-label="Next greeting variant"
            data-focus-field="greeting-next"
            :disabled="chat.isGenerating || chat.loading"
            @click="stepGreeting(1)"
          />
        </UTooltip>
      </div>

      <span class="h-px min-w-2 flex-1 bg-border" aria-hidden="true" />

      <TurnActions :turn="props.turn" :images="props.images" />
    </div>
  </div>
</template>
