<script setup lang="ts">
// Chat workspace context bar: conditional branch label (hidden until branch
// metadata exists in the contract), truthful context usage summary (from
// GET /chats/{id}/context via chat.contextPreview; click opens the
// `chat.context` panel), and one read-only chat sync/activity status pill.
// Rendered inside the single Chat History toolbar, never as its own bar. The
// pill stays hidden while the chat is simply in sync.
import { computed, onMounted } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';
import { useChatStore, useChatWorkspaceStore, useHealthStore } from '@/stores';

const props = defineProps<{ chatId: string }>();

const chat = useChatStore();
const health = useHealthStore();
const workspace = useChatWorkspaceStore();

// Chat / ChatStateResponse carry no branch metadata (Phase 2 pre-flight
// deviation): the branch slot stays hidden until the contract exposes it.
/** "1/3" while a party reply writes more than one stage. */
const stages = computed(() => {
  const job = chat.activeTextJob;
  const total = job?.stages_total ?? 0;
  return total > 1 ? `${job?.stages_committed ?? 0}/${total}` : '';
});

const branchLabel = computed<string | null>(() => null);

// --- Context usage summary -------------------------------------------------

const preview = computed(() => chat.contextPreview ?? null);
const contextLoading = computed(() => Boolean(chat.contextLoading));
const contextError = computed(() => chat.contextError ?? null);

const contextEstimate = computed<number | null>(() => {
  const value = preview.value?.token_estimate;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
});

const contextWindow = computed<number | null>(() => {
  const budget = preview.value?.budget;
  if (!budget) return null;
  if (typeof budget.mcw === 'number' && Number.isFinite(budget.mcw) && budget.mcw > 0) {
    return budget.mcw;
  }
  if (
    typeof budget.available === 'number' &&
    Number.isFinite(budget.available) &&
    budget.available > 0
  ) {
    return budget.available;
  }
  return null;
});

const contextLabel = computed(() => {
  const estimate = contextEstimate.value;
  if (estimate === null) {
    if (contextError.value && !contextLoading.value) return 'Context unavailable';
    if (contextLoading.value) return 'Context: loading...';
    return 'Context: -';
  }
  const windowSize = contextWindow.value;
  return windowSize !== null
    ? `Context: ~${estimate.toLocaleString()} / ${windowSize.toLocaleString()} tokens`
    : `Context: ~${estimate.toLocaleString()} tokens`;
});

const contextTooltip = computed(() => {
  const failure = contextError.value;
  if (failure) {
    return failure.requestId
      ? `${failure.message} (Request ID: ${failure.requestId})`
      : failure.message;
  }
  if (contextEstimate.value === null) return 'Prompt context summary';
  return 'Prompt context usage; click to open the context panel';
});

const showContextSkeleton = computed(() => contextLoading.value && preview.value === null);
const showContextRetry = computed(() => contextError.value !== null && preview.value === null);

function openContext(): void {
  if (!props.chatId) return;
  workspace.openPanelSurface(props.chatId, 'chat.context');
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
    class="flex min-w-0 flex-1 items-center gap-1"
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
    <UButton
      v-else
      :label="contextLabel"
      color="neutral"
      variant="ghost"
      size="xs"
      class="touch-target min-w-0 text-muted"
      :aria-label="`${contextLabel}. Open context panel`"
      :title="contextTooltip"
      data-context-usage
      @click="openContext"
    />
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

    <span class="min-w-0 flex-1" aria-hidden="true" />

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
      :data-status="status.key"
    />
  </div>
</template>
