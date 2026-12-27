<script setup lang="ts">
// Chat workspace context bar: conditional branch label (hidden until branch
// metadata exists in the contract), truthful context usage summary (from
// GET /chats/{id}/context via chat.contextPreview; click opens the
// `chat.context` panel), and one read-only chat sync/activity status pill.
// Rendered inside the chat's top bar, never as its own bar. The
// pill stays hidden while the chat is simply in sync.
import { computed, onMounted, ref } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import ContextMeter from '@/components/context/ContextMeter.vue';
import { contextShare, contextUsage, rebuildHint } from '@/components/context/context-helpers';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import { icons } from '@/design/icons';
import type { ContextPart } from '@/components/context/context-helpers';
import type { IconRef } from '@/design/icons';
import { useChatStore, useHealthStore, useUiStateStore } from '@/stores';

const props = defineProps<{ chatId: string }>();

const chat = useChatStore();
const health = useHealthStore();
const uiState = useUiStateStore();
const { showPanel } = useChatPanelToggle();

// Chat / ChatStateResponse carry no branch metadata: the branch slot stays hidden until the contract exposes it.
/** "1/3" while a party reply writes more than one stage. */
const stages = computed(() => {
  const job = chat.activeTextJob;
  const total = job?.stages_total ?? 0;
  return total > 1 ? `${job?.stages_committed ?? 0}/${total}` : '';
});

const branchLabel = computed<string | null>(() => null);

/** The count on a phone, where the bar and the name take the room. */
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

// --- Context usage summary -------------------------------------------------

const preview = computed(() => chat.contextPreview ?? null);
const contextLoading = computed(() => Boolean(chat.contextLoading));
const contextError = computed(() => chat.contextError ?? null);

const usage = computed(() => contextUsage(preview.value));
/** The part of the bar under the pointer, marked in the breakdown. */
const pointed = ref<ContextPart['key'] | null>(null);

const contextLabel = computed(() => {
  const now = usage.value;
  if (now) return `${now.used.toLocaleString('en-US')} / ${now.size.toLocaleString('en-US')}`;
  if (contextError.value && !contextLoading.value) return 'Context unavailable';
  return contextLoading.value ? 'Context: loading...' : 'Context: -';
});

// A short word on the bar; the reason and the way out are in the breakdown.
const stateLabel = computed(() => {
  if (usage.value?.state === 'full') return 'Context full';
  return usage.value?.state === 'tight' ? 'Context tight' : '';
});
const stateClass = computed(() => {
  if (usage.value?.state === 'full') return 'text-error';
  return usage.value?.state === 'tight' ? 'text-warning' : 'text-muted';
});
/** Read out where the bar shows an amber part and the warning sign. */
const heavyLabel = computed(() => {
  const now = usage.value;
  const part = now?.heavyInstructions ? now.parts.find(({ key }) => key === 'instructions') : undefined;
  return now && part ? `Instructions take ${contextShare(now, part)}.` : '';
});

/** Information only: a muted mark on the bar, the reason in the breakdown. */
const rebuildNote = computed(() =>
  uiState.prefs.rebuildHint ? rebuildHint(preview.value) : null,
);

const contextTooltip = computed(() => {
  const failure = contextError.value;
  if (failure) {
    return failure.requestId
      ? `${failure.message} (Request ID: ${failure.requestId})`
      : failure.message;
  }
  return 'Prompt context summary';
});

const showContextSkeleton = computed(() => contextLoading.value && preview.value === null);
const showContextRetry = computed(() => contextError.value !== null && preview.value === null);

function openContext(event: Event): void {
  const trigger = event.currentTarget;
  showPanel(props.chatId, 'chat.context', trigger instanceof HTMLElement ? trigger : null);
}

function retryContext(): void {
  if (!props.chatId) return;
  void chat.loadContextPreview(props.chatId);
}

// --- Sole read-only status pill --------------------------------------------

interface StatusPill {
  key: string;
  label: string;
  color: 'primary' | 'neutral' | 'info' | 'warning' | 'error' | 'success';
  icon: IconRef;
  description: string;
}

