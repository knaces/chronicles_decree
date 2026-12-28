<script setup lang="ts">
// The pictures of a turn, a section of its own beside or under the text: one shows
// whole, in the box set in Settings > Appearance, with its versions a swipe apart
// and its actions under it. A turn with several different pictures has a small copy
// of each below to pick from. The room for a picture is known before it is loaded,
// so the text around it stays where it is. A click opens the viewer. Images anchor
// to turns, never rows or prompts. No internal scroll.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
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

const THUMB = { width: '6rem', height: '3rem' };
const ACTIVE_HINT =
  'Image is still generating - regenerate and delete are disabled until it finishes.';

const toasts = useOutcomeToasts();
const actionErrorText = ref('');

// --- Which picture shows ------------------------------------------------------------------

const groups = computed(() => groupVariantImages(props.images));
const pickedRoot = ref('');
/** The version last looked at, per picture. */
const pickedVersion = ref<Record<string, string>>({});
const group = computed(
  () => groups.value.find(({ rootId }) => rootId === pickedRoot.value) ?? groups.value[0],
);
const versions = computed(() => group.value?.images ?? []);
/** The newest version, unless another was picked; one that failed only when there is no other. */
const shownIndex = computed(() => {
  const all = versions.value;
  const picked = all.findIndex(({ id }) => id === pickedVersion.value[group.value?.rootId ?? '']);
  if (picked >= 0) return picked;
  const good = all.map((image) => image.status === 'ready' || isImageActive(image)).lastIndexOf(true);
  return good >= 0 ? good : Math.max(0, all.length - 1);
});
const shown = computed(() => versions.value[shownIndex.value]);

function pick(image: ImageRow | undefined): void {
  if (!image) return;
  pickedRoot.value = groupRootId(image);
  pickedVersion.value[pickedRoot.value] = image.id;
}

function versionLabel(image: ImageRow, index: number): string {
  const name = `Image ${statusLabel(image.status)}: ${image.prompt || image.id}`;
  return versions.value.length > 1 ? `${name}, version ${index + 1} of ${versions.value.length}` : name;
}

// A picture that was just asked for comes into view while it is made.
watch(
  () => props.images.map((image) => image.id),
  (_, before) => pick(props.images.find((image) => !before.includes(image.id) && isImageActive(image))),
);

/** What stands for a picture in the row to pick from. */
const newestReady = (images: readonly ImageRow[]): ImageRow | undefined =>
  images.filter(({ status }) => status === 'ready').at(-1);

// --- Size ---------------------------------------------------------------------------------

const most = computed(() => pictureBox(uiState.prefs.appearance));
const box = computed(() => ({ width: `min(100%, ${most.value.width})`, height: most.value.height }));
/** Beside the text the section is as wide for every picture, or picking one would lay the text out again. */
const width = computed(() => {
  const widest = Math.max(...(props.side === 'under' ? versions.value : props.images).map(pictureRatio));
  return `min(100%, ${most.value.width}, calc(${most.value.height} * ${widest}))`;
});
/** As tall as the tallest version, so that swiping moves nothing below. */
const frame = computed(() => ({
  aspectRatio: String(Math.min(...versions.value.map(pictureRatio))),
  maxHeight: most.value.height,
}));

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
    v-if="group && shown"
    data-turn-images
    class="turn-images flex min-w-40 max-w-full flex-col items-center gap-1 max-md:gap-4"
    :class="PLACE[props.side]"
    :style="{ width }"
  >
    <SwipePages
      :key="group.rootId"
      v-slot="{ index }"
      class="w-full justify-center"
      controls="row"
      :more="busy ? undefined : 'Make another version of this picture; the old one is kept'"
      @more="regenerate(shown)"
      noun="version"
      mouse
      :index="shownIndex"
      :total="versions.length"
      label="Versions of this picture"
      :show="(index) => pick(versions[index])"
    >
      <div class="w-full" :style="frame">
        <article
          v-for="image in versions.slice(index, index + 1)"
          :key="image.id"
          class="flex w-full min-w-0 justify-center"
          :data-image-id="image.id"
          :data-turn-image-group="group.rootId"
          :aria-label="versionLabel(image, index)"
        >
          <ImageTile :image="image" :chat-id="chat.activeChatId" :box="box" openable @open="openLightbox" />
        </article>
      </div>
    </SwipePages>

    <div data-turn-image-actions role="group" aria-label="Picture actions" class="flex items-center gap-1 max-md:gap-4">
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
      <UDropdownMenu v-if="versions.length > 1" :items="deleteItems" :disabled="busy">
        <UButton v-bind="{ ...ACTION, ...says('Delete picture') }" :icon="icons.trash" />
      </UDropdownMenu>
      <UButton v-else v-bind="{ ...ACTION, ...says('Delete picture') }" :icon="icons.trash" @click="requestDelete(shown, false)" />
    </div>

    <ul v-if="groups.length > 1" class="flex flex-wrap justify-center gap-2 p-1" aria-label="Pictures of this turn">
      <li v-for="({ rootId, images }, at) in groups" :key="rootId">
        <button
          type="button"
          class="hit-target flex h-12 min-w-6 cursor-pointer items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          :class="rootId === group.rootId ? 'ring-2 ring-primary' : 'opacity-70 hover:opacity-100'"
          :aria-label="`Picture ${at + 1} of ${groups.length}`"
          :title="`Picture ${at + 1} of ${groups.length}`"
          :aria-pressed="rootId === group.rootId"
          :data-turn-picture="rootId"
          @click="pickedRoot = rootId"
        >
          <ImageTile
            v-if="newestReady(images)"
            :image="newestReady(images)!"
            :chat-id="chat.activeChatId"
            :box="THUMB"
            class="pointer-events-none"
          />
          <span v-else class="flex size-12 items-center justify-center rounded-md border border-default bg-muted">
            <UIcon :name="images.some(isImageActive) ? icons.image : icons.warning" class="size-5 text-muted" />
          </span>
        </button>
      </li>
    </ul>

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
