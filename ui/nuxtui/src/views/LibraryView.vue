<script setup lang="ts">
// Library container (/library/:kind?/:id?): header title/kind tabs/context and
// a visible Import button plus the overflow actions menu (per-kind applicable
// Export / Templates / SillyTavern import -> library.import overlay flows); body =
// SplitPaneLayout list -> flex detail, or a responsive single-pane list/detail
// flow with a header Back action below the container breakpoint. The narrow
// list stays mounted (stacked grid cell, inert + aria-hidden while detail is
// open) so its filter/selection/scroll state survives; the detail pane covers
// it opaquely. Route
// selection is guarded by the shared drafts leave prompt; per-kind
// search/filter/sort/selection state lives in the library store view state.
// Detail renders the `library.editor` surface body via SurfaceHost.
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import ContainerTabs from '@/components/container/ContainerTabs.vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';
import type { PaneDescriptor, SurfaceTab } from '@/components/container/types';
import { useContainerWidth } from '@/composables/use-container-width';
import {
  findElementByAttributes,
  useNarrowDetailFocus,
} from '@/composables/use-narrow-detail-focus';
import { icons } from '@/design/icons';
import { openLibraryImport } from '@/surfaces/openers';
import type { LibraryImportContext } from '@/surfaces/openers';
import { libraryImportFlowTitle } from '@/surfaces/library-import';
import type { LibraryImportFlow } from '@/surfaces/library-import';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { DEFAULT_LIBRARY_KIND, LIBRARY_KINDS, normalizeLibraryKind } from '@/app/guards';
import type { LibraryKind } from '@/app/guards';
import { useCollectionsStore, useDraftsStore, useLibraryStore } from '@/stores';
import LibraryCollectionList from '@/components/library/LibraryCollectionList.vue';
import {
  LIBRARY_ADAPTERS,
  LIBRARY_KIND_LABELS,
  findLibraryEntity,
  libraryEditorContext,
  libraryEntitiesForKind,
  libraryEntityLabel,
  libraryKindImports,
} from '@/components/library/library-helpers';
import type { LibraryRouteKind } from '@/components/library/library-helpers';

const props = withDefaults(defineProps<{ narrow?: boolean }>(), { narrow: undefined });

const OVERFLOW_FLOWS: Record<LibraryRouteKind, readonly LibraryImportFlow[]> = {
  universes: ['export', 'templates', 'sillytavern'],
  characters: ['export', 'templates'],
  lorebooks: ['export', 'sillytavern'],
  promptbook: ['export'],
  'quick-replies': [],
};

const KIND_LABELS: Record<LibraryKind, string> = LIBRARY_KIND_LABELS;

const tabs: SurfaceTab[] = LIBRARY_KINDS.map((kind) => ({
  id: kind,
  label: KIND_LABELS[kind],
}));

const route = useRoute();
const router = useRouter();
const collections = useCollectionsStore();
const library = useLibraryStore();
const drafts = useDraftsStore();

const { target: layoutEl, narrow: detectedNarrow } = useContainerWidth();
const narrowActive = computed<boolean>(() => props.narrow ?? detectedNarrow.value);

const activeKind = computed<LibraryRouteKind>(
  () => normalizeLibraryKind(route.params.kind) ?? DEFAULT_LIBRARY_KIND,
);
const recordId = computed(() => {
  const raw = route.params.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : '';
});
const adapter = computed(() => LIBRARY_ADAPTERS[activeKind.value]);
const selectedEntity = computed(() =>
  findLibraryEntity(
    activeKind.value,
    libraryEntitiesForKind(activeKind.value, collections),
    recordId.value,
  ),
);
const selectedLabel = computed(() =>
  selectedEntity.value ? libraryEntityLabel(selectedEntity.value) : recordId.value,
);
const contextText = computed(() =>
  recordId.value
    ? `Library / ${adapter.value.pluralLabel} / ${selectedLabel.value}`
    : `Library / ${adapter.value.pluralLabel}`,
);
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

const exportContext = computed<LibraryImportContext>(() => ({
  entityKind: adapter.value.entityKind,
  ...(recordId.value ? { entityId: recordId.value } : {}),
}));

const overflowItems = computed<DropdownMenuItem[]>(() =>
  OVERFLOW_FLOWS[activeKind.value].map((flow) => ({
    label: libraryImportFlowTitle(flow),
    onSelect: () => {
      openLibraryImport(flow, flow === 'export' ? exportContext.value : undefined);
    },
  })),
);

