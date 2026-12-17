<script setup lang="ts">
import { computed, markRaw, onBeforeUnmount, ref } from 'vue';
import type { Component } from 'vue';
import { Message } from 'openvue';
import { useCollectionsStore, useGuidedStore } from '@/stores';
import type { CollectionEntity, GuidedMergeResult, UiError } from '@/stores';
import { universeHostContext } from '../guided/guided-entry';
import {
  asArray,
  formatJson,
  isPlainObject,
  mergeGuidedIntoUniverse,
  requiredFieldIssues,
  toJsonSafeObject,
} from './collection-helpers';
import type { EditorCommandDef, EditorSectionDef, RowBadge, ValidationIssue } from './collection-helpers';
import { validateLoreSpec } from '../lorebook/lorebook-helpers';
import CollectionEditorShell from './CollectionEditorShell.vue';
import JsonFormEditor from './JsonFormEditor.vue';
import ExportResultDialog from './ExportResultDialog.vue';
import BundleImportExportDialog from './BundleImportExportDialog.vue';
import UniverseGeneralSection from './universe/UniverseGeneralSection.vue';
import UniverseLorebookSection from './universe/UniverseLorebookSection.vue';
import UniverseImagesSection from './universe/UniverseImagesSection.vue';
import UniverseCastSection from './universe/UniverseCastSection.vue';
import UniverseRegexSection from './universe/UniverseRegexSection.vue';

// Universe card editor over the real universe.Card shape: General / Lorebook
// / Images / Cast / Regex sections, entity JSON/form segmented editing, and
// entity commands (Export, Bundle, Delete) plus guided-result merging into
// the draft (Save remains the only server write).

const collections = useCollectionsStore();
const guided = useGuidedStore();

const sections: EditorSectionDef[] = [
  { id: 'general', label: 'General' },
  { id: 'lorebook', label: 'Lorebook' },
  { id: 'images', label: 'Images' },
  { id: 'cast', label: 'Cast' },
  { id: 'regex', label: 'Regex' },
];

const sectionComponents: Record<string, Component> = {
  general: markRaw(UniverseGeneralSection),
  lorebook: markRaw(UniverseLorebookSection),
  images: markRaw(UniverseImagesSection),
  cast: markRaw(UniverseCastSection),
  regex: markRaw(UniverseRegexSection),
};

const activeSection = ref('general');
const commandBusy = ref(false);
const commandError = ref<UiError | null>(null);
const exportOpen = ref(false);
const exportTitle = ref('Export universe');
const exportText = ref('');
const bundleOpen = ref(false);

const ws = computed(() => collections.workspace('universes'));
const draft = computed(() => ws.value.draft);
const value = computed<Record<string, unknown>>(() => draft.value?.value ?? {});
const data = computed<Record<string, unknown>>(() =>
  isPlainObject(value.value.data) ? (value.value.data as Record<string, unknown>) : {},
);
const scenarioCount = computed(() => asArray<unknown>(data.value.scenarios).length);
const castCount = computed(() => asArray<unknown>(data.value.cast).length);
const allItems = computed(() => collections.listFor('universes'));

const title = computed(() => {
  if (!draft.value) return 'Universe';
  if (!draft.value.entityId) return 'New universe';
  const display = value.value.display_name;
  if (typeof display === 'string' && display.trim().length > 0) return display.trim();
  const name = value.value.name;
  if (typeof name === 'string' && name.trim().length > 0) return name.trim();
  return 'Untitled universe';
});

const badges = computed<RowBadge[]>(() => [
  {
    label: `${scenarioCount.value} scenario${scenarioCount.value === 1 ? '' : 's'}`,
    severity: 'secondary',
  },
  { label: `${castCount.value} cast`, severity: 'secondary' },
]);

