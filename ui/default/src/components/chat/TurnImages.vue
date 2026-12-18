<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button, Message, Panel, Skeleton, useToast } from 'openvue';
import { ChevronDownIcon, ChevronRightIcon, EyeIcon, RefreshIcon } from '@/design';
import { useChatStore, useMediaStore, type ImageRow } from '@/stores';
import { variantGroupFor } from '../media/media-helpers';

const props = defineProps<{
  images: ImageRow[];
}>();

const chat = useChatStore();
const media = useMediaStore();
const toast = useToast();

const expanded = ref(false);
const brokenIds = ref<Record<string, boolean>>({});
const retryNonce = ref<Record<string, number>>({});

const sortedImages = computed(() => props.images);

function urlFor(image: ImageRow): string | null {
  const base = media.imageUrl(image, chat.activeChatId);
  if (!base) return null;
  const nonce = retryNonce.value[image.id];
  if (!nonce) return base;
  return `${base}${base.includes('?') ? '&' : '?'}retry=${nonce}`;
}

function imageError(imageId: string): string {
  return chat.rowErrors[`image:${imageId}`] ?? '';
}

function isBroken(imageId: string): boolean {
  return brokenIds.value[imageId] === true;
}

function onImageError(imageId: string): void {
  brokenIds.value = { ...brokenIds.value, [imageId]: true };
}

function retryLoad(imageId: string): void {
  const next = { ...brokenIds.value };
  delete next[imageId];
  brokenIds.value = next;
  retryNonce.value = { ...retryNonce.value, [imageId]: (retryNonce.value[imageId] ?? 0) + 1 };
}

function openLightbox(image: ImageRow): void {
  if (image.status !== 'ready' || isBroken(image.id)) return;
  // Variant-only arrows: the lightbox group is the image's variant group across
  // every status in the turn scope, matching ImageCard-opened lightboxes.
  const group = variantGroupFor(image, props.images);
  const index = group.findIndex((candidate) => candidate.id === image.id);
  if (index < 0) return;
  media.openLightbox(group, index);
}

async function regenerate(image: ImageRow): Promise<void> {
  const res = await chat.regenerateImage(image.id);
  if (res.ok) {
    toast.add({ severity: 'info', summary: 'Image regeneration queued', life: 2500 });
  } else {
    toast.add({
      severity: 'error',
      summary: 'Could not regenerate image',
      detail: res.reason ?? res.error?.message ?? 'Unknown error',
      life: 5000,
    });
  }
}

function expand(): void {
  expanded.value = true;
}

function statusLabel(status: ImageRow['status']): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'generating':
      return 'Generating...';
    case 'ready':
      return 'Ready';
    case 'error':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return status;
  }
}
</script>

