<script setup lang="ts">
// `library.import` flow "export": pick a bundle kind (universe/character/
// lorebook/promptbook) and one entity from the collections catalog; download
// the JSON bundle for every kind and the archive only for universe/character
// (archive kinds are server-limited), which leads because it has the pictures. Missing/unknown context or quick replies
// render an explicit unavailable reason (no silent universe fallback).
// Downloads use detached anchors; no server writes. Action bar teleports into
// the host DialogContainer footer outside the body scroll.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FormField from '@/components/container/FormField.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { useCollectionsStore, useLibraryStore, useSettingsStore } from '@/stores';
import type { CollectionKind } from '@/stores';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { creatorsNotes, entityDisplayName, PICKER_FIELDS } from '@/shared/entities';
import { formatGalleryBytes } from '@/components/library/gallery-helpers';
import {
  downloadBlob,
  downloadJson,
  safeExportSlug,
} from '@/components/library/editors/download';
import {
  BUNDLE_KIND_COLLECTIONS,
  BUNDLE_KIND_LABELS,
  BUNDLE_KIND_OPTIONS,
  EXPORT_KIND_UNAVAILABLE_REASON,
  bundleKindForLibraryContext,
  isArchiveExportKind,
  isBundleExportKind,
} from './import-helpers';
import type { ArchiveExportKind, BundleExportKind } from '@/stores/library';

const props = defineProps<{ entityKind?: string; entityId?: string }>();

const collections = useCollectionsStore();
const library = useLibraryStore();
// Created only for connections: it loads profile state of its own.
const settingsStore = () => useSettingsStore();

const kind = ref<BundleExportKind | null>(bundleKindForLibraryContext(props.entityKind));
const selectedId = ref(props.entityId ?? '');
const exporting = ref<'bundle' | 'archive' | null>(null);
const errorMessage = ref<string | null>(null);
const failedAction = ref<'bundle' | 'archive' | null>(null);

function entitiesFor(kindValue: BundleExportKind): Array<{ label: string; value: string; description: string }> {
  const list =
    kindValue === 'connection'
      ? (settingsStore().connections ?? [])
      : kindValue === 'promptbook'
        ? collections.promptbookEntries
        : collections[BUNDLE_KIND_COLLECTIONS[kindValue] as Exclude<CollectionKind, 'promptbook'>];
  return list.map((entity) => ({
    label: entityDisplayName(entity) || entity.id,
    value: entity.id,
    description: creatorsNotes(entity),
  }));
}

const kindOptions = BUNDLE_KIND_OPTIONS;
const kindLabel = computed(() => (kind.value ? BUNDLE_KIND_LABELS[kind.value] : ''));
const entityOptions = computed(() => (kind.value ? entitiesFor(kind.value) : []));
const collectionKind = computed<CollectionKind | null>(() =>
  kind.value && kind.value !== 'connection' ? BUNDLE_KIND_COLLECTIONS[kind.value] : null,
);
const selectedEntity = computed(
  () => entityOptions.value.find((option) => option.value === selectedId.value) ?? null,
);
const selectedLabel = computed(() => selectedEntity.value?.label ?? selectedId.value);
const loadingEntities = computed(() =>
  collectionKind.value ? collections.loading[collectionKind.value] : false,
);
const loadedEntities = computed(() =>
  collectionKind.value ? collections.loaded[collectionKind.value] : false,
);
const entitiesError = computed(() =>
  collectionKind.value ? (collections.errors[collectionKind.value]?.message ?? null) : null,
);
/** Off at first: a few tracks are larger than all the pictures. */
const withMusic = ref(false);
const tracks = computed(() =>
  kind.value === 'universe' && selectedId.value ? library.galleryFor('tracks', selectedId.value).assets : [],
);
watch(
  [kind, selectedId],
  ([kindValue, id]) => {
    withMusic.value = false;
    if (kindValue === 'universe' && id) void library.loadEntityMedia('tracks', id);
  },
  { immediate: true },
);
const musicSize = computed(() => formatGalleryBytes(tracks.value.reduce((sum, track) => sum + track.size_bytes, 0)));

