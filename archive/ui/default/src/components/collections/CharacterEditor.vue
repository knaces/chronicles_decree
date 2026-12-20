<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  Button,
  Checkbox,
  Fieldset,
  InputText,
  Message,
  Textarea,
} from 'openvue';
import { useCollectionsStore, useGuidedStore } from '@/stores';
import {
  canonicalDisplayError,
  isValidIsoDate,
  stripCanonicalPrefix,
} from '@/stores/canonical-name';
import type { GuidedMergeResult, UiError } from '@/stores';
import { characterHostContext } from '../guided/guided-entry';
import {
  asArray,
  fieldDomId,
  formatJson,
  formatTagList,
  isPlainObject,
  mergeGuidedIntoCharacter,
  parseTagList,
  requiredFieldIssues,
  toJsonSafeObject,
} from './collection-helpers';
import type {
  EditorCommandDef,
  EditorSectionDef,
  RowBadge,
  ValidationIssue,
} from './collection-helpers';
import {
  validateCharacterEntry,
  validateLoreSpec,
} from '../lorebook/lorebook-helpers';
import CollectionEditorShell from './CollectionEditorShell.vue';
import CanonicalNameFields from './CanonicalNameFields.vue';
import { useSyncedTextList } from './useSyncedTextList';
import EntityGallery from './EntityGallery.vue';
import ExportResultDialog from './ExportResultDialog.vue';
import CharacterEntryFields from './CharacterEntryFields.vue';
import EmbeddedLoreList from './EmbeddedLoreList.vue';

// Character sheet editor over the real character.Sheet shape: General
// (name/persona/tags, guided), Content (personality/example + shared insertion
// blocks description/notes + gallery), and Extra Lore (`data.entries` lore
// entries).

const collections = useCollectionsStore();
const guided = useGuidedStore();

const sections: EditorSectionDef[] = [
  { id: 'general', label: 'General' },
  { id: 'content', label: 'Content' },
  { id: 'lore', label: 'Extra Lore' },
];

const activeSection = ref('general');
const commandBusy = ref(false);
const commandError = ref<UiError | null>(null);
const exportOpen = ref(false);
const exportTitle = ref('Export character');
const exportText = ref('');

const ws = computed(() => collections.workspace('characters'));
const draft = computed(() => ws.value.draft);
const value = computed<Record<string, unknown>>(() => draft.value?.value ?? {});
const data = computed<Record<string, unknown>>(() =>
  isPlainObject(value.value.data) ? (value.value.data as Record<string, unknown>) : {},
);
const entries = computed(() => asArray<Record<string, unknown>>(data.value.entries));
const displayName = computed(() => (typeof value.value.name === 'string' ? value.value.name : ''));
const createdDate = computed(() =>
  typeof value.value.created_date === 'string' ? value.value.created_date : '',
);

function setDisplayName(next: string): void {
  collections.setField('characters', 'name', next);
}

function setCreatedDate(next: string): void {
  collections.setField('characters', 'created_date', next);
}

const title = computed(() => {
  if (!draft.value) return 'Character';
  if (!draft.value.entityId) return 'New character';
  const name = value.value.name;
  if (typeof name === 'string' && name.trim().length > 0) {
    return stripCanonicalPrefix(name).trim();
  }
  const display = value.value.display_name;
  if (typeof display === 'string' && display.trim().length > 0) {
    return stripCanonicalPrefix(display).trim();
  }
  return 'Untitled character';
});

const badges = computed<RowBadge[]>(() => {
  const list: RowBadge[] = [];
  if (value.value.persona === true) list.push({ label: 'Persona', severity: 'info' });
  list.push({
    label: `${entries.value.length} extra lore`,
    severity: 'secondary',
  });
  return list.slice(0, 2);
});

