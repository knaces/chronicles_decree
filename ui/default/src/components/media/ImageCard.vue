<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, ProgressSpinner, Skeleton, Tag, useToast } from 'openvue';
import { AngleLeftIcon, AngleRightIcon } from '@/design';
import { useChatStore, useMediaStore, type ImageRow } from '@/stores';
import {
  imageAltText,
  imageAspectRatio,
  imageStatusLabel,
  imageStatusSeverity,
  variantGroupFor,
  wrapIndex,
} from './media-helpers';

// Single image card: status placeholders, ready image with aspect ratio,
// error/missing box with regenerate, variant arrows within the group, and
// click-to-lightbox / inspector open. Actions route through the media/chat stores.

const props = defineProps<{
  image: ImageRow;
  chatId?: string | null;
  group?: ImageRow[];
  compact?: boolean;
}>();

const chat = useChatStore();
const media = useMediaStore();
const toast = useToast();

const selectedId = ref(props.image.id);
watch(
  () => props.image.id,
  (id) => {
    selectedId.value = id;
  },
);

const groupList = computed<ImageRow[]>(() => {
  if (props.group && props.group.length > 0) {
    const members = props.group.some((entry) => entry.id === props.image.id)
      ? [...props.group]
      : [...props.group, props.image];
    return members.sort((a, b) => a.position - b.position);
  }
  return [props.image];
});

const selectedImage = computed<ImageRow>(
  () => groupList.value.find((entry) => entry.id === selectedId.value) ?? props.image,
);
const index = computed(() => {
  const found = groupList.value.findIndex((entry) => entry.id === selectedImage.value.id);
  return found >= 0 ? found : 0;
});
const total = computed(() => groupList.value.length);
const hasVariants = computed(() => total.value > 1);

const chatIdResolved = computed<string | null>(() => props.chatId ?? chat.activeChatId);
const imageUrl = computed<string | null>(() => media.imageUrl(selectedImage.value, chatIdResolved.value));
const retryNonce = ref(0);
const displayUrl = computed<string | null>(() => {
  const base = imageUrl.value;
  if (!base) return null;
  if (retryNonce.value <= 0) return base;
  const join = base.includes('?') ? '&' : '?';
  return `${base}${join}retry=${retryNonce.value}`;
});

const imgLoaded = ref(false);
const imgFailed = ref(false);
const busy = ref(false);
const actionError = ref<string | null>(null);

watch(
  () => `${selectedImage.value.id}:${selectedImage.value.status}`,
  () => {
    imgLoaded.value = false;
    imgFailed.value = false;
    retryNonce.value = 0;
    actionError.value = null;
  },
);

function onImgLoad(): void {
  imgLoaded.value = true;
  imgFailed.value = false;
}

function onImgError(): void {
  imgLoaded.value = false;
  imgFailed.value = true;
}

function retryLoad(): void {
  imgFailed.value = false;
  imgLoaded.value = false;
  retryNonce.value += 1;
}

function selectVariant(delta: -1 | 1): void {
  if (total.value <= 1) return;
  const nextIndex = wrapIndex(index.value + delta, total.value);
  const next = groupList.value[nextIndex];
  if (next) selectedId.value = next.id;
}

function openLightbox(): void {
  if (selectedImage.value.status !== 'ready' || imgFailed.value) return;
  media.openLightbox(groupList.value, index.value);
}

async function ensureActionChat(): Promise<boolean> {
  const id = chatIdResolved.value;
  if (!id) {
    actionError.value = 'No active chat for this image';
    return false;
  }
  if (chat.activeChatId === id) return true;
  if (!chat.activeChatId) {
    await chat.openChat(id);
    if (chat.activeChatId === id) return true;
  }
  actionError.value = `Open chat ${id} to manage this image`;
  return false;
}

async function openInspector(): Promise<void> {
  actionError.value = null;
  if (!(await ensureActionChat())) return;
  media.openInspector(selectedImage.value, chatIdResolved.value);
}

async function regenerate(): Promise<void> {
  if (busy.value) return;
  actionError.value = null;
  if (!(await ensureActionChat())) return;
  busy.value = true;
  try {
    const result = await chat.regenerateImage(selectedImage.value.id, {});
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Regenerate failed';
      return;
    }
    toast.add({
      severity: 'info',
      summary: 'Image regenerate queued',
      detail: selectedImage.value.id,
      life: 2500,
      group: 'media',
    });
  } finally {
    busy.value = false;
  }
}


</script>

