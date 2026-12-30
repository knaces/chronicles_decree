<script setup lang="ts">
// Settings > Shared: the files of one drop folder (public | profile) as the page,
// in the same list as the Library: search, type, sort, cards side by side on a
// wide screen, and only the rows in view drawn. Adding files is part of its
// toolbar; picture links are one line below. Deleting or replacing in the public
// folder needs an administrator. The store owns loads, writes, error state and
// URL construction.
import { computed, onMounted, ref } from 'vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UToggle from '@nuxt/ui/components/Toggle.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormField from '@/components/container/FormField.vue';
import ListPane from '@/components/container/ListPane.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import ImportResults from '@/components/library/import/ImportResults.vue';
import { IMPORT_MODE_OPTIONS, normalizeImportMode } from '@/components/library/import/import-helpers';
import { formatBytes } from '@/components/settings/admin/admin-core';
import { formatTimestamp } from '@/components/chat/helpers';
import { useListLoadState } from '@/composables/list-load-state';
import { icons } from '@/design/icons';
import type { FileInfo } from '@/contracts/wire.generated';
import { useSessionStore, useSharedStore } from '@/stores';
import type { SharedScope } from '@/stores';
import { usePublicLinksStore } from '@/stores/publicLinks';
import PublicLinksDialog from './PublicLinksDialog.vue';
import SharedExportDialog from './SharedExportDialog.vue';
import { SHARED_SORT_OPTIONS, SHARED_TYPE_OPTIONS, sharedFilesShown } from './shared-files-core';
import type { SharedFileSort, SharedFileType } from './shared-files-core';

const SCOPE_OPTIONS: Array<{ label: string; value: SharedScope }> = [
  { label: 'Public', value: 'public' },
  { label: 'Profile', value: 'profile' },
];
/** Least width of one file as a card. */
const CARD_WIDTH = 400;

const shared = useSharedStore();
const session = useSessionStore();
const links = usePublicLinksStore();
const scope = ref<SharedScope>('public');

const files = computed(() => shared.files[scope.value] ?? []);
const loading = computed(() => shared.loading[scope.value] === true);
const error = computed(() => shared.errors[scope.value] ?? null);
const { initialLoading } = useListLoadState({
  loaded: () => shared.loaded[scope.value] === true,
  loading: () => loading.value,
  error: () => error.value?.message ?? null,
  count: () => files.value.length,
});

const search = ref('');
const type = ref<SharedFileType>('all');
const sort = ref<SharedFileSort>('name');
/** Small screens only: type, sort and import mode are shown. */
const filtersOpen = ref(false);
const filtered = computed(() => type.value !== 'all' || sort.value !== 'name');
const shown = computed(() =>
  sharedFilesShown(files.value, { search: search.value, type: type.value, sort: sort.value }),
);
const rows = computed(() => (shown.value.length > 0 ? shown.value : undefined));
const summary = computed(() => {
  const total = files.value.length;
  if (shown.value.length !== total) return `Showing ${shown.value.length} of ${total}`;
  return total === 1 ? '1 file' : `${total} files`;
});