const busy = computed(() => exporting.value !== null);
const archiveAllowed = computed(() => kind.value !== null && isArchiveExportKind(kind.value));
const canBundle = computed(
  () => kind.value !== null && selectedEntity.value !== null && !busy.value,
);
const canArchive = computed(
  () => archiveAllowed.value && selectedEntity.value !== null && !busy.value,
);
const bundleDisabledReason = computed(() => {
  if (!kind.value) return EXPORT_KIND_UNAVAILABLE_REASON;
  if (busy.value) return 'Export in progress.';
  if (!selectedEntity.value) return 'Select an entity to export.';
  return '';
});
const { target: footerTarget } = useOverlayDialogFooter(busy);

function ensureKind(kindValue: BundleExportKind): void {
  if (kindValue === 'connection') void settingsStore().ensureLoaded();
  else void collections.ensureLoaded(BUNDLE_KIND_COLLECTIONS[kindValue]);
}

onMounted(() => {
  if (kind.value) ensureKind(kind.value);
});

watch([entityOptions, loadedEntities], ([options, loaded]) => {
  if (!selectedId.value) return;
  if (!loaded) return;
  if (!options.some((option) => option.value === selectedId.value)) {
    selectedId.value = '';
  }
});

function setKind(value: unknown): void {
  if (busy.value) return;
  if (!isBundleExportKind(value)) return;
  if (value === kind.value) return;
  kind.value = value;
  selectedId.value = '';
  errorMessage.value = null;
  failedAction.value = null;
  ensureKind(value);
}

function setEntity(value: unknown): void {
  if (busy.value) return;
  selectedId.value = typeof value === 'string' ? value : '';
  errorMessage.value = null;
  failedAction.value = null;
}

function retryEntities(): void {
  if (collectionKind.value) void collections.refresh(collectionKind.value);
}

async function runExport(action: 'bundle' | 'archive'): Promise<void> {
  if (busy.value) return;
  if (action === 'bundle' ? !canBundle.value : !canArchive.value) return;
  const currentKind = kind.value;
  if (!currentKind) return;
  const id = selectedId.value;
  const slug = safeExportSlug(selectedLabel.value || id, currentKind);
  errorMessage.value = null;
  failedAction.value = null;
  exporting.value = action;
  try {
    if (action === 'bundle') {
      const bundle = await library.exportBundle(currentKind, id);
      if (!bundle) {
        failedAction.value = 'bundle';
        errorMessage.value = library.error?.message ?? 'Failed to export the JSON bundle.';
        return;
      }
      if (!downloadJson(bundle, `${slug}.json`)) {
        failedAction.value = 'bundle';
        errorMessage.value = 'The bundle was prepared but the browser download could not start.';
      }
      return;
    }
    if (!isArchiveExportKind(currentKind)) return;
    const archiveKind: ArchiveExportKind = currentKind;
    const blob = await library.exportArchive(archiveKind, id, withMusic.value && tracks.value.length > 0);
    if (!blob) {
      failedAction.value = 'archive';
      errorMessage.value = library.error?.message ?? 'Failed to export the archive.';
      return;
    }
    if (!downloadBlob(blob, `${slug}.zip`)) {
      failedAction.value = 'archive';
      errorMessage.value = 'The archive was prepared but the browser download could not start.';
    }
  } finally {
    exporting.value = null;
  }
}

function retryFailed(): void {
  if (failedAction.value) void runExport(failedAction.value);
}
</script>

