<script setup lang="ts">
// Per-turn container variant (committed, current/live, greeting carousel,
// media, user boundary): body renders boundary + tail rows through TurnMessage,
// anchored images, and the live overlay; one closing rule line carries the turn
// label and TurnActions and doubles as the turn separator. Greeting error/pending markers live in the
// chatRowUi store keyed (chatId,turnKey) so they survive virtual unmounts.
// Never owns an internal vertical scroll.
import { computed, useTemplateRef } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import { useDisposed } from '@/composables/use-disposed';
import { useChatRowUiStore, useChatStore, useUiStateStore } from '@/stores';
import type { ImageRow, LiveStageVM, TurnVM } from '@/stores';
import { rowVariants } from '@/stores/chat-core';
import LiveTurn from './LiveTurn.vue';
import TurnActions from './TurnActions.vue';
import TurnChoices from './TurnChoices.vue';
import TurnImages from './TurnImages.vue';
import RenameLines from './RenameLines.vue';
import TurnMessage from './TurnMessage.vue';
import type { MessagePages } from './helpers';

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
const uiState = useUiStateStore();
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
// A continue that extends a committed reply, and a new version of a member's
// reply, stream inside that message. A failed stage keeps its own card, which carries the error.
const targetOf = (stage: LiveStageVM): string => stage.extendRowId ?? stage.rewriteRowId ?? '';
const continuations = computed(() => {
  const out = new Map<string, LiveStageVM>();
  for (const stage of props.turn.liveStages) {
    const rowId = targetOf(stage);
    if (!rowId || stage.state === 'error' || stage.error) continue;
    if (props.turn.tailRows.some((row) => row.id === rowId)) out.set(rowId, stage);
  }
  return out;
});
const separateStages = computed(() =>
  props.turn.liveStages.filter(
    (stage) => continuations.value.get(targetOf(stage)) !== stage,
  ),
);
const showLive = computed(() => separateStages.value.length > 0 || showPendingTail.value);

// Versions are switched on the last turn only: anything earlier has been built
// on. Its first reply and each member's reply always show the pager, because
// "next" writes a new one.
const mainReplyId = computed(
  () =>
    props.turn.tailRows.find((row) => row.origin === '' && row.meta.phase !== 'continue')?.id ?? '',
);
const tailItems = computed(() =>
  props.turn.tailRows.map((row) => {
    const info = rowVariants(row);
    const pages =
      props.turn.isTail &&
      (chat.isRewritableReply?.(row.id) ||
        (!greetingTurn.value && (info.total > 1 || row.id === mainReplyId.value)));
    return { row, variantInfo: pages ? info : null };
  }),
);
// Replies asked for by name stay when the turn is regenerated, after what is
// being written.
const keptItems = computed(() =>
  separateStages.value.some((stage) => stage.beforeAsked)
    ? tailItems.value.filter((item) => item.row.meta?.asked === true)
    : [],
);
/** The replies in order; null stands for the images and the live reply. */
const tailParts = computed(() => [
  ...tailItems.value.filter((item) => !keptItems.value.includes(item)),
  null,
  ...keptItems.value,
]);
/**
 * The message the pictures stand beside: the turn's reply, or the greeting.
 * Without one they stay between the messages, as with the place `under`.
 */
const pictureSide = computed(() => uiState.prefs.appearance.pictureSide);
const pictureRowId = computed(() => {
  if (pictureSide.value === 'under' || props.images.length === 0) return '';
  const greeting = greetingTurn.value ? props.turn.boundary?.id : undefined;
  return mainReplyId.value || props.turn.tailRows[0]?.id || greeting || '';
});
const actions = useTemplateRef('actions');

const turnLabel = computed(() => {
  if (props.turn.orphan) return 'Ungrouped messages';
  if (greetingTurn.value) return `Greeting (turn ${props.turn.turnOrdinal})`;
  return `Turn ${props.turn.turnOrdinal}`;
});

const greetingError = computed(
  () => rowUi.turnEntry(chatId.value, props.turn.key)?.greetingError ?? '',
);

const greetingPages = computed(
  () => greetingTurn.value && greetingTotal.value > 1 && props.turn.isTail && !(chat.isPartyChat && props.turn.tailRows.length > 0),
);

async function switchGreeting(index: number): Promise<boolean> {
  if (chat.isGenerating || chat.loading) return false;
  const id = chatId.value;
  const turnKey = props.turn.key;
  rowUi.setGreetingError(id, turnKey, '');
  rowUi.setGreetingPending(id, turnKey, true);
  try {
    const ok = await chat.setGreetingIndex(index);
    if (guard.disposed) return ok;
    if (!ok) {
      rowUi.setGreetingError(
        id,
        turnKey,
        chat.error?.message ?? 'Could not switch greeting',
      );
      return false;
    }
    try {
      await chat.resyncChat();
    } catch {
      if (guard.disposed) return true;
      rowUi.setGreetingError(id, turnKey, 'Could not refresh the greeting.');
    }
    return true;
  } finally {
    rowUi.setGreetingPending(id, turnKey, false);
  }
}

const greetingVersions = computed<MessagePages | null>(() => {
  if (!greetingPages.value) return null;
  const index = greetingIndex.value;
  const pending = rowUi.turnEntry(chatId.value, props.turn.key)?.greetingPending === true;
  return {
    index,
    // The message itself follows a moment after the switch.
    texts: chat.greetingVariants.map((text, at) =>
      at === index && !pending ? (props.turn.boundary?.text ?? text) : text,
    ),
    noun: 'greeting',
    show: switchGreeting,
    busy: pending || chat.isGenerating || chat.loading,
  };
});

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
      :pages="greetingVersions"
      :selection-mode="props.selectionMode"
      :selected="selectedSet.has(props.turn.boundary.id)"
      @toggle-select="onToggleSelect"
    >
      <template v-if="props.turn.boundary.id === pictureRowId" #picture>
        <TurnImages :images="props.images" :side="pictureSide" />
      </template>
    </TurnMessage>
    <RenameLines v-if="props.turn.boundary" :row="props.turn.boundary" />

    <template v-for="item in tailParts" :key="item?.row.id ?? 'live'">
      <TurnMessage
        v-if="item"
        :row="item.row"
        :selection-mode="props.selectionMode"
        :selected="selectedSet.has(item.row.id)"
        :variant-info="item.variantInfo"
        :continuation="continuations.get(item.row.id) ?? null"
        @toggle-select="onToggleSelect"
        @regenerate="actions?.askRegenerateTurn()"
      >
        <template v-if="item.row.id === pictureRowId" #picture>
          <TurnImages :images="props.images" :side="pictureSide" />
        </template>
      </TurnMessage>
      <RenameLines v-if="item" :row="item.row" />
      <template v-else>
        <TurnImages v-if="props.images.length > 0 && !pictureRowId" :images="props.images" />

        <LiveTurn
          v-if="showLive"
          :stages="separateStages"
          :pending="showPendingTail"
          :turn-key="props.turn.key"
        />
      </template>
    </template>

    <TurnChoices :turn="props.turn" />

    <div class="flex min-h-7 items-center gap-2" data-turn-footer>
      <span class="shrink-0 text-meta text-muted">
        {{ turnLabel }}
      </span>

      <span class="h-px min-w-2 flex-1 bg-border" aria-hidden="true" />

      <TurnActions ref="actions" :turn="props.turn" :images="props.images" />
    </div>
  </div>
</template>
