<script setup lang="ts">
import { computed } from 'vue';
import { Button, useToast } from 'openvue';
import { ChevronLeftIcon, ChevronRightIcon } from '@/design';
import { useChatStore, type ImageRow, type Row, type TurnVM } from '@/stores';
import { variantsForRow } from '@/stores';
import MessageCard from './MessageCard.vue';
import TurnActions from './TurnActions.vue';
import TurnImages from './TurnImages.vue';
import LiveTurn from './LiveTurn.vue';

const props = defineProps<{
  turn: TurnVM;
  images: ImageRow[];
  selectionMode: boolean;
  selectedIds: string[];
}>();

const emit = defineEmits<{
  (e: 'toggle-select', rowId: string): void;
}>();

const chat = useChatStore();
const toast = useToast();

// Variant groups are server-authoritative turn-overlay stage candidates
// (bound row + candidate texts + selected index); the server persists
// selection/removal and returns the flushed canonical row.
const displayTailRows = computed<DisplayRow[]>(() =>
  props.turn.tailRows.map((row) => {
    const info = variantsForRow(props.turn, row.id);
    const variantInfo =
      info && info.total > 1 ? { index: info.index, total: info.total } : null;
    return {
      row,
      stage: variantInfo ? info?.group.stage ?? null : null,
      index: variantInfo ? info?.index ?? null : null,
      variantInfo,
    };
  }),
);

async function stepVariant(item: DisplayRow, delta: -1 | 1): Promise<void> {
  if (!item.stage || item.index === null) return;
  const next = chat.nextVariantIndex(item.row.id, delta);
  if (next === null) return;
  const ok = await chat.selectStageCandidate(item.stage, next);
  if (!ok) {
    toast.add({
      severity: 'error',
      summary: 'Could not switch variant',
      detail: chat.actionError?.message ?? 'Unknown error',
      life: 4000,
    });
  }
}

async function removeVariant(item: DisplayRow): Promise<void> {
  if (!item.stage || item.index === null) return;
  const ok = await chat.removeStageCandidate(item.stage, item.index);
  if (!ok) {
    toast.add({
      severity: 'error',
      summary: 'Could not remove variant',
      detail: chat.actionError?.message ?? 'Unknown error',
      life: 4000,
    });
  }
}

// --- Greeting swipe (scenario greeting variants, not regenerate) ------------

const isGreetingTurn = computed(() => props.turn.boundary?.origin === 'greeting');
const greetingTotal = computed(() => chat.greetingVariants.length);
const greetingIndex = computed(() => chat.greetingIndex);

async function stepGreeting(delta: -1 | 1): Promise<void> {
  if (chat.isGenerating) return;
  const ok = await chat.stepGreeting(delta);
  if (ok) {
    // Greeting text is derived from the scenario greeting; refresh rows so the
    // boundary row reflects the selected greeting variant.
    void chat.resyncChat();
  } else {
    toast.add({
      severity: 'error',
      summary: 'Could not switch greeting',
      detail: chat.error?.message ?? 'Unknown error',
      life: 4000,
    });
  }
}

const selectedSet = computed(() => new Set(props.selectedIds));

interface DisplayRow {
  row: Row;
  stage: string | null;
  index: number | null;
  variantInfo: { index: number; total: number } | null;
}

const showPendingTail = computed(
  () =>
    props.turn.isTail &&
    props.turn.liveStages.length === 0 &&
    chat.isGenerating,
);

const turnLabel = computed(() => {
  if (props.turn.orphan) return 'Ungrouped messages';
  if (isGreetingTurn.value) return `Greeting (turn ${props.turn.turnOrdinal})`;
  return `Turn ${props.turn.turnOrdinal}`;
});
</script>

<template>
  <section
    class="turn-block u-col u-gap-2"
    :data-turn-key="props.turn.key"
    :data-turn-ordinal="String(props.turn.turnOrdinal)"
    :data-boundary-id="props.turn.boundary?.id ?? ''"
    :aria-label="turnLabel"
  >
    <div class="u-flex u-gap-2 turn-block__header">
      <span class="u-muted turn-block__ordinal">{{ turnLabel }}</span>

      <div
        v-if="isGreetingTurn && greetingTotal > 1"
        class="greeting-swipe u-flex u-gap-1"
        role="group"
        aria-label="Greeting variants"
      >
        <Button
          size="small"
          text
          rounded
          :disabled="chat.isGenerating || chat.loading"
          aria-label="Previous greeting variant"
          v-tooltip.top="'Previous greeting'"
          @click="stepGreeting(-1)"
        >
          <ChevronLeftIcon width="14" height="14" aria-hidden="true" />
        </Button>
        <span class="u-muted greeting-swipe__label">
          {{ greetingIndex + 1 }} / {{ greetingTotal }}
        </span>
        <Button
          size="small"
          text
          rounded
          :disabled="chat.isGenerating || chat.loading"
          aria-label="Next greeting variant"
          v-tooltip.top="'Next greeting'"
          @click="stepGreeting(1)"
        >
          <ChevronRightIcon width="14" height="14" aria-hidden="true" />
        </Button>
      </div>

      <span class="u-grow" />

      <TurnActions :turn="props.turn" :images="props.images" />
    </div>

    <MessageCard
      v-if="props.turn.boundary"
      :row="props.turn.boundary"
      :selection-mode="props.selectionMode"
      :selected="selectedSet.has(props.turn.boundary.id)"
      @toggle-select="emit('toggle-select', props.turn.boundary.id)"
    />

    <MessageCard
      v-for="item in displayTailRows"
      :key="item.row.id"
      :row="item.row"
      :selection-mode="props.selectionMode"
      :selected="selectedSet.has(item.row.id)"
      :variant-info="item.variantInfo"
      @toggle-select="emit('toggle-select', item.row.id)"
      @step-variant="(delta: -1 | 1) => stepVariant(item, delta)"
      @remove-variant="() => removeVariant(item)"
    />

    <TurnImages v-if="props.images.length > 0" :images="props.images" />

    <LiveTurn
      v-if="props.turn.liveStages.length > 0 || showPendingTail"
      :stages="props.turn.liveStages"
      :pending="showPendingTail"
    />
  </section>
</template>

<style scoped>
.turn-block {
  padding: 0.25rem 0;
}
.turn-block__header {
  align-items: center;
  flex-wrap: wrap;
}
.turn-block__ordinal {
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  font-weight: 600;
}
.greeting-swipe {
  align-items: center;
}
.greeting-swipe__label {
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
</style>
