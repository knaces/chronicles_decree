<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Button,
  Checkbox,
  Dialog,
  FileUpload,
  Message,
  Select,
  Tab,
  TabList,
  Tabs,
  Tag,
  Textarea,
} from 'openvue';
import { useCollectionsStore } from '@/stores';
import type { CollectionEntity, CollectionKind } from '@/stores';
import type {
  BundleImportResponse,
  TemplatesImportResponse,
  TemplatesResponse,
} from '@/contracts/wire.generated';
import {
  copyToClipboard,
  formatImportTally,
  formatJson,
  importActionLabel,
  importActionSeverity,
  parseBundleText,
  supportsArchive,
  supportsBundle,
} from './collection-helpers';

// Server bundle import/export dialog: per-entity JSON bundle export
// (`exportEntity`), tar.zst archive export (`exportEntityArchive` for
// universes/characters), bundle/archive import (`importBundle`/`importArchive`
// with skip/overwrite/copy mode and server result tally/unresolved display),
// and shipped library templates (`listTemplates`/`importTemplates`).

const props = withDefaults(
  defineProps<{
    visible: boolean;
    kind: CollectionKind;
    bundleKind: string;
    /** Kept for caller compatibility; batch/collection export is not offered. */
    items?: CollectionEntity[] | null;
    entity?: CollectionEntity | null;
    title?: string;
  }>(),
  {
    items: null,
    entity: null,
    title: 'Import / export',
  },
);

const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
}>();

const collections = useCollectionsStore();

type TabKey = 'export' | 'import' | 'templates';
type Mode = 'skip' | 'overwrite' | 'copy';

const tab = ref<TabKey>('export');
const supported = computed(() => supportsBundle(props.kind));
const archiveSupported = computed(() => supportsArchive(props.kind));
const entityId = computed(() =>
  props.entity && typeof props.entity.id === 'string' && props.entity.id.length > 0
    ? props.entity.id
    : null,
);
const entityDirty = computed(() => {
  if (!entityId.value) return false;
  const draft = collections.workspace(props.kind).draft;
  return Boolean(draft && draft.entityId === entityId.value && draft.dirty);
});

const modeOptions: Array<{ label: string; value: Mode }> = [
  { label: 'Skip existing', value: 'skip' },
  { label: 'Overwrite existing', value: 'overwrite' },
  { label: 'Copy (rename)', value: 'copy' },
];

// Export state.
const exportBusy = ref(false);
const archiveBusy = ref(false);
const exportJson = ref('');
const exportNote = ref('');
const exportError = ref('');
const exportStatus = ref('');

// Import state.
const importMode = ref<Mode>('skip');
const bundleText = ref('');
const archiveFile = ref<File | null>(null);
const importBusy = ref(false);
const importError = ref('');
const importResult = ref<BundleImportResponse | null>(null);

// Templates state.
const templates = ref<TemplatesResponse | null>(null);
const templatesBusy = ref(false);
const templatesError = ref('');
const templatesResult = ref<TemplatesImportResponse | null>(null);
const templateMode = ref<Mode>('skip');
const selectedUniverses = ref<string[]>([]);
const selectedCharacters = ref<string[]>([]);

function resetAll(): void {
  tab.value = 'export';
  exportBusy.value = false;
  archiveBusy.value = false;
  exportJson.value = '';
  exportNote.value = '';
  exportError.value = '';
  exportStatus.value = '';
  importMode.value = 'skip';
  bundleText.value = '';
  archiveFile.value = null;
  importBusy.value = false;
  importError.value = '';
  importResult.value = null;
  templates.value = null;
  templatesBusy.value = false;
  templatesError.value = '';
  templatesResult.value = null;
  templateMode.value = 'skip';
  selectedUniverses.value = [];
  selectedCharacters.value = [];
  collections.clearLibraryError();
}

watch(
  () => props.visible,
  (open) => {
    if (open) resetAll();
    else collections.clearLibraryError();
  },
);

