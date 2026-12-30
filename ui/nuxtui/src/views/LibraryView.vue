<script setup lang="ts">
// Library container (/library/:kind?/:id?): header title and kind tabs; body =
// SplitPaneLayout: with no record open the list fills the page as cards; with one
// it is a rail (with the kind's New, Guided add and Import) -> flex
// detail, or a responsive single-pane list/detail flow below the container
// breakpoint. The open record carries Close. Both layouts
// are the same mounted panes (SplitPaneLayout `stacked`), so resizing keeps
// editors, dialogs, and scroll; the narrow list is inert + aria-hidden while
// the detail pane covers it. Route
// selection is guarded by the shared drafts leave prompt; per-kind
// search/filter/sort/selection state lives in the library store view state.
// Detail renders the `library.editor` surface body via SurfaceHost.
import { computed, provide, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { pageDraftKeys } from '@/app/chat-route';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import ContainerTabs from '@/components/container/ContainerTabs.vue';
import { EDITOR_CLOSE_KEY } from '@/components/container/editor-host';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';
import type { PaneDescriptor, SurfaceTab } from '@/components/container/types';
import { useContainerWidth } from '@/composables/use-container-width';
import {
  findElementByAttributes,
  useNarrowDetailFocus,
} from '@/composables/use-narrow-detail-focus';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { DEFAULT_LIBRARY_KIND, LIBRARY_KINDS, LIBRARY_MUSIC, normalizeLibraryKind } from '@/app/guards';
import type { LibraryKind } from '@/app/guards';
import { useCollectionsStore, useDraftsStore, useLibraryStore } from '@/stores';
import OwnMusic from '@/components/library/OwnMusic.vue';
import LibraryCollectionList from '@/components/library/LibraryCollectionList.vue';
import {
  LIBRARY_ADAPTERS,
  LIBRARY_KIND_LABELS,
  findLibraryEntity,
  libraryEditorContext,
  libraryEntitiesForKind,
} from '@/components/library/library-helpers';
import type { LibraryRouteKind } from '@/components/library/library-helpers';

const props = withDefaults(defineProps<{ narrow?: boolean }>(), { narrow: undefined });

const KIND_LABELS: Record<LibraryKind, string> = LIBRARY_KIND_LABELS;

const tabs: SurfaceTab[] = [
  ...LIBRARY_KINDS.map((kind) => ({ id: kind, label: KIND_LABELS[kind] })),
  { id: LIBRARY_MUSIC, label: 'Music' },
];

const route = useRoute();
const router = useRouter();
const collections = useCollectionsStore();
const library = useLibraryStore();
const drafts = useDraftsStore();

const { target: layoutEl, narrow: detectedNarrow } = useContainerWidth(900);
const narrowActive = computed<boolean>(() => props.narrow ?? detectedNarrow.value);

const onMusic = computed(() => route.params.kind === LIBRARY_MUSIC);
const activeKind = computed<LibraryRouteKind>(
  () => normalizeLibraryKind(route.params.kind) ?? DEFAULT_LIBRARY_KIND,
);
const recordId = computed(() => {
  const raw = route.params.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : '';
});
const adapter = computed(() => LIBRARY_ADAPTERS[activeKind.value]);
const detailContext = computed(() =>
  recordId.value ? libraryEditorContext(adapter.value.entityKind, recordId.value) : null,
);

const detailEl = ref<HTMLElement | null>(null);
let lastOpened: { id: string; entityKind: string } | null = null;

function fallbackRowOrCreate(): HTMLElement | null {
  const root = layoutEl.value;
  if (!root) return null;
  if (lastOpened) {
    const row = findElementByAttributes(root, '[data-library-row]', {
      'data-library-row': lastOpened.id,
      'data-library-kind': lastOpened.entityKind,
    });
    if (row) return row;
  }
  return findElementByAttributes(root, '[data-library-create]');
}

const narrowDetailFocus = useNarrowDetailFocus({
  narrow: () => narrowActive.value,
  open: () => recordId.value.length > 0,
  detail: detailEl,
  scope: () => layoutEl.value,
  fallback: () => fallbackRowOrCreate(),
});

const panes = computed<PaneDescriptor[]>(() => [
  { id: 'list', title: adapter.value.pluralLabel, minWidth: 280, maxWidth: 340 },
  { id: 'detail', title: 'Detail', minWidth: 300, flex: true },
]);
const paneWidths = ref<number[]>([320, 800]);

watch(
  [activeKind, recordId],
  ([kind, id]) => {
    if (onMusic.value) return;
    library.selectRecord(kind, id.length > 0 ? id : null);
  },
  { immediate: true },
);

function onResize(payload: { index: number; widths: number[] }): void {
  paneWidths.value = payload.widths;
}

async function navigateLibrary(kind: LibraryRouteKind | typeof LIBRARY_MUSIC, id: string | null): Promise<boolean> {
  const proceed = await drafts.requestLeave(pageDraftKeys(drafts.dirtyKeys));
  if (!proceed) return false;
  try {
    await router.push({
      name: 'library',
      params: { kind, ...(id ? { id } : {}) },
      query: route.query,
    });
  } catch {
    // Aborted/duplicate navigation is harmless; route state remains authoritative.
    return false;
  }
  if (kind !== LIBRARY_MUSIC) library.selectRecord(kind, id);
  return true;
}

async function onTab(id: string): Promise<void> {
  if (id === LIBRARY_MUSIC) {
    await navigateLibrary(LIBRARY_MUSIC, null);
    return;
  }
  if (!(LIBRARY_KINDS as readonly string[]).includes(id)) return;
  const nextKind = id as LibraryRouteKind;
  if (nextKind === activeKind.value && !onMusic.value) return;
  const saved = library.viewFor(nextKind).selectedId;
  const exists =
    saved !== null &&
    findLibraryEntity(libraryEntitiesForKind(nextKind, collections), saved) !== null;
  await navigateLibrary(nextKind, exists ? saved : null);
}

async function onSelect(id: string): Promise<void> {
  // The open record stays open; Close is the way back to the whole list.
  if (id === recordId.value) return;
  lastOpened = { id, entityKind: adapter.value.entityKind };
  narrowDetailFocus.activate();
  const changed = await navigateLibrary(activeKind.value, id);
  if (!changed) narrowDetailFocus.cancelPending();
}

async function onBack(): Promise<void> {
  if (recordId.value.length === 0) return;
  await navigateLibrary(activeKind.value, null);
}

// The editor takes the place of the cards, so it carries the way back to them.
provide(
  EDITOR_CLOSE_KEY,
  computed(() => () => void onBack()),
);
</script>

<template>
  <UPage
    data-view="library"
    :data-library-layout="narrowActive ? 'narrow' : 'split'"
    :data-library-narrow="narrowActive ? 'true' : 'false'"
  >
    <UPageHeader data-container-header class="max-md:sr-only" :as="{ title: 'h1' }">
      <template #title>
        <span data-container-title>Library</span>
      </template>
    </UPageHeader>
    <ContainerTabs :tabs="tabs" :active-id="onMusic ? LIBRARY_MUSIC : activeKind" @update:active-id="onTab" />
    <UPageBody data-library-body class="overflow-hidden">
      <OwnMusic v-if="onMusic" />
      <div v-show="!onMusic" ref="layoutEl" class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <SplitPaneLayout
          :panes="panes"
          :widths="paneWidths"
          :stacked="recordId.length === 0 ? 0 : narrowActive ? 1 : undefined"
          @resize="onResize"
        >
          <template #pane-0>
            <LibraryCollectionList
              :kind="activeKind"
              :selected-id="recordId.length > 0 ? recordId : null"
              full-width
              :beside-record="!narrowActive && recordId.length > 0"
              @show-all="onBack"
              @select="onSelect"
            />
          </template>
          <template #pane-1>
            <div
              v-if="detailContext"
              ref="detailEl"
              :data-library-narrow-detail="narrowActive ? '' : undefined"
              :tabindex="narrowActive ? -1 : undefined"
              class="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <SurfaceHost surface-id="library.editor" :context="detailContext" />
            </div>
          </template>
        </SplitPaneLayout>
      </div>
    </UPageBody>
  </UPage>
</template>
