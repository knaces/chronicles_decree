<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  Fieldset,
  InputText,
  Message,
  MultiSelect,
  Select,
  Tag,
  Textarea,
} from 'openvue';
import { useCollectionsStore, useSettingsStore } from '@/stores';
import type { CollectionEntity, UiError } from '@/stores';
import {
  PROMPT_SCOPE_SELECT_OPTIONS,
  applyPromptScopeSelection,
  asArray,
  fieldDomId,
  formatJson,
  formatTagList,
  parseTagList,
  promptScopeSelection,
  promptbookRefsFromProfile,
  requiredFieldIssues,
  scopeSummary,
} from './collection-helpers';
import type { EditorCommandDef, RowBadge, ValidationIssue } from './collection-helpers';
import CollectionEditorShell from './CollectionEditorShell.vue';
import ExportResultDialog from './ExportResultDialog.vue';
import BundleImportExportDialog from './BundleImportExportDialog.vue';
import { useSyncedTextList } from './useSyncedTextList';

// Promptbook entry editor over the real promptbook.Entry shape: name,
// placement (instruction|post), scope surfaces, tags, text, profile-reference
// badges, export, bundle import/export, and delete.

const collections = useCollectionsStore();
const settings = useSettingsStore();

const commandBusy = ref(false);
const commandError = ref<UiError | null>(null);
const exportOpen = ref(false);
const exportTitle = ref('Export promptbook entry');
const exportText = ref('');
const bundleOpen = ref(false);

const ws = computed(() => collections.workspace('promptbook'));
const draft = computed(() => ws.value.draft);
const value = computed<Record<string, unknown>>(() => draft.value?.value ?? {});
const allItems = computed(() => collections.listFor('promptbook'));

const placementOptions: Array<{ label: string; value: 'instruction' | 'post' }> = [
  { label: 'Instruction', value: 'instruction' },
  { label: 'Post instruction', value: 'post' },
];

const displayName = computed(() => {
  const display = value.value.display_name;
  if (typeof display === 'string' && display.trim().length > 0) return display.trim();
  const name = value.value.name;
  if (typeof name === 'string' && name.trim().length > 0) return name.trim();
  return '';
});

const title = computed(() => {
  if (!draft.value) return 'Promptbook entry';
  if (!draft.value.entityId) return 'New promptbook entry';
  return displayName.value || 'Untitled entry';
});

function setName(next: string | undefined): void {
  const text = next ?? '';
  setField('name', text);
  setField('display_name', text);
}

const placementLabel = computed(() =>
  value.value.placement === 'post' ? 'Post instruction' : 'Instruction',
);

const badges = computed<RowBadge[]>(() => [
  { label: placementLabel.value, severity: 'info' },
  { label: scopeSummary(value.value.scope), severity: 'secondary' },
]);

const issues = computed<ValidationIssue[]>(() => {
  const list = requiredFieldIssues(value.value, [
    { path: 'name', label: 'Name' },
    { path: 'text', label: 'Text' },
  ]);
  if (value.value.placement !== 'instruction' && value.value.placement !== 'post') {
    list.push({ path: 'placement', message: 'Placement must be instruction or post' });
  }
  return list;
});

const referenceLabels = computed<string[]>(() => {
  const labels: string[] = [];
  const refs = promptbookRefsFromProfile(settings.effective ?? settings.profileConfig);
  if (refs.length === 0) return labels;
  const id = draft.value?.entityId;
  const name = typeof value.value.name === 'string' ? value.value.name : '';
  if ((typeof id === 'string' && refs.includes(id)) || (name.length > 0 && refs.includes(name))) {
    labels.push('Profile defaults');
  }
  return labels;
});

function setField(path: string, next: unknown): void {
  collections.setField('promptbook', path, next);
}

const editableName = computed(() => displayName.value || String(value.value.name ?? ''));

function setPlacement(next: string | undefined): void {
  setField('placement', next === 'post' ? 'post' : 'instruction');
}

function setScopes(next: unknown): void {
  setField('scope', applyPromptScopeSelection(next, value.value.scope));
}

const scopeValues = computed<string[]>(() => promptScopeSelection(value.value.scope));

const {
  text: tagsText,
  onInput: onTagsInput,
} = useSyncedTextList({
  initial: value.value.tags,
  read: () => value.value.tags,
  format: formatTagList,
  parse: (text) => parseTagList(text),
  normalize: (raw) => asArray<unknown>(raw).filter((entry): entry is string => typeof entry === 'string'),
  write: (next) => setField('tags', next),
});

const cleanPersisted = computed(
  () =>
    Boolean(draft.value?.entityId) &&
    !draft.value?.dirty &&
    !draft.value?.saving &&
    !commandBusy.value,
);

const cleanReason = computed(() => {
  if (!draft.value?.entityId) return 'Save the entry before running this command';
  if (draft.value?.dirty) return 'Save or discard edits before running this command';
  return undefined;
});

async function handleSave(): Promise<void> {
  commandError.value = null;
  const result = await collections.save('promptbook');
  if (!result.ok) commandError.value = result.error ?? null;
}

function handleDiscard(): void {
  commandError.value = null;
  const id = draft.value?.entityId ?? null;
  collections.discard('promptbook');
  if (id) collections.beginEdit('promptbook', id);
}

function handleClose(): void {
  collections.discard('promptbook');
  collections.select('promptbook', null);
}

async function handleReload(): Promise<void> {
  commandError.value = null;
  const ok = await collections.reload('promptbook');
  if (!ok) commandError.value = ws.value.error;
}

