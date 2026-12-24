<script setup lang="ts">
// `library.import` flow "sillytavern": upload a PNG character card or JSON
// card/world-info (client-side type/size check <=16 MiB, Content-Type derived
// from name/type, bytes read locally), then Preview (read-only source format/
// kind, names, universe/lorebook counts + text preview, warnings, unresolved,
// existing collisions) before Import with mode (skip/overwrite/copy) and card
// lorebook target (embedded/user/none; world-info always maps to user). Any
// file/option change invalidates the preview and requires a fresh Preview.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { icons } from '@/design/icons';
import { useLibraryStore } from '@/stores';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { formatGalleryBytes } from '@/components/library/gallery-helpers';
import ImportResults from './ImportResults.vue';
import {
  IMPORT_MODE_OPTIONS,
  ST_ACCEPTED_LABEL,
  ST_ACCEPT_ATTR,
  ST_LOREBOOK_NOTE,
  ST_LOREBOOK_TARGET_OPTIONS,
  buildSillyTavernPreviewSummary,
  catalogActionColor,
  catalogActionLabel,
  normalizeImportMode,
  normalizeLorebookTarget,
  sillyTavernContentType,
  sillyTavernFileError,
} from './import-helpers';
import type {
  ImportMode,
  SillyTavernLorebookTarget,
  SillyTavernRequestOptions,
} from '@/stores/library';

const library = useLibraryStore();

const file = ref<File | null>(null);
const fileError = ref<string | null>(null);
const nameHint = ref('');
const mode = ref<ImportMode>('skip');
const lorebookTarget = ref<SillyTavernLorebookTarget>('embedded');
const previewedKey = ref<string | null>(null);
const previewBytes = ref<ArrayBuffer | null>(null);
const previewContentType = ref<string | null>(null);
const reading = ref(false);
const rawOpen = ref(false);

const previewState = computed(() => library.sillyTavernPreview);
const previewResult = computed(() => previewState.value.result);
const previewLoading = computed(() => previewState.value.loading);
const previewError = computed(() => previewState.value.error);
const importState = computed(() => library.sillyTavernImport);
const importResult = computed(() => importState.value.result);
const importLoading = computed(() => importState.value.loading);
const importError = computed(() => importState.value.error);
const busy = computed(() => reading.value || previewLoading.value || importLoading.value);
const fileInvalid = computed(() => (file.value ? sillyTavernFileError(file.value) !== null : false));
const contentType = computed(() => (file.value ? sillyTavernContentType(file.value) : null));

const optionsKey = computed(() =>
  [
    file.value
      ? `${file.value.name}:${file.value.size}:${file.value.lastModified ?? 0}`
      : '',
    nameHint.value.trim(),
    mode.value,
    lorebookTarget.value,
  ].join('|'),
);
const previewValid = computed(
  () =>
    previewedKey.value !== null &&
    previewedKey.value === optionsKey.value &&
    previewResult.value !== null,
);
const previewStale = computed(
  () =>
    previewedKey.value !== null &&
    previewedKey.value !== optionsKey.value &&
    previewResult.value !== null,
);
const previewSummary = computed(() =>
  previewValid.value && previewResult.value
    ? buildSillyTavernPreviewSummary(previewResult.value)
    : null,
);
const rawPreviewJson = computed(() => {
  if (!previewResult.value) return '';
  return JSON.stringify(
    { universe: previewResult.value.universe, lorebook: previewResult.value.lorebook },
    null,
    2,
  );
});

const canPreview = computed(() => file.value !== null && !fileInvalid.value && !busy.value);
const canImport = computed(
  () =>
    previewValid.value &&
    !busy.value &&
    previewBytes.value !== null &&
    previewContentType.value !== null,
);
const importDisabledReason = computed(() => {
  if (importLoading.value) return 'Importing...';
  if (previewLoading.value) return 'Previewing...';
  if (reading.value) return 'Reading file...';
  if (!file.value) return 'Choose a PNG or JSON file.';
  if (fileInvalid.value) return 'Fix the file error before previewing.';
  if (!previewValid.value) {
    return previewStale.value
      ? 'Options changed. Preview again before importing.'
      : 'Preview the file before importing.';
  }
  return '';
});