const issues = computed<ValidationIssue[]>(() => {
  const list = requiredFieldIssues(value.value, [{ path: 'name', label: 'Display name' }]);
  const nameIssue = canonicalDisplayError(value.value.name);
  if (nameIssue) list.push({ path: 'name', message: nameIssue });
  if (
    typeof value.value.created_date === 'string' &&
    value.value.created_date.trim().length > 0 &&
    !isValidIsoDate(value.value.created_date)
  ) {
    list.push({
      path: 'created_date',
      message: 'Created date must be a valid date (YYYY-MM-DD, 2000-2099)',
    });
  }
  if (!isPlainObject(value.value.data)) {
    list.push({ path: 'data', message: 'Sheet data must be a JSON object' });
    return list;
  }
  const description = isPlainObject(data.value.description) ? data.value.description : {};
  const notes = isPlainObject(data.value.notes) ? data.value.notes : {};
  if (!isPlainObject(data.value.description)) {
    list.push({
      path: 'data.description',
      message: 'Description block is required (must be a JSON object)',
    });
  }
  if (!isPlainObject(data.value.notes)) {
    list.push({
      path: 'data.notes',
      message: 'Notes block is required (must be a JSON object)',
    });
  }
  list.push(...validateCharacterEntry(description, 'data.description'));
  list.push(...validateCharacterEntry(notes, 'data.notes'));
  const seen = new Set<string>();
  entries.value.forEach((entry, index) => {
    const key = typeof entry.key === 'string' ? entry.key.trim() : '';
    if (key.length === 0) {
      list.push({ path: `data.entries.${index}.key`, message: `Extra lore ${index + 1} key is required` });
    } else if (seen.has(key)) {
      list.push({ path: `data.entries.${index}.key`, message: `Duplicate lore entry key "${key}"` });
    } else {
      seen.add(key);
    }
    if (!isPlainObject(entry.spec)) {
      list.push({
        path: `data.entries.${index}.spec`,
        message: `Extra lore ${index + 1} spec must be a JSON object`,
      });
    } else {
      list.push(...validateLoreSpec(entry.spec, `data.entries.${index}.spec`));
    }
  });
  return list;
});

function setField(path: string, next: unknown): void {
  collections.setField('characters', path, next);
}

// Tags text uses shared local-typing sync: our own draft write keeps raw text;
// any external value change (JSON/reload/guided) resyncs the tags field.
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

function currentGuidedHost() {
  return draft.value
    ? characterHostContext(
        toJsonSafeObject(value.value),
        draft.value.entityId ?? null,
        'library:characters',
      )
    : null;
}

function openGuided(): void {
  const host = currentGuidedHost();
  if (host) guided.openDialog(host);
}

const cleanPersisted = computed(
  () =>
    Boolean(draft.value?.entityId) &&
    !draft.value?.dirty &&
    !draft.value?.saving &&
    !commandBusy.value,
);

const cleanReason = computed(() => {
  if (!draft.value?.entityId) return 'Save the character before running this command';
  if (draft.value?.dirty) return 'Save or discard edits before running this command';
  return undefined;
});

async function handleSave(): Promise<void> {
  commandError.value = null;
  const result = await collections.save('characters');
  if (result.ok) guided.clearAccepted();
}

function handleDiscard(): void {
  guided.clearAccepted();
  commandError.value = null;
  const id = draft.value?.entityId ?? null;
  collections.discard('characters');
  if (id) collections.beginEdit('characters', id);
}

function handleClose(): void {
  collections.discard('characters');
  collections.select('characters', null);
}

async function handleReload(): Promise<void> {
  commandError.value = null;
  const ok = await collections.reload('characters');
  if (!ok) commandError.value = ws.value.error;
}

async function handleOverwrite(): Promise<void> {
  commandError.value = null;
  const result = await collections.overwrite('characters');
  if (!result.ok) commandError.value = result.error ?? null;
}

async function handleDelete(): Promise<void> {
  const id = draft.value?.entityId;
  if (!id || commandBusy.value) return;
  commandBusy.value = true;
  commandError.value = null;
  const result = await collections.deleteEntity('characters', id);
  commandBusy.value = false;
  if (!result.ok) commandError.value = result.error ?? { message: 'Delete failed', code: 'error' };
}

async function exportEntity(): Promise<void> {
  const id = draft.value?.entityId;
  if (!id || commandBusy.value) return;
  commandBusy.value = true;
  commandError.value = null;
  const result = await collections.exportEntity('characters', id);
  commandBusy.value = false;
  if (result == null) {
    commandError.value = ws.value.error ?? { message: 'Export failed', code: 'error' };
    return;
  }
  collections.clearError('characters');
  exportText.value = formatJson(result);
  exportTitle.value = `Export character: ${title.value}`;
  exportOpen.value = true;
}

const secondaryCommands = computed<EditorCommandDef[]>(() => [
  {
    id: 'export',
    label: 'Export',
    disabled: !cleanPersisted.value,
    reason: cleanReason.value,
    onClick: exportEntity,
  },
]);

const destructive = computed(() => ({
  label: 'Delete',
  confirmTitle: 'Delete character',
  confirmMessage: `Delete "${title.value}" and its description/notes, extra lore entries, and gallery assets?`,
  note: 'Chats and parties that referenced this character keep their existing rows. This cannot be undone.',
  disabled: !draft.value?.entityId || draft.value?.saving === true,
  disabledReason: !draft.value?.entityId ? 'Save the character before deleting it' : undefined,
}));