async function handleOverwrite(): Promise<void> {
  commandError.value = null;
  const result = await collections.overwrite('promptbook');
  if (!result.ok) commandError.value = result.error ?? null;
}

async function handleDelete(): Promise<void> {
  const id = draft.value?.entityId;
  if (!id || commandBusy.value) return;
  commandBusy.value = true;
  commandError.value = null;
  const result = await collections.deleteEntity('promptbook', id);
  commandBusy.value = false;
  if (!result.ok) commandError.value = result.error ?? { message: 'Delete failed', code: 'error' };
}

async function exportEntity(): Promise<void> {
  const current = draft.value;
  if (!current?.entityId || commandBusy.value) return;
  commandBusy.value = true;
  commandError.value = null;
  try {
    const result = await collections.exportEntity('promptbook', current.entityId);
    if (result == null) {
      commandError.value = ws.value.error ?? { message: 'Export failed', code: 'error' };
      return;
    }
    exportText.value = formatJson(result);
    exportTitle.value = `Export promptbook entry: ${title.value}`;
    exportOpen.value = true;
  } finally {
    commandBusy.value = false;
  }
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

function hasRefsWithNote(): string {
  const note =
    'Deletion is refused while a profile default or chat reference points at this entry.';
  return referenceLabels.value.length > 0
    ? `${note} Currently referenced by: ${referenceLabels.value.join(', ')}.`
    : note;
}

const destructive = computed(() => ({
  label: 'Delete',
  confirmTitle: 'Delete promptbook entry',
  confirmMessage: `Delete promptbook entry "${title.value}"?`,
  note: hasRefsWithNote(),
  disabled: !draft.value?.entityId || draft.value?.saving === true,
  disabledReason: !draft.value?.entityId ? 'Save the entry before deleting it' : undefined,
}));

onMounted(() => {
  void settings.ensureLoaded();
});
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
      :issues="issues"
      :secondary-commands="secondaryCommands"
      :destructive="destructive"
      :command-busy="commandBusy"
      @save="handleSave"
      @reload="handleReload"
      @overwrite="handleOverwrite"
      @delete="handleDelete"
      @discard="handleDiscard"
      @close="handleClose"
    >
      <div class="u-col u-gap-3">
        <Fieldset legend="Entry">
          <div class="u-col u-gap-3">
            <div class="u-col u-gap-1">
              <label :for="fieldDomId('name')">Name <span aria-hidden="true">*</span></label>
              <InputText
                :id="fieldDomId('name')"
                data-field="name"
                :model-value="editableName"
                @update:model-value="setName"
              />
            </div>
            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
              <div class="u-col u-gap-1" style="min-width: 10rem">
                <label :for="fieldDomId('placement')">Placement <span aria-hidden="true">*</span></label>
                <Select
                  :input-id="fieldDomId('placement')"
                  data-field="placement"
                  :model-value="value.placement === 'post' ? 'post' : 'instruction'"
                  :options="placementOptions"
                  option-label="label"
                  option-value="value"
                  @update:model-value="setPlacement"
                />
              </div>
              <div class="u-col u-gap-1" style="min-width: 10rem">
                <label :for="fieldDomId('tags')">Tags</label>
                <InputText
                  :id="fieldDomId('tags')"
                  data-field="tags"
                  :model-value="tagsText"
                  placeholder="tone, style"
                  @update:model-value="onTagsInput"
                />
              </div>
            </div>
            <div class="u-col u-gap-1" style="max-width: 26rem">
              <label :for="fieldDomId('scope')">Scopes / surfaces</label>
              <MultiSelect
                :input-id="fieldDomId('scope')"
                data-field="scope"
                :model-value="scopeValues"
                :options="PROMPT_SCOPE_SELECT_OPTIONS"
                option-label="label"
                option-value="value"
                display="chip"
                :show-toggle-all="false"
                placeholder="All surfaces"
                @update:model-value="setScopes"
              />
              <small class="u-muted">
                Current: {{ scopeSummary(value.scope) }}. All surfaces means every prompt surface;
                pick specific surfaces to restrict placement.
              </small>
            </div>
            <div class="u-col u-gap-1">
              <label :for="fieldDomId('text')">Text <span aria-hidden="true">*</span></label>
              <Textarea
                :id="fieldDomId('text')"
                data-field="text"
                :model-value="String(value.text ?? '')"
                :rows="12"
                style="width: 100%"
                @update:model-value="(next: string | undefined) => setField('text', next ?? '')"
              />
            </div>
          </div>
        </Fieldset>

        <Fieldset legend="Referenced by">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Tag
              v-for="label in referenceLabels"
              :key="label"
              :value="label"
              severity="info"
            />
            <span v-if="referenceLabels.length === 0" class="u-muted">
              Not referenced by profile defaults. Chat-local references live in chat settings.
            </span>
          </div>
        </Fieldset>
      </div>
    </CollectionEditorShell>

    <ExportResultDialog
      v-model:visible="exportOpen"
      :title="exportTitle"
      :json="exportText"
      :filename="`promptbook-${draft.entityId ?? 'entry'}.json`"
      note="Exported by the server bundle manager."
    />
    <BundleImportExportDialog
      v-model:visible="bundleOpen"
      kind="promptbook"
      bundle-kind="promptbook"
      :items="allItems"
      :entity="draft.entityId ? ({ ...value, id: draft.entityId } as CollectionEntity) : null"
      title="Promptbook bundle import / export"
    />
  </div>
  <p v-else class="u-muted" style="margin: 0">Select a promptbook entry or create a new one to edit it.</p>
</template>