function validateUniverse(input: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = requiredFieldIssues(input, [{ path: 'name', label: 'Name' }]);
  const cardData = isPlainObject(input.data) ? input.data : {};
  const seenSections = new Set<string>();

  const validateSets = (raw: unknown, field: 'instructions' | 'post_instructions', label: string) => {
    asArray<Record<string, unknown>>(raw).forEach((set, index) => {
      const name = typeof set.name === 'string' ? set.name.trim() : '';
      if (name.length === 0) {
        issues.push({ path: `data.${field}.${index}.name`, message: `${label} ${index + 1} name is required` });
      } else if (seenSections.has(name)) {
        issues.push({ path: `data.${field}.${index}.name`, message: `Duplicate card section name "${name}"` });
      } else {
        seenSections.add(name);
      }
      if (typeof set.instructions !== 'string' || set.instructions.trim().length === 0) {
        issues.push({
          path: `data.${field}.${index}.instructions`,
          message: `${label} ${index + 1} instructions are required`,
        });
      }
    });
  };

  validateSets(cardData.instructions, 'instructions', 'Instruction set');
  validateSets(cardData.post_instructions, 'post_instructions', 'Post instruction');

  asArray<Record<string, unknown>>(cardData.scenarios).forEach((scenario, index) => {
    const name = typeof scenario.name === 'string' ? scenario.name.trim() : '';
    if (name.length === 0) {
      issues.push({ path: `data.scenarios.${index}.name`, message: `Scenario ${index + 1} name is required` });
    } else if (seenSections.has(name)) {
      issues.push({
        path: `data.scenarios.${index}.name`,
        message: `Duplicate card section name "${name}"`,
      });
    } else {
      seenSections.add(name);
    }
  });

  const loreSeen = new Set<string>();
  asArray<Record<string, unknown>>(cardData.lorebook).forEach((entry, index) => {
    const key = typeof entry.key === 'string' ? entry.key.trim() : '';
    if (key.length === 0) {
      issues.push({ path: `data.lorebook.${index}.key`, message: `Lore entry ${index + 1} key is required` });
    } else if (loreSeen.has(key)) {
      issues.push({ path: `data.lorebook.${index}.key`, message: `Duplicate lore entry key "${key}"` });
    } else {
      loreSeen.add(key);
    }
    if (!isPlainObject(entry.spec)) {
      issues.push({
        path: `data.lorebook.${index}.spec`,
        message: `Lore entry ${index + 1} spec must be a JSON object`,
      });
    } else {
      issues.push(...validateLoreSpec(entry.spec, `data.lorebook.${index}.spec`));
    }
  });

  const castKeys = new Set<string>();
  asArray<Record<string, unknown>>(cardData.cast).forEach((member, index) => {
    const key = typeof member.key === 'string' ? member.key.trim() : '';
    if (key.length === 0) {
      issues.push({ path: `data.cast.${index}.key`, message: `Cast member ${index + 1} key is required` });
    } else if (castKeys.has(key)) {
      issues.push({ path: `data.cast.${index}.key`, message: `Duplicate cast key "${key}"` });
    } else {
      castKeys.add(key);
    }
    if (typeof member.name !== 'string' || member.name.trim().length === 0) {
      issues.push({ path: `data.cast.${index}.name`, message: `Cast member ${index + 1} name is required` });
    }
  });

  const extUids = new Set<string>();
  asArray<Record<string, unknown>>(cardData.extensions).forEach((ext, index) => {
    const uid = typeof ext.ext_uid === 'string' ? ext.ext_uid.trim() : '';
    if (uid.length === 0) {
      issues.push({ path: 'data.extensions', message: `Extension ${index + 1} ext_uid is required` });
    } else if (extUids.has(uid)) {
      issues.push({ path: 'data.extensions', message: `Duplicate extension ext_uid "${uid}"` });
    } else {
      extUids.add(uid);
    }
  });

  if (cardData.regex !== undefined && cardData.regex !== null && !isPlainObject(cardData.regex)) {
    issues.push({ path: 'data.regex', message: 'Card regex must be a JSON object' });
  }

  return issues;
}

const issues = computed<ValidationIssue[]>(() => validateUniverse(value.value));

const cleanPersisted = computed(
  () =>
    Boolean(draft.value?.entityId) &&
    !draft.value?.dirty &&
    !draft.value?.saving &&
    !commandBusy.value,
);

const cleanReason = computed(() => {
  if (!draft.value?.entityId) return 'Save the universe before running this command';
  if (draft.value?.dirty) return 'Save or discard edits before running this command';
  return undefined;
});

function replaceValue(next: Record<string, unknown>): void {
  const current = draft.value?.value;
  if (!current) return;
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(current)) {
    if (!(key in next)) patch[key] = undefined;
  }
  for (const [key, entry] of Object.entries(next)) patch[key] = entry;
  collections.editDraft('universes', patch);
}

async function handleSave(): Promise<void> {
  commandError.value = null;
  const result = await collections.save('universes');
  if (result.ok) {
    guided.clearAccepted();
  }
}

function handleDiscard(): void {
  guided.clearAccepted();
  commandError.value = null;
  const id = draft.value?.entityId ?? null;
  collections.discard('universes');
  if (id) collections.beginEdit('universes', id);
}

function handleClose(): void {
  collections.discard('universes');
  collections.select('universes', null);
}

async function handleReload(): Promise<void> {
  commandError.value = null;
  const ok = await collections.reload('universes');
  if (!ok) commandError.value = ws.value.error;
}

async function handleOverwrite(): Promise<void> {
  commandError.value = null;
  const result = await collections.overwrite('universes');
  if (!result.ok) commandError.value = result.error ?? null;
}

async function handleDelete(): Promise<void> {
  const id = draft.value?.entityId;
  if (!id || commandBusy.value) return;
  commandBusy.value = true;
  commandError.value = null;
  const result = await collections.deleteEntity('universes', id);
  commandBusy.value = false;
  if (!result.ok) {
    commandError.value = result.error ?? { message: 'Delete failed', code: 'error' };
  }
}

