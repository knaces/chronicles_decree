<script setup lang="ts">
// Character editor (`library.editor` entityKind='character'): Overview, Sheet,
// Gallery, Advanced. One draft value `{name, persona, created_by,
// created_date, version, tags, data}` spans all tabs (v-show keeps state).
// Sheet description/notes blocks and extra `entries[]` use the frozen
// EntryEditor('character-block'); typing merges into the draft and the footer
// Save persists the full CharacterUpdateRequestStrict.
import WithHelp from '@/components/container/WithHelp.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import FormField from '@/components/container/FormField.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormSection from '@/components/container/FormSection.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import EntityGallery from '@/components/library/EntityGallery.vue';
import EntityEditorShell from './EntityEditorShell.vue';
import EmbeddedLoreEntries from './EmbeddedLoreEntries.vue';
import TagListInput from './TagListInput.vue';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import { icons } from '@/design/icons';
import {
  useCollectionsStore,
  useLibraryStore,
} from '@/stores';
import type {
  CharacterEntry,
  CharacterLoreEntry,
  Sheet,
  SheetData,
} from '@/contracts/wire.generated';
import type { EntryEditorOutput } from '@/composables/entry-form';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useVoiceSource } from '@/composables/use-voice-source';
import type { SurfaceContext } from '@/surfaces/types';
import type { SurfaceTab } from '@/components/container/types';
import {
  LONG_TEXT_PROPS,
  adoptCharacterSheet,
  buildCharacterUpdateBody,
  characterDraftValueFromSheet,
  characterEchoFromSheet,
  editorEntityId,
  firstLine,
} from './editor-helpers';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
import type { CharacterDraftValue } from './editor-helpers';
import { useEditorDraft } from './use-editor-draft';
import { useEditorTab } from './use-editor-tab';
import { useCharacterDraftJson } from './use-draft-json';

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const library = useLibraryStore();
const { byBrowser, hasService } = useVoiceSource();

type CharacterTab = 'overview' | 'sheet' | 'gallery' | 'advanced';
const TAB_IDS: readonly CharacterTab[] = ['overview', 'sheet', 'gallery', 'advanced'];
const tabs: SurfaceTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'sheet', label: 'Sheet' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'advanced', label: 'Advanced' },
];
const entityId = computed(() => editorEntityId(props.context));
const { activeTab, onTab } = useEditorTab('character', entityId, TAB_IDS);
const entity = computed<Sheet | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return collections.characters.find((sheet) => sheet.id === id) ?? null;
});
const deleted = ref(false);

watch(
  entityId,
  (id) => {
    deleted.value = false;
    if (id && !collections.loaded.characters && !collections.loading.characters) {
      void collections.ensureLoaded('characters');
    }
  },
  { immediate: true },
);

const draft = useEditorDraft<CharacterDraftValue, Sheet>({
  kind: 'character',
  entityId,
  entity,
  toValue: characterDraftValueFromSheet,
  adopt: adoptCharacterSheet,
  save: async (value, expectedRevision) => {
    const id = entityId.value;
    const updated = await library.updateCharacter(
      id,
      buildCharacterUpdateBody(value, expectedRevision),
    );
    if (!updated) {
      const ui = library.error ?? { message: 'Failed to save character', code: 'save_failed' };
      const conflict = library.conflict;
      library.clearError();
      if (conflict && isForeignConflict(conflict.current, id)) {
        throw { message: conflict.message, code: 'duplicate_name' };
      }
      throw ui;
    }
    return characterEchoFromSheet(updated);
  },
});

const value = computed<CharacterDraftValue | null>(() => draft.value.value);
const json = useCharacterDraftJson(draft);

