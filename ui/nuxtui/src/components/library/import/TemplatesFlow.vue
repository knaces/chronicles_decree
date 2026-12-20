<script setup lang="ts">
// `library.import` flow "templates": shipped template catalog (universes +
// characters with imported-state badges), multi-select checkboxes, shared
// decision mode (skip/overwrite/copy), and import via the library store. Shows
// loading/error/Retry/empty states plus tally/unresolved/warnings and refreshes
// both the catalog and library collections after import.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { useLibraryStore } from '@/stores';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import type { TemplateItem } from '@/contracts/wire.generated';
import ImportResults from './ImportResults.vue';
import {
  IMPORT_MODE_OPTIONS,
  buildTemplatesImportBody,
  normalizeImportMode,
  toggleSelectedName,
} from './import-helpers';
import type { ImportMode } from '@/stores/library';

const library = useLibraryStore();

const catalogState = computed(() => library.templatesCatalog);
const catalog = computed(() => catalogState.value.catalog);
const universes = computed(() => catalog.value?.universes ?? []);
const characters = computed(() => catalog.value?.characters ?? []);
const catalogWarnings = computed(() => catalog.value?.warnings ?? []);
const catalogLoading = computed(() => catalogState.value.loading);
const catalogLoaded = computed(() => catalogState.value.loaded);
const catalogError = computed(() => catalogState.value.error);
const catalogEmpty = computed(
  () =>
    catalogLoaded.value &&
    catalog.value !== null &&
    universes.value.length === 0 &&
    characters.value.length === 0,
);

const importState = computed(() => library.templatesImport);
const importing = computed(() => importState.value.loading);
const importResult = computed(() => importState.value.result);
const importError = computed(() => importState.value.error);
const busy = computed(() => importing.value);

const selectedUniverses = ref<string[]>([]);
const selectedCharacters = ref<string[]>([]);
const mode = ref<ImportMode>('skip');

const selectedCount = computed(() => selectedUniverses.value.length + selectedCharacters.value.length);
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
  selectedUniverses.value = pruneSelection(selectedUniverses.value, next.universes);
  selectedCharacters.value = pruneSelection(selectedCharacters.value, next.characters);
});

onMounted(() => {
  library.resetTemplatesImport();
  void library.loadTemplates();
});

function retryCatalog(): void {
  void library.loadTemplates();
}

function toggleUniverse(name: string, checked: unknown): void {
  if (busy.value) return;
  selectedUniverses.value = toggleSelectedName(selectedUniverses.value, name, checked === true);
  library.clearTemplatesImportError();
}

function toggleCharacter(name: string, checked: unknown): void {
  if (busy.value) return;
  selectedCharacters.value = toggleSelectedName(selectedCharacters.value, name, checked === true);
  library.clearTemplatesImportError();
}

function setMode(value: unknown): void {
  if (busy.value) return;
  mode.value = normalizeImportMode(value);
  library.clearTemplatesImportError();
}

async function submit(): Promise<void> {
  if (!canImport.value) return;
  const body = buildTemplatesImportBody(
    selectedUniverses.value,
    selectedCharacters.value,
    normalizeImportMode(mode.value),
  );
  const result = await library.importTemplates(body);
  if (result) {
    selectedUniverses.value = [];
    selectedCharacters.value = [];
  }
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
         class="min-h-11 min-w-11"/>
      </template>
    </UAlert>

    <template v-if="catalog">
      <div v-if="catalogWarnings.length > 0" data-templates-catalog-warnings class="flex flex-col gap-1">
        <p class="text-sm font-semibold text-highlighted">Catalog warnings</p>
        <ul class="flex flex-col gap-1">
          <li
            v-for="(warning, index) in catalogWarnings"
            :key="`${index}-${warning}`"
            data-templates-catalog-warning
            class="rounded border border-default px-2 py-1 text-xs text-warning"
          >
            {{ warning }}
          </li>
        </ul>
      </div>

      <p v-if="catalogEmpty" data-templates-empty class="text-sm text-muted">
        No templates are available.
      </p>

      <template v-else>
        <section
          data-templates-section="universes"
          class="flex min-w-0 flex-col gap-1"
          aria-label="Universe templates"
        >
          <h3 class="text-sm font-semibold text-highlighted">
            Universes ({{ universes.length }})
          </h3>
          <p v-if="universes.length === 0" data-templates-section-empty="universes" class="text-xs text-muted">
            No universe templates.
          </p>
          <ul v-else class="flex min-w-0 flex-col gap-1">
            <li
              v-for="item in universes"
              :key="item.name"
              :data-templates-item="`universe:${item.name}`"
              :data-templates-imported="item.imported ? 'true' : 'false'"
              class="flex flex-wrap items-center gap-2 rounded border border-default px-2 py-1"
            >
              <UCheckbox
                :data-templates-checkbox="`universe:${item.name}`"
                :model-value="selectedUniverses.includes(item.name)"
                :label="item.display_name || item.name"
                :disabled="busy"
                @update:model-value="(checked) => toggleUniverse(item.name, checked)"
              />
              <span
                v-if="item.display_name && item.display_name !== item.name"
                class="min-w-0 truncate font-mono text-xs text-muted"
              >
                {{ item.name }}
              </span>
              <UBadge
                v-if="item.imported"
                data-templates-imported-badge
                label="Imported"
                color="info"
                variant="subtle"
                size="sm"
              />
            </li>
          </ul>
        </section>

        <section
          data-templates-section="characters"
          class="flex min-w-0 flex-col gap-1"
          aria-label="Character templates"
        >
          <h3 class="text-sm font-semibold text-highlighted">
            Characters ({{ characters.length }})
          </h3>
          <p v-if="characters.length === 0" data-templates-section-empty="characters" class="text-xs text-muted">
            No character templates.
          </p>
          <ul v-else class="flex min-w-0 flex-col gap-1">
            <li
              v-for="item in characters"
              :key="item.name"
              :data-templates-item="`character:${item.name}`"
              :data-templates-imported="item.imported ? 'true' : 'false'"
              class="flex flex-wrap items-center gap-2 rounded border border-default px-2 py-1"
            >
              <UCheckbox
                :data-templates-checkbox="`character:${item.name}`"
                :model-value="selectedCharacters.includes(item.name)"
                :label="item.display_name || item.name"
                :disabled="busy"
                @update:model-value="(checked) => toggleCharacter(item.name, checked)"
              />
              <span
                v-if="item.display_name && item.display_name !== item.name"
                class="min-w-0 truncate font-mono text-xs text-muted"
              >
                {{ item.name }}
              </span>
              <UBadge
                v-if="item.imported"
                data-templates-imported-badge
                label="Imported"
                color="info"
                variant="subtle"
                size="sm"
              />
            </li>
          </ul>
        </section>
      </template>

      <UFormField label="If the entity already exists" name="mode">
        <USelect
          data-templates-mode
          :items="IMPORT_MODE_OPTIONS"
          :model-value="mode"
          :disabled="busy"
          class="w-full"
          @update:model-value="setMode"
        />
      </UFormField>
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
         class="min-h-11 min-w-11"/>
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
          class="min-h-11"
          @click="submit"
        />
      </div>
    </Teleport>
  </div>
</template>
