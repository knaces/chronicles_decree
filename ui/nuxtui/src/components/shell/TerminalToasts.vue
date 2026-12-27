<script setup lang="ts">
// Root terminal toast host: mounted once at app root inside UApp. Watches the
// jobs store's recent terminal queue and adds one toast per terminal outcome,
// gated by owning-surface visibility (Activity surface, chat timeline/composer,
// media panel/lightbox). Dedupe and acknowledgment live in the jobs store
// (`shouldToastTerminal` gate then `consumeTerminal` claim); every terminal
// entry is consumed even when suppressed so the queue drains. No toast is ever
// emitted for live jobs or tokens. Renders no visible DOM.
import { watch } from 'vue';
import { useRoute } from 'vue-router';
import { useChatRoute } from '@/app/chat-route';
import { useToast } from '@nuxt/ui/composables/useToast';
import {
  chatPanelVisibilityShowsSurface,
  popoutOwnsActivity,
  popoutOwnsMedia,
  toastColorForJob,
  toastDescription,
  toastTitle,
  visibleChatIdsForRoute,
} from '@/components/activity/activity-helpers';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useTargetNames } from '@/composables/use-target-names';
import { useChatPanelDrawer } from '@/components/chat/chat-panel-drawer';
import { isTerminalJob, jobChatId } from '@/stores/jobs-core';
import {
  useChatStore,
  useChatWorkspaceStore,
  useJobsStore,
  useMediaStore,
} from '@/stores';
import { overlayState } from '@/surfaces/overlay';

const jobs = useJobsStore();
const targetNames = useTargetNames();
const chat = useChatStore();
const workspace = useChatWorkspaceStore();
const media = useMediaStore();
const route = useRoute();
const { shownRouteName } = useChatRoute();
const toast = useToast();
const outcome = useOutcomeToasts();
const { isNarrow, drawerSide } = useChatPanelDrawer();

function activeChatId(): string | null {
  const candidates = [chat.activeChatId, workspace.activeChatId] as const;
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return null;
}

function routeString(value: unknown): string {
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === 'string' ? first : '';
  }
  return typeof value === 'string' ? value : '';
}

function popoutSurfaceId(): string {
  if (route.name !== 'popout') return '';
  return routeString(route.params?.surface);
}

function popoutChatId(): string | null {
  if (route.name !== 'popout') return null;
  const id = routeString(route.query?.chat);
  return id.length > 0 ? id : null;
}

function panelShowsSurface(surfaceId: string): boolean {
  if (route.name !== 'chat') return false;
  const chatId = activeChatId();
  if (!chatId) return false;
  return chatPanelVisibilityShowsSurface({
    panels: workspace.panelsFor(chatId),
    surfaceId,
    narrow: isNarrow.value,
    drawerSide: drawerSide.value,
  });
}

/** What the Activity surfaces on screen list: null is all work, an id one chat's. */
function shownActivity(): (string | null)[] {
  const shown: (string | null)[] = [];
  const overlay = overlayState.value;
  if (route.name === 'activity') shown.push(null);
  if (overlay?.surfaceId === 'chat.activity') shown.push(overlay.context?.chatId ?? null);
  if (popoutOwnsActivity(popoutSurfaceId())) shown.push(popoutChatId());
  if (panelShowsSurface('chat.activity')) shown.push(activeChatId());
  return shown;
}

function visibilityContext(job: Parameters<typeof jobChatId>[0]) {
  const popoutSurface = popoutSurfaceId();
  return {
    activityVisible: shownActivity().some((chatId) => chatId === null || chatId === jobChatId(job)),
    mediaVisible:
      (media.lightbox ?? null) !== null ||
      popoutOwnsMedia(popoutSurface) ||
      panelShowsSurface('chat.media'),
    chatVisibleIds: visibleChatIdsForRoute({
      routeName: shownRouteName.value,
      activeChatId: chat.activeChatId ?? null,
      popoutSurface,
      popoutChatId: popoutChatId(),
    }),
  };
}

watch(
  () => jobs.recentTerminals,
  (queue) => {
    if (!Array.isArray(queue) || queue.length === 0) return;
    // Per-drain duplicate guard; persistent dedupe lives in the jobs store.
    const seen = new Set<string>();
    for (const job of queue) {
      if (!job || typeof job.id !== 'string' || job.id.length === 0) continue;
      // Non-terminal entries are never queued by the store; skip without consuming.
      if (!isTerminalJob(job)) continue;
      if (seen.has(job.id)) continue;
      seen.add(job.id);
      const visibleToast = jobs.shouldToastTerminal(job, visibilityContext(job));
      if (!jobs.consumeTerminal(job.id)) continue;
      if (!visibleToast) continue;
      if (job.state === 'error') {
        outcome.failed(toastTitle(job), toastDescription(job, targetNames));
        continue;
      }
      const duration = jobs.toastDurationMs(job);
      toast.add({
        title: toastTitle(job),
        description: toastDescription(job, targetNames),
        color: toastColorForJob(job),
        // Store returns null for persistent toasts; Nuxt UI treats 0 as persistent.
        duration: duration === null ? 0 : duration,
      });
    }
  },
  { immediate: true, deep: true },
);
</script>

<template>
  <span hidden data-terminal-toasts />
</template>