const loadError = computed(
  () => collections.errors.characters?.message ?? 'Failed to load characters.',
);
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (deleted.value) return 'missing';
  if (!entityId.value) return 'missing';
  if (entity.value && value.value) return 'ready';
  if (collections.errors.characters) return 'error';
  if (collections.loading.characters || !collections.loaded.characters) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  deleted.value
    ? 'Character was deleted.'
    : `Character "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  if (deleted.value) return;
  collections.clearError('characters');
  void collections.refresh('characters');
}

const entityLabel = computed(
  () => value.value?.name.trim() || (entity.value ? entityDisplayName(entity.value) : '') || entityId.value,
);
const title = computed(() => `Character: ${entityLabel.value || 'character'}`);

// --- Validation / footer state ---------------------------------------------

const nameLocalError = computed(() =>
  value.value && value.value.name.trim().length === 0 ? 'Name is required' : '',
);
const duplicateDraftError = computed(() =>
  draft.error.value?.code === 'duplicate_name' ? draft.error.value : null,
);
const nameFieldError = computed(
  () => nameLocalError.value || duplicateDraftError.value?.message || '',
);
const genericError = computed(() =>
  draft.error.value && draft.error.value.code !== 'duplicate_name'
    ? draft.error.value.message
    : '',
);
const footerError = computed(() => {
  if (genericError.value) return genericError.value;
  if (duplicateDraftError.value) return duplicateDraftError.value.message;
  if (json.invalid.value) return 'Fix the errors in the Advanced JSON draft before saving.';
  return '';
});
const saveDisabled = computed(
  () =>
    Boolean(nameLocalError.value) ||
    duplicateDraftError.value !== null ||
    json.invalid.value ||
    draft.saving.value,
);
const conflictMessage = computed(() => {
  const conflict = draft.conflict.value;
  return conflict ? { message: conflict.message, current: conflict.current } : null;
});

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateDraft(
  mutator: (prev: CharacterDraftValue) => CharacterDraftValue,
): void {
  draft.clearError();
  draft.update(mutator);
}

function updateData(mutator: (data: SheetData) => SheetData): void {
  updateDraft((prev) => ({ ...prev, data: mutator(prev.data) }));
}

// --- Overview ---------------------------------------------------------------

function setName(next: unknown): void {
  updateDraft((prev) => ({ ...prev, name: asText(next) }));
}

function setCreatedBy(next: unknown): void {
  updateDraft((prev) => ({ ...prev, created_by: asText(next) }));
}

function setVersion(next: unknown): void {
  updateDraft((prev) => ({ ...prev, version: asText(next) }));
}

function setCreatedDate(next: unknown): void {
  updateDraft((prev) => ({ ...prev, created_date: asText(next).trim() }));
}

function setTags(next: string[]): void {
  updateDraft((prev) => ({ ...prev, tags: [...next] }));
}

function setPersona(checked: unknown): void {
  updateDraft((prev) => ({ ...prev, persona: checked === true }));
}

// --- Sheet blocks -----------------------------------------------------------


function descriptionBlock(): CharacterEntry {
  return value.value?.data.description ?? { description: '' };
}

function notesBlock(): CharacterEntry {
  return value.value?.data.notes ?? { description: '' };
}

function handleBlockChange(section: 'description' | 'notes', output: EntryEditorOutput): void {
  updateData((data) => ({
    ...data,
    [section]: output.spec as unknown as CharacterEntry,
  }));
}

function setOptionalDataText(field: 'personality' | 'example', next: unknown): void {
  const text = asText(next);
  updateData((data) => {
    if (text.length === 0 && data[field] === undefined) return data;
    return { ...data, [field]: text };
  });
}

function setNote(next: unknown): void {
  const note = asText(next);
  updateData((data) => {
    const { note: _note, ...others } = data;
    return note ? { ...others, note } : others;
  });
}

function setVoice(next: unknown): void {
  const voice = asText(next);
  updateData((data) => {
    const { voice: _voice, ...others } = data;
    return voice ? { ...others, voice } : others;
  });
}

const extraEntries = computed<CharacterLoreEntry[]>(() => value.value?.data.entries ?? []);

function setExtraEntries(entries: CharacterLoreEntry[]): void {
  updateData((data) => ({ ...data, entries }));
}

// --- Advanced ---------------------------------------------------------------

function onJsonInput(next: unknown): void {
  json.setText(asText(next));
}

// --- Footer actions ---------------------------------------------------------

async function handleSave(): Promise<void> {
  if (saveDisabled.value) return;
  await draft.save();
}

async function handleReload(): Promise<void> {
  if (draft.saving.value) return;
  await draft.reload();
}

async function handleOverwrite(): Promise<void> {
  if (draft.saving.value) return;
  await draft.overwrite();
}

async function handleCancel(): Promise<void> {
  await draft.cancel();
}

// --- Delete -----------------------------------------------------------------

const deleteMessage = computed(
  () =>
    `Delete character "${entityLabel.value || entityId.value}"? This deletes its sheet blocks, extra entries, and gallery media. This cannot be undone.`,
);

const deletion = useConfirmDelete<void>({
  doneMessage: 'Character deleted',
  fallbackMessage: 'Failed to delete character',
  revision: () => draft.revision.value,
  precondition: () =>
    entityId.value ? '' : 'Select a saved record before deleting.',
  run: async (_payload, revision) => {
    const id = entityId.value;
    if (!id) return false;
    const ok = await library.deleteCharacter(id, revision);
    if (!ok) {
      return {
        ok: false,
        error: library.error ?? library.conflict ?? 'Failed to delete character',
      };
    }
    return true;
  },
  onSuccess: () => {
    deleted.value = true;
    draft.close({ discard: true });
  },
});
const {
  open: deleteOpen,
  busy: deleting,
  error: deleteError,
  confirmDisabled: deleteDisabled,
  disabledReason: deleteDisabledReason,
  request: requestDeleteOpen,
  cancel: cancelDelete,
  onOpen: onDeleteOpen,
  confirm: confirmDelete,
} = deletion;

function requestDelete(): void {
  requestDeleteOpen();
}
</script>

<template>
  <EntityEditorShell
    kind="character"
    :title="title"
    :tabs="tabs"
    :active-tab="activeTab"
    :load-state="loadState"
    :load-error="loadError"
    :missing-text="missingText"
    :missing-deleted="deleted"
    :dirty="draft.dirty.value"
    :saving="draft.saving.value"
    :save-disabled="saveDisabled"
    :stale="draft.stale.value"
    :error="footerError"
    :conflict="conflictMessage"
    :destructive="{ id: 'delete', label: 'Delete character' }"
    @update:active-tab="onTab"
    @save="handleSave"
    @cancel="handleCancel"
    @reload="handleReload"
    @overwrite="handleOverwrite"
    @destructive="requestDelete"
    @retry-load="retryLoad"
  >
    <template #status>
      <div v-if="genericError" class="flex items-center gap-2">
        <UButton
          data-character-error-retry
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :disabled="draft.saving.value || saveDisabled"
          @click="handleSave"
        />
      </div>
    </template>

    <template v-slot:default>
      <div
        v-if="value"
        data-character-editor
        :data-character-id="entityId"
        class="flex min-w-0 flex-col gap-4"
      >
        <!-- Overview -->
        <UCard
          as="section"
          v-show="activeTab === 'overview'"
          data-character-tab="overview"
          class="flex min-w-0 flex-col gap-3"
          :ui="{ body: '@container flex min-w-0 flex-col gap-3' }"
        >
          <div class="flex min-w-0 flex-wrap items-stretch gap-3">
            <FieldGroup title="Character" :fields="2">
              <FormField
                label="Name"
                name="name"
                help="What the AI and the chat call this character."
                class="min-w-0"
                required
              >
                <UInput
                  data-character-name
                  :model-value="value.name"
              
                  placeholder="Display name"
                  class="w-full"
                  @update:model-value="setName"
                />
              </FormField>
              <p
                v-if="nameFieldError"
                data-character-field-error="name"
                class="text-xs text-error"
                role="alert"
              >
                {{ nameFieldError }}
              </p>
              <WithHelp label="Persona" text="Marks the character as one you play. Only a label in the library: any character can be your persona in a chat.">
                <USwitch
                  data-character-persona
                  label="Persona"
                  :model-value="value.persona === true"
            
                  @update:model-value="setPersona"
                />
              </WithHelp>
              <FormField class="col-span-full" label="Tags" help="Words to find it by in the library. Never sent to the AI." name="tags">
                <TagListInput
                  data-character-tags
                  :model-value="value.tags"
              
                  aria-label="Character tags"
                  @update:model-value="setTags"
                />
              </FormField>
            </FieldGroup>
            <FieldGroup title="About the card" :fields="4">
              <FormField label="Created by" help="Shown with the card and in exports. Never sent to the AI." name="created_by">
                <UInput
                  data-character-created-by
                  :model-value="value.created_by"
                
                  class="w-full"
                  @update:model-value="setCreatedBy"
                />
              </FormField>
              <FormField label="Version" help="Your own version note, such as 1.2. Never sent to the AI." name="version">
                <UInput
                  data-character-version
                  :model-value="value.version"
                
                  class="w-28"
                  @update:model-value="setVersion"
                />
              </FormField>
              <FormField label="Note" name="note" help="For yourself. Never sent to the AI.">
                <UInput
                  data-character-note
                  class="w-full"
                  :model-value="value.data.note ?? ''"
                  @update:model-value="setNote"
                />
              </FormField>
              <FormField
                label="Created date"
                name="created_date"
                help="Part of the name used in exports. Empty keeps the current date."
              >
                <UInput
                  data-character-created-date
                  type="date"
                  min="2000-01-01"
                  max="2099-12-31"
                  :model-value="value.created_date"
              
                  class="w-full"
                  @update:model-value="setCreatedDate"
                />
              </FormField>
            </FieldGroup>
            <FieldGroup v-if="hasService || value.data.voice || byBrowser" title="Voice" :fields="1">
              <FormField v-if="hasService || value.data.voice" label="Voice" name="voice" help="Reads this character aloud.">
                <VoiceField
                  data-character-voice
                  class="w-full"
                  :model-value="value.data.voice ?? ''"
                  @update:model-value="setVoice"
                />
              </FormField>
              <BrowserVoiceField
                v-if="byBrowser"
                :owner="`character:${entityId}`"
                label="Browser voice"
                help="Reads this character aloud. Kept in this browser."
                placeholder="Default voice"
              />
            </FieldGroup>
          </div>
        </UCard>

        <!-- Sheet -->
        <section
          v-show="activeTab === 'sheet'"
          data-character-tab="sheet"
          class="flex min-w-0 flex-col gap-4"
        >
          <FormSection
            title="Description"
            data-character-block="description"
            :summary="firstLine(descriptionBlock().description)"
          >
            <p class="m-0 mb-3 text-xs text-muted">What everyone can know about this character.</p>
            <EntryEditor
              :value="{ key: 'description', spec: descriptionBlock() }"
              variant="character-block"
              embedded
              unnamed
              @change="handleBlockChange('description', $event)"
            />
          </FormSection>

          <FormSection
            title="Notes"
            data-character-block="notes"
            :summary="firstLine(notesBlock().description)"
            closed
          >
            <p class="m-0 mb-3 text-xs text-muted">Reminders the AI gets only when the character is involved.</p>
            <EntryEditor
              :value="{ key: 'notes', spec: notesBlock() }"
              variant="character-block"
              embedded
              unnamed
              @change="handleBlockChange('notes', $event)"
            />
          </FormSection>

          <div class="long-text-grid">
            <FormField
              label="Personality"
              name="personality"
              help="How they think and act. Used when the AI plays them as a party member."
            >
              <UTextarea
                data-character-personality
                :model-value="value.data.personality ?? ''"
                :rows="3"
                v-bind="LONG_TEXT_PROPS"
                class="w-full"
                @update:model-value="setOptionalDataText('personality', $event)"
              />
              <TokenCount :text="value.data.personality ?? ''" />
            </FormField>
            <FormField
              label="Example dialogue"
              name="example"
              help="A few lines in their voice. Used when the AI plays them as a party member."
            >
              <UTextarea
                data-character-example
                :model-value="value.data.example ?? ''"
                :rows="3"
                v-bind="LONG_TEXT_PROPS"
                class="w-full"
                @update:model-value="setOptionalDataText('example', $event)"
              />
              <TokenCount :text="value.data.example ?? ''" />
            </FormField>
          </div>

          <EmbeddedLoreEntries
            :model-value="extraEntries"
            variant="character-block"
            list-key="character"
            title="Extra entries"
            hint="More facts about this character, each with its own rules for when it joins the prompt."
            @update:model-value="setExtraEntries"
          />
        </section>

        <!-- Gallery -->
        <section
          v-show="activeTab === 'gallery'"
          data-character-tab="gallery"
          class="flex min-w-0 flex-col gap-3"
        >
          <EntityGallery
            entity-kind="character"
            :entity-id="entityId"
            :entity-label="entityLabel"
            :entity="entity"
          />
        </section>

        <!-- Advanced -->
        <UCard
          as="section"
          v-show="activeTab === 'advanced'"
          data-character-tab="advanced"
          class="flex min-w-0 flex-col gap-3"
          :ui="{ body: 'flex min-w-0 flex-col gap-3' }"
        >
          <h3 class="text-sm font-semibold text-highlighted">The card as JSON</h3>
          <p class="text-xs text-muted">
            The whole card as it is stored. Valid edits go into the form; Save keeps them.
          </p>
          <UAlert
            v-if="json.invalid.value"
            data-character-json-errors
            color="error"
            variant="subtle"
            title="Draft JSON has errors"
            :description="json.errors.value.join('; ')"
            role="alert"
          />
          <UTextarea
            data-character-json
            :model-value="json.text.value"
            :rows="20"
            
            spellcheck="false"
            aria-label="Character draft JSON"
            class="w-full font-mono text-meta"
            @update:model-value="onJsonInput"
          />

          <p class="text-xs text-muted">
            Export and delete use the current baseline revision CAS from the Library header overflow
            and footer actions.
          </p>
        </UCard>
      </div>
    </template>
  </EntityEditorShell>

  <ConfirmDialog
    :open="deleteOpen"
    title="Delete character"
    :message="deleteMessage"
    confirm-label="Delete"
    :busy="deleting"
    :error="deleteError"
    :confirm-disabled="deleteDisabled"
    :confirm-disabled-reason="deleteDisabledReason"
    destructive
    @update:open="onDeleteOpen"
    @confirm="confirmDelete"
    @cancel="cancelDelete"
  />
</template>
