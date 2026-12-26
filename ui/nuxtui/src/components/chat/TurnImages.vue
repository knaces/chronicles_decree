<script setup lang="ts">
// Anchored turn images (timeline media card): collapsible card grouping
// variants by root (`variant_of || id`) with active-variant arrows and n/m
// counter, status placeholders/missing retry, lightbox/inspector openers, and
// an action menu (Regenerate / Edit generation / Delete per state). Prompt is
// metadata caption only and is never editable inline; images anchor to turns,
// never rows or prompts. Fixed preview height, no internal scroll.
import { computed, ref, useId, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import SwipePages from '@/components/container/SwipePages.vue';
import ImageTile from '@/components/media/ImageTile.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import {
  groupRootId,
  groupVariantImages,
  imageAriaLabel,
  isImageActive,
  statusLabel,
  variantGroupSize,
  wrapIndex,
  type VariantImageGroup,
} from '@/components/media/media-helpers';
import { icons } from '@/design/icons';
import { useChatStore, useMediaStore } from '@/stores';
import type { ImageRow } from '@/stores';

const props = defineProps<{
  images: ImageRow[];
}>();

const chat = useChatStore();
const media = useMediaStore();
const uid = useId();

const ACTIVE_HINT =
  'Image is still generating - regenerate and delete are disabled until it finishes.';

const expanded = ref(false);
const actionFeedback = ref('');
const actionErrorText = ref('');

function setExpanded(open: boolean): void {
  expanded.value = open;
}

// --- Variant groups + active variant per root ---------------------------------------------

const groups = computed<VariantImageGroup[]>(() => groupVariantImages(props.images));
const activeIds = ref<Record<string, string>>({});
let lastMembers: Record<string, string> = {};

// Reset a group's active variant when its membership changes.
watch(
  groups,
  (list) => {
    const nextMembers: Record<string, string> = {};
    const nextActive = { ...activeIds.value };
    let changed = false;
    for (const group of list) {
      const signature = group.images.map((image) => image.id).join(',');
      nextMembers[group.rootId] = signature;
      const previous = lastMembers[group.rootId];
      if (previous !== undefined && previous !== signature && nextActive[group.rootId] !== undefined) {
        delete nextActive[group.rootId];
        changed = true;
      }
    }
    lastMembers = nextMembers;
    if (changed) activeIds.value = nextActive;
  },
  { immediate: true },
);

function activeImageFor(group: VariantImageGroup): ImageRow {
  const id = activeIds.value[group.rootId];
  if (id) {
    const found = group.images.find((image) => image.id === id);
    if (found) return found;
  }
  return group.images[0] as ImageRow;
}

function activeIndexFor(group: VariantImageGroup): number {
  const active = activeImageFor(group);
  return Math.max(0, group.images.findIndex((image) => image.id === active.id));
}

const cards = computed(() =>
  groups.value.map((group) => {
    const active = activeImageFor(group);
    return {
      rootId: group.rootId,
      root: group,
      active,
      index: activeIndexFor(group),
      total: group.images.length,
    };
  }),
);

function stepVariant(rootId: string, delta: -1 | 1): void {
  const group = groups.value.find((candidate) => candidate.rootId === rootId);
  if (!group || group.images.length <= 1) return;
  const current = activeImageFor(group);
  const currentIndex = Math.max(
    0,
    group.images.findIndex((image) => image.id === current.id),
  );
  showVariant(rootId, wrapIndex(currentIndex + delta, group.images.length));
}

function showVariant(rootId: string, index: number): void {
  const next = groups.value.find((group) => group.rootId === rootId)?.images[index];
  if (next) activeIds.value = { ...activeIds.value, [rootId]: next.id };
}

function metaLabel(image: ImageRow): string {
  const parts = [statusLabel(image.status), image.origin, image.prompt];
  return parts.filter((part) => typeof part === 'string' && part.trim().length > 0).join(' - ');
}

