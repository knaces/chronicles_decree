<script setup lang="ts">
// The pictures of a turn: one at a time, whole and in its own proportions, in a
// box of the size set in Settings > Appearance; several are a swipe apart, with
// the versions of a picture next to each other. The box is as tall as the tallest
// of them and known before a picture is loaded, so the text around it stays where
// it is. A click opens the viewer; the menu on the picture regenerates, edits and
// deletes. Images anchor to turns, never rows or prompts. No internal scroll.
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
  variantGroupSize,
} from '@/components/media/media-helpers';
import { icons } from '@/design/icons';
import type { PictureSide } from '@/shared/appearance';
import { useChatStore, useMediaStore, useUiStateStore } from '@/stores';
import type { ImageRow } from '@/stores';

const props = withDefaults(defineProps<{ images: ImageRow[]; side?: PictureSide }>(), {
  side: 'under',
});

/** Beside text that is wide enough, and above its box, which reaches under a float; otherwise after it (TurnMessage.vue). */
const PLACE: Record<PictureSide, string> = {
  under: '',
  left: 'relative z-1 order-last @xl:float-left @xl:mr-4 @xl:mb-2 @xl:max-w-[45%]',
  right: 'relative z-1 order-last @xl:float-right @xl:ml-4 @xl:mb-2 @xl:max-w-[45%]',
};

const chat = useChatStore();
const media = useMediaStore();
const uiState = useUiStateStore();

const ACTIVE_HINT =
  'Image is still generating - regenerate and delete are disabled until it finishes.';

const toasts = useOutcomeToasts();
const actionErrorText = ref('');

// --- Which picture shows ------------------------------------------------------------------

const pictures = computed(() =>
  groupVariantImages(props.images).flatMap((group) =>
    group.images.map((image, index) => ({
      image,
      label: [
        `Image ${statusLabel(image.status)}: ${image.prompt || image.id}`,
        group.images.length > 1 ? `version ${index + 1} of ${group.images.length}` : '',
      ]
        .filter(Boolean)
        .join(', '),
    })),
  ),
);
const shownId = ref('');
const shownIndex = computed(() =>
  Math.max(0, pictures.value.findIndex(({ image }) => image.id === shownId.value)),
);

function show(index: number): void {
  shownId.value = pictures.value[index]?.image.id ?? '';
}

// A picture that was just asked for comes into view while it is made.
watch(
  () => props.images.map((image) => image.id),
  (_, before) => {
    const started = props.images.find((image) => !before.includes(image.id) && isImageActive(image));
    if (started) shownId.value = started.id;
  },
);

// --- Size ---------------------------------------------------------------------------------

/** Neither side of a picture goes over this. */
const longest = computed(() => `min(${uiState.prefs.appearance.pictureSize}rem, 70svh)`);
const ratios = computed(() => props.images.map(pictureRatio));
const width = computed(() => `min(100%, calc(${longest.value} * ${Math.min(1, Math.max(...ratios.value))}))`);
const frame = computed(() => ({ aspectRatio: String(Math.min(...ratios.value)), maxHeight: longest.value }));
const box = computed(() => ({ width: `min(100%, ${longest.value})`, height: longest.value }));
/** Pictures of other proportions keep to the outer edge. The arrows do not: the reply's own is out there. */
const edge = computed(() => (props.side === 'right' ? '@xl:justify-end' : ''));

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
  const res = await chat.regenerateImage(image.id);
  if (res.ok) {
    toasts.done('Image regenerate queued');
    return;
  }
  actionErrorText.value = res.error?.message ?? res.reason ?? 'Regenerate failed';
}

/** The first version holds the others together, so it goes only with all of them. */
function deleteItems(image: ImageRow): DropdownMenuItem[] {
  const item = (label: string, group: boolean): DropdownMenuItem => ({
    label,
    icon: icons.trash,
    disabled: isImageActive(image),
    onSelect: () => requestDelete(image, group),
  });
  if (variantGroupSize(props.images, image.id) <= 1) return [item('Delete', false)];
  return [
    ...(groupRootId(image) === image.id ? [] : [item('Delete this version', false)]),
    item('Delete all versions', true),
  ];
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
    ...deleteItems(image),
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
    toasts.done('Image replacement queued');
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
    v-if="props.images.length > 0"
    data-turn-images
    class="turn-images flex min-w-28 flex-col gap-2"
    :class="PLACE[props.side]"
    :style="{ width }"
  >
    <SwipePages
      v-slot="{ index }"
      :controls="pictures.length > 1 ? 'row' : undefined"
      noun="picture"
      wrap
      mouse
      :index="shownIndex"
      :total="pictures.length"
      label="Pictures of this turn"
      :show="show"
    >
      <div class="w-full" :style="frame">
        <article
          v-for="{ image, label } in pictures.slice(index, index + 1)"
          :key="image.id"
          class="flex w-full min-w-0"
          :class="edge"
          :data-image-id="image.id"
          :data-turn-image-group="groupRootId(image)"
          :aria-label="label"
        >
          <ImageTile :image="image" :chat-id="chat.activeChatId" :box="box" openable @open="openLightbox">
            <div class="absolute top-2 right-2 opacity-80 focus-within:opacity-100 hover:opacity-100">
              <UDropdownMenu :items="actionItems(image)">
                <UButton
                  data-turn-image-actions
                  :icon="icons.ellipsis"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  square
                  aria-label="Image actions"
                  :title="isImageActive(image) ? ACTIVE_HINT : 'Image actions'"
                  class="hit-target size-7 justify-center"
                />
              </UDropdownMenu>
            </div>
          </ImageTile>
        </article>
      </div>
    </SwipePages>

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
