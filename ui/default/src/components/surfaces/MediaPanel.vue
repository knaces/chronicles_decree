<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Message, Skeleton } from 'openvue';
import { useChatStore, useMediaStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import ImageCard from '../media/ImageCard.vue';
import { groupImagesByTurn, variantGroupFor } from '../media/media-helpers';
import { useSurfaceChat } from './useSurfaceChat';

// Media panel surface: turn-grouped image sections with counts, "Open turn"
// links, confident aspect-ratio tiles, session-only collapsed groups, and
// infinite paging via the chat store's older-image loader.

const props = defineProps<{ context?: SurfaceContext }>();

const router = useRouter();
const chat = useChatStore();
const media = useMediaStore();
const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

const groups = computed(() => groupImagesByTurn(chat.images, chat.turns));
const loading = computed(() => chat.loading && chat.images.length === 0);
const empty = computed(() => !loading.value && chat.images.length === 0);

function groupTitle(group: ReturnType<typeof groupImagesByTurn>[number]): string {
  if (group.turnOrdinal !== null) return `Turn ${group.turnOrdinal}`;
  if (group.anchorTurnId) return `Anchored to ${group.anchorTurnId}`;
  return 'Unanchored images';
}

function isCollapsed(key: string): boolean {
  return media.isTurnCollapsed(key);
}

function toggleGroup(key: string): void {
  media.toggleTurnGroup(key);
}

function openTurn(group: ReturnType<typeof groupImagesByTurn>[number]): void {
  const chatId = resolvedChatId.value;
  if (!chatId || group.turnOrdinal === null) return;
  const query: Record<string, string> = { turn: String(group.turnOrdinal) };
  if (group.anchorTurnId) query.row = group.anchorTurnId;
  void router.push({ path: `/chat/${encodeURIComponent(chatId)}`, query });
}

function loadOlder(): void {
  if (!chat.hasMoreImages || chat.olderImagesLoading) return;
  if (!activeMatches.value) return;
  void chat.loadOlderImages();
}

function attachObserver(): void {
  if (typeof IntersectionObserver === 'undefined') return;
  if (observer) observer.disconnect();
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadOlder();
    },
    { rootMargin: '200px' },
  );
  if (sentinel.value) observer.observe(sentinel.value);
}

watch(sentinel, () => attachObserver());

onMounted(async () => {
  await ensureChat();
  attachObserver();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});

// Deduped live region for media ready/error transitions.
const announcement = ref('');
const seenStatuses = new Map<string, string>();
let announceReady = false;
watch(
  () => chat.images.map((image) => `${image.id}:${image.status}`),
  () => {
    let next = '';
    for (const image of chat.images) {
      const prev = seenStatuses.get(image.id);
      if (prev === undefined) {
        seenStatuses.set(image.id, image.status);
        continue;
      }
      if (prev === image.status) continue;
      seenStatuses.set(image.id, image.status);
      if (image.status === 'ready') next = 'Image ready';
      else if (image.status === 'error') next = 'Image generation failed';
    }
    if (announceReady && next) announcement.value = next;
    announceReady = true;
  },
  { immediate: true },
);
</script>

<template>
  <div class="media-panel u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Media panel">
    <div class="u-sr-only" role="status" aria-live="polite">{{ announcement }}</div>

    <div v-if="!resolvedChatId" class="u-muted" style="font-size: 0.85rem">
      Open a chat to browse its images.
    </div>
    <Message v-else-if="!activeMatches" severity="info" :closable="false">
      This view is pinned to chat {{ resolvedChatId }}, which is not the active chat in this
      window. Open that chat to load its media.
    </Message>

    <template v-else>
      <div v-if="loading" class="u-col u-gap-2">
        <Skeleton width="40%" height="1rem" />
        <div class="media-panel-grid">
          <Skeleton v-for="n in 4" :key="n" width="100%" height="7rem" border-radius="8px" />
        </div>
      </div>

      <Message v-else-if="chat.error && empty" severity="error" :closable="false">
        <div class="u-col u-gap-2">
          <span>{{ chat.error.message }}</span>
          <div>
            <Button label="Retry" size="small" @click="chat.resyncChat()" />
          </div>
        </div>
      </Message>

      <div v-else-if="empty" class="u-muted media-panel-empty">
        No media in this chat yet. Use /img in the composer to generate an image.
      </div>

      <template v-else>
        <section
          v-for="group in groups"
          :key="group.key"
          class="media-panel-group u-col u-gap-2"
          :aria-label="groupTitle(group)"
        >
          <header class="u-flex u-gap-2" style="align-items: center; justify-content: space-between">
            <button
              type="button"
              class="media-panel-toggle u-flex u-gap-2"
              :aria-expanded="!isCollapsed(group.key)"
              :aria-label="`${isCollapsed(group.key) ? 'Expand' : 'Collapse'} ${groupTitle(group)}`"
              @click="toggleGroup(group.key)"
            >
              <strong class="u-truncate" style="font-size: 0.85rem">{{ groupTitle(group) }}</strong>
              <span class="u-muted" style="font-size: 0.75rem">
                {{ group.images.length }} image{{ group.images.length === 1 ? '' : 's' }}
              </span>
            </button>
            <Button
              v-if="group.turnOrdinal !== null"
              label="Open turn"
              size="small"
              text
              @click="openTurn(group)"
            />
          </header>

          <div v-if="!isCollapsed(group.key)" class="media-panel-grid">
            <ImageCard
              v-for="image in group.images"
              :key="image.id"
              :image="image"
              :chat-id="resolvedChatId"
              :group="variantGroupFor(image, group.images)"
            />
          </div>
        </section>

        <div v-if="chat.hasMoreImages" ref="sentinel" class="u-flex u-gap-2" style="justify-content: center; padding: 0.5rem">
          <Skeleton v-if="chat.olderImagesLoading" width="6rem" height="1rem" />
          <Button
            v-else
            label="Load older images"
            size="small"
            text
            :loading="chat.olderImagesLoading"
            @click="loadOlder"
          />
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.media-panel {
  min-height: 0;
  min-width: 0;
}
.media-panel-empty {
  padding: 0.75rem 0.25rem;
  font-size: 0.85rem;
}
.media-panel-group {
  padding: 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 8px;
  min-width: 0;
}
.media-panel-toggle {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0.25rem;
  min-height: 2rem;
  align-items: center;
  font: inherit;
  min-width: 0;
}
.media-panel-toggle:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: 2px;
}
.media-panel-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
  gap: 0.5rem;
  min-width: 0;
}
</style>
