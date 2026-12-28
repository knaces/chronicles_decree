<script setup lang="ts">
// The pictures of a turn, a section of its own beside or under the text: one shows
// whole, in the box set in Settings > Appearance, with its actions above it and all
// the others a swipe apart, the versions of a picture next to each other. Its height
// is known before it is loaded, so the text around it stays where it is. A click opens the viewer. Images anchor to turns, never rows or
// prompts. No internal scroll.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import SwipePages from '@/components/container/SwipePages.vue';
import ImageTile from '@/components/media/ImageTile.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import {
  groupRootId,
  groupVariantImages,
  isImageActive,
  pictureRatio,
  statusLabel,
  variantGroup,
  variantGroupSize,
} from '@/components/media/media-helpers';
import { icons } from '@/design/icons';
import { pictureBox } from '@/shared/appearance';
import type { PictureSide } from '@/shared/appearance';
import { useChatStore, useMediaStore, useUiStateStore } from '@/stores';
import type { ImageRow } from '@/stores';

const props = withDefaults(defineProps<{ images: ImageRow[]; side?: PictureSide }>(), {
  side: 'under',
});

/** Beside text that is wide enough, where they stay in view along a long one; otherwise after it (TurnMessage.vue). */
const BESIDE = '@xl:sticky @xl:top-2 @xl:max-w-[45%] @xl:shrink-0 @xl:self-start';
const PLACE: Record<PictureSide, string> = {
  under: '',
  left: `@xl:order-first ${BESIDE}`,
  right: BESIDE,
};

const chat = useChatStore();
const media = useMediaStore();
const uiState = useUiStateStore();

const ACTIVE_HINT =
  'Image is still generating - regenerate and delete are disabled until it finishes.';

const toasts = useOutcomeToasts();
const actionErrorText = ref('');

// --- Which picture shows ------------------------------------------------------------------

const groups = computed(() => groupVariantImages(props.images));
const pictures = computed(() => groups.value.flatMap((group) => group.images));
const pickedId = ref('');
/** Starts at the newest version of the first picture; one that failed only when there is no other. */
const shownIndex = computed(() => {
  const picked = pictures.value.findIndex(({ id }) => id === pickedId.value);
  if (picked >= 0) return picked;
  const first = groups.value[0]?.images ?? [];
  const good = first.map((image) => image.status === 'ready' || isImageActive(image)).lastIndexOf(true);
  return good >= 0 ? good : Math.max(0, first.length - 1);
});
const shown = computed(() => pictures.value[shownIndex.value]);

function pick(image: ImageRow | undefined): void {
  if (image) pickedId.value = image.id;
}

function pictureLabel(image: ImageRow): string {
  const { index, count } = variantGroup(props.images, image.id);
  const name = `Image ${statusLabel(image.status)}: ${image.prompt || image.id}`;
  return count > 1 ? `${name}, version ${index + 1} of ${count}` : name;
}

// A picture that was just asked for comes into view while it is made.
watch(
  () => props.images.map((image) => image.id),
  (_, before) => pick(props.images.find((image) => !before.includes(image.id) && isImageActive(image))),
);

// --- Size ---------------------------------------------------------------------------------

const most = computed(() => pictureBox(uiState.prefs.appearance));
const box = computed(() => ({ width: `min(100%, ${most.value.width})`, height: most.value.height }));
const width = computed(
  () =>
    `min(100%, ${most.value.width}, calc(${most.value.height} * ${Math.max(...pictures.value.map(pictureRatio))}))`,
);

// --- Openers ------------------------------------------------------------------------------

function openLightbox(image: ImageRow): void {
  const chatId = chat.activeChatId;
  if (!chatId) return;
  media.openLightbox(chatId, image.id);
}

function openInspector(image: ImageRow, part?: 'regenerate'): void {
  const chatId = chat.activeChatId;
  if (!chatId) {
    actionErrorText.value = 'Open a chat to edit image generation';
    return;
  }
  media.openInspector(chatId, image.id, part);
}