const { target: footerTarget } = useOverlayDialogFooter(busy);

onMounted(() => {
  library.resetSillyTavernPreview();
  library.resetSillyTavernImport();
});

function setRawOpen(next: boolean): void {
  rawOpen.value = next;
}

function clearPreviewLocal(): void {
  previewedKey.value = null;
  previewBytes.value = null;
  previewContentType.value = null;
  rawOpen.value = false;
}

function onFile(value: unknown): void {
  fileError.value = null;
  clearPreviewLocal();
  library.resetSillyTavernPreview();
  library.resetSillyTavernImport();
  if (value === null || value === undefined) {
    file.value = null;
    return;
  }
  const next = value as File;
  file.value = next;
  const err = sillyTavernFileError(next);
  if (err) fileError.value = err;
}

function onReject(files: File[]): void {
  const names = files.map((item) => item.name).filter((name) => name.length > 0);
  file.value = null;
  clearPreviewLocal();
  library.resetSillyTavernPreview();
  library.resetSillyTavernImport();
  fileError.value =
    names.length > 0
      ? `Unsupported file: ${names.join(', ')}. Choose a PNG character card or a JSON file.`
      : 'Unsupported file. Choose a PNG character card or a JSON file.';
}

function onOptionChange(): void {
  fileError.value = null;
  library.clearSillyTavernPreviewError();
  library.resetSillyTavernImport();
}

function setNameHint(value: unknown): void {
  if (busy.value) return;
  nameHint.value = value === null || value === undefined ? '' : String(value);
  onOptionChange();
}

function setMode(value: unknown): void {
  if (busy.value) return;
  mode.value = normalizeImportMode(value);
  onOptionChange();
}

function setLorebookTarget(value: unknown): void {
  if (busy.value) return;
  lorebookTarget.value = normalizeLorebookTarget(value);
  onOptionChange();
}

function buildOptions(): SillyTavernRequestOptions {
  const hint = nameHint.value.trim();
  return {
    mode: normalizeImportMode(mode.value),
    lorebook: normalizeLorebookTarget(lorebookTarget.value),
    ...(hint.length > 0 ? { name: hint } : {}),
  };
}

async function runPreview(): Promise<void> {
  if (!file.value || busy.value) return;
  const current = file.value;
  const err = sillyTavernFileError(current);
  fileError.value = err;
  if (err) return;
  const ct = sillyTavernContentType(current);
  if (ct === null) {
    fileError.value = 'Unsupported file type. Choose a PNG character card or a JSON file.';
    return;
  }
  const key = optionsKey.value;
  const opts = buildOptions();
  reading.value = true;
  let bytes: ArrayBuffer;
  try {
    bytes = await current.arrayBuffer();
  } catch {
    reading.value = false;
    fileError.value = 'Unable to read the selected file.';
    return;
  }
  reading.value = false;
  const result = await library.previewSillyTavern(bytes, ct, opts);
  if (result) {
    previewedKey.value = key;
    previewBytes.value = bytes;
    previewContentType.value = ct;
  } else {
    clearPreviewLocal();
  }
}

async function submitImport(): Promise<void> {
  if (!canImport.value) return;
  const bytes = previewBytes.value;
  const ct = previewContentType.value;
  if (bytes === null || ct === null) return;
  await library.importSillyTavern(bytes, ct, buildOptions());
}
</script>

