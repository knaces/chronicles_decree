<script setup lang="ts">
// Settings > Shared: the drop folders per scope (public | profile): file list
// with download, import and delete, plus upload and export into the folder.
// Deleting or overwriting in the public folder needs an administrator. The
// store owns loads, writes, error state and URL construction.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import FormField from '@/components/container/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ImportResults from '@/components/library/import/ImportResults.vue';
import { IMPORT_MODE_OPTIONS, normalizeImportMode } from '@/components/library/import/import-helpers';
import { entityDisplayName } from '@/shared/entities';
import { formatBytes } from '@/components/settings/admin/admin-core';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
import FormSection from '@/components/container/FormSection.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import PublicLinkList from './PublicLinkList.vue';
import { useCollectionsStore, useSessionStore, useSettingsStore, useSharedStore } from '@/stores';
import type { CollectionKind, SharedScope } from '@/stores';

const SCOPE_OPTIONS: Array<{ label: string; value: SharedScope }> = [
  { label: 'Public', value: 'public' },
  { label: 'Profile', value: 'profile' },
];

const shared = useSharedStore();
const scope = ref<SharedScope>('public');

const files = computed(() => shared.files[scope.value] ?? []);
const loading = computed(() => shared.loading[scope.value] === true);
const error = computed(() => shared.errors[scope.value] ?? null);
const errorTitle = computed(() => {
  const message = error.value?.message?.trim() ?? '';
  return message.length > 0 ? message : 'Request failed';
});
const errorRequestId = computed(() => error.value?.requestId ?? '');
const showLoading = computed(() => loading.value && files.value.length === 0);
const showEmpty = computed(
  () => !loading.value && !error.value && files.value.length === 0,
);

function load(force = false): void {
  void shared.loadFiles(scope.value, force);
}

function onScopeChange(value: unknown): void {
  const next: SharedScope = value === 'profile' ? 'profile' : 'public';
  if (next === scope.value) return;
  scope.value = next;
  shared.clearWrite();
  void shared.loadFiles(next);
}

function retry(): void {
  shared.clearError(scope.value);
  void shared.loadFiles(scope.value, true);
}

function downloadHref(name: string): string {
  return shared.downloadUrl(scope.value, name);
}

function sizeLabel(size: number): string {
  return formatBytes(size);
}

function modifiedLabel(modifiedAt: number): string {
  return formatTimestamp(modifiedAt) || 'n/a';
}

onMounted(() => {
  void shared.loadFiles(scope.value);
});

// --- Writes -----------------------------------------------------------------

const session = useSessionStore();
const collections = useCollectionsStore();
const settings = useSettingsStore();

/** The public folder lets only an administrator replace or delete a file. */
const mayReplace = computed(() => scope.value === 'profile' || session.isAdmin === true);
const overwrite = ref(false);
watch(mayReplace, (allowed) => {
  if (!allowed) overwrite.value = false;
});

const uploadFile = ref<File | null>(null);

async function upload(): Promise<void> {
  if (!uploadFile.value) return;
  if (await shared.upload(scope.value, uploadFile.value, overwrite.value)) uploadFile.value = null;
}

type ExportKind = 'universe' | 'character' | 'lorebook' | 'promptbook' | 'quick_reply' | 'connection';
const EXPORT_KINDS: Array<{ label: string; value: ExportKind; collection?: CollectionKind }> = [
  { label: 'Universe', value: 'universe', collection: 'universes' },
  { label: 'Character', value: 'character', collection: 'characters' },
  { label: 'Lorebook', value: 'lorebook', collection: 'lorebooks' },
  { label: 'Promptbook entry', value: 'promptbook', collection: 'promptbook' },
  { label: 'Quick reply', value: 'quick_reply', collection: 'quickReplies' },
  { label: 'Connection', value: 'connection' },
];
const exportKind = ref<ExportKind>('universe');
const exportId = ref<string | undefined>(undefined);
const exportFormat = ref<'json' | 'archive'>('json');
const archivable = computed(
  () => exportKind.value === 'universe' || exportKind.value === 'character',
);