// --- Openers ------------------------------------------------------------------------------

function openLightbox(image: ImageRow): void {
  const chatId = chat.activeChatId;
  if (!chatId) return;
  media.openLightbox(chatId, image.id);
}

function openInspector(image: ImageRow): void {
  const chatId = chat.activeChatId;
  if (!chatId) {
    actionErrorText.value = 'Open a chat to edit image generation';
    return;
  }
  media.openInspector(chatId, image.id);
}

// --- Actions ------------------------------------------------------------------------------

async function regenerate(image: ImageRow): Promise<void> {
  if (isImageActive(image)) return;
  actionErrorText.value = '';
  actionFeedback.value = '';
  const res = await chat.regenerateImage(image.id);
  if (res.ok) {
    actionFeedback.value = 'Image regenerate queued';
    return;
  }
  actionErrorText.value = res.error?.message ?? res.reason ?? 'Regenerate failed';
}

function actionItems(image: ImageRow): DropdownMenuItem[] {
  const active = isImageActive(image);
  return [
    {
      label: 'Regenerate',
      icon: icons.rotateCcw,
      disabled: active,
      onSelect: () => {
        void regenerate(image);
      },
    },
    {
      label: 'Replace picture',
      icon: icons.rotateCcw,
      disabled: active,
      onSelect: () => {
        replacement.request(image.id);
      },
    },
    {
      label: 'Edit generation',
      icon: icons.pencil,
      onSelect: () => openInspector(image),
    },
    {
      label: 'Delete',
      icon: icons.trash,
      disabled: active,
      onSelect: () => requestDelete(image),
    },
  ];
}

// --- Replace in place (the old picture is not kept) ---------------------------

const replacement = useConfirmDelete<string>({
  fallbackMessage: 'Regenerate failed',
  precondition: (imageId) => {
    const live = findImage(imageId);
    if (!live) return `Image ${imageId} is no longer available.`;
    return isImageActive(live) ? ACTIVE_HINT : '';
  },
  run: async (imageId) => {
    const res = await chat.regenerateImage(imageId, {}, true);
    return res.ok ? true : { ok: false, error: res.error, reason: res.reason };
  },
  onSuccess: () => {
    actionErrorText.value = '';
    actionFeedback.value = 'Image replacement queued';
  },
});
const {
  open: replaceOpen,
  busy: replaceBusy,
  error: replaceError,
  confirmDisabled: replaceDisabled,
  disabledReason: replaceDisabledReason,
  cancel: closeReplace,
  onOpen: onReplaceOpen,
  confirm: confirmReplace,
} = replacement;

// --- Delete confirm (single vs variant group) ---------------------------------------------

interface DeleteRequest {
  imageId: string;
  rootId: string;
  group: boolean;
}

function findImage(imageId: string): ImageRow | null {
  return props.images.find((image) => image.id === imageId) ?? null;
}