watch(
  [activeKind, recordId],
  ([kind, id]) => {
    library.selectRecord(kind, id.length > 0 ? id : null);
  },
  { immediate: true },
);

function onResize(payload: { index: number; widths: number[] }): void {
  paneWidths.value = payload.widths;
}

async function navigateLibrary(kind: LibraryRouteKind, id: string | null): Promise<boolean> {
  const proceed = await drafts.requestLeave();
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
  library.selectRecord(kind, id);
  return true;
}

async function onTab(id: string): Promise<void> {
  if (!(LIBRARY_KINDS as readonly string[]).includes(id)) return;
  const nextKind = id as LibraryRouteKind;
  if (nextKind === activeKind.value) return;
  const saved = library.viewFor(nextKind).selectedId;
  const exists =
    saved !== null &&
    findLibraryEntity(nextKind, libraryEntitiesForKind(nextKind, collections), saved) !== null;
  await navigateLibrary(nextKind, exists ? saved : null);
}

async function onSelect(id: string): Promise<void> {
  // Clicking the selected row toggles the selection off (guarded like any switch).
  if (id === recordId.value) {
    await navigateLibrary(activeKind.value, null);
    return;
  }
  lastOpened = { id, entityKind: adapter.value.entityKind };
  narrowDetailFocus.activate();
  const changed = await navigateLibrary(activeKind.value, id);
  if (!changed) narrowDetailFocus.cancelPending();
}

async function onBack(): Promise<void> {
  if (recordId.value.length === 0) return;
  await navigateLibrary(activeKind.value, null);
}
</script>

<template>
  <UPage
    data-view="library"
    :data-library-layout="narrowActive ? 'narrow' : 'split'"
    :data-library-narrow="narrowActive ? 'true' : 'false'"
  >
    <UPageHeader data-container-header :as="{ title: 'h1' }">
      <template #title>
        <span data-container-title>Library</span>
      </template>
      <template #description>
        <span data-container-context>{{ contextText }}</span>
      </template>
      <template #links>
        <UButton
          v-if="narrowActive && recordId.length > 0"
          :icon="icons.chevronLeft"
          color="neutral"
          variant="ghost"
          square
          class="min-h-11 min-w-11"
          aria-label="Back"
          @click="onBack"
        />
        <UButton
          v-if="libraryKindImports(activeKind)"
          data-library-import-open
          :icon="icons.upload"
          label="Import"
          size="sm"
          color="neutral"
          variant="outline"
          class="min-h-11 min-w-11"
          @click="openLibraryImport('import')"
        />
        <UDropdownMenu v-if="overflowItems.length > 0" :items="overflowItems">
          <UButton
            data-library-overflow-trigger
            :icon="icons.ellipsis"
            color="neutral"
            variant="ghost"
            square
            class="min-h-11 min-w-11"
            aria-label="Library import and export actions"
          />
        </UDropdownMenu>
      </template>
    </UPageHeader>
    <ContainerTabs :tabs="tabs" :active-id="activeKind" @update:active-id="onTab" />
    <UPageBody data-library-body class="overflow-hidden">
      <div ref="layoutEl" class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <template v-if="narrowActive">
          <div class="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-1">
            <div
              data-library-narrow-list
              class="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col"
              :inert="recordId.length > 0 ? true : undefined"
              :aria-hidden="recordId.length > 0 ? 'true' : undefined"
            >
              <LibraryCollectionList
                :kind="activeKind"
                :selected-id="recordId.length > 0 ? recordId : null"
                full-width
                @select="onSelect"
              />
            </div>
            <div
              v-if="recordId.length > 0"
              ref="detailEl"
              data-library-narrow-detail
              tabindex="-1"
              class="relative z-10 col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col bg-default"
            >
              <SurfaceHost
                v-if="detailContext"
                surface-id="library.editor"
                :context="detailContext"
              />
              <DetailEmpty v-else :text="`Select a ${adapter.singularLabel} to open its editor.`" />
            </div>
          </div>
        </template>
        <SplitPaneLayout v-else :panes="panes" :widths="paneWidths" @resize="onResize">
          <template #pane-0>
            <LibraryCollectionList
              :kind="activeKind"
              :selected-id="recordId.length > 0 ? recordId : null"
              full-width
              @select="onSelect"
            />
          </template>
          <template #pane-1>
            <SurfaceHost
              v-if="detailContext"
              surface-id="library.editor"
              :context="detailContext"
            />
            <DetailEmpty v-else :text="`Select a ${adapter.singularLabel} to open its editor.`" />
          </template>
        </SplitPaneLayout>
      </div>
    </UPageBody>
  </UPage>
</template>
