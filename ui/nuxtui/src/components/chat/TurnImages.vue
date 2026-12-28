<script setup lang="ts">
// The pictures of a turn, a section of its own beside or under the text: each shows
// whole, in the box set in Settings > Appearance, with its actions above it. Under the
// text as many stand side by side as fit, beside it one; the others are a swipe apart,
// the versions of a picture next to each other. The heights are known before anything
// is loaded, so the text around stays where it is. A click opens the viewer. Images
// anchor to turns, never rows or prompts. No internal scroll.
import { computed, ref, watch } from 'vue';
import { useElementSize } from '@vueuse/core';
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
/** Room for the actions above a narrow picture, and between two pictures. */
const LEAST_PX = 160;
const GAP_PX = 16;
const pictureWidth = (ratio: number) =>
  `min(100%, max(${LEAST_PX}px, min(${most.value.width}, calc(${most.value.height} * ${ratio}))))`;

const section = ref<HTMLElement | null>(null);
const boxProbe = ref<HTMLElement | null>(null);
const { width: room } = useElementSize(computed(() => section.value?.parentElement));
const { width: mostWidth, height: mostHeight } = useElementSize(boxProbe);
const widthPx = (image: ImageRow) =>
  Math.max(LEAST_PX, Math.min(mostWidth.value, mostHeight.value * pictureRatio(image)));

/** The pictures that show together: whole ones only, so a page never cuts one off. */
const pages = computed(() => {
  const list: { images: ImageRow[]; width: number }[] = [];
  for (const image of pictures.value) {
    const last = list.at(-1);
    const wider = last ? last.width + GAP_PX + widthPx(image) : 0;
    if (last && props.side === 'under' && wider <= room.value) {
      last.images.push(image);
      last.width = wider;
    } else list.push({ images: [image], width: widthPx(image) });
  }
  return list;
});
const together = computed(() => pages.value.length < pictures.value.length);
const pageIndex = computed(() => Math.max(0, pages.value.findIndex(({ images }) => images.includes(shown.value!))));
const width = computed(() =>
  together.value
    ? `min(100%, ${Math.ceil(Math.max(...pages.value.map((page) => page.width)))}px)`
    : pictureWidth(Math.max(...pictures.value.map(pictureRatio))),
);
/** A line of arrows and dots spaced for the finger, which can be wider than a small picture. */
const dotsWidth = computed(() => `min(100%, max(${LEAST_PX}px, ${pages.value.length * 2 + 6.5}rem))`);
/** The arrow after the last page makes a version of the picture seen alone; of several it could mean any. */
const alone = computed(() => {
  const last = pages.value.at(-1)?.images ?? [];
  return last.length === 1 ? last[0] : undefined;
});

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
  if (isBusy(image)) return;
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
function deleteItems(image: ImageRow): DropdownMenuItem[] {
  const item = (label: string, group: boolean): DropdownMenuItem => ({
    label,
    icon: icons.trash,
    onSelect: () => requestDelete(image, group),
  });
  return [
    ...(groupRootId(image) === image.id ? [] : [item('Delete this version', false)]),
    item('Delete all versions', true),
  ];
}

const ACTION = {
  size: 'xs',
  color: 'neutral',
  variant: 'ghost',
  square: true,
  class: 'hit-target size-7 justify-center text-muted',
} as const;
const isBusy = (image: ImageRow) => asking.value || isImageActive(image);
/** What an action's button says, or why it waits. */
const says = (image: ImageRow, label: string) => ({
  'aria-label': label,
  title: isBusy(image) ? ACTIVE_HINT : label,
  disabled: isBusy(image),
});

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
    ref="section"
    data-turn-images
    class="turn-images relative flex min-w-40 max-md:min-w-(--dots-width) max-w-full flex-col items-center gap-1 max-md:gap-3"
    :class="PLACE[props.side]"
    :style="{ width, '--dots-width': dotsWidth }"
  >
    <div class="absolute size-0 overflow-hidden" aria-hidden="true"><div ref="boxProbe" :style="most" /></div>
    <SwipePages
      v-slot="{ index }"
      class="w-full justify-center"
      controls="row"
      :more="alone && !isBusy(alone) ? 'Make another version of this picture; the old one is kept' : undefined"
      :noun="together ? 'pictures' : 'picture'"
      :dot="together ? 'Pictures, part' : 'Picture'"
      mouse
      :index="pageIndex"
      :total="pages.length"
      label="Pictures of this turn"
      :show="(index) => pick(pages[index]?.images[0])"
      @more="alone && regenerate(alone)"
    >
      <div class="flex" :class="together ? '' : 'justify-center'" :style="{ gap: `${GAP_PX}px` }">
        <article
          v-for="image in pages[index]?.images"
          :key="image.id"
          class="flex min-w-0 flex-col items-center gap-1 max-md:gap-3"
          :style="{ width: pictureWidth(pictureRatio(image)) }"
          :data-image-id="image.id"
          :data-turn-image-group="groupRootId(image)"
          :aria-label="pictureLabel(image)"
        >
          <div data-turn-image-actions role="group" aria-label="Picture actions" class="flex items-center gap-1 self-end max-md:gap-4">
            <UButton v-bind="{ ...ACTION, ...says(image, 'Regenerate picture') }" :icon="icons.rotateCcw" @click="regenerate(image)" />
            <UButton
              v-bind="{ ...ACTION, ...says(image, 'Regenerate with changes') }"
              :icon="icons.pencil"
              @click="openInspector(image, 'regenerate')"
            />
            <UButton
              v-bind="ACTION"
              :icon="icons.info"
              aria-label="Picture details"
              title="Picture details"
              @click="openInspector(image)"
            />
            <UDropdownMenu
              v-if="variantGroupSize(props.images, image.id) > 1"
              :items="deleteItems(image)"
              :disabled="isBusy(image)"
            >
              <UButton v-bind="{ ...ACTION, ...says(image, 'Delete picture') }" :icon="icons.trash" />
            </UDropdownMenu>
            <UButton
              v-else
              v-bind="{ ...ACTION, ...says(image, 'Delete picture') }"
              :icon="icons.trash"
              @click="requestDelete(image, false)"
            />
          </div>
          <ImageTile :image="image" :chat-id="chat.activeChatId" :box="box" openable @open="openLightbox" />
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