const deletion = useConfirmDelete<DeleteRequest>({
  doneMessage: 'Image deleted',
  fallbackMessage: 'Delete image failed',
  revision: (request) => findImage(request.imageId)?.revision ?? 0,
  precondition: (request) => {
    const live = findImage(request.imageId);
    if (!live) return `Image ${request.imageId} is no longer available.`;
    if (isImageActive(live)) return ACTIVE_HINT;
    return '';
  },
  run: async (request, revision) => {
    const live = findImage(request.imageId);
    if (!live) {
      return { ok: false, error: `Image ${request.imageId} is no longer available.` };
    }
    if (isImageActive(live)) return { ok: false, error: ACTIVE_HINT };
    actionErrorText.value = '';
    actionFeedback.value = '';
    if (request.group) {
      const deleted = await chat.deleteImageGroup(live.id, revision);
      if (deleted === null) {
        return { ok: false, error: chat.imageError ?? 'Delete group failed' };
      }
      return true;
    }
    const ok = await chat.deleteImage(live.id, revision);
    if (!ok) {
      return { ok: false, error: chat.imageError ?? 'Delete image failed' };
    }
    return true;
  },
  onSuccess: (request) => {
    actionFeedback.value = request.group ? 'Variant group deleted' : 'Image deleted';
  },
});
const {
  open: confirmOpen,
  payload: confirmState,
  busy: confirmBusy,
  error: confirmError,
  confirmDisabled,
  disabledReason: confirmDisabledReason,
  request: requestDeleteOpen,
  cancel: closeConfirm,
  onOpen: onConfirmOpen,
  confirm: confirmDelete,
} = deletion;
const confirmImage = computed<ImageRow | null>(() => {
  const state = confirmState.value;
  if (!state) return null;
  return findImage(state.imageId);
});
const confirmTitle = computed(() =>
  confirmState.value?.group ? 'Delete variant group' : 'Delete image',
);
const confirmLabel = computed(() => (confirmState.value?.group ? 'Delete group' : 'Delete image'));
const confirmMessage = computed(() => {
  const state = confirmState.value;
  if (!state) return '';
  const live = confirmImage.value;
  if (!live) return `Image ${state.imageId} is no longer available.`;
  if (state.group) {
    const count = variantGroupSize(props.images, live.id);
    return `Delete ${count} images in variant group ${state.rootId}? This cannot be undone.`;
  }
  return `Delete image ${live.id}? This cannot be undone.`;
});

function requestDelete(image: ImageRow): void {
  if (isImageActive(image)) return;
  const size = variantGroupSize(props.images, image.id);
  requestDeleteOpen({
    imageId: image.id,
    rootId: groupRootId(image),
    group: size > 1,
  });
}

// --- Collapsed preview strip (non-interactive) --------------------------------------------

const stripBroken = ref<Record<string, boolean>>({});

function stripSrc(image: ImageRow): string {
  return chat.imageUrl(image, chat.activeChatId) ?? '';
}

function onStripError(imageId: string): void {
  stripBroken.value = { ...stripBroken.value, [imageId]: true };
}

function stripGlyph(status: string): string {
  if (status === 'error') return '!';
  if (status === 'cancelled') return '-';
  return '?';
}
</script>