function replaceValue(next: Record<string, unknown>): void {
  const current = draft.value?.value;
  if (!current) return;
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(current)) {
    if (!(key in next)) patch[key] = undefined;
  }
  for (const [key, entry] of Object.entries(next)) patch[key] = entry;
  collections.editDraft('characters', patch);
}

function applyGuidedResult(result: GuidedMergeResult): void {
  if (!draft.value) return;
  const current = value.value;
  const outcome = mergeGuidedIntoCharacter(current, result.artifacts);
  if (!outcome) return;
  if (outcome.errors.length > 0) {
    commandError.value = { message: outcome.errors[0] ?? 'Guided merge failed', code: 'validation' };
  } else if (outcome.ignored.length > 0) {
    commandError.value = {
      message: `Guided ${outcome.ignored.join(', ')} result(s) cannot be merged into a character draft; apply them in the matching editor.`,
      code: 'validation',
    };
  } else {
    commandError.value = null;
  }
  if (outcome.applied.length > 0) replaceValue(outcome.value);
  activeSection.value = 'general';
}

const unbindGuidedHost = guided.bindHost({
  id: 'character-editor',
  resolve: currentGuidedHost,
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
      <div v-show="activeSection === 'general'" class="u-col u-gap-3">
        <Fieldset legend="Identity">
          <div class="u-col u-gap-3">
            <CanonicalNameFields
              :name="displayName"
              :date="createdDate"
              :name-id="fieldDomId('name')"
              :date-id="fieldDomId('created_date')"
              @update:name="setDisplayName"
              @update:date="setCreatedDate"
            />
            <div class="u-col u-gap-1">
              <label :for="fieldDomId('tags')">Tags</label>
              <InputText
                :id="fieldDomId('tags')"
                data-field="tags"
                :model-value="tagsText"
                placeholder="fantasy, mentor"
                @update:model-value="onTagsInput"
              />
            </div>
          </div>
        </Fieldset>

        <Fieldset legend="Options">
          <div class="u-col u-gap-3">
            <label class="u-flex u-gap-2" style="align-items: center">
              <Checkbox
                :model-value="value.persona === true"
                binary
                @update:model-value="(next: unknown) => setField('persona', Boolean(next))"
              />
              Selectable as the chat user persona
            </label>
            <div class="u-col u-gap-2">
              <Button label="Open guided generation" size="small" severity="secondary" outlined @click="openGuided" />
              <small class="u-muted">
                Opens the guided dialog with this draft as host context; accepted character results
                merge into the draft. Save is the only write.
              </small>
            </div>
          </div>
        </Fieldset>
      </div>

      <div v-show="activeSection === 'content'" class="u-col u-gap-3">
        <Fieldset legend="Prose and party text">
          <div class="u-col u-gap-3">
            <div class="u-col u-gap-1">
              <label :for="fieldDomId('data.personality')">Personality</label>
              <Textarea
                :id="fieldDomId('data.personality')"
                data-field="data.personality"
                :model-value="typeof data.personality === 'string' ? data.personality : ''"
                :rows="3"
                style="width: 100%"
                @update:model-value="(next: string | undefined) => setField('data.personality', next ?? '')"
              />
            </div>
            <div class="u-col u-gap-1">
              <label :for="fieldDomId('data.example')">Example</label>
              <Textarea
                :id="fieldDomId('data.example')"
                data-field="data.example"
                :model-value="typeof data.example === 'string' ? data.example : ''"
                :rows="3"
                style="width: 100%"
                @update:model-value="(next: string | undefined) => setField('data.example', next ?? '')"
              />
            </div>
          </div>
        </Fieldset>

        <CharacterEntryFields
          kind="characters"
          path-prefix="data.description"
          legend="Description"
          content-label="Description"
          variant="character-description"
        />
        <CharacterEntryFields
          kind="characters"
          path-prefix="data.notes"
          legend="Notes"
          content-label="Notes"
          variant="character-notes"
        />

        <EntityGallery
          kind="characters"
          :entity-id="typeof value.id === 'string' && value.id ? value.id : null"
        />
      </div>

      <div v-show="activeSection === 'lore'" class="u-col u-gap-3">
        <EmbeddedLoreList
          kind="characters"
          path-prefix="data.entries"
          legend="Extra lore entries (G5)"
          add-label="Add entry"
          empty-text="No extra lore entries yet."
          description="Character sheet entries synthesize into lore entries with the character home alongside linked books."
        />
      </div>

    </CollectionEditorShell>

    <ExportResultDialog
      v-model:visible="exportOpen"
      :title="exportTitle"
      :json="exportText"
      :filename="`character-${draft.entityId ?? 'export'}.json`"
      note="Exported by the server bundle manager."
    />
  </div>
  <p v-else class="u-muted" style="margin: 0">Select a character or create a new one to edit it.</p>
</template>