<template>
  <div data-st-flow class="flex min-w-0 flex-col gap-4">
    <UFormField
      label="SillyTavern file"
      name="file"
      help="PNG character card or JSON card/world-info (max 16 MiB)."
    >
      <UFileUpload
        data-st-file
        :model-value="file"
        :accept="ST_ACCEPT_ATTR"
        :multiple="false"
        :preview="false"
        variant="button"
        :label="`Choose file (${ST_ACCEPTED_LABEL})`"
        :disabled="busy"
        @update:model-value="onFile"
        @reject="onReject"
      />
    </UFormField>
    <p v-if="fileError" data-st-file-error class="text-xs text-error" role="alert">
      {{ fileError }}
    </p>
    <p v-else-if="file" data-st-file-selected class="text-xs text-muted">
      {{ file.name }} - {{ formatGalleryBytes(file.size) }} -
      {{ contentType === 'image/png' ? 'PNG' : contentType === 'application/json' ? 'JSON' : 'Unknown' }}
    </p>

    <UFormField label="Name hint" name="name" help="Optional. Used when the file has no usable name.">
      <UInput
        data-st-name
        :model-value="nameHint"
        placeholder="Optional name hint"
        :disabled="busy"
        class="w-full"
        @update:model-value="setNameHint"
      />
    </UFormField>

    <UFormField label="If the entity already exists" name="mode">
      <USelect
        data-st-mode
        :items="IMPORT_MODE_OPTIONS"
        :model-value="mode"
        :disabled="busy"
        class="w-full"
        @update:model-value="setMode"
      />
    </UFormField>

    <UFormField label="Card lorebook target" name="lorebook">
      <USelect
        data-st-lorebook-target
        :items="ST_LOREBOOK_TARGET_OPTIONS"
        :model-value="lorebookTarget"
        :disabled="busy"
        class="w-full"
        @update:model-value="setLorebookTarget"
      />
    </UFormField>
    <p data-st-lorebook-note class="text-xs text-muted">{{ ST_LOREBOOK_NOTE }}</p>

    <UAlert
      v-if="previewError"
      data-st-preview-error
      color="error"
      variant="subtle"
      :title="previewError.message"
      role="alert"
    >
      <template #actions>
        <UButton
          data-st-preview-retry
          type="button"
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :loading="reading || previewLoading"
          :disabled="!canPreview && !previewLoading"
          @click="runPreview"
         class="min-h-11 min-w-11"/>
      </template>
    </UAlert>

    <UAlert
      v-if="previewStale && !previewValid"
      data-st-preview-stale
      color="warning"
      variant="subtle"
      title="Options changed. Preview again before importing."
      role="status"
    />

    <section
      v-if="previewValid && previewResult && previewSummary"
      data-st-preview-panel
      class="flex min-w-0 flex-col gap-3"
      aria-label="SillyTavern preview"
    >
      <h3 class="m-0 text-sm font-semibold text-highlighted">Preview (read-only)</h3>
      <p data-st-source class="text-xs text-muted">
        Source:
        <span data-st-source-format class="font-medium text-highlighted">{{ previewResult.source.format }}</span>
        /
        <span data-st-source-spec class="font-medium text-highlighted">{{ previewResult.source.spec }}</span>
        /
        <span data-st-source-kind class="font-medium text-highlighted">{{ previewResult.source.kind }}</span>
      </p>
      <dl class="grid min-w-0 grid-cols-1 gap-1 text-sm sm:grid-cols-2">
        <div class="flex min-w-0 gap-1">
          <dt class="shrink-0 text-muted">Display name:</dt>
          <dd data-st-display-name class="min-w-0 break-words font-medium text-highlighted">
            {{ previewResult.display_name }}
          </dd>
        </div>
        <div class="flex min-w-0 gap-1">
          <dt class="shrink-0 text-muted">Canonical name:</dt>
          <dd data-st-canonical-name class="min-w-0 break-all font-mono text-xs text-highlighted">
            {{ previewResult.canonical_name }}
          </dd>
        </div>
      </dl>

      <UCard
        as="div"
        v-if="previewSummary.universe"
        data-st-universe
        class="min-w-0"
        :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }"
      >
        <p class="text-sm font-semibold text-highlighted">
          Universe: <span data-st-universe-name>{{ previewSummary.universe.name }}</span>
        </p>
        <div data-st-universe-counts class="flex flex-wrap gap-2 text-xs text-muted">
          <span data-st-count="instructions">
            Instructions: {{ previewSummary.universe.instructions.length }}
          </span>
          <span data-st-count="post_instructions">
            Post instructions: {{ previewSummary.universe.postInstructions.length }}
          </span>
          <span data-st-count="scenarios">
            Scenarios: {{ previewSummary.universe.scenarios.length }}
          </span>
          <span data-st-count="greetings">
            Greetings: {{ previewSummary.universe.greetingCount }}
          </span>
          <span data-st-count="embedded_lore">
            Embedded lore entries: {{ previewSummary.universe.embeddedLoreCount }}
          </span>
        </div>
        <p
          v-if="previewSummary.universe.createdBy || previewSummary.universe.version"
          data-st-universe-identity
          class="text-xs text-muted"
        >
          <span v-if="previewSummary.universe.createdBy">Created by: {{ previewSummary.universe.createdBy }}</span>
          <span v-if="previewSummary.universe.version">Version: {{ previewSummary.universe.version }}</span>
        </p>
        <div
          v-if="previewSummary.universe.tags.length > 0"
          data-st-universe-tags
          class="flex flex-wrap gap-1"
        >
          <span
            v-for="tag in previewSummary.universe.tags"
            :key="tag"
            class="rounded border border-default px-1.5 py-0.5 text-xs text-muted"
          >
            {{ tag }}
          </span>
        </div>
        <div v-if="previewSummary.universe.instructions.length > 0" data-st-instructions>
          <p class="text-xs font-semibold text-muted">Instructions</p>
          <div
            v-for="(item, index) in previewSummary.universe.instructions"
            :key="`instruction-${index}`"
            data-st-instruction
            class="mt-1 flex min-w-0 flex-col gap-0.5 border-b border-default py-1.5"
          >
            <span data-st-instruction-name class="text-xs font-medium text-highlighted">
              {{ item.name }}
            </span>
            <p data-st-instruction-text class="m-0 whitespace-pre-wrap break-words text-xs text-toned">
              {{ item.text }}
            </p>
          </div>
        </div>
        <div
          v-if="previewSummary.universe.postInstructions.length > 0"
          data-st-post-instructions
        >
          <p class="text-xs font-semibold text-muted">Post instructions</p>
          <div
            v-for="(item, index) in previewSummary.universe.postInstructions"
            :key="`post-instruction-${index}`"
            data-st-post-instruction
            class="mt-1 flex min-w-0 flex-col gap-0.5 border-b border-default py-1.5"
          >
            <span data-st-post-instruction-name class="text-xs font-medium text-highlighted">
              {{ item.name }}
            </span>
            <p data-st-post-instruction-text class="m-0 whitespace-pre-wrap break-words text-xs text-toned">
              {{ item.text }}
            </p>
          </div>
        </div>
        <div v-if="previewSummary.universe.scenarios.length > 0" data-st-scenarios>
          <p class="text-xs font-semibold text-muted">Scenarios</p>
          <div
            v-for="(scenario, index) in previewSummary.universe.scenarios"
            :key="`scenario-${index}`"
            data-st-scenario
            class="mt-1 flex min-w-0 flex-col gap-0.5 border-b border-default py-1.5"
          >
            <div class="flex flex-wrap items-center gap-2">
              <span data-st-scenario-name class="text-xs font-medium text-highlighted">
                {{ scenario.name }}
              </span>
              <span data-st-scenario-greeting-count class="text-xs text-muted">
                {{ scenario.greetingCount }} {{ scenario.greetingCount === 1 ? 'greeting' : 'greetings' }}
              </span>
            </div>
            <p
              v-if="scenario.instruction"
              data-st-scenario-instruction
              class="m-0 whitespace-pre-wrap break-words text-xs text-toned"
            >
              {{ scenario.instruction }}
            </p>
            <p
              v-if="scenario.postInstruction"
              data-st-scenario-post-instruction
              class="m-0 whitespace-pre-wrap break-words text-xs text-toned"
            >
              {{ scenario.postInstruction }}
            </p>
            <ul v-if="scenario.greetings.length > 0" class="flex flex-col gap-1">
              <li
                v-for="(greeting, greetingIndex) in scenario.greetings"
                :key="`greeting-${greetingIndex}`"
                data-st-greeting
                class="whitespace-pre-wrap break-words border-b border-default py-1 text-xs text-toned"
              >{{ greeting }}</li>
            </ul>
          </div>
        </div>
        <div v-if="previewSummary.universe.note || previewSummary.universe.example" class="flex min-w-0 flex-col gap-1">
          <p v-if="previewSummary.universe.note" data-st-universe-note class="m-0 whitespace-pre-wrap break-words text-xs text-toned">
            <span class="font-semibold text-muted">Note: </span>{{ previewSummary.universe.note }}
          </p>
          <p v-if="previewSummary.universe.example" data-st-universe-example class="m-0 whitespace-pre-wrap break-words text-xs text-toned">
            <span class="font-semibold text-muted">Example: </span>{{ previewSummary.universe.example }}
          </p>
        </div>
      </UCard>
      <p v-else data-st-no-universe class="text-xs text-muted">No universe card in this file.</p>

      <UCard
        as="div"
        v-if="previewSummary.lorebook"
        data-st-lorebook
        class="min-w-0"
        :ui="{ body: 'flex min-w-0 flex-col gap-2 p-2 sm:p-2' }"
      >
        <p class="text-sm font-semibold text-highlighted">
          Lorebook: <span data-st-lorebook-name>{{ previewSummary.lorebook.name }}</span>
        </p>
        <p data-st-lorebook-count class="text-xs text-muted">
          Entries: {{ previewSummary.lorebook.entryCount }}
        </p>
        <ul v-if="previewSummary.lorebook.entries.length > 0" class="flex min-w-0 flex-col gap-1">
          <li
            v-for="(entry, index) in previewSummary.lorebook.entries"
            :key="`entry-${index}-${entry.key}`"
            data-st-lorebook-entry
            class="flex min-w-0 flex-col gap-0.5 border-b border-default py-1.5"
          >
            <div class="flex flex-wrap items-center gap-2">
              <span data-st-lorebook-key class="font-mono text-xs font-medium text-highlighted">
                {{ entry.key }}
              </span>
              <span v-if="entry.position !== null" data-st-lorebook-position class="text-xs text-muted">
                pos {{ entry.position }}
              </span>
            </div>
            <p
              v-if="entry.text"
              data-st-lorebook-entry-text
              class="m-0 whitespace-pre-wrap break-words text-xs text-toned"
            >
              {{ entry.text }}
            </p>
          </li>
        </ul>
      </UCard>
      <p v-else data-st-no-lorebook class="text-xs text-muted">No lorebook in this file.</p>

      <div v-if="previewResult.warnings.length > 0" data-st-preview-warnings class="flex flex-col gap-1">
        <p class="text-sm font-semibold text-highlighted">Warnings</p>
        <ul class="flex flex-col gap-1">
          <UAlert
            as="li"
            v-for="(warning, index) in previewResult.warnings"
            :key="`${index}-${warning}`"
            data-st-preview-warning
            :title="warning"
            color="warning"
            variant="subtle"
          />
        </ul>
      </div>

      <div v-if="previewResult.unresolved.length > 0" data-st-preview-unresolved class="flex flex-col gap-1">
        <p class="text-sm font-semibold text-highlighted">Unresolved</p>
        <ul class="flex flex-col gap-1">
          <UAlert
            as="li"
            v-for="(item, index) in previewResult.unresolved"
            :key="`${index}-${item}`"
            data-st-preview-unresolved-item
            :title="item"
            color="warning"
            variant="subtle"
          />
        </ul>
      </div>

      <div data-st-existing class="flex min-w-0 flex-col gap-1">
        <p class="text-sm font-semibold text-highlighted">
          Existing entities ({{ previewResult.existing.length }})
        </p>
        <p v-if="previewResult.existing.length === 0" data-st-existing-empty class="text-xs text-muted">
          No existing entities collide.
        </p>
        <ul v-else class="flex min-w-0 flex-col gap-1">
          <UCard
            as="li"
            v-for="(item, index) in previewResult.existing"
            :key="`${item.kind}-${item.id}-${index}`"
            data-st-existing-item
            :data-st-existing-action="item.action"
            :data-st-existing-kind="item.kind"
            :data-st-existing-name="item.name"
            :data-st-existing-id="item.id"
            :data-st-existing-revision="item.revision"
            class="min-w-0 text-xs"
            :ui="{ body: 'flex min-w-0 flex-wrap items-center gap-2 p-2 sm:p-2' }"
          >
            <UBadge
              :label="catalogActionLabel(item.action)"
              :color="catalogActionColor(item.action)"
              variant="subtle"
              size="sm"
            />
            <span class="text-muted">{{ item.kind }}</span>
            <span class="min-w-0 truncate font-medium text-highlighted">{{ item.name }}</span>
            <span class="min-w-0 truncate font-mono text-muted">{{ item.id }}</span>
            <span class="text-muted">rev {{ item.revision }}</span>
          </UCard>
        </ul>
      </div>

      <UCollapsible :open="rawOpen" @update:open="setRawOpen">
        <template v-slot:default="{ open }">
          <UButton
            data-st-preview-raw-toggle
            :icon="open ? icons.chevronDown : icons.chevronRight"
            :label="open ? 'Hide raw preview JSON' : 'Show raw preview JSON'"
            :aria-expanded="open"
            color="neutral"
            variant="ghost"
            size="xs"
            class="min-h-11 min-w-11 self-start"
          />
        </template>
        <template #content>
          <pre
            data-st-preview-raw-json
            class="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
          >{{ rawPreviewJson }}</pre>
        </template>
      </UCollapsible>
    </section>

    <UAlert
      v-if="importError"
      data-st-import-error
      color="error"
      variant="subtle"
      :title="importError.message"
      role="alert"
    >
      <template #actions>
        <UButton
          data-st-import-retry
          type="button"
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :loading="importLoading"
          :disabled="!canImport"
          @click="submitImport"
         class="min-h-11 min-w-11"/>
      </template>
    </UAlert>

    <div v-if="importResult" data-st-import-results>
      <ImportResults
        prefix="st-import"
        :tally="importResult.tally"
        :results="importResult.results"
        :unresolved="importResult.unresolved"
        :warnings="importResult.warnings"
      />
    </div>

    <Teleport v-if="footerTarget" :to="footerTarget">
      <div
        data-st-footer
        class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2"
      >
        <span v-if="importDisabledReason" data-st-disabled-reason class="text-xs text-muted">
          {{ importDisabledReason }}
        </span>
        <UButton
          data-st-preview
          type="button"
          label="Preview"
          color="neutral"
          variant="outline"
          :loading="reading || previewLoading"
          :disabled="!canPreview"
          :aria-busy="reading || previewLoading ? 'true' : undefined"
          class="min-h-11"
          @click="runPreview"
        />
        <UButton
          data-st-import-submit
          type="button"
          label="Import"
          color="primary"
          :loading="importLoading"
          :disabled="!canImport"
          :aria-busy="importLoading ? 'true' : undefined"
          class="min-h-11"
          @click="submitImport"
        />
      </div>
    </Teleport>
  </div>
</template>