function close(): void {
  emit('update:visible', false);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

// --- Export -----------------------------------------------------------------

async function runExportJson(): Promise<void> {
  if (!entityId.value || exportBusy.value) return;
  exportBusy.value = true;
  exportError.value = '';
  exportStatus.value = '';
  exportNote.value = '';
  try {
    const result = await collections.exportEntity(props.kind, entityId.value);
    if (result == null) {
      exportError.value =
        collections.workspace(props.kind).error?.message ??
        collections.libraryError?.message ??
        'Export failed';
      return;
    }
    exportJson.value = formatJson(result);
    exportNote.value = 'Exported by the server bundle manager.';
  } finally {
    exportBusy.value = false;
  }
}

async function copyExport(): Promise<void> {
  if (!exportJson.value) return;
  const ok = await copyToClipboard(exportJson.value);
  exportStatus.value = ok ? 'Copied to clipboard.' : 'Clipboard unavailable; select and copy the text.';
}

function downloadExport(): void {
  if (!exportJson.value) return;
  try {
    triggerDownload(
      new Blob([exportJson.value], { type: 'application/json' }),
      `${props.bundleKind}-${entityId.value ?? 'bundle'}.json`,
    );
    exportStatus.value = 'Download started.';
  } catch {
    exportStatus.value = 'Download unavailable; select and copy the text.';
  }
}

async function downloadArchive(): Promise<void> {
  if (!entityId.value || archiveBusy.value || !archiveSupported.value) return;
  archiveBusy.value = true;
  exportError.value = '';
  exportStatus.value = '';
  try {
    const blob = await collections.exportEntityArchive(props.kind, entityId.value);
    if (!blob) {
      exportError.value = collections.workspace(props.kind).error?.message ?? 'Archive export failed';
      return;
    }
    triggerDownload(blob, `${props.bundleKind}-${entityId.value}.tar.zst`);
    exportStatus.value = 'Archive download started.';
  } catch (err) {
    exportError.value = err instanceof Error ? err.message : 'Archive download unavailable';
  } finally {
    archiveBusy.value = false;
  }
}

// --- Import -----------------------------------------------------------------

async function refreshAfterImport(): Promise<void> {
  if (collections.workspace(props.kind).loaded) {
    await collections.refresh(props.kind);
  }
}

async function runImportBundle(): Promise<void> {
  if (importBusy.value) return;
  importError.value = '';
  importResult.value = null;
  const parsed = parseBundleText(bundleText.value);
  if (!parsed.ok) {
    importError.value = parsed.error;
    return;
  }
  importBusy.value = true;
  try {
    const result = await collections.importBundle(parsed.bundle, importMode.value);
    if (!result) {
      importError.value = collections.libraryError?.message ?? 'Import failed';
      return;
    }
    importResult.value = result;
    await refreshAfterImport();
  } finally {
    importBusy.value = false;
  }
}

function onArchiveSelect(event: { files?: unknown }): void {
  const files = Array.isArray(event.files) ? (event.files as File[]) : [];
  archiveFile.value = files[0] ?? null;
  importError.value = '';
}

async function runImportArchive(): Promise<void> {
  if (importBusy.value) return;
  importError.value = '';
  importResult.value = null;
  const file = archiveFile.value;
  if (!file) {
    importError.value = 'Choose a .tar.zst archive to import.';
    return;
  }
  importBusy.value = true;
  try {
    const result = await collections.importArchive(file, importMode.value, file.type || undefined);
    if (!result) {
      importError.value = collections.libraryError?.message ?? 'Archive import failed';
      return;
    }
    importResult.value = result;
    await refreshAfterImport();
  } finally {
    importBusy.value = false;
  }
}

// --- Templates --------------------------------------------------------------

async function fetchTemplates(): Promise<TemplatesResponse | null> {
  const result = await collections.listTemplates();
  if (!result) {
    templatesError.value = collections.libraryError?.message ?? 'Could not load templates';
    return null;
  }
  templates.value = result;
  return result;
}

async function loadTemplates(): Promise<void> {
  if (templatesBusy.value) return;
  templatesBusy.value = true;
  templatesError.value = '';
  templatesResult.value = null;
  try {
    await fetchTemplates();
  } finally {
    templatesBusy.value = false;
  }
}

function toggleName(list: string[], name: string): string[] {
  return list.includes(name) ? list.filter((entry) => entry !== name) : [...list, name];
}

function toggleUniverse(name: string): void {
  selectedUniverses.value = toggleName(selectedUniverses.value, name);
}

function toggleCharacter(name: string): void {
  selectedCharacters.value = toggleName(selectedCharacters.value, name);
}

async function runImportTemplates(): Promise<void> {
  if (templatesBusy.value) return;
  templatesError.value = '';
  templatesResult.value = null;
  if (selectedUniverses.value.length === 0 && selectedCharacters.value.length === 0) {
    templatesError.value = 'Select at least one template to import.';
    return;
  }
  templatesBusy.value = true;
  try {
    const result = await collections.importTemplates({
      universes: [...selectedUniverses.value],
      characters: [...selectedCharacters.value],
      mode: templateMode.value,
    });
    if (!result) {
      templatesError.value = collections.libraryError?.message ?? 'Template import failed';
      return;
    }
    templatesResult.value = result;
    selectedUniverses.value = [];
    selectedCharacters.value = [];
    await Promise.all([
      collections.workspace('universes').loaded ? collections.refresh('universes') : Promise.resolve(null),
      collections.workspace('characters').loaded ? collections.refresh('characters') : Promise.resolve(null),
    ]);
    await fetchTemplates();
  } finally {
    templatesBusy.value = false;
  }
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :header="title"
    :style="{ width: 'min(52rem, 96vw)' }"
    @update:visible="(value: boolean) => emit('update:visible', value)"
  >
    <div class="u-col u-gap-3">
      <Message v-if="!supported" severity="info" :closable="false">
        Server bundle import/export is not available for this collection. Supported kinds:
        universes, characters, lorebooks, and promptbook.
      </Message>

      <template v-else>
        <Tabs
          :value="tab"
          @update:value="(value: string | number) => {
            tab = value === 'import' ? 'import' : value === 'templates' ? 'templates' : 'export';
          }"
        >
          <TabList>
            <Tab value="export">Export</Tab>
            <Tab value="import">Import</Tab>
            <Tab value="templates">Templates</Tab>
          </TabList>
        </Tabs>

        <!-- Export -->
        <div v-if="tab === 'export'" class="u-col u-gap-2">
          <p v-if="!entityId" class="u-muted" style="margin: 0">
            Open an item to export its JSON bundle or archive. Exports are per entity.
          </p>
          <div v-else class="u-flex u-gap-2" style="flex-wrap: wrap">
            <Button
              :label="`Export JSON bundle (${entityId})`"
              size="small"
              :loading="exportBusy"
              :disabled="exportBusy || archiveBusy || entityDirty"
              :title="entityDirty ? 'Save or discard edits before exporting' : undefined"
              @click="runExportJson"
            />
            <Button
              v-if="archiveSupported"
              :label="`Export tar.zst archive (${entityId})`"
              size="small"
              severity="secondary"
              outlined
              :loading="archiveBusy"
              :disabled="exportBusy || archiveBusy || entityDirty"
              :title="entityDirty ? 'Save or discard edits before exporting' : undefined"
              @click="downloadArchive"
            />
            <Button
              label="Copy JSON"
              size="small"
              severity="secondary"
              text
              :disabled="!exportJson"
              @click="copyExport"
            />
            <Button
              label="Download JSON"
              size="small"
              severity="secondary"
              text
              :disabled="!exportJson"
              @click="downloadExport"
            />
          </div>
          <Message v-if="entityDirty" severity="warn" :closable="false">
            Save or discard edits before exporting the selected item.
          </Message>
          <Message v-if="exportNote" severity="info" :closable="false">{{ exportNote }}</Message>
          <Message v-if="exportError" severity="error" :closable="false" role="alert">
            {{ exportError }}
          </Message>
          <label for="bundle-export-preview" class="u-sr-only">Exported bundle JSON</label>
          <Textarea
            id="bundle-export-preview"
            :model-value="exportJson"
            readonly
            :rows="12"
            spellcheck="false"
            placeholder="Choose an export action to fetch the server bundle."
            style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
          />
          <span role="status" aria-live="polite" class="u-muted" style="min-height: 1.25rem">
            {{ exportStatus }}
          </span>
        </div>

        <!-- Import -->
        <div v-else-if="tab === 'import'" class="u-col u-gap-3">
          <div class="u-col u-gap-1">
            <label for="bundle-import-mode">On existing items</label>
            <Select
              input-id="bundle-import-mode"
              v-model="importMode"
              :options="modeOptions"
              option-label="label"
              option-value="value"
              style="max-width: 16rem"
            />
            <small class="u-muted">
              Skip leaves existing items untouched; overwrite replaces matching items; copy creates
              a renamed copy. The server validates every item before writing.
            </small>
          </div>

          <div class="u-col u-gap-1">
            <label for="bundle-import-text">JSON bundle ({{ bundleKind }})</label>
            <Textarea
              id="bundle-import-text"
              v-model="bundleText"
              :rows="8"
              spellcheck="false"
              placeholder='{"format":"...","version":1,"kind":"...","items":[...]}'
              style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
            />
            <div>
              <Button
                label="Import bundle"
                size="small"
                :loading="importBusy"
                :disabled="importBusy || bundleText.trim().length === 0"
                @click="runImportBundle"
              />
            </div>
          </div>

          <div v-if="archiveSupported" class="u-col u-gap-1">
            <label for="bundle-import-archive">tar.zst archive ({{ bundleKind }})</label>
            <FileUpload
              mode="basic"
              input-id="bundle-import-archive"
              choose-label="Choose archive"
              accept=".zst,.tar.zst,application/zstd"
              :multiple="false"
              :auto="false"
              custom-upload
              :show-upload-button="false"
              :disabled="importBusy"
              @select="onArchiveSelect"
            />
            <small v-if="archiveFile" class="u-muted">{{ archiveFile.name }}</small>
            <div>
              <Button
                label="Import archive"
                size="small"
                :loading="importBusy"
                :disabled="importBusy || !archiveFile"
                @click="runImportArchive"
              />
            </div>
          </div>

          <Message v-if="importError" severity="error" :closable="false" role="alert">
            {{ importError }}
          </Message>

          <div v-if="importResult" class="u-col u-gap-2">
            <span role="status" aria-live="polite" class="u-muted">
              <strong>Import result:</strong> {{ formatImportTally(importResult.tally) }}
            </span>
            <Message v-if="importResult.unresolved.length > 0" severity="warn" :closable="false">
              Unresolved references: {{ importResult.unresolved.join(', ') }}
            </Message>
            <ul
              v-if="importResult.results.length > 0"
              class="u-col u-gap-1"
              style="list-style: none; margin: 0; padding: 0"
            >
              <li
                v-for="(result, index) in importResult.results"
                :key="`${result.id ?? result.name}-${result.index ?? index}`"
                class="u-flex u-gap-2"
                style="align-items: center; flex-wrap: wrap"
              >
                <Tag :value="importActionLabel(result.action)" :severity="importActionSeverity(result.action)" />
                <span>{{ result.name || result.id || 'Unnamed item' }}</span>
                <span v-if="result.id" class="u-muted">-> {{ result.id }}</span>
                <span v-if="result.error" class="u-muted">{{ result.error }}</span>
              </li>
            </ul>
            <p v-else class="u-muted" style="margin: 0">The bundle had no items to apply.</p>
          </div>
        </div>

        <!-- Templates -->
        <div v-else class="u-col u-gap-3">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              :label="templates ? 'Reload templates' : 'Load templates'"
              size="small"
              :loading="templatesBusy"
              :disabled="templatesBusy"
              @click="loadTemplates"
            />
            <span class="u-muted" style="font-size: 0.85rem">
              Shipped universe and character templates imported through the server decision contract.
            </span>
          </div>

          <Message v-if="templatesError" severity="error" :closable="false" role="alert">
            {{ templatesError }}
          </Message>
          <Message v-if="templates && templates.warnings.length > 0" severity="warn" :closable="false">
            {{ templates.warnings.join('; ') }}
          </Message>

          <template v-if="templates">
            <div class="u-col u-gap-1">
              <strong style="font-size: 0.9rem">Universes</strong>
              <p v-if="templates.universes.length === 0" class="u-muted" style="margin: 0">No shipped universe templates.</p>
              <div
                v-for="item in templates.universes"
                :key="`u-${item.name}`"
                class="u-flex u-gap-2"
                style="align-items: center; flex-wrap: wrap"
              >
                <Checkbox
                  :model-value="selectedUniverses.includes(item.name)"
                  binary
                  :input-id="`tpl-u-${item.name}`"
                  @update:model-value="toggleUniverse(item.name)"
                />
                <label :for="`tpl-u-${item.name}`">{{ item.display_name || item.name }}</label>
                <Tag v-if="item.imported" value="Imported" severity="info" />
              </div>
            </div>

            <div class="u-col u-gap-1">
              <strong style="font-size: 0.9rem">Characters</strong>
              <p v-if="templates.characters.length === 0" class="u-muted" style="margin: 0">No shipped character templates.</p>
              <div
                v-for="item in templates.characters"
                :key="`c-${item.name}`"
                class="u-flex u-gap-2"
                style="align-items: center; flex-wrap: wrap"
              >
                <Checkbox
                  :model-value="selectedCharacters.includes(item.name)"
                  binary
                  :input-id="`tpl-c-${item.name}`"
                  @update:model-value="toggleCharacter(item.name)"
                />
                <label :for="`tpl-c-${item.name}`">{{ item.display_name || item.name }}</label>
                <Tag v-if="item.imported" value="Imported" severity="info" />
              </div>
            </div>

            <div class="u-flex u-gap-2" style="align-items: flex-end; flex-wrap: wrap">
              <div class="u-col u-gap-1" style="max-width: 16rem">
                <label for="bundle-template-mode">On existing items</label>
                <Select
                  input-id="bundle-template-mode"
                  v-model="templateMode"
                  :options="modeOptions"
                  option-label="label"
                  option-value="value"
                />
              </div>
              <Button
                label="Import selected templates"
                size="small"
                :loading="templatesBusy"
                :disabled="templatesBusy || (selectedUniverses.length === 0 && selectedCharacters.length === 0)"
                @click="runImportTemplates"
              />
            </div>

            <div v-if="templatesResult" class="u-col u-gap-2">
              <span role="status" aria-live="polite" class="u-muted">
                <strong>Template import:</strong> {{ formatImportTally(templatesResult.tally) }}
              </span>
              <Message v-if="templatesResult.unresolved.length > 0" severity="warn" :closable="false">
                Unresolved references: {{ templatesResult.unresolved.join(', ') }}
              </Message>
              <Message v-if="templatesResult.warnings.length > 0" severity="warn" :closable="false">
                {{ templatesResult.warnings.join('; ') }}
              </Message>
            </div>
          </template>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="u-flex u-gap-2" style="justify-content: flex-end">
        <Button label="Close" severity="secondary" text @click="close" />
      </div>
    </template>
  </Dialog>
</template>