<template>
  <div v-if="props.images.length > 0" data-turn-images class="turn-images flex flex-col gap-2">
    <UCollapsible
      class="min-w-0"
      :class="expanded ? 'w-full' : ''"
      :open="expanded"
      @update:open="setExpanded"
    >
      <template v-slot:default="{ open }">
        <UButton
          data-turn-images-toggle
          :icon="open ? icons.chevronDown : icons.chevronRight"
          :label="`Images (${props.images.length})`"
          :aria-label="`${open ? 'Collapse' : 'Expand'} images - Images (${props.images.length})`"
          :aria-expanded="open"
          size="xs"
          color="neutral"
          variant="ghost"
         class="touch-target touch-square"/>
      </template>

      <template #content>
        <div class="mt-2 grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
          <article
            v-for="(card, cardIndex) in cards"
            :key="card.rootId"
            class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-2"
            :data-image-id="card.active.id"
            :data-turn-image-group="card.rootId"
            :aria-label="`Image ${statusLabel(card.active.status)}: ${card.active.prompt || card.active.id}`"
          >
            <SwipePages
              v-slot="{ index }"
              :index="card.index"
              :total="card.total"
              label="Image variants"
              :show="(index) => showVariant(card.rootId, index)"
              mouse
            >
              <ImageTile
                :image="card.root.images[index] ?? card.active"
                :chat-id="chat.activeChatId"
                max-height="14rem"
                openable
                @open="openLightbox"
              />
            </SwipePages>

            <div
              v-if="card.total > 1"
              class="flex items-center justify-center gap-1"
              role="group"
              aria-label="Image variants"
            >
              <UButton
                data-turn-image-prev
                :icon="icons.chevronLeft"
                size="xs"
                color="neutral"
                variant="ghost"
                square
                aria-label="Previous variant"
                title="Previous variant"
                @click="stepVariant(card.rootId, -1)"
               class="touch-target touch-square"/>
              <span data-turn-image-count class="text-meta text-muted tabular-nums">
                {{ card.index + 1 }}/{{ card.total }}
              </span>
              <UButton
                data-turn-image-next
                :icon="icons.chevronRight"
                size="xs"
                color="neutral"
                variant="ghost"
                square
                aria-label="Next variant"
                title="Next variant"
                @click="stepVariant(card.rootId, 1)"
               class="touch-target touch-square"/>
            </div>

            <div class="flex flex-wrap items-center gap-1">
              <span data-turn-image-caption class="min-w-0 flex-1 truncate text-meta text-muted">
                {{ metaLabel(card.active) }}
              </span>
              <UDropdownMenu :items="actionItems(card.active)">
                <UButton
                  data-turn-image-actions
                  :icon="icons.ellipsis"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  square
                  aria-label="Image actions"
                  :title="isImageActive(card.active) ? ACTIVE_HINT : 'Image actions'"
                  :aria-describedby="
                    isImageActive(card.active) ? `${uid}-hint-${cardIndex}` : undefined
                  "
                 class="touch-target touch-square"/>
              </UDropdownMenu>
            </div>

            <p
              v-if="isImageActive(card.active)"
              :id="`${uid}-hint-${cardIndex}`"
              data-turn-image-active-hint
              class="text-meta text-muted"
            >
              {{ ACTIVE_HINT }}
            </p>
          </article>
        </div>
      </template>
    </UCollapsible>

    <div
      v-if="!expanded && cards.length > 0"
      class="flex flex-wrap items-center gap-2"
      role="list"
      aria-label="Image previews"
    >
      <div
        v-for="card in cards"
        :key="card.rootId"
        class="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-default bg-muted"
        role="listitem"
        :aria-label="`Image ${statusLabel(card.active.status)} preview`"
      >
        <img
          v-if="card.active.status === 'ready' && !stripBroken[card.active.id] && stripSrc(card.active)"
          :src="stripSrc(card.active)"
          :alt="imageAriaLabel(card.active)"
          class="block h-full w-full object-cover"
          @error="onStripError(card.active.id)"
        />
        <USkeleton v-else-if="isImageActive(card.active)" class="h-full w-full" />
        <span v-else class="text-meta text-muted" aria-hidden="true">
          {{ stripGlyph(card.active.status) }}
        </span>
      </div>
    </div>

    <span v-if="actionFeedback" role="status" aria-live="polite" class="text-meta text-muted">
      {{ actionFeedback }}
    </span>
    <UAlert
      v-if="actionErrorText"
      data-turn-images-action-error
      color="error"
      variant="subtle"
      :title="actionErrorText"
      role="alert"
    />
  </div>

  <ConfirmDialog
    v-if="props.images.length > 0"
    :open="confirmOpen"
    :title="confirmTitle"
    :message="confirmMessage"
    :confirm-label="confirmLabel"
    destructive
    :busy="confirmBusy"
    :error="confirmError"
    :confirm-disabled="confirmDisabled"
    :confirm-disabled-reason="confirmDisabledReason"
    @update:open="onConfirmOpen"
    @confirm="confirmDelete"
    @cancel="closeConfirm"
  />

  <ConfirmDialog
    v-if="props.images.length > 0"
    :open="replaceOpen"
    title="Replace picture"
    message="A new picture takes this one's place. The old picture is lost once the new one is ready."
    confirm-label="Replace"
    destructive
    :busy="replaceBusy"
    :error="replaceError"
    :confirm-disabled="replaceDisabled"
    :confirm-disabled-reason="replaceDisabledReason"
    @update:open="onReplaceOpen"
    @confirm="confirmReplace"
    @cancel="closeReplace"
  />
</template>
