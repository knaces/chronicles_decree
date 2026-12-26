<script setup lang="ts">
// MediaLightbox.vue: fullscreen image viewer, stepping through a chat's
// pictures turn by turn (with a jump to the turn), bound to
// the media store (root host) or the pinned popout context. LightboxPicture
// owns each picture with its zoom and states, SwipePages the swipe between them.
// Here: arrows within the variant group (or the turn's pictures) and the
// Inspect opener. Overlay Close comes from
// DialogContainer; window Close is provided by the page frame. Global
// +/-/0/ArrowLeft/ArrowRight/Escape keys apply only while this lightbox is the
// topmost visible dialog and no editable field or inspector is in front;
// prevented keys stop here so the vendor overlay does not double-handle Escape.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ScrollPane from '@/components/container/ScrollPane.vue';
import { useOpenInApp } from '@/app/open-in-app';
import ImageTile from './ImageTile.vue';
import PublicLinkButton from './PublicLinkButton.vue';
import MediaSurfaceFrame from './MediaSurfaceFrame.vue';
import ZoomControls from './ZoomControls.vue';
import LightboxPicture from './LightboxPicture.vue';
import SwipePages from '@/components/container/SwipePages.vue';
import { isEditableTarget, isTopmostDialog, shortcutBlocked, topmostDialog } from '@/app/hotkeys';
import { useMediaDialogFrame } from '@/composables/use-media-dialog-frame';
import { icons } from '@/design/icons';
import { useChatStore, useMediaStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';
import {
  galleryTurnLabel,
  galleryTurns,
  statusLabel,
  turnLocation,
  variantGroup,
  wrapIndex,
} from './media-helpers';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const media = useMediaStore();

const rootRef = ref<HTMLElement | null>(null);
const resolvedChatId = computed<string>(() => props.context?.chatId ?? chat.activeChatId ?? '');
const storeMatchesChat = computed(() => {
  const target = media.lightbox;
  return target !== null && target.chatId === resolvedChatId.value;
});
const storeManaged = computed(() => storeMatchesChat.value);
const storeImageId = computed(() => (storeMatchesChat.value ? media.lightbox?.imageId ?? '' : ''));
const contextImageId = computed(() => props.context?.extra?.image ?? '');
const localId = ref(contextImageId.value);

const { open, windowHost, closeSurface: requestClose, onOpenChange } = useMediaDialogFrame({
  storeManaged,
  closeStoreDialog: () => media.closeLightbox(),
});

watch(contextImageId, (id) => {
  if (id) localId.value = id;
});
watch(storeImageId, (id) => {
  if (id) localId.value = id;
});

const currentId = computed(
  () => storeImageId.value || localId.value || contextImageId.value || media.lightbox?.imageId || '',
);

const images = computed(() => chat.images ?? []);
const image = computed(() => {
  const id = currentId.value;
  if (!id) return null;
  return images.value.find((entry) => entry.id === id) ?? null;
});
const group = computed(() => variantGroup(images.value, currentId.value));

// --- Turns ----------------------------------------------------------------------------

const openInApp = useOpenInApp();
const turnGroups = computed(() => galleryTurns(images.value, chat.turns ?? []));
const turnIndex = computed(() =>
  turnGroups.value.findIndex((entry) => entry.images.some((row) => row.id === currentId.value)),
);
const turnGroup = computed(() => turnGroups.value[turnIndex.value] ?? null);
const showTurns = computed(
  () =>
    turnGroup.value !== null &&
    (turnGroups.value.length > 1 ||
      turnGroup.value.images.length > 1 ||
      turnGroup.value.openTurn !== null),
);
/** Where the shown picture sits among its turn's pictures, when there are several. */
const pictureOfTurn = computed(() => {
  const list = turnGroup.value?.images ?? [];
  const at = list.findIndex((row) => row.id === currentId.value);
  return list.length > 1 && at >= 0 ? ` - picture ${at + 1} of ${list.length}` : '';
});
const hasEarlierTurn = computed(() => turnIndex.value > 0 || chat.hasMoreImages === true);
const hasLaterTurn = computed(
  () => turnIndex.value >= 0 && turnIndex.value < turnGroups.value.length - 1,
);
const loadingTurns = ref(false);

function showImage(id: string): void {
  localId.value = id;
  if (storeManaged.value && resolvedChatId.value) {
    media.openLightbox(resolvedChatId.value, id);
  }
}

async function stepTurn(delta: -1 | 1): Promise<void> {
  if (turnIndex.value < 0 || loadingTurns.value) return;
  // Paging goes through the active chat, so only page for that one.
  if (delta < 0 && turnIndex.value === 0 && chat.hasMoreImages === true) {
    if (resolvedChatId.value !== chat.activeChatId) return;
    loadingTurns.value = true;
    try {
      await chat.loadOlderImages();
    } finally {
      loadingTurns.value = false;
    }
  }
  const next = turnGroups.value[turnIndex.value + delta];
  const target = next?.images.find((row) => row.status === 'ready') ?? next?.images[0];
  if (target) showImage(target.id);
}

function goToTurn(): void {
  const target = turnGroup.value?.openTurn;
  if (!target || !resolvedChatId.value) return;
  const location = turnLocation(resolvedChatId.value, target);
  requestClose();
  void openInApp(location);
}

const stage = ref<InstanceType<typeof LightboxPicture> | null>(null);
const zoom = ref(1);
watch(currentId, () => (zoom.value = 1));

/** What the arrows and a swipe step through: the variants, else the turn's pictures. */
const pages = computed(() => {
  if (group.value.count > 1) return { ...group.value, noun: 'variant' };
  const list = turnGroup.value?.images ?? (image.value ? [image.value] : []);
  const index = Math.max(0, list.findIndex((row) => row.id === currentId.value));
  return { images: list, index, count: list.length, noun: 'picture' };
});

function showPage(index: number): void {
  const next = pages.value.images[index];
  if (next) showImage(next.id);
}

function stepImage(delta: -1 | 1): void {
  if (pages.value.count > 1) showPage(wrapIndex(pages.value.index + delta, pages.value.count));
}

function openInspector(): void {
  if (!image.value || !resolvedChatId.value) return;
  media.openInspector(resolvedChatId.value, currentId.value);
}

function handleKey(event: KeyboardEvent, action: () => void): void {
  event.preventDefault();
  event.stopPropagation();
  action();
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value) return;
  const inspector = media.inspector;
  if (inspector && inspector.chatId === resolvedChatId.value) return;
  if (windowHost.value ? topmostDialog() !== null : !isTopmostDialog(rootRef.value)) return;
  if (isEditableTarget(event.target)) return;
  if (!shortcutBlocked(event, '+') || !shortcutBlocked(event, '=')) {
    handleKey(event, () => stage.value?.zoomIn());
    return;
  }
  if (!shortcutBlocked(event, '-') || !shortcutBlocked(event, '_')) {
    handleKey(event, () => stage.value?.zoomOut());
    return;
  }
  if (!shortcutBlocked(event, '0')) {
    handleKey(event, () => stage.value?.reset());
    return;
  }
  if (!shortcutBlocked(event, 'ArrowLeft')) {
    handleKey(event, () => stepImage(-1));
    return;
  }
  if (!shortcutBlocked(event, 'ArrowRight')) {
    handleKey(event, () => stepImage(1));
    return;
  }
  if (!shortcutBlocked(event, 'ArrowUp')) {
    handleKey(event, () => void stepTurn(-1));
    return;
  }
  if (!shortcutBlocked(event, 'ArrowDown')) {
    handleKey(event, () => void stepTurn(1));
    return;
  }
  if (!shortcutBlocked(event, 'Escape')) {
    handleKey(event, requestClose);
    return;
  }
  if (!event.defaultPrevented && (event.key === 'Escape' || event.key === 'Esc')) {
    // Reka's DismissableLayer ignores IME/modifier flags on Escape and would
    // dismiss the dialog; keep those passes from reaching the vendor layer.
    event.stopPropagation();
  }
}