function clearFilters(): void {
  search.value = '';
  type.value = 'all';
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

onMounted(() => {
  void shared.loadFiles(scope.value);
  void links.load();
});

function asFile(item: unknown): FileInfo {
  return item as FileInfo;
}
function rowKey(item: unknown): string {
  return asFile(item).name;
}

// --- Writes -----------------------------------------------------------------

/** The public folder lets only an administrator replace or delete a file. */
const mayReplace = computed(() => scope.value === 'profile' || session.isAdmin === true);

/** Chosen files the folder already has, and which folder that was. */
const taken = ref<{ scope: SharedScope; files: File[] } | null>(null);
const takenNames = computed(() => {
  const all = taken.value?.files.map((file) => file.name) ?? [];
  return all.length > 5 ? `${all.slice(0, 5).join(', ')} and ${all.length - 5} more` : all.join(', ');
});

async function upload(value: unknown): Promise<void> {
  const chosen = (Array.isArray(value) ? value : [value]).filter(
    (file): file is File => file instanceof File,
  );
  if (chosen.length === 0) return;
  const into = scope.value;
  taken.value = null;
  const refused = await shared.upload(into, chosen);
  if (refused.length > 0) taken.value = { scope: into, files: refused };
}

async function replaceTaken(): Promise<void> {
  const target = taken.value;
  if (!target) return;
  await shared.upload(target.scope, target.files, true);
  taken.value = null;
}

const exportOpen = ref(false);
const linksOpen = ref(false);
const importMode = ref<'skip' | 'overwrite' | 'copy'>('skip');

function importable(name: string): boolean {
  return /\.(json|zip)$/i.test(name);
}

const deleteName = ref('');

async function confirmDelete(): Promise<void> {
  const name = deleteName.value;
  if (!name) return;
  await shared.removeFile(scope.value, name);
  deleteName.value = '';
}

const linksText = computed(() => {
  if (!links.allowed) return 'Public picture links are turned off on this server.';
  const count = links.links.length;
  return count === 1 ? '1 public picture link' : `${count || 'No'} public picture links`;
});
</script>

<template>
  <div data-settings-shared class="flex min-h-0 min-w-0 flex-1 flex-col">
    <ListPane
      data-shared-files
      class="flex-1"
      title="Shared files"
      :rows="rows"
      :row-height="56"
      :row-key="rowKey"
      :scroll-reset-key="JSON.stringify([scope, search, type, sort])"
      :column-width="CARD_WIDTH"
      full-width
    >
      <template #actions>
        <p data-shared-summary class="m-0 text-xs text-muted" role="status">{{ summary }}</p>
        <UButton
          data-shared-refresh
          :icon="icons.refreshCw"
          title="Read the folder again"
          aria-label="Refresh"
          size="sm"
          color="neutral"
          variant="ghost"
          square
          class="touch-target touch-square"
          :loading="loading"
          :disabled="loading"
          @click="shared.loadFiles(scope, true)"
        />
      </template>

      <template #search>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <UFileUpload
            v-slot="{ open }"
            data-shared-upload-file
            accept=".json,.md,.txt,.zip"
            multiple
            :preview="false"
            :model-value="null"
            :disabled="shared.writing"
            class="w-auto"
            @update:model-value="upload"
          >
            <UButton
              data-shared-upload
              label="Upload"
              title="Add json, zip, md or txt files from this device to the folder"
              :icon="icons.upload"
              size="sm"
              class="touch-target"
              :loading="shared.writing"
              :disabled="shared.writing"
              @click="open()"
            />
          </UFileUpload>
          <UButton
            data-shared-export-open
            label="From library"
            title="Put a universe, character, lorebook or other entry into the folder"
            :icon="icons.plus"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="shared.writing"
            @click="exportOpen = true"
          />
          <USelect
            data-shared-scope
            :model-value="scope"
            :items="SCOPE_OPTIONS"
            :disabled="loading"
            aria-label="Folder"
            title="Whose folder: your own (Profile), or the one every account on this server sees (Public)"
            class="touch-target min-w-0 max-w-40 flex-1 basis-28"
            @update:model-value="onScopeChange"
          />
          <UInput
            v-model="search"
            data-shared-search
            type="search"
            :icon="icons.search"
            placeholder="Search"
            title="Searches the file names"
            aria-label="Search shared files"
            class="min-w-0 max-w-md flex-1 basis-40"
            :ui="{ base: 'touch-target' }"
          />
          <UToggle
            v-model="filtersOpen"
            data-shared-filters-toggle
            label="Filter"
            title="Type, order, and what an import does with entries you have"
            variant="outline"
            :color="filtered ? 'primary' : 'neutral'"
            aria-controls="shared-filters"
            :aria-expanded="filtersOpen"
            class="touch-target sm:hidden"
          />
          <!-- On a phone these fold away, so the files keep the room. -->
          <div
            id="shared-filters"
            data-shared-filters
            class="w-full min-w-0 flex-wrap items-center gap-2 sm:contents"
            :class="filtersOpen ? 'flex' : 'hidden'"
          >
            <USelect
              v-model="type"
              data-shared-type
              :items="SHARED_TYPE_OPTIONS"
              aria-label="Type"
              title="Show only one type of file"
              class="touch-target min-w-0 max-w-44 flex-1 basis-32"
            />
            <USelect
              v-model="sort"
              data-shared-sort
              :items="SHARED_SORT_OPTIONS"
              aria-label="Sort by"
              title="Sort the list"
              class="touch-target min-w-0 max-w-44 flex-1 basis-32"
            />
            <FormField
              label="On import"
              help="When your library already has the entry: skip leaves yours alone, overwrite replaces it, and copy adds the new one under another name."
              orientation="horizontal"
            >
              <USelect
                data-shared-import-mode
                :model-value="importMode"
                :items="IMPORT_MODE_OPTIONS"
                class="touch-target w-40"
                @update:model-value="importMode = normalizeImportMode($event)"
              />
            </FormField>
          </div>
        </div>
      </template>

      <template v-if="error || (shared.writeError && !exportOpen) || (taken && !mayReplace)" #filters>
        <div class="flex min-w-0 flex-col gap-2">
          <UAlert
            v-if="error"
            data-shared-error
            color="error"
            variant="subtle"
            :title="error.message?.trim() || 'Request failed'"
            :description="error.requestId ? `Request ID: ${error.requestId}` : undefined"
            role="alert"
          >
            <template #actions>
              <UButton
                class="touch-target touch-square"
                data-shared-retry
                label="Retry"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="loading"
                @click="retry"
              />
            </template>
          </UAlert>
          <UAlert
            v-if="shared.writeError && !exportOpen"
            data-shared-write-error
            color="error"
            variant="subtle"
            :title="shared.writeError.message"
            role="alert"
            close
            @update:open="shared.clearWrite()"
          />
          <UAlert
            v-if="taken && !mayReplace"
            data-shared-taken
            color="warning"
            variant="subtle"
            title="Already in the folder"
            :description="`${takenNames}. Only an administrator can replace a file in the public folder.`"
            role="alert"
            close
            @update:open="taken = null"
          />
        </div>
      </template>

      <template #rows>
        <div v-if="initialLoading" data-shared-loading class="flex flex-col gap-2 p-1" aria-busy="true" aria-live="polite">
          <USkeleton class="h-12 w-full" />
          <USkeleton class="h-12 w-full" />
        </div>
        <UEmpty
          v-else-if="!error && files.length === 0"
          data-shared-empty
          :icon="icons.files"
          :description="`No shared files in the ${scope} folder yet.`"
          variant="naked"
          size="sm"
        />
        <div v-else-if="files.length > 0" data-shared-no-matches class="flex flex-col items-start gap-2 p-2">
          <p class="m-0 text-sm text-muted">No files match the current search or type.</p>
          <UButton
            data-shared-clear-filters
            label="Clear search and type"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="clearFilters"
          />
        </div>
      </template>

      <template #row="{ item }">
        <div
          data-shared-row
          :data-shared-name="asFile(item).name"
          class="flex min-w-0 items-center gap-1 px-2 py-1"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <strong class="text-sm font-medium wrap-anywhere text-highlighted">{{ asFile(item).name }}</strong>
            <span data-shared-meta class="text-xs wrap-anywhere text-muted">
              {{ formatBytes(asFile(item).size) }} - {{ formatTimestamp(asFile(item).modified_at) || 'n/a' }}
            </span>
          </div>
          <UButton
            v-if="importable(asFile(item).name)"
            data-shared-import
            label="Import"
            title="Add what is in this file to your library"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            :aria-label="`Import ${asFile(item).name}`"
            :disabled="shared.writing"
            @click="shared.importFile(scope, asFile(item).name, importMode)"
          />
          <UButton
            data-shared-download
            :to="shared.downloadUrl(scope, asFile(item).name)"
            external
            download
            :icon="icons.download"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            class="touch-target touch-square justify-center"
            :aria-label="`Download ${asFile(item).name}`"
            title="Download"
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
            :aria-label="`Delete ${asFile(item).name}`"
            title="Delete"
            :disabled="shared.writing"
            @click="deleteName = asFile(item).name"
          />
        </div>
      </template>
    </ListPane>

    <div data-shared-links class="flex shrink-0 flex-wrap items-center gap-2 border-t border-default px-3 py-1">
      <p class="m-0 text-xs text-muted">{{ linksText }}</p>
      <UButton
        v-if="links.allowed || links.links.length > 0"
        data-public-links-open
        label="Show links"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="linksOpen = true"
      />
    </div>

    <SharedExportDialog v-model:open="exportOpen" :scope="scope" :may-replace="mayReplace" />
    <PublicLinksDialog v-model:open="linksOpen" />
    <DialogContainer
      :open="shared.importResult !== null"
      title="Import result"
      informational
      @update:open="shared.clearWrite()"
    >
      <template #body>
        <div class="p-3">
          <ImportResults
            v-if="shared.importResult"
            prefix="shared-import"
            :tally="shared.importResult.tally"
            :results="shared.importResult.results"
            :unresolved="shared.importResult.unresolved"
          />
        </div>
      </template>
    </DialogContainer>
    <ConfirmDialog
      :open="taken !== null && mayReplace"
      title="Replace files"
      :message="`Already in the folder: ${takenNames}. Replace with what you chose?`"
      confirm-label="Replace"
      destructive
      :busy="shared.writing"
      @update:open="(open: boolean) => { if (!open) taken = null; }"
      @confirm="replaceTaken"
      @cancel="taken = null"
    />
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
  </div>
</template>