<template>
  <div data-export-flow class="flex min-w-0 flex-col gap-4">
    <UAlert
      v-if="!kind"
      data-export-unavailable
      color="warning"
      variant="subtle"
      title="Export unavailable"
      :description="EXPORT_KIND_UNAVAILABLE_REASON"
      role="alert"
    />

    <template v-else>
      <FormField label="Kind" help="What the file holds." name="kind">
        <USelect
          data-export-kind
          :items="kindOptions"
          :model-value="kind"
          :disabled="busy"
          class="w-full"
          @update:model-value="setKind"
        />
      </FormField>

      <FormField
        label="Entity"
        name="entity"
        :help="`Choose the ${kindLabel.toLowerCase()} to export.`"
      >
        <USelectMenu
          :filter-fields="PICKER_FIELDS"
          data-export-entity
          value-key="value"
          :items="entityOptions"
          :model-value="selectedId"
          :placeholder="
            loadingEntities && !loadedEntities
              ? `Loading ${kindLabel.toLowerCase()}s...`
              : `Select a ${kindLabel.toLowerCase()}`
          "
          :loading="loadingEntities"
          :disabled="busy || (loadingEntities && !loadedEntities)"
          class="w-full"
          @update:model-value="setEntity"
        >
          <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
        </USelectMenu>
        <div v-if="entitiesError" class="mt-2">
          <UAlert
            data-export-entities-error
            color="error"
            variant="subtle"
            :title="`${kindLabel} unavailable`"
            :description="entitiesError"
            role="alert"
          >
            <template #actions>
              <UButton
                data-export-entities-retry
                label="Retry"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="loadingEntities"
                @click="retryEntities"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
        </div>
        <p
          v-else-if="loadedEntities && entityOptions.length === 0"
          data-export-empty
          class="mt-2 text-xs text-muted"
        >
          No {{ kindLabel.toLowerCase() }}s exist to export.
        </p>
      </FormField>

      <FormField
        v-if="tracks.length > 0"
        label="With music"
        :help="`Its tracks go into the .zip too: ${musicSize}. Share music only if its license allows it.`"
        name="music"
      >
        <USwitch v-model="withMusic" data-export-music aria-label="With music" :disabled="busy" />
      </FormField>

      <p v-if="archiveAllowed" data-export-pictures class="text-sm text-muted">
        The .zip holds the card and all its pictures with their tags and ids<template v-if="kind === 'universe'">, also those of its characters</template>. It can be opened, changed and packed again. The .json is the card alone, for editing by hand.
      </p>

      <UAlert
        v-if="errorMessage"
        data-export-error
        color="error"
        variant="subtle"
        :title="errorMessage"
        role="alert"
      >
        <template #actions>
          <UButton
            data-export-retry
            label="Retry"
            size="xs"
            color="error"
            variant="outline"
            :loading="busy"
            :disabled="busy"
            @click="retryFailed"
           class="touch-target touch-square"/>
        </template>
      </UAlert>
    </template>

    <Teleport v-if="footerTarget" :to="footerTarget">
      <div
        data-export-footer
        class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2"
      >
        <div data-export-actions class="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
          <template v-if="kind">
            <p v-if="bundleDisabledReason" data-export-disabled-reason class="text-xs text-muted">
              {{ bundleDisabledReason }}
            </p>
            <UButton
              data-export-bundle
              type="button"
              :label="archiveAllowed ? 'Without pictures (.json)' : 'Download (.json)'"
              :color="archiveAllowed ? 'neutral' : 'primary'"
              :variant="archiveAllowed ? 'outline' : 'solid'"
              :loading="exporting === 'bundle'"
              :disabled="!canBundle"
              :aria-busy="exporting === 'bundle' ? 'true' : undefined"
              class="touch-target"
              @click="runExport('bundle')"
            />
            <UButton
              v-if="archiveAllowed"
              data-export-archive
              type="button"
              label="With pictures (.zip)"
              color="primary"
              :loading="exporting === 'archive'"
              :disabled="!canArchive"
              :aria-busy="exporting === 'archive' ? 'true' : undefined"
              class="touch-target"
              @click="runExport('archive')"
            />
          </template>
          <p v-else data-export-disabled-reason class="text-xs text-muted">
            {{ EXPORT_KIND_UNAVAILABLE_REASON }}
          </p>
        </div>
      </div>
    </Teleport>
  </div>
</template>
