<script setup lang="ts">
// `library.import` flow "templates": shipped template catalog (universes,
// characters, and lorebooks with imported-state badges), multi-select checkboxes, shared
// decision mode (skip/overwrite/copy), and import via the library store. Shows
// loading/error/Retry/empty states plus tally/unresolved/warnings and refreshes
// both the catalog and library collections after import.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import NoticeList from '@/components/container/NoticeList.vue';
import { useLibraryStore } from '@/stores';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import type { TemplateItem } from '@/contracts/wire.generated';
import ImportResults from './ImportResults.vue';
import TemplatePicker from './TemplatePicker.vue';
import {
  IMPORT_MODE_OPTIONS,
  NO_TEMPLATES,
  buildTemplatesImportBody,
  normalizeImportMode,
  templateCount,
} from './import-helpers';
import type { TemplateSelection } from './import-helpers';
import type { ImportMode } from '@/stores/library';

const library = useLibraryStore();

const catalogState = computed(() => library.templatesCatalog);
const catalog = computed(() => catalogState.value.catalog);
const universes = computed(() => catalog.value?.universes ?? []);
const characters = computed(() => catalog.value?.characters ?? []);
const lorebooks = computed(() => catalog.value?.lorebooks ?? []);
const catalogWarnings = computed(() => catalog.value?.warnings ?? []);
const catalogLoading = computed(() => catalogState.value.loading);
const catalogLoaded = computed(() => catalogState.value.loaded);
const catalogError = computed(() => catalogState.value.error);
const catalogEmpty = computed(
  () =>
    catalogLoaded.value &&
    catalog.value !== null &&
    universes.value.length === 0 &&
    characters.value.length === 0 &&
    lorebooks.value.length === 0,
);

const importState = computed(() => library.templatesImport);
const importing = computed(() => importState.value.loading);
const importResult = computed(() => importState.value.result);
const importError = computed(() => importState.value.error);
const busy = computed(() => importing.value);

const selected = ref<TemplateSelection>(NO_TEMPLATES);
const mode = ref<ImportMode>('skip');

const selectedCount = computed(() => templateCount(selected.value));
const canImport = computed(() => selectedCount.value > 0 && !busy.value);
const disabledReason = computed(() => {
  if (busy.value) return 'Importing...';
  if (selectedCount.value === 0) return 'Select at least one template to import.';
  return '';
});

const { target: footerTarget } = useOverlayDialogFooter(busy);

function pruneSelection(selected: readonly string[], items: readonly TemplateItem[]): string[] {
  const names = new Set(items.map((item) => item.name));
  return selected.filter((name) => names.has(name));
}

watch(catalog, (next) => {
  if (!next) return;
  selected.value = {
    universes: pruneSelection(selected.value.universes, next.universes),
    characters: pruneSelection(selected.value.characters, next.characters),
    lorebooks: pruneSelection(selected.value.lorebooks, next.lorebooks),
  };
});

onMounted(() => {
  library.resetTemplatesImport();
  void library.loadTemplates();
});

function retryCatalog(): void {
  void library.loadTemplates();
}

function select(next: TemplateSelection): void {
  selected.value = next;
  library.clearTemplatesImportError();
}

function setMode(value: unknown): void {
  if (busy.value) return;
  mode.value = normalizeImportMode(value);
  library.clearTemplatesImportError();
}

async function submit(): Promise<void> {
  if (!canImport.value) return;
  const body = buildTemplatesImportBody(selected.value, normalizeImportMode(mode.value));
  const result = await library.importTemplates(body);
  if (result) selected.value = NO_TEMPLATES;
}
</script>

<template>
  <div data-templates-flow class="flex min-w-0 flex-col gap-4">
    <p
      v-if="catalogLoading && !catalog"
      data-templates-loading
      class="text-sm text-muted"
      aria-busy="true"
      aria-live="polite"
    >
      Loading templates...
    </p>

    <UAlert
      v-if="catalogError"
      data-templates-catalog-error
      color="error"
      variant="subtle"
      title="Templates catalog unavailable"
      :description="catalogError.message"
      role="alert"
    >
      <template #actions>
        <UButton
          data-templates-retry
          type="button"
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :loading="catalogLoading"
          :disabled="catalogLoading"
          @click="retryCatalog"
         class="touch-target touch-square"/>
      </template>
    </UAlert>

    <template v-if="catalog">
      <NoticeList
        data-templates-catalog-warnings
        title="Catalog warnings"
        :items="catalogWarnings"
        item-hook="data-templates-catalog-warning"
      />

      <p v-if="catalogEmpty" data-templates-empty class="text-sm text-muted">
        No templates are available.
      </p>

      <template v-else>
        <TemplatePicker
          :model-value="selected"
          :universes="universes"
          :characters="characters"
          :lorebooks="lorebooks"
          :disabled="busy"
          @update:model-value="select"
        />
      </template>

      <FormField label="If it already exists" help="Skip leaves one you edited alone, but updates what you never changed to the newer version. Overwrite replaces yours together with your changes. Copy adds the new one under another name." name="mode">
        <USelect
          data-templates-mode
          :items="IMPORT_MODE_OPTIONS"
          :model-value="mode"
          :disabled="busy"
          class="w-full"
          @update:model-value="setMode"
        />
      </FormField>
    </template>

    <UAlert
      v-if="importError"
      data-templates-import-error
      color="error"
      variant="subtle"
      :title="importError.message"
      role="alert"
    >
      <template #actions>
        <UButton
          data-templates-import-retry
          type="button"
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

    <div v-if="importResult" data-templates-outcome>
      <ImportResults
        prefix="templates"
        :tally="importResult.tally"
        :unresolved="importResult.unresolved"
        :warnings="importResult.warnings"
      />
    </div>

    <Teleport v-if="footerTarget" :to="footerTarget">
      <div
        data-templates-footer
        class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2"
      >
        <span v-if="disabledReason" data-templates-disabled-reason class="text-xs text-muted">
          {{ disabledReason }}
        </span>
        <UButton
          data-templates-import-submit
          type="button"
          label="Import selected"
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