const status = computed<StatusPill>(() => {
  if (chat.chatHealth === 'offline' || health.isOnline === false) {
    return {
      key: 'offline',
      label: 'Offline',
      color: 'error',
      icon: icons.alertCircle,
      description: 'Connection lost; this chat may be out of date',
    };
  }
  if (chat.resyncing || chat.chatHealth === 'resyncing') {
    return {
      key: 'refreshing',
      label: 'Refreshing',
      color: 'info',
      icon: icons.refreshCw,
      description: 'Refreshing this chat from the server',
    };
  }
  if (chat.outOfSync || chat.resyncNeeded) {
    return {
      key: 'out_of_sync',
      label: 'Out of sync',
      color: 'warning',
      icon: icons.warning,
      description: 'This chat may be out of sync with the server',
    };
  }
  if (chat.chatHealth === 'stale') {
    return {
      key: 'stale',
      label: 'Stale',
      color: 'warning',
      icon: icons.warning,
      description: 'This chat may be out of date',
    };
  }
  if (chat.composerPhase === 'stop_and_send_pending') {
    return {
      key: 'queued',
      label: 'Queued',
      color: 'info',
      icon: icons.history,
      description: 'Stop & Send is queued',
    };
  }
  if (chat.composerPhase === 'stopping') {
    return {
      key: 'stopping',
      label: 'Stopping',
      color: 'warning',
      icon: icons.stop,
      description: 'Stopping generation',
    };
  }
  if (chat.isGenerating) {
    return {
      key: 'generating',
      label: stages.value ? `Generating ${stages.value}` : 'Generating',
      color: 'primary',
      icon: icons.loading,
      description: 'Generation in progress',
    };
  }
  return {
    key: 'synced',
    label: 'Synced',
    color: 'success',
    icon: icons.check,
    description: 'Chat is in sync',
  };
});

onMounted(() => {
  if (
    props.chatId &&
    chat.activeChatId === props.chatId &&
    !chat.contextPreview &&
    !chat.contextLoading &&
    !chat.contextError
  ) {
    void chat.loadContextPreview(props.chatId);
  }
});
</script>

<template>
  <div
    data-chat-context-bar
    role="group"
    aria-label="Chat context"
    class="flex min-w-0 items-center gap-1 max-md:shrink-0"
  >
    <span
      v-if="branchLabel"
      data-branch-label
      class="truncate text-meta font-medium text-muted"
    >
      {{ branchLabel }}
    </span>

    <USkeleton
      v-if="showContextSkeleton"
      class="h-4 w-32"
      aria-hidden="true"
      data-context-skeleton
    />
    <UPopover v-else mode="hover" :open-delay="200" :disabled="!usage">
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        class="touch-target min-w-0 gap-2"
        :class="stateClass"
        :aria-label="`Context: ${contextLabel} tokens. ${stateLabel} ${heavyLabel} ${rebuildNote ? 'The prompt is rebuilt often.' : ''} Open context panel`"
        :title="usage ? undefined : contextTooltip"
        :icon="stateLabel || heavyLabel ? icons.warning : undefined"
        :ui="heavyLabel && !stateLabel ? { leadingIcon: 'text-warning' } : undefined"
        :data-context-heavy="heavyLabel ? '' : undefined"
        :data-context-state="usage?.state"
        data-context-usage
        @pointerleave="pointed = null"
        @click="openContext"
      >
        <span v-if="stateLabel" data-context-state-label class="shrink-0 font-medium max-md:sr-only">{{ stateLabel }}</span>
        <ContextMeter v-if="usage" :usage="usage" class="w-10 min-w-8 shrink sm:w-40 lg:w-64" @point="pointed = $event" />
        <span class="shrink-0 tabular-nums">
          <template v-if="usage">
            <span class="md:hidden">{{ COMPACT.format(usage.used) }}</span>
            <span class="max-md:hidden">{{ usage.used.toLocaleString('en-US') }} / {{ usage.size.toLocaleString('en-US') }}</span>
          </template>
          <template v-else>{{ contextLabel }}</template>
        </span>
        <UIcon v-if="rebuildNote" :name="icons.info" data-context-rebuild-mark class="size-3.5 shrink-0 text-muted" />
      </UButton>
      <template v-if="usage" #content>
        <div class="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 p-3 text-sm">
          <p class="m-0 text-xs text-muted">
            About {{ usage.used.toLocaleString('en-US') }} of
            {{ usage.size.toLocaleString('en-US') }} tokens. Click for the whole prompt.
          </p>
          <ContextMeter :usage="usage" detailed :pointed="pointed" />
          <p v-if="rebuildNote" data-context-rebuild-note class="m-0 text-xs text-muted">{{ rebuildNote }}</p>
        </div>
      </template>
    </UPopover>
    <UButton
      v-if="showContextRetry"
      :icon="icons.refreshCw"
      color="neutral"
      variant="ghost"
      square
      size="sm"
      class="touch-target touch-square"
      aria-label="Retry context summary"
      :title="contextTooltip"
      data-context-retry
      @click="retryContext"
    />

    <UBadge
      v-if="status.key !== 'synced'"
      :label="status.label"
      :icon="status.icon"
      :color="status.color"
      variant="subtle"
      size="sm"
      :aria-label="`Chat status: ${status.label}`"
      :title="status.description"
      data-chat-status
      :ui="{ label: 'max-md:hidden' }"
      :data-status="status.key"
    />
  </div>
</template>
