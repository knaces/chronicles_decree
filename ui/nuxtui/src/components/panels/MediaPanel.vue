<script setup lang="ts">
// `chat.media` surface body: turn-grouped image sections with counts and
// "Open turn" links, aspect-preserving tiles, session-only collapsed groups,
// and on-demand paging through chat.loadOlderImages. Host-agnostic panel
// body: natural flow only (the outer panel region owns scrolling); no delete
// or regenerate controls here (inspector and timeline card own those).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useOpenInApp } from '@/app/open-in-app';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UPageGrid from '@nuxt/ui/components/PageGrid.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import ImageTile from '@/components/media/ImageTile.vue';
import {
  galleryTurns,
  groupImagesByTurn,
  newestPictureTurns,
  turnLocation,
  type MediaTurnGroup,
} from '@/components/media/media-helpers';
import { useLiveAnnouncement } from '@/composables/use-live-announcement';
import { icons } from '@/design/icons';
import { useChatStore, useMediaStore, useUiStateStore } from '@/stores';
import type { ImageRow, UiError } from '@/stores';
import { formatUiErrorMeta } from '@/stores/helpers';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();

const openInApp = useOpenInApp();
const chat = useChatStore();
const media = useMediaStore();
const uiState = useUiStateStore();

const resolvedChatId = computed<string>(() => props.context?.chatId ?? chat.activeChatId ?? '');
const images = computed<ImageRow[]>(() => chat.images ?? []);
const turns = computed(() => chat.turns ?? []);
/** 0: every picture as a small tile. Else the newest turns, as large as the panel or window. */
const largeTurns = computed(() => uiState.prefs.galleryLargeTurns);
const SIZES = [
  { value: 0, label: 'All turns, small' },
  { value: 1, label: 'Latest turn, large' },
  ...[3, 5, 10].map((value) => ({ value, label: `Last ${value} turns, large` })),
];
const LARGE_BOX = { width: '100%', height: '80svh' };
const groups = computed<MediaTurnGroup[]>(() =>
  largeTurns.value > 0
    ? newestPictureTurns(images.value, turns.value, largeTurns.value)
    : groupImagesByTurn(images.value, turns.value),
);
const loading = computed(() => chat.loading === true && images.value.length === 0);
const empty = computed(() => !loading.value && images.value.length === 0);
const loadMoreVisible = computed(
  () => chat.hasMoreImages === true && (largeTurns.value === 0 || groups.value.length < largeTurns.value),
);
const mediaError = computed<UiError | null>(() => chat.lastMediaError ?? null);
const mediaErrorMeta = computed(() => formatUiErrorMeta(mediaError.value));
const retrying = computed(() => Boolean(chat.olderImagesLoading || chat.resyncing));

const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

// --- Media-ready live-region announcements (deduped by image id) -----------
// Baseline seeds only once the chat document/images are loaded. On list
// growth, an unknown -> ready id is late hydration/history and is ignored;
// only known non-ready -> ready transitions announce. Paged older images are
// historical (never announced); sets prune on chat switch and dispose.

const {
  message: mediaAnnouncement,
  announce: announceMedia,
  clear: clearMediaAnnouncement,
} = useLiveAnnouncement();

const chatReady = computed(
  () => Boolean(resolvedChatId.value) && chat.loading !== true && chat.chat != null,
);
let trackedChatId = '';
let baselineSeeded = false;
let knownImageStatuses = new Map<string, string>();
let announcedReadyIds = new Set<string>();
let neverAnnounceIds = new Set<string>();
let lowestKnownPosition: number | null = null;
let loadingOlder = false;

function readyMessageFor(image: ImageRow): string {
  const prompt = (image.prompt ?? '').trim();
  if (!prompt) return 'Image ready';
  const snippet = prompt.length > 60 ? `${prompt.slice(0, 59)}...` : prompt;
  return `Image ready: ${snippet}`;
}

function pruneReadinessTracking(): void {
  knownImageStatuses = new Map();
  announcedReadyIds = new Set();
  neverAnnounceIds = new Set();
  lowestKnownPosition = null;
  baselineSeeded = false;
  clearMediaAnnouncement();
}

function seedMediaBaseline(list: readonly ImageRow[]): void {
  knownImageStatuses = new Map();
  announcedReadyIds = new Set();
  neverAnnounceIds = new Set();
  lowestKnownPosition = null;
  for (const image of list) {
    const status = String(image.status);
    knownImageStatuses.set(image.id, status);
    if (status === 'ready') announcedReadyIds.add(image.id);
    if (typeof image.position === 'number' && Number.isFinite(image.position)) {
      lowestKnownPosition =
        lowestKnownPosition === null
          ? image.position
          : Math.min(lowestKnownPosition, image.position);
    }
  }
  baselineSeeded = true;
}

