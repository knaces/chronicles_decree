<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Dialog, FileUpload, Message, Select, Tag } from 'openvue';
import { useCollectionsStore } from '@/stores';
import type { CollectionKind } from '@/stores';
import type {
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
} from '@/contracts/wire.generated';
import {
  SILLYTAVERN_MODE_OPTIONS,
  formatByteSize,
  formatImportTally,
  formatPreviewExcerpt,
  importActionLabel,
  importActionSeverity,
  isSillyTavernLorebookTarget,
  isSillyTavernMode,
  resolveSillyTavernLorebookTarget,
  sillyTavernContentType,
  sillyTavernExistingKindLabel,
  sillyTavernFileKind,
  sillyTavernLorebookTargetLocked,
  sillyTavernLorebookTargetOptions,
  sillyTavernSourceLabel,
  sillyTavernSummaryLines,
} from './collection-helpers';
import type { SillyTavernLorebookTarget, SillyTavernMode } from './collection-helpers';

// SillyTavern card / world-info import dialog: pick a PNG or JSON upload,
// explicitly preview the server mapping (read-only review with source, names,
// counts, warnings, unresolved, and existing collision actions), choose the
// skip/overwrite/copy decision and card lorebook target, then confirm the atomic
// import and refresh affected library collections. No entity fields are edited
// here and no collection record mutates before the server applies the import.

const props = withDefaults(
  defineProps<{
    visible: boolean;
    title?: string;
  }>(),
  {
    title: 'Import SillyTavern card or world-info',
  },
);

const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
}>();

const collections = useCollectionsStore();

const mode = ref<SillyTavernMode>('skip');
const lorebookTarget = ref<SillyTavernLorebookTarget>('embedded');
const selectedFile = ref<File | null>(null);
const uploadKey = ref(0);
const preview = ref<SillyTavernPreviewResponse | null>(null);
const previewBusy = ref(false);
const previewError = ref('');
const previewConsumed = ref(false);
const importBusy = ref(false);
const importError = ref('');
const importResult = ref<SillyTavernImportResponse | null>(null);

const busy = computed(() => previewBusy.value || importBusy.value);
const fileKind = computed(() => sillyTavernFileKind(selectedFile.value));
const selectedFileLabel = computed(() => {
  const file = selectedFile.value;
  if (!file) return '';
  const size = typeof file.size === 'number' ? `, ${formatByteSize(file.size)}` : '';
  return `${file.name} (${file.type || 'unknown type'}${size})`;
});
const sourceKind = computed(() => preview.value?.source.kind ?? null);
const lorebookLocked = computed(() => sillyTavernLorebookTargetLocked(sourceKind.value));
const lorebookOptions = computed(() => sillyTavernLorebookTargetOptions(sourceKind.value));
const lorebookSelectValue = computed<SillyTavernLorebookTarget>(() =>
  lorebookLocked.value ? 'user' : lorebookTarget.value,
);
const summaryLines = computed(() =>
  preview.value ? sillyTavernSummaryLines(preview.value) : [],
);
const noteExcerpt = computed(() =>
  formatPreviewExcerpt(preview.value?.universe?.data.note),
);
const exampleExcerpt = computed(() =>
  formatPreviewExcerpt(preview.value?.universe?.data.example),
);
const canPreview = computed(() => Boolean(fileKind.value) && !busy.value);
const canImport = computed(
  () =>
    Boolean(selectedFile.value) &&
    Boolean(preview.value) &&
    !previewConsumed.value &&
    !busy.value,
);