onMounted(() => {
  // Capture phase so topmost/modifier/IME Escape decisions precede the vendor
  // overlay's window-level dismiss listener.
  window.addEventListener('keydown', onKeydown, true);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <MediaSurfaceFrame
    title="Image"
    :window-host="windowHost"
    :fullscreen="true"
    :open="open"
    @update:open="onOpenChange"
  >
    <template #default>
      <div ref="rootRef" data-media-lightbox class="flex h-full min-h-0 min-w-0 flex-col gap-2 p-3">
        <div class="flex flex-wrap items-center gap-2">
          <template v-if="pages.count > 1">
            <UButton
              data-lightbox-prev
              :icon="icons.chevronLeft"
              size="sm"
              color="neutral"
              variant="ghost"
              square
              class="touch-target touch-square"
              :aria-label="`Previous ${pages.noun}`"
              :title="`Previous ${pages.noun}`"
              @click="stepImage(-1)"
            />
            <span data-lightbox-count class="text-meta text-muted tabular-nums">
              {{ pages.index + 1 }} / {{ pages.count }}
            </span>
            <UButton
              data-lightbox-next
              :icon="icons.chevronRight"
              size="sm"
              color="neutral"
              variant="ghost"
              square
              class="touch-target touch-square"
              :aria-label="`Next ${pages.noun}`"
              :title="`Next ${pages.noun}`"
              @click="stepImage(1)"
            />
          </template>

          <span class="grow" />

          <ZoomControls
            :scale="zoom"
            @in="stage?.zoomIn()"
            @out="stage?.zoomOut()"
            @reset="stage?.reset()"
          />
          <UButton
            v-if="image && resolvedChatId"
            data-lightbox-inspect
            label="Inspect"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target touch-square"
            @click="openInspector"
          />
        </div>

        <nav
          v-if="showTurns && turnGroup"
          data-lightbox-turns
          class="flex min-w-0 flex-wrap items-center gap-2"
          aria-label="Pictures by turn"
        >
          <UButton
            data-lightbox-turn-prev
            label="Earlier turn"
            size="sm"
            color="neutral"
            variant="ghost"
            class="touch-target"
            :disabled="!hasEarlierTurn"
            :loading="loadingTurns"
            @click="stepTurn(-1)"
          />
          <span data-lightbox-turn class="text-meta text-muted tabular-nums" role="status">
            {{ galleryTurnLabel(turnGroup) }}
          </span>
          <UButton
            data-lightbox-turn-next
            label="Later turn"
            size="sm"
            color="neutral"
            variant="ghost"
            class="touch-target"
            :disabled="!hasLaterTurn"
            @click="stepTurn(1)"
          />
          <span class="grow" />
          <UButton
            v-if="turnGroup.openTurn && !windowHost"
            data-lightbox-goto-turn
            label="Go to turn"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="goToTurn"
          />
        </nav>

        <div
          class="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md bg-elevated"
          data-lightbox-stage
        >
          <SwipePages
            v-if="image"
            v-slot="{ index, active }"
            :index="pages.index"
            :total="pages.count"
            :label="`Pictures: ${pages.noun}s`"
            :show="showPage"
            :locked="zoom > 1"
            mouse
            fill
            class="w-full"
          >
            <LightboxPicture
              :ref="(picture) => { if (active) stage = picture as typeof stage; }"
              :image="pages.images[index] ?? image"
              :chat-id="resolvedChatId"
              :active="active"
              :scale="active ? zoom : 1"
              @update:scale="(scale) => { if (active) zoom = scale; }"
            />
          </SwipePages>

          <div
            v-else
            data-lightbox-missing
            class="flex flex-col items-center gap-2 p-4 text-center"
          >
            <p class="text-sm text-muted">Image unavailable</p>
            <p class="text-meta text-muted">This image is no longer available in the loaded chat.</p>
          </div>
        </div>

        <ul
          v-if="turnGroup && turnGroup.images.length > 1"
          data-lightbox-strip
          class="flex shrink-0 gap-2 overflow-x-auto p-0.5"
          aria-label="Pictures of this turn"
        >
          <li
            v-for="row in turnGroup.images"
            :key="row.id"
            class="w-16 shrink-0 rounded-md"
            :class="row.id === currentId ? 'outline-2 outline-primary' : ''"
            :aria-current="row.id === currentId ? 'true' : undefined"
          >
            <ImageTile
              :image="row"
              :chat-id="resolvedChatId"
              max-height="4rem"
              openable
              @open="showImage($event.id)"
            />
          </li>
        </ul>

        <div
          v-if="image"
          data-lightbox-caption
          class="flex min-w-0 flex-wrap items-center gap-2 text-meta text-muted"
        >
          <span data-lightbox-status>{{ statusLabel(image.status) }}{{ pictureOfTurn }}</span>
          <PublicLinkButton
            v-if="image.status === 'ready'"
            kind="chat"
            :owner-id="resolvedChatId"
            :media-id="image.id"
          />
          <span v-if="image.width && image.height">{{ image.width }} x {{ image.height }}</span>
          <ScrollPane class="max-h-24 min-w-0 flex-1 basis-60 wrap-anywhere" data-lightbox-prompt>
            {{ image.prompt || 'No prompt' }}
          </ScrollPane>
        </div>
      </div>
    </template>
  </MediaSurfaceFrame>
</template>