watch(
  () => [resolvedChatId.value, chatReady.value, images.value] as const,
  ([chatId, ready, list]) => {
    if (!chatId) {
      if (trackedChatId) {
        trackedChatId = '';
        pruneReadinessTracking();
      }
      return;
    }
    if (chatId !== trackedChatId) {
      trackedChatId = chatId;
      pruneReadinessTracking();
    }
    if (!ready) return;
    if (!baselineSeeded) {
      seedMediaBaseline(list);
      return;
    }
    const historicalNow = loadingOlder || chat.olderImagesLoading === true;
    const newlyReady: ImageRow[] = [];
    const nextStatuses = new Map<string, string>();
    const nextAnnounced = new Set<string>();
    let nextLowest = lowestKnownPosition;
    for (const image of list) {
      const status = String(image.status);
      const position =
        typeof image.position === 'number' && Number.isFinite(image.position)
          ? image.position
          : null;
      nextStatuses.set(image.id, status);
      const previousStatus = knownImageStatuses.get(image.id);
      const unknown = previousStatus === undefined;
      const olderThanKnown =
        unknown &&
        position !== null &&
        lowestKnownPosition !== null &&
        position < lowestKnownPosition;
      const newlyHistorical = unknown && (historicalNow || olderThanKnown);
      if (newlyHistorical) neverAnnounceIds.add(image.id);
      const historical = newlyHistorical || neverAnnounceIds.has(image.id);
      const wasAnnounced = announcedReadyIds.has(image.id) || neverAnnounceIds.has(image.id);
      if (historical) {
        if (status === 'ready' || wasAnnounced) nextAnnounced.add(image.id);
      } else if (status === 'ready') {
        if (wasAnnounced) {
          nextAnnounced.add(image.id);
        } else if (unknown || previousStatus === 'ready') {
          // Unknown ready growth is late hydration/history: never announce.
          nextAnnounced.add(image.id);
        } else {
          nextAnnounced.add(image.id);
          newlyReady.push(image);
        }
      }
      if (position !== null) {
        nextLowest = nextLowest === null ? position : Math.min(nextLowest, position);
      }
    }
    knownImageStatuses = nextStatuses;
    announcedReadyIds = nextAnnounced;
    lowestKnownPosition = nextLowest;
    if (newlyReady.length === 0) return;
    const message =
      newlyReady.length === 1
        ? readyMessageFor(newlyReady[0] as ImageRow)
        : `${newlyReady.length} images ready`;
    announceMedia(message);
  },
  { immediate: true },
);

function isCollapsed(key: string): boolean {
  const id = resolvedChatId.value;
  if (!id) return false;
  return media.isGroupCollapsed(id, key);
}

function toggleGroup(key: string): void {
  const id = resolvedChatId.value;
  if (!id) return;
  media.toggleGroup(id, key);
}

function openTurn(group: MediaTurnGroup): void {
  const chatId = resolvedChatId.value;
  const target = group.openTurn;
  if (!chatId || !target) return;
  void openInApp(turnLocation(chatId, target));
}

function openLightbox(image: ImageRow): void {
  const chatId = resolvedChatId.value;
  if (!chatId) return;
  media.openLightbox(chatId, image.id);
}

/** The newest turn that has a picture, for the header's viewer button. */
const latestImage = computed<ImageRow | null>(() => {
  const anchored = galleryTurns(images.value, turns.value).filter((group) => group.openTurn);
  return anchored[anchored.length - 1]?.images[0] ?? null;
});

async function loadOlder(): Promise<void> {
  if (!resolvedChatId.value) return;
  if (chat.olderImagesLoading || !chat.hasMoreImages) return;
  loadingOlder = true;
  try {
    const rows = (await chat.loadOlderImages()) as ImageRow[] | null | undefined;
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (
          row &&
          typeof row.id === 'string' &&
          !knownImageStatuses.has(row.id)
        ) {
          neverAnnounceIds.add(row.id);
        }
      }
    }
  } finally {
    loadingOlder = false;
  }
}

/** Retry the recorded media failure through the store (clears + dispatches recorded op). */
function retryMedia(): void {
  if (!resolvedChatId.value || retrying.value) return;
  void chat.retryMedia();
}