// --- Actions ------------------------------------------------------------------------------

const asking = ref(false);

async function regenerate(image: ImageRow): Promise<void> {
  if (busy.value) return;
  actionErrorText.value = '';
  asking.value = true;
  const res = await chat.regenerateImage(image.id);
  asking.value = false;
  if (res.ok) {
    toasts.done('Image regenerate queued');
    return;
  }
  actionErrorText.value = res.error?.message ?? res.reason ?? 'Regenerate failed';
}

/** The first version holds the others together, so it goes only with all of them. */
const deleteItems = computed<DropdownMenuItem[]>(() => {
  const image = shown.value;
  if (!image) return [];
  const item = (label: string, group: boolean): DropdownMenuItem => ({
    label,
    icon: icons.trash,
    onSelect: () => requestDelete(image, group),
  });
  return [
    ...(groupRootId(image) === image.id ? [] : [item('Delete this version', false)]),
    item('Delete all versions', true),
  ];
});

const ACTION = {
  size: 'xs',
  color: 'neutral',
  variant: 'ghost',
  square: true,
  class: 'hit-target size-7 justify-center text-muted',
} as const;
const busy = computed(() => asking.value || !shown.value || isImageActive(shown.value));
/** What an action's button says, or why it waits. */
const says = (label: string) => ({ 'aria-label': label, title: busy.value ? ACTIVE_HINT : label, disabled: busy.value });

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

function requestDelete(image: ImageRow, group: boolean): void {
  if (isImageActive(image)) return;
  requestDeleteOpen({
    imageId: image.id,
    rootId: groupRootId(image),
    group,
  });
}
</script>

<template>
  <div
    v-if="shown"
    data-turn-images
    class="turn-images flex min-w-40 max-w-full flex-col items-center gap-1 max-md:gap-3"
    :class="PLACE[props.side]"
    :style="{ width }"
  >
    <div data-turn-image-actions role="group" aria-label="Picture actions" class="flex items-center gap-1 self-end max-md:gap-4">
      <UButton v-bind="{ ...ACTION, ...says('Regenerate picture') }" :icon="icons.rotateCcw" @click="regenerate(shown)" />
      <UButton
        v-bind="{ ...ACTION, ...says('Regenerate with changes') }"
        :icon="icons.pencil"
        @click="openInspector(shown, 'regenerate')"
      />
      <UButton
        v-bind="ACTION"
        :icon="icons.info"
        aria-label="Picture details"
        title="Picture details"
        @click="openInspector(shown)"
      />
      <UDropdownMenu v-if="variantGroupSize(props.images, shown.id) > 1" :items="deleteItems" :disabled="busy">
        <UButton v-bind="{ ...ACTION, ...says('Delete picture') }" :icon="icons.trash" />
      </UDropdownMenu>
      <UButton v-else v-bind="{ ...ACTION, ...says('Delete picture') }" :icon="icons.trash" @click="requestDelete(shown, false)" />
    </div>

    <SwipePages
      v-slot="{ index }"
      class="w-full justify-center"
      controls="row"
      :more="busy ? undefined : 'Make another version of this picture; the old one is kept'"
      @more="regenerate(shown)"
      noun="picture"
      mouse
      :index="shownIndex"
      :total="pictures.length"
      label="Pictures of this turn"
      :show="(index) => pick(pictures[index])"
    >
      <article
        v-for="image in pictures.slice(index, index + 1)"
        :key="image.id"
        class="flex w-full min-w-0 justify-center"
        :data-image-id="image.id"
        :data-turn-image-group="groupRootId(image)"
        :aria-label="pictureLabel(image)"
      >
        <ImageTile :image="image" :chat-id="chat.activeChatId" :box="box" openable @open="openLightbox" />
      </article>
    </SwipePages>

    <UAlert
      v-if="actionErrorText"
      data-turn-images-action-error
      color="error"
      variant="subtle"
      :title="actionErrorText"
      role="alert"
      class="w-full"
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
</template>