const exportItems = computed(() => {
  const kind = EXPORT_KINDS.find((item) => item.value === exportKind.value)?.collection;
  const list =
    kind === undefined
      ? settings.connections
      : kind === 'promptbook'
        ? collections.promptbookEntries
        : collections[kind];
  return (list ?? []).map((item) => ({ label: entityDisplayName(item) || item.id, value: item.id }));
});

watch(
  exportKind,
  (value) => {
    exportId.value = undefined;
    if (!archivable.value) exportFormat.value = 'json';
    const kind = EXPORT_KINDS.find((item) => item.value === value)?.collection;
    if (kind) void collections.ensureLoaded(kind);
    else void settings.ensureLoaded();
  },
  { immediate: true },
);

async function exportEntity(): Promise<void> {
  if (!exportId.value) return;
  await shared.exportEntity(scope.value, {
    kind: exportKind.value,
    id: exportId.value,
    format: exportFormat.value,
    overwrite: overwrite.value,
  });
}

const importMode = ref<'skip' | 'overwrite' | 'copy'>('skip');

function importable(name: string): boolean {
  return /\.(json|zst)$/i.test(name);
}

const deleteName = ref('');

async function confirmDelete(): Promise<void> {
  const name = deleteName.value;
  if (!name) return;
  await shared.removeFile(scope.value, name);
  deleteName.value = '';
}
</script>