function attachObserver(el: HTMLElement | null): void {
  observer?.disconnect();
  observer = null;
  if (!el || typeof IntersectionObserver === 'undefined') return;
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadOlder();
    },
    { rootMargin: '200px' },
  );
  observer.observe(el);
}

watch(sentinel, (el) => attachObserver(el), { flush: 'post' });

onMounted(() => attachObserver(sentinel.value));
onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  trackedChatId = '';
  loadingOlder = false;
  pruneReadinessTracking();
});
</script>

<template>
  <div data-media-panel class="flex min-w-0 flex-col gap-3 p-3" aria-label="Gallery panel">
    <div
      class="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-media-announcements
    >
      {{ mediaAnnouncement }}
    </div>
    <p v-if="!resolvedChatId" class="text-sm text-muted">Open a chat to browse its images.</p>

    <template v-else>
      <UAlert
        v-if="mediaErrorMeta"
        data-media-error
        color="error"
        variant="subtle"
        :title="mediaErrorMeta.message"
        :description="mediaErrorMeta.meta || undefined"
        role="alert"
      >
        <template #actions>
          <UButton
            data-media-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target touch-square"
            :loading="retrying"
            :disabled="retrying"
            @click="retryMedia"
          />
        </template>
      </UAlert>

      <div
        v-if="loading"
        data-media-loading
        class="flex flex-col gap-2"
        role="status"
        aria-busy="true"
        aria-live="polite"
        aria-label="Loading media"
      >
        <USkeleton class="h-4 w-1/3 max-w-full" />
        <UPageGrid class="grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))]! gap-2">
          <USkeleton v-for="n in 4" :key="n" class="h-28 w-full" />
        </UPageGrid>
      </div>

      <PanelEmpty
        v-else-if="empty && !mediaErrorMeta"
        data-media-empty
        :icon="icons.image"
        title="Gallery"
        text="No pictures in this chat yet. Pictures made or added here are collected in this panel."
      />

      <template v-else-if="!empty">
        <div class="flex flex-wrap items-center gap-2">
          <USelect
            :items="SIZES"
            :model-value="largeTurns"
            aria-label="Pictures shown"
            size="sm"
            class="touch-target min-w-44"
            data-media-size
            @update:model-value="(value) => uiState.setPref('galleryLargeTurns', Number(value))"
          />
          <UButton
            v-if="latestImage"
            data-media-latest
            :icon="icons.image"
            label="View latest turn"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="openLightbox(latestImage)"
          />
        </div>
        <section
          v-for="group in groups"
          :key="group.key"
          class="flex min-w-0 flex-col gap-2"
          :data-media-group="group.key"
          :aria-label="group.label"
        >
          <header class="flex flex-wrap items-center gap-2">
            <UButton
              data-media-group-toggle
              :icon="isCollapsed(group.key) ? icons.chevronRight : icons.chevronDown"
              :label="group.label"
              :aria-expanded="!isCollapsed(group.key)"
              :aria-label="`${isCollapsed(group.key) ? 'Expand' : 'Collapse'} ${group.label}`"
              size="xs"
              color="neutral"
              variant="ghost"
              class="touch-target touch-square"
              @click="toggleGroup(group.key)"
            />
            <span data-media-group-count class="text-meta text-muted tabular-nums">
              {{ group.count }} {{ group.count === 1 ? 'image' : 'images' }}
            </span>
            <span class="grow" />
            <UButton
              v-if="group.openTurn"
              data-media-open-turn
              label="Open turn"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target touch-square"
              @click="openTurn(group)"
            />
          </header>

          <UPageGrid
            v-if="!isCollapsed(group.key)"
            :class="largeTurns > 0 ? 'grid-cols-1! justify-items-center gap-3' : 'grid-cols-[repeat(auto-fill,minmax(min(100%,9rem),1fr))]! gap-2'"
          >
            <ImageTile
              v-for="image in group.images"
              :key="image.id"
              :image="image"
              :chat-id="resolvedChatId"
              :data-media-tile="image.id"
              :box="largeTurns > 0 ? LARGE_BOX : undefined"
              openable
              @open="openLightbox"
            />
          </UPageGrid>
        </section>
      </template>

      <div v-if="loadMoreVisible" data-media-load-more class="flex justify-center py-1">
        <UButton
          :icon="icons.refreshCw"
          label="Load older images"
          size="sm"
          color="neutral"
          variant="ghost"
          class="touch-target"
          :loading="chat.olderImagesLoading"
          :disabled="chat.olderImagesLoading"
          @click="loadOlder"
        />
        <span ref="sentinel" class="sr-only" aria-hidden="true" />
      </div>
    </template>
  </div>
</template>