<template>
  <Panel
    v-if="sortedImages.length > 0"
    class="turn-images"
    :header="`Images (${sortedImages.length})`"
    :toggleable="true"
    :collapsed="!expanded"
    :toggle-button-props="{ ariaLabel: expanded ? 'Collapse images' : 'Expand images' }"
    @update:collapsed="(collapsed: boolean) => { expanded = !collapsed; }"
  >
    <template #toggleicon="{ collapsed }">
      <ChevronRightIcon v-if="collapsed" width="14" height="14" aria-hidden="true" />
      <ChevronDownIcon v-else width="14" height="14" aria-hidden="true" />
    </template>
    <template #header>
      <div class="u-col u-gap-2" style="min-width: 0">
        <span style="font-size: 0.85rem; font-weight: 600">Images ({{ sortedImages.length }})</span>
        <div v-if="!expanded" class="turn-images__strip u-flex u-gap-2" role="list">
          <div
            v-for="image in sortedImages"
            :key="image.id"
            class="turn-images__thumb"
            role="listitem"
          >
            <template v-if="image.status === 'ready' && !isBroken(image.id)">
              <img
                v-if="urlFor(image)"
                :src="urlFor(image) ?? ''"
                :alt="image.prompt || 'Generated image'"
                class="turn-images__thumb-img"
                @click="openLightbox(image)"
                @error="onImageError(image.id)"
              />
            </template>
            <template v-else-if="image.status === 'queued' || image.status === 'generating'">
              <Skeleton width="3rem" height="3rem" border-radius="4px" />
            </template>
            <button
              v-else
              type="button"
              class="turn-images__thumb-placeholder"
              :aria-label="`Image ${statusLabel(image.status)}`"
              @click="expand"
            >
              {{ image.status === 'error' ? '!' : image.status === 'cancelled' ? '-' : '?' }}
            </button>
          </div>
        </div>
      </div>
    </template>

    <div class="turn-images__grid">
      <article
        v-for="image in sortedImages"
        :key="image.id"
        class="turn-images__card u-col u-gap-2"
      >
        <div class="turn-images__card-media">
          <template v-if="image.status === 'ready'">
            <button
              v-if="!isBroken(image.id) && urlFor(image)"
              type="button"
              class="turn-images__card-button"
              :aria-label="`Open image in lightbox: ${image.prompt || 'Generated image'}`"
              @click="openLightbox(image)"
            >
              <img
                :src="urlFor(image) ?? ''"
                :alt="image.prompt || 'Generated image'"
                class="turn-images__card-img"
                @error="onImageError(image.id)"
              />
            </button>
            <div v-else class="turn-images__placeholder u-col u-gap-2">
              <span class="u-muted">Image unavailable.</span>
              <div class="u-flex u-gap-2">
                <Button size="small" text label="Retry" @click="retryLoad(image.id)">
                  <template #icon>
                    <RefreshIcon width="14" height="14" aria-hidden="true" />
                  </template>
                </Button>
              </div>
            </div>
          </template>
          <div
            v-else-if="image.status === 'queued' || image.status === 'generating'"
            class="turn-images__placeholder u-col u-gap-2"
          >
            <Skeleton width="100%" height="8rem" border-radius="6px" />
            <span class="u-muted">{{ statusLabel(image.status) }}</span>
          </div>
          <div
            v-else
            class="turn-images__placeholder u-col u-gap-2"
          >
            <Message severity="error" :closable="false" size="small" role="alert">
              <div class="u-col u-gap-2">
                <span>
                  {{
                    image.status === 'error'
                      ? image.error || 'Image generation failed.'
                      : 'Image was cancelled.'
                  }}
                </span>
                <div class="u-flex u-gap-2">
                  <Button size="small" text label="Regenerate" @click="regenerate(image)">
                    <template #icon>
                      <RefreshIcon width="14" height="14" aria-hidden="true" />
                    </template>
                  </Button>
                </div>
              </div>
            </Message>
          </div>
        </div>

        <div class="u-col u-gap-1">
          <span class="u-muted turn-images__meta">
            {{ statusLabel(image.status) }} &middot; {{ image.origin }}
            <template v-if="image.prompt"> &middot; {{ image.prompt }}</template>
          </span>
          <div v-if="image.status === 'ready'" class="u-flex u-gap-2">
            <Button
              v-if="!isBroken(image.id)"
              size="small"
              text
              aria-label="Open image in lightbox"
              @click="openLightbox(image)"
            >
              <EyeIcon width="14" height="14" aria-hidden="true" />
              <span>View</span>
            </Button>
            <Button size="small" text label="Regenerate" @click="regenerate(image)">
              <template #icon>
                <RefreshIcon width="14" height="14" aria-hidden="true" />
              </template>
            </Button>
          </div>
          <Message v-if="imageError(image.id)" severity="error" :closable="false" size="small" role="alert">
            {{ imageError(image.id) }}
          </Message>
        </div>
      </article>
    </div>
  </Panel>
</template>

<style scoped>
.turn-images {
  margin-top: 0.25rem;
}
.turn-images__strip {
  flex-wrap: wrap;
  align-items: center;
}
.turn-images__thumb {
  width: 3rem;
  height: 3rem;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.06));
  display: flex;
  align-items: center;
  justify-content: center;
}
.turn-images__thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  cursor: zoom-in;
}
.turn-images__thumb-placeholder {
  width: 100%;
  height: 100%;
  border: none;
  background: none;
  color: var(--p-text-muted-color, inherit);
  cursor: pointer;
  font-size: 0.85rem;
}
.turn-images__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  gap: 0.75rem;
}
.turn-images__card {
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 6px;
  padding: 0.5rem;
}
.turn-images__card-button {
  display: block;
  width: 100%;
  padding: 0;
  border: none;
  background: none;
  cursor: zoom-in;
}
.turn-images__card-img {
  display: block;
  width: 100%;
  max-height: 16rem;
  object-fit: contain;
  border-radius: 4px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.06));
}
.turn-images__placeholder {
  align-items: center;
  justify-content: center;
  padding: 0.75rem;
  border-radius: 6px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.06));
  font-size: 0.85rem;
  text-align: center;
}
.turn-images__meta {
  font-size: 0.78rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