async function exportEntity(): Promise<void> {
  const id = draft.value?.entityId;
  if (!id || commandBusy.value) return;
  commandBusy.value = true;
  commandError.value = null;
  const result = await collections.exportEntity('universes', id);
  commandBusy.value = false;
  if (result == null) {
    commandError.value = ws.value.error ?? { message: 'Export failed', code: 'error' };
    return;
  }
  collections.clearError('universes');
  exportText.value = formatJson(result);
  exportTitle.value = `Export universe: ${title.value}`;
  exportOpen.value = true;
}

function openBundle(): void {
  bundleOpen.value = true;
}

const secondaryCommands = computed<EditorCommandDef[]>(() => [
  {
    id: 'export',
    label: 'Export',
    disabled: !cleanPersisted.value,
    reason: cleanReason.value,
    onClick: exportEntity,
  },
  {
    id: 'bundle',
    label: 'Import / Export',
    disabled: commandBusy.value || draft.value?.saving === true,
    onClick: openBundle,
  },
]);

const destructive = computed(() => ({
  label: 'Delete',
  confirmTitle: 'Delete universe',
  confirmMessage: `Delete "${title.value}" and its scenarios, greetings, cast, embedded lore, card regex rules, extensions, and gallery assets?`,
  note: 'Chats that use this universe keep their existing history; new chats will not see it. This cannot be undone.',
  disabled: !draft.value?.entityId || draft.value?.saving === true,
  disabledReason: !draft.value?.entityId ? 'Save the universe before deleting it' : undefined,
}));

function applyGuidedResult(result: GuidedMergeResult): void {
  if (!draft.value) return;
  const current = value.value;
  const outcome = mergeGuidedIntoUniverse(current, result.artifacts, {
    greetingMode: guided.inputs.greetingMode,
    greetingTarget: guided.inputs.targetScenario,
  });
  if (!outcome) return;
  if (outcome.errors.length > 0) {
    commandError.value = { message: outcome.errors[0] ?? 'Guided merge failed', code: 'validation' };
  } else if (outcome.ignored.length > 0) {
    commandError.value = {
      message: `Guided ${outcome.ignored.join(', ')} result(s) cannot be merged into a universe draft; save them through their own editor.`,
      code: 'validation',
    };
  } else {
    commandError.value = null;
  }
  if (outcome.applied.length > 0) replaceValue(outcome.value);
  activeSection.value = 'general';
}

const unbindGuidedHost = guided.bindHost({
  id: 'universe-editor',
  resolve: () =>
    draft.value
      ? universeHostContext(
          toJsonSafeObject(value.value),
          draft.value.entityId ?? null,
          'library:universes',
        )
      : null,
  apply: applyGuidedResult,
});
onBeforeUnmount(unbindGuidedHost);
</script>

<template>
  <div v-if="draft" class="u-col u-gap-2" style="min-height: 0; height: 100%">
    <Message v-if="commandError" severity="error" :closable="false" role="alert">
      {{ commandError.message }}
      <span v-if="commandError.requestId" class="u-muted">(request id {{ commandError.requestId }})</span>
    </Message>
    <CollectionEditorShell
      :title="title"
      :badges="badges"
      :draft="draft"
      :sections="sections"
      :active-section="activeSection"
      :issues="issues"
      :secondary-commands="secondaryCommands"
      :destructive="destructive"
      :command-busy="commandBusy"
      @update:active-section="activeSection = $event"
      @save="handleSave"
      @reload="handleReload"
      @overwrite="handleOverwrite"
      @delete="handleDelete"
      @discard="handleDiscard"
      @close="handleClose"
    >
      <JsonFormEditor
        :model-value="value"
        :disabled="draft.saving"
        hint="Edit sections in Form mode or the whole card in JSON mode"
        @update:model-value="replaceValue"
      >
        <KeepAlive :max="sections.length">
          <component
            :is="sectionComponents[activeSection]"
            v-if="sectionComponents[activeSection]"
            :key="`${draft.entityId ?? 'new'}:${activeSection}`"
          />
        </KeepAlive>
      </JsonFormEditor>
    </CollectionEditorShell>

    <ExportResultDialog
      v-model:visible="exportOpen"
      :title="exportTitle"
      :json="exportText"
      :filename="`universe-${draft.entityId ?? 'export'}.json`"
      note="Exported by the server bundle manager."
    />
    <BundleImportExportDialog
      v-model:visible="bundleOpen"
      kind="universes"
      bundle-kind="universe"
      :items="allItems"
      :entity="draft.entityId ? ({ ...value, id: draft.entityId } as CollectionEntity) : null"
      title="Universes bundle import / export"
    />
  </div>
  <p v-else class="u-muted" style="margin: 0">Select a universe or create a new one to edit it.</p>
</template>
