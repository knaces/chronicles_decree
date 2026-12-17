<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Button, Tag } from 'openvue';
import { useChatStore, useMediaStore, type ImageRow } from '@/stores';
import ImageCard from './ImageCard.vue';
import {
  imageStatusCounts,
  imageStatusLabel,
  variantGroupFor,
} from './media-helpers';

// In-chat anchored image strip: collapsed thumbnails with vignette count and
// an expandable card list. Images come from the anchored turn (or explicit
// images prop from a message card); status placeholders live in ImageCard.

const props = defineProps<{
  chatId?: string | null;
  turnId?: string | null;
  anchorTurnId?: string | null;
  images?: ImageRow[];
}>();

const chat = useChatStore();
const media = useMediaStore();
const expanded = ref(false);

const anchor = computed(() => props.turnId ?? props.anchorTurnId ?? null);
const resolvedChatId = computed<string | null>(() => props.chatId ?? chat.activeChatId);

const items = computed<ImageRow[]>(() => {
  if (props.images) {
    return [...props.images].sort((a, b) => a.position - b.position);
  }
  const anchorId = anchor.value;
  if (!anchorId) return [];
  const id = resolvedChatId.value;
  if (!id || chat.activeChatId !== id) return [];
  return chat.images
    .filter((image) => image.anchor_turn_id === anchorId)
    .sort((a, b) => a.position - b.position);
});

const counts = computed(() => imageStatusCounts(items.value));
const visibleThumbs = computed(() => items.value.slice(0, 4));
const extraCount = computed(() => Math.max(0, items.value.length - 4));
const summaryText = computed(() => {
  const parts = [`${counts.value.total} image${counts.value.total === 1 ? '' : 's'}`];
  if (counts.value.pending > 0) parts.push(`${counts.value.pending} pending`);
  if (counts.value.failed > 0) parts.push(`${counts.value.failed} failed`);
  return parts.join(', ');
});

function thumbUrl(image: ImageRow): string | null {
  if (image.status !== 'ready') return null;
  return media.imageUrl(image, resolvedChatId.value);
}

async function ensureChatLoaded(): Promise<void> {
  if (props.images) return;
  const id = props.chatId ?? null;
  if (id && chat.activeChatId !== id && !chat.activeChatId) {
    await chat.openChat(id);
  }
}

onMounted(() => {
  void ensureChatLoaded();
});
watch(
  () => props.chatId,
  () => {
    void ensureChatLoaded();
  },
);
</script>

<template>
  <div v-if="items.length > 0" class="image-strip u-col u-gap-2">
    <div v-if="!expanded" class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
      <button
        type="button"
        class="image-strip-toggle u-flex u-gap-1"
        :aria-expanded="false"
        :aria-label="`Show ${summaryText}`"
        @click="expanded = true"
      >
        <span v-for="image in visibleThumbs" :key="image.id" class="image-strip-thumb">
          <img
            v-if="thumbUrl(image)"
            :src="thumbUrl(image) ?? undefined"
            :alt="image.prompt || 'Chat image'"
          />
          <span v-else class="image-strip-thumb-status">{{ imageStatusLabel(image.status) }}</span>
        </span>
        <span v-if="extraCount > 0" class="image-strip-more">+{{ extraCount }}</span>
      </button>
      <span class="u-muted" style="font-size: 0.78rem">{{ summaryText }}</span>
    </div>

    <div v-else class="image-strip-expanded u-col u-gap-2">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between">
        <span class="u-muted" style="font-size: 0.8rem">{{ summaryText }}</span>
        <Button
          label="Collapse images"
          size="small"
          text
          :aria-expanded="true"
          @click="expanded = false"
        />
      </div>
      <div class="image-strip-grid">
        <ImageCard
          v-for="image in items"
          :key="image.id"
          :image="image"
          :chat-id="resolvedChatId"
          :group="variantGroupFor(image, items)"
        />
      </div>
      <div class="u-flex u-gap-1" style="flex-wrap: wrap">
        <Tag
          v-if="counts.pending > 0"
          :value="`${counts.pending} pending`"
          severity="info"
        />
        <Tag v-if="counts.failed > 0" :value="`${counts.failed} failed`" severity="danger" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.image-strip {
  min-width: 0;
}
.image-strip-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.2rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 8px;
  background: var(--p-content-background, var(--p-surface-0, transparent));
  color: inherit;
  cursor: pointer;
  min-height: 2.5rem;
}
.image-strip-toggle:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: 2px;
}
.image-strip-thumb {
  width: 2.25rem;
  height: 2.25rem;
  overflow: hidden;
  border-radius: 5px;
  background: var(--p-surface-100, rgba(127, 127, 127, 0.12));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.image-strip-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.image-strip-thumb-status {
  font-size: 0.55rem;
  line-height: 1.05;
  text-align: center;
  padding: 0.1rem;
  overflow-wrap: anywhere;
}
.image-strip-more {
  font-size: 0.78rem;
  padding: 0 0.15rem;
}
.image-strip-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  gap: 0.5rem;
  min-width: 0;
}
</style>