<template>
  <article
    class="image-card u-col u-gap-1"
    :class="{ 'image-card--compact': compact }"
    :aria-label="`Image ${selectedImage.id}`"
  >
    <div class="image-card-frame" :style="{ aspectRatio: imageAspectRatio(selectedImage) }">
      <template v-if="selectedImage.status === 'ready'">
        <button
          v-if="!imgFailed && displayUrl"
          type="button"
          class="image-card-open"
          :aria-label="`Open image in lightbox: ${imageAltText(selectedImage)}`"
          @click="openLightbox"
        >
          <img
            :src="displayUrl"
            :alt="imageAltText(selectedImage)"
            class="image-card-img"
            :class="{ 'image-card-img--loading': !imgLoaded }"
            @load="onImgLoad"
            @error="onImgError"
          />
          <Skeleton v-if="!imgLoaded" class="image-card-skeleton" width="100%" height="100%" />
        </button>
        <div v-else class="image-card-placeholder image-card-placeholder--error" role="alert">
          <span class="u-muted">Image unavailable (missing or failed to load).</span>
          <div class="u-flex u-gap-1">
            <Button label="Retry load" size="small" text @click="retryLoad" />
          </div>
        </div>
      </template>

      <div
        v-else-if="selectedImage.status === 'queued' || selectedImage.status === 'generating'"
        class="image-card-placeholder"
        role="status"
      >
        <ProgressSpinner
          v-if="selectedImage.status === 'generating'"
          style="width: 2rem; height: 2rem"
          stroke-width="3"
        />
        <Skeleton v-else width="55%" height="0.9rem" />
        <span class="u-muted" style="font-size: 0.78rem">
          {{ imageStatusLabel(selectedImage.status) }}...
        </span>
      </div>

      <div
        v-else-if="selectedImage.status === 'error'"
        class="image-card-placeholder image-card-placeholder--error"
        role="alert"
      >
        <span style="font-size: 0.78rem; overflow-wrap: anywhere">
          {{ selectedImage.error ?? 'Image generation failed' }}
        </span>
        <div class="u-flex u-gap-1">
          <Button label="Regenerate" size="small" text :loading="busy" @click="regenerate" />
        </div>
      </div>

      <div v-else class="image-card-placeholder">
        <span class="u-muted" style="font-size: 0.78rem">Cancelled</span>
        <div class="u-flex u-gap-1">
          <Button label="Regenerate" size="small" text :loading="busy" @click="regenerate" />
        </div>
      </div>

      <div v-if="hasVariants" class="image-card-variants u-flex u-gap-1">
        <Button
          size="small"
          text
          rounded
          :aria-label="`Previous variant (${index + 1} of ${total})`"
          :title="`Previous variant (${index + 1} of ${total})`"
          @click="selectVariant(-1)"
        >
          <AngleLeftIcon />
        </Button>
        <span style="font-size: 0.72rem">{{ index + 1 }}/{{ total }}</span>
        <Button
          size="small"
          text
          rounded
          :aria-label="`Next variant (${index + 1} of ${total})`"
          :title="`Next variant (${index + 1} of ${total})`"
          @click="selectVariant(1)"
        >
          <AngleRightIcon />
        </Button>
      </div>
    </div>

    <div v-if="!compact" class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
      <Tag
        :value="imageStatusLabel(selectedImage.status)"
        :severity="imageStatusSeverity(selectedImage.status)"
      />
      <span class="u-muted u-truncate" style="font-size: 0.72rem; flex: 1; min-width: 3rem">
        {{ selectedImage.prompt }}
      </span>
      <Button label="Inspect" size="small" text @click="openInspector" />
    </div>
    <div v-if="actionError" class="image-card-error" role="alert">{{ actionError }}</div>
  </article>
</template>

<style scoped>
.image-card {
  min-width: 0;
  width: 100%;
}
.image-card-frame {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  display: flex;
  align-items: center;
  justify-content: center;
}
.image-card-open {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: zoom-in;
}
.image-card-open:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: -2px;
}
.image-card-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.image-card-img--loading {
  opacity: 0;
}
.image-card-skeleton {
  position: absolute;
  inset: 0;
}
.image-card-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 0.5rem;
  text-align: center;
  width: 100%;
  height: 100%;
}
.image-card-placeholder--error {
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
  color: var(--p-message-error-color, inherit);
}
.image-card-variants {
  position: absolute;
  bottom: 0.35rem;
  left: 50%;
  transform: translateX(-50%);
  align-items: center;
  padding: 0 0.25rem;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
}
.image-card-error {
  padding: 0.3rem 0.45rem;
  border-radius: 6px;
  font-size: 0.75rem;
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
  overflow-wrap: anywhere;
}
@media (prefers-reduced-motion: reduce) {
  .image-card-img {
    transition: none;
  }
}
</style>
