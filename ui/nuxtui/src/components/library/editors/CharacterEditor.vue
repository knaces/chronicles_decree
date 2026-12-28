<script setup lang="ts">
// Character editor (`library.editor` entityKind='character'): Overview, Sheet,
// Instructions, Regex, Stored data, Gallery, Advanced. One draft value `{name, persona, created_by,
// created_date, version, tags, data}` spans all tabs (built when first opened, then v-show keeps state).
// The fields are CharacterIdentityFields and CharacterSheetFields, shared with
// the characters of a universe; the footer Save persists the full
// CharacterUpdateRequestStrict.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import EntityGallery from '@/components/library/EntityGallery.vue';
import EntityEditorShell from './EntityEditorShell.vue';
import CharacterIdentityFields from './CharacterIdentityFields.vue';
import EntitySource from './EntitySource.vue';
import CharacterSheetFields from './CharacterSheetFields.vue';
import CardRegexSection from './CardRegexSection.vue';
import CardStorageSection from './CardStorageSection.vue';
import InstructionSetsSection from './InstructionSetsSection.vue';
import { cardRuleSet, regexValidationErrors, validateRegexDraft } from '@/components/settings/regex-core';
import {
  useCollectionsStore,
  useLibraryStore,
} from '@/stores';
import type {
  Sheet,
  SheetData,
} from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import type { SurfaceTab } from '@/components/container/types';
import {
  CHARACTER_INSTRUCTION_HINTS,
  adoptCharacterSheet,
  buildCharacterUpdateBody,
  characterDraftValueFromSheet,
  characterPictureCard,
  characterEchoFromSheet,
  withPart,
} from './editor-helpers';
import type { CharacterDraftValue } from './editor-helpers';
import { useLibraryEditor } from './use-library-editor';
import { useEditorTab } from './use-editor-tab';
import { useCharacterDraftJson } from './use-draft-json';
import ContentSize from './ContentSize.vue';
import { CHARACTER_SIZE_HELP, CHARACTER_SIZE_WHEN, sheetSizeParts } from './content-size';

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const library = useLibraryStore();

type CharacterTab = 'overview' | 'sheet' | 'instructions' | 'regex' | 'storage' | 'gallery' | 'advanced';
const TAB_IDS: readonly CharacterTab[] = ['overview', 'sheet', 'instructions', 'regex', 'storage', 'gallery', 'advanced'];
const tabs: SurfaceTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'sheet', label: 'Sheet' },
  { id: 'instructions', label: 'Instructions' },
  { id: 'regex', label: 'Regex' },
  { id: 'storage', label: 'Stored data' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'advanced', label: 'Advanced' },
];
const {
  entityId,
  entity,
  deleted,
  draft,
  value,
  loadError,
  loadState,
  missingText,
  retryLoad,
  entityLabel,
  conflictMessage,
  updateDraft,
  handleSave,
  handleReload,
  handleOverwrite,
  handleCancel,
  handleSourceReset,
  deleteMessage,
  deleteOpen,
  deleting,
  deleteError,
  deleteDisabled,
  deleteDisabledReason,
  requestDelete,
  cancelDelete,
  onDeleteOpen,
  confirmDelete,
} = useLibraryEditor<CharacterDraftValue, Sheet>({
  context: () => props.context,
  kind: 'character',
  collection: 'characters',
  list: () => collections.characters,
  noun: 'character',
  plural: 'characters',
  toValue: characterDraftValueFromSheet,
  adopt: adoptCharacterSheet,
  echo: characterEchoFromSheet,
  save: (id, value, revision) => library.updateCharacter(id, buildCharacterUpdateBody(value, revision)),
  remove: (id, revision) => library.deleteCharacter(id, revision),
  removes: 'This deletes its sheet blocks, extra entries, and gallery media.',
  saveDisabled: (): boolean => saveDisabled.value,
});
const { activeTab, onTab, built } = useEditorTab('character', entityId, TAB_IDS);
const json = useCharacterDraftJson(draft);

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
  if (regexInvalid.value) return 'Fix the regex rules marked in red before saving.';
  if (json.invalid.value) return 'Fix the errors in the Advanced JSON draft before saving.';
  return '';
});
const saveDisabled = computed<boolean>(
  () =>
    Boolean(nameLocalError.value) ||
    duplicateDraftError.value !== null ||
    regexInvalid.value ||
    json.invalid.value ||
    draft.saving.value,
);
function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

// --- Regex and stored data ---------------------------------------------------

const regexIssues = computed(() => validateRegexDraft(cardRuleSet(value.value?.data.regex)));
const regexInvalid = computed(() => regexValidationErrors(regexIssues.value).length > 0);

function updateData(change: (prev: SheetData) => SheetData): void {
  updateDraft((prev) => ({ ...prev, data: change(prev.data) }));
}

// --- Advanced ---------------------------------------------------------------

function onJsonInput(next: unknown): void {
  json.setText(asText(next));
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
          v-if="built('overview')"
          v-show="activeTab === 'overview'"
          data-character-tab="overview"
          class="flex min-w-0 flex-col gap-3"
          :ui="{ body: '@container flex min-w-0 flex-col gap-3' }"
        >
          <ContentSize
            :parts="sheetSizeParts(value.data)"
            :when="CHARACTER_SIZE_WHEN"
            :help="CHARACTER_SIZE_HELP"
            @open="onTab"
          />
          <CharacterIdentityFields
            :value="value"
            :name-error="nameFieldError"
            :library-id="entityId"
            @update="updateDraft"
          >
            <template #metadata>
              <EntitySource
                v-if="entity"
                kind="character"
                noun="character"
                :id="entity.id"
                :revision="entity.revision"
                @reset="handleSourceReset"
              />
            </template>
          </CharacterIdentityFields>
        </UCard>

        <!-- Sheet -->
        <section
          v-if="built('sheet')"
          v-show="activeTab === 'sheet'"
          data-character-tab="sheet"
          class="flex min-w-0 flex-col gap-4"
        >
          <CharacterSheetFields :value="value" @update="updateDraft" />
        </section>

        <UCard v-if="built('instructions')" v-show="activeTab === 'instructions'" as="section" data-character-tab="instructions">
          <InstructionSetsSection
            :data="value.data"
            :saving="draft.saving.value"
            :hints="CHARACTER_INSTRUCTION_HINTS"
            @update="updateData"
          />
        </UCard>

        <CardRegexSection
          v-if="built('regex')"
          v-show="activeTab === 'regex'"
          data-character-tab="regex"
          character
          :regex="value.data.regex"
          :issues="regexIssues"
          :saving="draft.saving.value"
          @update="(regex) => updateData((prev) => withPart(prev, 'regex', regex))"
        />

        <CardStorageSection
          v-if="built('storage')"
          v-show="activeTab === 'storage'"
          data-character-tab="storage"
          :extensions="value.data.extensions"
          :card-name="value.name"
          :card="{ character_id: entity?.id ?? '', character: true }"
          :saving="draft.saving.value"
          @update="(extensions) => updateData((prev) => withPart(prev, 'extensions', extensions))"
        />

        <!-- Gallery -->
        <section
          v-if="built('gallery')"
          v-show="activeTab === 'gallery'"
          data-character-tab="gallery"
          class="flex min-w-0 flex-col gap-3"
        >
          <EntityGallery
            entity-kind="character"
            :entity-id="entityId"
            :entity-label="entityLabel"
            :entity="entity"
            :card="() => characterPictureCard(value!)"
          />
        </section>

        <!-- Advanced -->
        <UCard
          as="section"
          v-if="built('advanced')"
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