<template>
  <SettingsTabPanel sections="shared" data-settings-shared>
    <FormSection
      title="Add to this folder"
      heading-id="shared-add-heading"
      data-shared-add
    >
      <div class="flex min-w-0 flex-col gap-3">
        <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <UFileUpload
            v-slot="{ open }"
            v-model="uploadFile"
            data-shared-upload-file
            accept=".json,.md,.txt,.zst"
            :multiple="false"
            :preview="false"
            :disabled="shared.writing"
            class="w-auto"
          >
            <UButton
              label="Choose file"
              size="sm"
              color="neutral"
              variant="outline"
              class="touch-target"
              :disabled="shared.writing"
              @click="open()"
            />
          </UFileUpload>
          <span v-if="uploadFile" class="text-xs break-all text-muted">{{ uploadFile.name }}</span>
          <UButton
            data-shared-upload
            label="Upload"
            :icon="icons.upload"
            size="sm"
            class="touch-target"
            :loading="shared.writing"
            :disabled="!uploadFile || shared.writing"
            @click="upload"
          />
          <WithHelp label="Replace a file of the same name" text="Off refuses the upload when the folder already has a file with this name.">
            <USwitch
              v-model="overwrite"
              data-shared-overwrite
              label="Replace a file of the same name"
              :disabled="!mayReplace"
            />
          </WithHelp>
        </div>
        <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <FormField label="Export" help="What to put into the file." orientation="horizontal">
            <USelect
              v-model="exportKind"
              data-shared-export-kind
              :items="EXPORT_KINDS"
              class="touch-target w-44"
            />
          </FormField>
          <USelectMenu
            v-model="exportId"
            data-shared-export-item
            value-key="value"
            :items="exportItems"
            placeholder="Choose one"
            aria-label="Item to export"
            title="Which one to export"
            class="touch-target w-56"
          />
          <FormField v-if="archivable" label="Format" help="JSON can be read and edited. An archive also holds the pictures." orientation="horizontal">
            <USelect
              v-model="exportFormat"
              data-shared-export-format
              :items="[
                { label: 'JSON', value: 'json' },
                { label: 'Archive with images', value: 'archive' },
              ]"
              class="touch-target w-48"
            />
          </FormField>
          <UButton
            data-shared-export
            label="Export to folder"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="!exportId || shared.writing"
            @click="exportEntity"
          />
        </div>
        <UAlert
          v-if="shared.writeError"
          data-shared-write-error
          color="error"
          variant="subtle"
          :title="shared.writeError.message"
          role="alert"
        />
        <ImportResults
          v-if="shared.importResult"
          prefix="shared-import"
          :tally="shared.importResult.tally"
          :results="shared.importResult.results"
          :unresolved="shared.importResult.unresolved"
          :warnings="shared.importResult.warnings"
        />
      </div>
    </FormSection>

    <FormSection
      title="Shared files"
      heading-id="shared-files-heading"
      data-shared-files
    >
      <div class="flex min-w-0 flex-col gap-3">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <FormField
          label="Folder scope" help="Whose folder: your own, or the one every account on this server sees."
          name="shared-scope"
          orientation="horizontal"
          class="min-w-0"
        >
          <USelect
            data-shared-scope
            :model-value="scope"
            :items="SCOPE_OPTIONS"
            :disabled="loading"
            aria-label="Shared folder scope"
            class="touch-target w-44"
            @update:model-value="onScopeChange"
          />
        </FormField>
        <UButton
          class="touch-target touch-square"
          data-shared-refresh
          type="button"
          label="Refresh"
          size="sm"
          color="neutral"
          variant="outline"
          :icon="icons.refreshCw"
          :loading="loading"
          :disabled="loading"
          @click="load(true)"
        />
        <FormField label="On import, if it exists" help="Skip leaves yours alone, overwrite replaces it, and copy adds the new one under another name." orientation="horizontal">
          <USelect
            data-shared-import-mode
            :model-value="importMode"
            :items="IMPORT_MODE_OPTIONS"
            class="touch-target w-44"
            @update:model-value="importMode = normalizeImportMode($event)"
          />
        </FormField>
      </div>

      <UAlert
        v-if="error"
        data-shared-error
        color="error"
        variant="subtle"
        :title="errorTitle"
        :description="errorRequestId ? `Request ID: ${errorRequestId}` : undefined"
        role="alert"
      >
        <template #actions>
          <UButton
            class="touch-target touch-square"
            data-shared-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="loading"
            @click="retry"
          />
        </template>
      </UAlert>

      <div
        v-if="showLoading"
        data-shared-loading
        class="flex flex-col gap-2"
        aria-busy="true"
        aria-live="polite"
      >
        <USkeleton class="h-12 w-full rounded-md" />
        <USkeleton class="h-12 w-full rounded-md" />
      </div>

      <p v-else-if="showEmpty" data-shared-empty class="m-0 text-sm text-muted">
        No shared files in the {{ scope }} folder yet.
      </p>

      <ul
        v-if="files.length > 0"
        data-shared-list
        class="m-0 flex list-none flex-col gap-2 p-0"
      >
        <li
          v-for="file in files"
          :key="file.name"
          data-shared-row
          :data-shared-name="file.name"
          class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-default bg-elevated p-2"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <strong class="break-words text-sm text-highlighted">{{ file.name }}</strong>
            <span data-shared-meta class="break-words text-xs text-muted">
              {{ sizeLabel(file.size) }} - modified {{ modifiedLabel(file.modified_at) }}
            </span>
          </div>
          <a
            :href="downloadHref(file.name)"
            download
            data-shared-download
            :aria-label="`Download ${file.name}`"
            class="inline-flex touch-target touch-square items-center rounded-md border border-default px-2 py-1 text-xs font-medium text-default hover:bg-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            Download
          </a>
          <UButton
            v-if="importable(file.name)"
            data-shared-import
            label="Import"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target touch-square"
            :aria-label="`Import ${file.name}`"
            :disabled="shared.writing"
            @click="shared.importFile(scope, file.name, importMode)"
          />
          <UButton
            v-if="mayReplace"
            data-shared-delete
            :icon="icons.trash"
            size="xs"
            color="error"
            variant="ghost"
            square
            class="touch-target touch-square justify-center"
            :aria-label="`Delete ${file.name}`"
            :title="`Delete ${file.name}`"
            :disabled="shared.writing"
            @click="deleteName = file.name"
          />
        </li>
      </ul>
      </div>
    </FormSection>

    <PublicLinkList />

    <ConfirmDialog
      :open="deleteName !== ''"
      title="Delete shared file"
      :message="`Delete ${deleteName} from the ${scope} folder? This cannot be undone.`"
      confirm-label="Delete"
      destructive
      :busy="shared.writing"
      @update:open="(open: boolean) => { if (!open) deleteName = ''; }"
      @confirm="confirmDelete"
      @cancel="deleteName = ''"
    />
  </SettingsTabPanel>
</template>
