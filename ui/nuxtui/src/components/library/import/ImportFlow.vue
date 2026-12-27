<script setup lang="ts">
// `library.import` flow "import": choose a JSON bundle (.json, or .jsonc with comments) or archive
// (.tar.zst/.zst), pick the shared decision mode (skip/overwrite/copy), read
// bytes client-side, and call the library store (importBundle/importArchive).
// A link to a card file is downloaded by the server, which also takes
// SillyTavern cards there. Shows inline file/server errors and the tally/results/unresolved report.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import FormField from '@/components/container/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { useLibraryStore } from '@/stores';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { formatGalleryBytes } from '@/components/library/gallery-helpers';
import ImportResults from './ImportResults.vue';
import {
  IMPORT_ACCEPT_ATTR,
  IMPORT_MODE_OPTIONS,
  detectImportFileKind,
  importFileError,
  normalizeImportMode,
  parseJsonBundleText,
} from './import-helpers';
import type { ImportMode } from '@/stores/library';

const library = useLibraryStore();

const file = ref<File | null>(null);
const fileError = ref<string | null>(null);
const link = ref('');
const mode = ref<ImportMode>('skip');
const preparing = ref(false);

const busy = computed(() => preparing.value || library.bundleImport.loading);
const result = computed(() => library.bundleImport.result);
const serverError = computed(() => library.bundleImport.error);
const fileKind = computed(() => (file.value ? detectImportFileKind(file.value) : null));
const fileInvalid = computed(() => (file.value ? importFileError(file.value) !== null : false));
const canImport = computed(
  () => !busy.value && (link.value.trim() !== '' || (file.value !== null && !fileInvalid.value)),
);
const fileKindLabel = computed(() => {
  if (fileKind.value === 'bundle') return 'JSON bundle';
  if (fileKind.value === 'archive') return 'Archive';
  return 'Unknown';
});
const disabledReason = computed(() => {
  if (busy.value) return 'Importing...';
  if (link.value.trim()) return '';
  if (!file.value) return 'Choose a file or paste a link.';
  if (fileInvalid.value) return 'Fix the file error before importing.';
  return '';
});

const { target: footerTarget } = useOverlayDialogFooter(busy);

onMounted(() => {
  library.resetBundleImport();
});

function onFile(value: unknown): void {
  fileError.value = null;
  if (value === null || value === undefined) {
    file.value = null;
    return;
  }
  const next = value as File;
  file.value = next;
  link.value = '';
  library.resetBundleImport();
  const err = importFileError(next);
  if (err) fileError.value = err;
}

function onReject(files: File[]): void {
  const names = files.map((item) => item.name).filter((name) => name.length > 0);
  file.value = null;
  library.resetBundleImport();
  fileError.value =
    names.length > 0
      ? `Unsupported file: ${names.join(', ')}. Choose a JSON bundle (.json or .jsonc) or an archive (.tar.zst or .zst).`
      : 'Unsupported file. Choose a JSON bundle (.json or .jsonc) or an archive (.tar.zst or .zst).';
}

function setLink(value: unknown): void {
  link.value = String(value ?? '');
  if (!link.value) return;
  file.value = null;
  fileError.value = null;
  library.resetBundleImport();
}

function setMode(value: unknown): void {
  if (busy.value) return;
  mode.value = normalizeImportMode(value);
  fileError.value = null;
  library.clearBundleImportError();
}

async function submit(): Promise<void> {
  if (!canImport.value) return;
  if (link.value.trim()) {
    await library.importLink(link.value.trim(), normalizeImportMode(mode.value));
    return;
  }
  if (!file.value) return;
  const current = file.value;
  const err = importFileError(current);
  fileError.value = err;
  if (err) return;
  const kind = detectImportFileKind(current);
  const selectedMode = normalizeImportMode(mode.value);
  preparing.value = true;
  try {
    if (kind === 'bundle') {
      let text = '';
      try {
        text = await current.text();
      } catch {
        fileError.value = 'Unable to read the selected file.';
        return;
      }
      const parsed = parseJsonBundleText(text);
      if (parsed.text !== undefined) {
        await library.importBundle(parsed.text, selectedMode, current.name);
        return;
      }
      if (parsed.error !== null || parsed.bundle === null) {
        fileError.value = parsed.error ?? 'Bundle file is invalid.';
        return;
      }
      await library.importBundle(parsed.bundle, selectedMode, current.name);
      return;
    }
    if (kind === 'archive') {
      let bytes: ArrayBuffer;
      try {
        bytes = await current.arrayBuffer();
      } catch {
        fileError.value = 'Unable to read the selected file.';
        return;
      }
      await library.importArchive(bytes, selectedMode, current.name);
    }
  } finally {
    preparing.value = false;
  }
}
</script>

<template>
  <div data-import-flow class="flex min-w-0 flex-col gap-4">
    <FormField
      label="Bundle or archive file"
      name="file"
      help="JSON bundle (.json, or .jsonc with comments) or archive (.tar.zst or .zst)."
    >
      <UFileUpload
        data-import-file
        :model-value="file"
        :accept="IMPORT_ACCEPT_ATTR"
        :multiple="false"
        :preview="false"
        variant="button"
        label="Choose file (.json, .tar.zst, .zst)"
        :disabled="busy"
        @update:model-value="onFile"
        @reject="onReject"
      />
    </FormField>
    <p
      v-if="fileError"
      data-import-file-error
      class="text-xs text-error"
      role="alert"
    >
      {{ fileError }}
    </p>
    <p v-else-if="file" data-import-file-selected class="text-xs text-muted">
      {{ file.name }} - {{ formatGalleryBytes(file.size) }} - {{ fileKindLabel }}
    </p>

    <FormField
      label="Or a link"
      name="link"
      help="The address of the card file itself, not of a page about it. SillyTavern cards (PNG or JSON) work too. The file is downloaded once; Metadata can check the link for a new version later."
    >
      <UInput
        data-import-link
        type="url"
        :model-value="link"
        placeholder="https://"
        :disabled="busy"
        class="w-full"
        @update:model-value="setLink"
        @keydown.enter.prevent="submit"
      />
    </FormField>

    <FormField label="If it already exists" help="Skip leaves yours alone, overwrite replaces it, and copy adds the new one under another name." name="mode">
      <USelect
        data-import-mode
        :items="IMPORT_MODE_OPTIONS"
        :model-value="mode"
        :disabled="busy"
        class="w-full"
        @update:model-value="setMode"
      />
    </FormField>

    <UAlert
      v-if="serverError"
      data-import-error
      color="error"
      variant="subtle"
      :title="serverError.message"
      role="alert"
    >
      <template #actions>
        <UButton
          data-import-retry
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :loading="busy"
          :disabled="!canImport"
          @click="submit"
         class="touch-target touch-square"/>
      </template>
    </UAlert>

    <div v-if="result" data-import-outcome>
      <ImportResults
        prefix="import"
        :tally="result.tally"
        :results="result.results"
        :unresolved="result.unresolved"
        :warnings="result.warnings ?? []"
      />
    </div>

    <Teleport v-if="footerTarget" :to="footerTarget">
      <div
        data-import-footer
        class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2"
      >
        <span v-if="disabledReason" data-import-disabled-reason class="text-xs text-muted">
          {{ disabledReason }}
        </span>
        <UButton
          data-import-submit
          type="button"
          label="Import"
          color="primary"
          :loading="busy"
          :disabled="!canImport"
          :aria-busy="busy ? 'true' : undefined"
          class="touch-target"
          @click="submit"
        />
      </div>
    </Teleport>
  </div>
</template>