function resetAll(): void {
  mode.value = 'skip';
  lorebookTarget.value = 'embedded';
  selectedFile.value = null;
  uploadKey.value += 1;
  preview.value = null;
  previewBusy.value = false;
  previewError.value = '';
  previewConsumed.value = false;
  importBusy.value = false;
  importError.value = '';
  importResult.value = null;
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

function invalidatePreview(): void {
  preview.value = null;
  previewConsumed.value = false;
  importResult.value = null;
  previewError.value = '';
  importError.value = '';
}

function onFileSelect(event: { files?: unknown }): void {
  if (busy.value) return;
  const files = Array.isArray(event.files) ? (event.files as File[]) : [];
  const file = files[0] ?? null;
  invalidatePreview();
  collections.clearLibraryError();
  if (!file) {
    selectedFile.value = null;
    return;
  }
  if (!sillyTavernFileKind(file)) {
    selectedFile.value = null;
    previewError.value = 'Choose a SillyTavern .png or .json file.';
    return;
  }
  selectedFile.value = file;
}

function onModeSelect(value: unknown): void {
  if (busy.value || !isSillyTavernMode(value) || value === mode.value) return;
  mode.value = value;
  invalidatePreview();
}

function onLorebookSelect(value: unknown): void {
  if (busy.value || lorebookLocked.value) return;
  if (!isSillyTavernLorebookTarget(value) || value === lorebookTarget.value) return;
  lorebookTarget.value = value;
  invalidatePreview();
}

async function runPreview(): Promise<void> {
  const file = selectedFile.value;
  if (!file || busy.value) return;
  const kind = sillyTavernFileKind(file);
  if (!kind) {
    previewError.value = 'Choose a SillyTavern .png or .json file.';
    return;
  }
  previewBusy.value = true;
  preview.value = null;
  previewConsumed.value = false;
  previewError.value = '';
  importError.value = '';
  importResult.value = null;
  collections.clearLibraryError();
  try {
    const bytes = await file.arrayBuffer();
    const result = await collections.previewSillyTavern(
      bytes,
      sillyTavernContentType(kind),
      { mode: mode.value, lorebook: lorebookTarget.value },
    );
    if (!result) {
      previewError.value = collections.libraryError?.message ?? 'Preview failed';
      return;
    }
    preview.value = result;
    if (sillyTavernLorebookTargetLocked(result.source.kind)) {
      lorebookTarget.value = 'user';
    }
  } catch (err) {
    previewError.value = err instanceof Error ? err.message : 'Preview failed';
  } finally {
    previewBusy.value = false;
  }
}

async function refreshAffectedCollections(
  previewSnapshot: SillyTavernPreviewResponse,
): Promise<void> {
  const kinds: CollectionKind[] = [];
  if (
    previewSnapshot.universe ||
    previewSnapshot.existing.some((item) => item.kind === 'universe')
  ) {
    kinds.push('universes');
  }
  if (
    previewSnapshot.lorebook ||
    previewSnapshot.existing.some((item) => item.kind === 'lorebook')
  ) {
    kinds.push('lorebooks');
  }
  for (const kind of kinds) {
    if (collections.workspace(kind).loaded) {
      await collections.refresh(kind);
    }
  }
}

async function runImport(): Promise<void> {
  const file = selectedFile.value;
  const currentPreview = preview.value;
  if (!file || !currentPreview || previewConsumed.value || busy.value) return;
  const kind = sillyTavernFileKind(file);
  if (!kind) return;
  importBusy.value = true;
  importError.value = '';
  importResult.value = null;
  collections.clearLibraryError();
  try {
    const bytes = await file.arrayBuffer();
    const result = await collections.importSillyTavern(
      bytes,
      sillyTavernContentType(kind),
      {
        mode: mode.value,
        lorebook: resolveSillyTavernLorebookTarget(
          currentPreview.source.kind,
          lorebookSelectValue.value,
        ),
      },
    );
    if (!result) {
      importError.value = collections.libraryError?.message ?? 'Import failed';
      return;
    }
    importResult.value = result;
    previewConsumed.value = true;
    await refreshAffectedCollections(currentPreview);
  } catch (err) {
    importError.value = err instanceof Error ? err.message : 'Import failed';
  } finally {
    importBusy.value = false;
  }
}
</script>

<template>
  <Dialog
    :visible="props.visible"
    modal
    :header="props.title"
    :style="{ width: 'min(48rem, 96vw)' }"
    @update:visible="(value: boolean) => emit('update:visible', value)"
  >
    <div class="u-col u-gap-3">
      <div class="u-col u-gap-1">
        <label for="st-import-file">SillyTavern character card or world-info (.png or .json)</label>
        <FileUpload
          :key="uploadKey"
          mode="basic"
          input-id="st-import-file"
          choose-label="Choose card or world-info file"
          accept=".png,.json,image/png,application/json"
          :multiple="false"
          :auto="false"
          custom-upload
          :show-upload-button="false"
          :disabled="busy"
          @select="onFileSelect"
        />
        <small v-if="selectedFile" class="u-muted">{{ selectedFileLabel }}</small>
        <small class="u-muted">
          PNG character cards (V1/V2/V3) and raw JSON cards or world-info files are parsed on the
          server. Nothing is written until you preview and confirm.
        </small>
      </div>

      <div class="u-flex u-gap-2" style="flex-wrap: wrap">
        <div class="u-col u-gap-1" style="max-width: 16rem">
          <label for="st-import-mode">On existing items</label>
          <Select
            input-id="st-import-mode"
            :model-value="mode"
            :options="SILLYTAVERN_MODE_OPTIONS"
            option-label="label"
            option-value="value"
            :disabled="busy"
            @update:model-value="onModeSelect"
          />
        </div>
        <div class="u-col u-gap-1" style="max-width: 18rem">
          <label for="st-import-lorebook">Card lorebook target</label>
          <Select
            input-id="st-import-lorebook"
            :model-value="lorebookSelectValue"
            :options="lorebookOptions"
            option-label="label"
            option-value="value"
            :disabled="busy || lorebookLocked"
            @update:model-value="onLorebookSelect"
          />
          <small class="u-muted">
            {{
              lorebookLocked
                ? 'World-info files always import as a user lorebook.'
                : 'Embedded adds lore to the universe card; user creates a separate lorebook; none drops it.'
            }}
          </small>
        </div>
      </div>

      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button
          label="Preview"
          size="small"
          :loading="previewBusy"
          :disabled="!canPreview"
          @click="runPreview"
        />
        <small class="u-muted">
          Preview is read-only. Review the mapping, warnings, and existing collisions before
          confirming.
        </small>
      </div>

      <Message v-if="previewError" severity="error" :closable="false" role="alert">
        <div class="u-col u-gap-1">
          <span>{{ previewError }}</span>
          <div v-if="selectedFile">
            <Button
              label="Retry preview"
              size="small"
              severity="danger"
              outlined
              :loading="previewBusy"
              :disabled="busy"
              @click="runPreview"
            />
          </div>
        </div>
      </Message>

      <div v-if="preview" class="u-col u-gap-2" aria-label="Import preview">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <strong>Preview</strong>
          <Tag :value="sillyTavernSourceLabel(preview.source)" severity="info" />
        </div>
        <div class="u-col u-gap-1">
          <span><strong>Display name:</strong> {{ preview.display_name }}</span>
          <span v-if="preview.canonical_name" class="u-muted">
            <strong>Canonical name:</strong> {{ preview.canonical_name }}
          </span>
        </div>
        <ul
          v-if="summaryLines.length > 0"
          class="u-col u-gap-1"
          style="list-style: none; margin: 0; padding: 0"
        >
          <li v-for="line in summaryLines" :key="line">{{ line }}</li>
        </ul>
        <div v-if="noteExcerpt">
          <strong>Creator note:</strong> <span class="u-muted">{{ noteExcerpt }}</span>
        </div>
        <div v-if="exampleExcerpt">
          <strong>Example dialogue:</strong> <span class="u-muted">{{ exampleExcerpt }}</span>
        </div>
        <div v-if="preview.lorebook">
          <strong>User lorebook:</strong> {{ preview.lorebook.name }}
        </div>
        <Message v-if="preview.warnings.length > 0" severity="warn" :closable="false">
          <strong>Warnings</strong>
          <ul style="margin: 0.25rem 0 0; padding-left: 1.1rem">
            <li v-for="(warning, index) in preview.warnings" :key="`${index}-${warning}`">
              {{ warning }}
            </li>
          </ul>
        </Message>
        <Message v-if="preview.unresolved.length > 0" severity="warn" :closable="false">
          <strong>Unresolved</strong>
          <ul style="margin: 0.25rem 0 0; padding-left: 1.1rem">
            <li v-for="(entry, index) in preview.unresolved" :key="`${index}-${entry}`">
              {{ entry }}
            </li>
          </ul>
        </Message>
        <div class="u-col u-gap-1">
          <strong>Existing items</strong>
          <p v-if="preview.existing.length === 0" class="u-muted" style="margin: 0">
            No existing name collisions.
          </p>
          <ul
            v-else
            class="u-col u-gap-1"
            style="list-style: none; margin: 0; padding: 0"
          >
            <li
              v-for="(item, index) in preview.existing"
              :key="`${item.kind}-${item.id}-${index}`"
              class="u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap"
            >
              <Tag :value="sillyTavernExistingKindLabel(item.kind)" severity="secondary" />
              <Tag
                :value="importActionLabel(item.action)"
                :severity="importActionSeverity(item.action)"
              />
              <span>{{ item.name || item.id }}</span>
              <span v-if="item.id" class="u-muted">{{ item.id }}</span>
              <span class="u-muted">Revision {{ item.revision }}</span>
            </li>
          </ul>
        </div>
      </div>

      <Message v-if="importError" severity="error" :closable="false" role="alert">
        <div class="u-col u-gap-1">
          <span>{{ importError }}</span>
          <div>
            <Button
              label="Retry import"
              size="small"
              severity="danger"
              outlined
              :loading="importBusy"
              :disabled="!canImport"
              @click="runImport"
            />
          </div>
        </div>
      </Message>

      <div v-if="importResult" class="u-col u-gap-2">
        <span role="status" aria-live="polite" class="u-muted">
          <strong>Import result:</strong> {{ formatImportTally(importResult.tally) }}
        </span>
        <Message v-if="importResult.unresolved.length > 0" severity="warn" :closable="false">
          Unresolved references: {{ importResult.unresolved.join(', ') }}
        </Message>
        <Message v-if="importResult.warnings.length > 0" severity="warn" :closable="false">
          <strong>Warnings</strong>
          <ul style="margin: 0.25rem 0 0; padding-left: 1.1rem">
            <li
              v-for="(warning, index) in importResult.warnings"
              :key="`${index}-${warning}`"
            >
              {{ warning }}
            </li>
          </ul>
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
            <Tag
              :value="importActionLabel(result.action)"
              :severity="importActionSeverity(result.action)"
            />
            <span>{{ result.name || result.id || 'Unnamed item' }}</span>
            <span v-if="result.id" class="u-muted">-> {{ result.id }}</span>
            <span v-if="result.error" class="u-muted">{{ result.error }}</span>
          </li>
        </ul>
        <p v-else class="u-muted" style="margin: 0">The file had no items to apply.</p>
        <small class="u-muted">
          Select Preview again to run another import; Close dismisses the dialog.
        </small>
      </div>
    </div>
    <template #footer>
      <div class="u-flex u-gap-2" style="justify-content: flex-end">
        <Button label="Close" severity="secondary" text @click="close" />
        <Button
          label="Confirm Import"
          :loading="importBusy"
          :disabled="!canImport"
          @click="runImport"
        />
      </div>
    </template>
  </Dialog>
</template>
