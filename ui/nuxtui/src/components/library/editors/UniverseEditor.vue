<script setup lang="ts">
// Universe editor (`library.editor` entityKind='universe'): EditorShell tabs
// Overview, Instructions, Scenarios, Characters, Lorebook, Regex, Stored data, Gallery,
// Advanced. One draft value `{name, created_by, created_date, version, tags, data}` spans all
// tabs (mounted via v-show so state survives switches); Save sends the full
// UniverseUpdateRequestStrict with expected_revision. `name` is the editable
// display name (server canonicalizes `<datecode>_<display>`; created_date is
// the date-picker input and the server stays date-code authority).
import FieldHelp from '@/components/container/FieldHelp.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, nextTick, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import EntityGallery from '@/components/library/EntityGallery.vue';
import EntityEditorShell from './EntityEditorShell.vue';
import BundledCharacterEditor from './BundledCharacterEditor.vue';
import EmbeddedLoreEntries from './EmbeddedLoreEntries.vue';
import TagListInput from './TagListInput.vue';
import UniverseRegexSection from './UniverseRegexSection.vue';
import UniverseStorageSection from './UniverseStorageSection.vue';
import { cardRuleSet, regexValidationErrors, validateRegexDraft } from '@/components/settings/regex-core';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import { icons } from '@/design/icons';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useVoiceSource } from '@/composables/use-voice-source';
import {
  useCollectionsStore,
  useGuidedStore,
  useLibraryStore,
  scenarioLabel,
} from '@/stores';
import type {
  Card,
  CardData,
  Character,
  InstructionSet,
  Scenario,
  UniverseLoreEntry,
} from '@/contracts/wire.generated';
import NestedList from './NestedList.vue';
import ContentSize from './ContentSize.vue';
import { cardSizeParts } from './content-size';
import GuidedAddButton from '@/components/guided/GuidedAddButton.vue';
import type { GuidedLanding } from '@/stores';
import { openNewChat } from '@/surfaces/openers';
import type { SurfaceContext } from '@/surfaces/types';
import type { SurfaceTab } from '@/components/container/types';
import {
  LONG_TEXT_PROPS,
  NOTE_PROPS,
  PROMPT_SCOPES,
  PROMPT_SCOPE_ITEMS,
  adoptUniverseCard,
  buildUniverseUpdateBody,
  duplicateArrayItem,
  editorEntityId,
  firstLine,
  moveArrayItem,
  uniqueName,
  universeDraftValueFromCard,
  universeEchoFromCard,
} from './editor-helpers';
import { errorWithReasons } from '@/shared/errors';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
import { bundledCharacterKey } from '@/shared/universe-characters';
import type { UniverseDraftValue } from './editor-helpers';
import { useEditorDraft } from './use-editor-draft';
import { useEditorTab } from './use-editor-tab';
import { useUniverseDraftJson } from './use-draft-json';

const props = defineProps<{ context?: SurfaceContext }>();

const collections = useCollectionsStore();
const library = useLibraryStore();
const guided = useGuidedStore();
const { byBrowser, hasService } = useVoiceSource();

type UniverseTab =
  | 'overview'
  | 'instructions'
  | 'scenarios'
  | 'characters'
  | 'lorebook'
  | 'regex'
  | 'storage'
  | 'gallery'
  | 'advanced';

const TAB_IDS: readonly UniverseTab[] = [
  'overview',
  'instructions',
  'scenarios',
  'characters',
  'lorebook',
  'regex',
  'storage',
  'gallery',
  'advanced',
];
const tabs: SurfaceTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'instructions', label: 'Instructions' },
  { id: 'scenarios', label: 'Scenarios' },
  { id: 'characters', label: 'Characters' },
  { id: 'lorebook', label: 'Lorebook' },
  { id: 'regex', label: 'Regex' },
  { id: 'storage', label: 'Stored data' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'advanced', label: 'Advanced' },
];
const entityId = computed(() => editorEntityId(props.context));
const { activeTab, onTab } = useEditorTab('universe', entityId, TAB_IDS);
const entity = computed<Card | null>(() => {
  const id = entityId.value;
  if (!id) return null;
  return collections.universes.find((card) => card.id === id) ?? null;
});
const deleted = ref(false);

watch(
  entityId,
  (id) => {
    deleted.value = false;
    if (id && !collections.loaded.universes && !collections.loading.universes) {
      void collections.ensureLoaded('universes');
    }
  },
  { immediate: true },
);

const draft = useEditorDraft<UniverseDraftValue, Card>({
  kind: 'universe',
  entityId,
  entity,
  toValue: universeDraftValueFromCard,
  adopt: adoptUniverseCard,
  save: async (value, expectedRevision) => {
    const id = entityId.value;
    const updated = await library.updateUniverse(
      id,
      buildUniverseUpdateBody(value, expectedRevision),
    );
    if (!updated) {
      const ui = library.error ?? { message: 'Failed to save universe', code: 'save_failed' };
      const conflict = library.conflict;
      library.clearError();
      if (conflict && isForeignConflict(conflict.current, id)) {
        throw { message: conflict.message, code: 'duplicate_name' };
      }
      throw ui;
    }
    return universeEchoFromCard(updated);
  },
});

const value = computed<UniverseDraftValue | null>(() => draft.value.value);
const json = useUniverseDraftJson(draft);

const loadError = computed(
  () => collections.errors.universes?.message ?? 'Failed to load universes.',
);
const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
  if (deleted.value) return 'missing';
  if (!entityId.value) return 'missing';
  if (entity.value && value.value) return 'ready';
  if (collections.errors.universes) return 'error';
  if (collections.loading.universes || !collections.loaded.universes) return 'loading';
  if (entity.value && !value.value) return 'loading';
  return 'missing';
});
const missingText = computed(() =>
  deleted.value
    ? 'Universe was deleted.'
    : `Universe "${entityId.value || 'unknown'}" was not found.`,
);

function retryLoad(): void {
  if (deleted.value) return;
  collections.clearError('universes');
  void collections.refresh('universes');
}

const entityLabel = computed(
  () => value.value?.name.trim() || (entity.value ? entityDisplayName(entity.value) : '') || entityId.value,
);
const title = computed(() => `Universe: ${entityLabel.value || 'universe'}`);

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
    ? errorWithReasons(draft.error.value)
    : '',
);
const footerError = computed(() => {
  if (genericError.value) return genericError.value;
  if (duplicateDraftError.value) return duplicateDraftError.value.message;
  if (characterNamesInvalid.value) return 'Give every character a name of its own before saving.';
  if (regexInvalid.value) return 'Fix the regex rules marked in red before saving.';
  if (json.invalid.value) return 'Fix the errors in the Advanced JSON draft before saving.';
  return '';
});
const saveDisabled = computed(
  () =>
    Boolean(nameLocalError.value) ||
    duplicateDraftError.value !== null ||
    characterNamesInvalid.value ||
    regexInvalid.value ||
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
  mutator: (prev: UniverseDraftValue) => UniverseDraftValue,
): void {
  draft.clearError();
  draft.update(mutator);
}

function updateData(mutator: (data: CardData) => CardData): void {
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

function setDataText(field: 'note' | 'example', next: unknown): void {
  const text = asText(next);
  updateData((data) => {
    if (text.length === 0 && data[field] === undefined) return data;
    return { ...data, [field]: text };
  });
}

function setVoice(next: unknown): void {
  const voice = asText(next);
  updateData((data) => {
    const { voice: _voice, ...others } = data;
    return voice ? { ...others, voice } : others;
  });
}

// --- Instructions -----------------------------------------------------------

function updateInstructionList(
  section: 'instructions' | 'post_instructions',
  mutator: (list: InstructionSet[]) => InstructionSet[],
): void {
  updateData((data) => ({
    ...data,
    [section]: mutator([...(data[section] ?? [])]),
  }));
}

function addInstruction(section: 'instructions' | 'post_instructions'): void {
  const list = value.value?.data[section] ?? [];
  const entry: InstructionSet = {
    name: uniqueName(
      section === 'instructions' ? 'Instruction' : 'Post instruction',
      list.map((item) => item.name),
    ),
    instructions: '',
    // The server omits sets with neither default_toggle nor required.
    default_toggle: true,
  };
  updateInstructionList(section, (current) => [...current, entry]);
}

function removeInstruction(section: 'instructions' | 'post_instructions', index: number): void {
  updateInstructionList(section, (list) => list.filter((_, current) => current !== index));
}

function moveInstruction(
  section: 'instructions' | 'post_instructions',
  index: number,
  direction: 'up' | 'down',
): void {
  updateInstructionList(section, (list) => moveArrayItem(list, index, direction) ?? list);
}

function mutateInstruction(
  section: 'instructions' | 'post_instructions',
  index: number,
  mutator: (item: InstructionSet) => InstructionSet,
): void {
  updateInstructionList(section, (list) =>
    list.map((item, current) => (current === index ? mutator(item) : item)),
  );
}

function setInstructionField(
  section: 'instructions' | 'post_instructions',
  index: number,
  field: 'name' | 'instructions' | 'note',
  next: unknown,
): void {
  const text = asText(next);
  mutateInstruction(section, index, (item) => {
    if (field === 'note' && text.length === 0 && item.note === undefined) return item;
    return { ...item, [field]: text };
  });
}

function setInstructionBool(
  section: 'instructions' | 'post_instructions',
  index: number,
  field: 'default_toggle' | 'required',
  checked: unknown,
): void {
  mutateInstruction(section, index, (item) => ({ ...item, [field]: checked === true }));
}

function toggleInstructionScope(
  section: 'instructions' | 'post_instructions',
  index: number,
  surface: string,
  checked: unknown,
): void {
  const on = checked === true;
  mutateInstruction(section, index, (item) => {
    const base = item.scope ?? [];
    const selected = on
      ? canonicalInstructionScope([...base, surface])
      : canonicalInstructionScope(base.filter((value) => value !== surface));
    if (selected.length === 0 && item.scope === undefined) {
      const rest = { ...item } as Partial<InstructionSet>;
      delete rest.scope;
      return rest as InstructionSet;
    }
    return { ...item, scope: selected };
  });
}

function canonicalInstructionScope(scope: readonly string[]): string[] {
  return PROMPT_SCOPES.filter((surface) => scope.includes(surface));
}

function instructionScopeSelected(item: InstructionSet, surface: string): boolean {
  return (item.scope ?? []).includes(surface);
}

// --- Scenarios --------------------------------------------------------------

function updateScenarioList(mutator: (list: Scenario[]) => Scenario[]): void {
  updateData((data) => ({
    ...data,
    scenarios: mutator([...(data.scenarios ?? [])]),
  }));
}

function addScenario(): void {
  const list = value.value?.data.scenarios ?? [];
  const scenario: Scenario = {
    name: uniqueName('Scenario', list.map((item) => item.name)),
  };
  updateScenarioList((current) => [...current, scenario]);
}

function removeScenario(index: number): void {
  updateScenarioList((list) => list.filter((_, current) => current !== index));
}

function moveScenario(index: number, direction: 'up' | 'down'): void {
  updateScenarioList((list) => moveArrayItem(list, index, direction) ?? list);
}

function mutateScenario(index: number, mutator: (scenario: Scenario) => Scenario): void {
  updateScenarioList((list) =>
    list.map((scenario, current) => (current === index ? mutator(scenario) : scenario)),
  );
}

function scenarioSummary(scenario: Scenario): string {
  const count = scenario.greetings?.length ?? 0;
  const greetings = count === 0 ? 'no greeting' : count === 1 ? '1 greeting' : `${count} greetings`;
  return [greetings, scenario.note || firstLine(scenario.instruction ?? '')].filter(Boolean).join(' - ');
}

const SCENARIO_OPTIONAL_FIELDS = [
  'instruction',
  'post_instruction',
  'note',
  'image_style',
] as const;
type ScenarioOptionalField = (typeof SCENARIO_OPTIONAL_FIELDS)[number];

function setScenarioField(
  index: number,
  field: 'name' | ScenarioOptionalField,
  next: unknown,
): void {
  const text = asText(next);
  mutateScenario(index, (scenario) => {
    if (field === 'name') return { ...scenario, name: text };
    if (text.length === 0 && scenario[field] === undefined) return scenario;
    return { ...scenario, [field]: text };
  });
}

function withScenarioGreetings(scenario: Scenario, greetings: string[]): Scenario {
  if (greetings.length === 0 && scenario.greetings === undefined) {
    const rest = { ...scenario } as Partial<Scenario>;
    delete rest.greetings;
    return rest as Scenario;
  }
  return { ...scenario, greetings };
}

function updateScenarioGreetings(
  index: number,
  mutator: (greetings: string[]) => string[],
): void {
  mutateScenario(index, (scenario) =>
    withScenarioGreetings(scenario, mutator([...(scenario.greetings ?? [])])),
  );
}

function addGreeting(index: number): void {
  updateScenarioGreetings(index, (greetings) => [...greetings, '']);
}

function removeGreeting(index: number, greetingIndex: number): void {
  updateScenarioGreetings(index, (greetings) =>
    greetings.filter((_, current) => current !== greetingIndex),
  );
}

function moveGreeting(index: number, greetingIndex: number, direction: 'up' | 'down'): void {
  updateScenarioGreetings(
    index,
    (greetings) => moveArrayItem(greetings, greetingIndex, direction) ?? greetings,
  );
}

function setGreeting(index: number, greetingIndex: number, next: unknown): void {
  const text = asText(next);
  updateScenarioGreetings(index, (greetings) =>
    greetings.map((greeting, current) => (current === greetingIndex ? text : greeting)),
  );
}

// --- Characters -------------------------------------------------------------

/** The forms are big, so they are built when the tab is first opened. */
const charactersSeen = ref(false);
const storageSeen = ref(false);
watch(
  activeTab,
  (tab) => {
    if (tab === 'characters') charactersSeen.value = true;
    if (tab === 'storage') storageSeen.value = true;
  },
  { immediate: true },
);

const characters = computed<Character[]>(() => value.value?.data.characters ?? []);
const savedCharacterKeys = computed(
  () => new Set((entity.value?.data.characters ?? []).map((row) => row.key)),
);

function updateCharacters(mutator: (list: Character[]) => Character[]): void {
  updateData((data) => ({ ...data, characters: mutator([...(data.characters ?? [])]) }));
}

function addCharacter(): void {
  updateCharacters((list) => {
    const name = uniqueName('New character', list.map((row) => row.name));
    return [
      ...list,
      {
        key: bundledCharacterKey(name, list.map((row) => row.key)),
        name,
        data: { description: { description: '' }, notes: { description: '' } },
      },
    ];
  });
}

function duplicateCharacter(index: number): void {
  updateCharacters((list) => {
    const next = duplicateArrayItem(list, index, 'name');
    const copy = next[index + 1];
    if (copy) copy.key = bundledCharacterKey(copy.name, list.map((row) => row.key));
    return next;
  });
}

function characterNameError(index: number): string {
  const name = characters.value[index]?.name.trim().toLowerCase() ?? '';
  if (!name) return 'Name is required';
  const same = characters.value.filter((row) => row.name.trim().toLowerCase() === name);
  return same.length > 1 ? 'Another character of this universe has this name' : '';
}
const characterNamesInvalid = computed(() =>
  characters.value.some((_, index) => characterNameError(index) !== ''),
);

function setDefault(field: 'lorebook_default_off' | 'characters_default_on', on: boolean): void {
  updateData((data) => {
    const { [field]: _field, ...others } = data;
    return on ? { ...others, [field]: true } : others;
  });
}

// --- Embedded lorebook -----------------------------------------------------

const loreEntries = computed<UniverseLoreEntry[]>(() => value.value?.data.lorebook ?? []);

function setLorebookEntries(entries: UniverseLoreEntry[]): void {
  updateData((data) => ({ ...data, lorebook: entries }));
}

// --- Regex rules ------------------------------------------------------------

const regexIssues = computed(() => validateRegexDraft(cardRuleSet(value.value?.data.regex)));
const regexInvalid = computed(() => regexValidationErrors(regexIssues.value).length > 0);

function setRegex(regex: unknown): void {
  updateData((data) => {
    const { regex: _regex, ...others } = data;
    return regex === undefined ? others : { ...others, regex };
  });
}

// --- Stored data ------------------------------------------------------------

function setExtensions(extensions: unknown): void {
  updateData((data) => {
    const { extensions: _extensions, ...others } = data;
    return extensions === undefined ? others : { ...others, extensions };
  });
}

// --- Advanced ---------------------------------------------------------------

function onJsonInput(next: unknown): void {
  json.setText(asText(next));
}

// --- Guided launch ----------------------------------------------------------

/** Draft one more of `kind` for this card; it lands here as unsaved changes. */
function guidedAdd(kind: string, scenario?: string, greeting?: number): void {
  void guided.openGuidedForHost({ hostKind: 'universe', hostId: entityId.value }, { kind, scenario, greeting });
}

/** What guided add just put into this card, shown once and then forgotten. */
const landed = ref<GuidedLanding | null>(null);
watch(
  () => guided.landed,
  async (now) => {
    if (now?.host.hostKind !== 'universe' || now.host.hostId !== entityId.value) return;
    landed.value = now;
    guided.landed = null;
    // From Activity the card opens on another tab than the one it went to.
    onTab(now.scrollTo.split('/')[0] ?? '');
    await nextTick();
    await nextTick();
    landed.value = null;
  },
);

function landedIn(list: string): { open: number[]; scrollTo: number } | null {
  if (!landed.value) return null;
  const at = (path: string): number => {
    const rest = path.startsWith(`${list}/`) ? path.slice(list.length + 1) : '';
    return /^\d+$/.test(rest) ? Number(rest) : -1;
  };
  const open = landed.value.open.map(at).filter((index) => index >= 0);
  return open.length > 0 ? { open, scrollTo: at(landed.value.scrollTo) } : null;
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
    `Delete universe "${entityLabel.value || entityId.value}"? This deletes its scenarios, characters, embedded lorebook entries, and gallery media. This cannot be undone.`,
);

const deletion = useConfirmDelete<void>({
  doneMessage: 'Universe deleted',
  fallbackMessage: 'Failed to delete universe',
  revision: () => draft.revision.value,
  precondition: () =>
    entityId.value ? '' : 'Select a saved record before deleting.',
  run: async (_payload, revision) => {
    const id = entityId.value;
    if (!id) return false;
    const ok = await library.deleteUniverse(id, revision);
    if (!ok) {
      return {
        ok: false,
        error: library.error ?? library.conflict ?? 'Failed to delete universe',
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

const INSTRUCTION_SECTIONS = ['instructions', 'post_instructions'] as const;
</script>

<template>
  <EntityEditorShell
    kind="universe"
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
    :destructive="{ id: 'delete', label: 'Delete universe' }"
    @update:active-tab="onTab"
    @save="handleSave"
    @cancel="handleCancel"
    @reload="handleReload"
    @overwrite="handleOverwrite"
    @destructive="requestDelete"
    @retry-load="retryLoad"
  >
    <template #actions>
      <UButton
        data-universe-new-chat
        :icon="icons.messageSquare"
        label="Start chat with this universe"
        size="sm"
        color="primary"
        variant="outline"
        class="touch-target"
        :disabled="loadState !== 'ready'"
        @click="openNewChat(entityId)"
      />
    </template>

    <template #status>
      <div v-if="genericError" class="flex items-center gap-2">
        <UButton
          data-universe-error-retry
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :disabled="draft.saving.value || saveDisabled"
          @click="handleSave"
         class="touch-target touch-square"/>
      </div>
    </template>

    <template v-slot:default>
      <div
        v-if="value"
        data-universe-editor
        :data-universe-id="entityId"
        class="flex min-w-0 flex-col gap-4"
      >
        <!-- Overview -->
        <UCard
          as="section"
          v-show="activeTab === 'overview'"
          data-universe-tab="overview"
          class="flex min-w-0 flex-col gap-3"
          :ui="{ body: '@container flex min-w-0 flex-col gap-3' }"
        >
          <ContentSize
            :parts="cardSizeParts(value.data)"
            when="with every message"
            help="Counted from what a new chat starts with. A chat can switch instructions, lore and characters on or off. Your prompt book, persona and chat history come on top."
            @open="onTab"
          />
          <div class="flex min-w-0 flex-wrap items-start gap-3">
          <FormField
            label="Name"
            name="name"
            help="What the chat calls the narrator, and what fills in {{char}}."
            class="w-full max-w-80"
            required
          >
            <UInput
              data-universe-name
              :model-value="value.name"
              
              placeholder="Display name"
              class="w-full"
              @update:model-value="setName"
            />
          </FormField>
          <p
            v-if="nameFieldError"
            data-universe-field-error="name"
            class="text-xs text-error"
            role="alert"
          >
            {{ nameFieldError }}
          </p>

          <FormField
            label="Created date"
            name="created_date"
            help="Part of the name used in exports. Empty keeps the current date."
          >
            <UInput
              data-universe-created-date
              type="date"
              min="2000-01-01"
              max="2099-12-31"
              :model-value="value.created_date"
              
              class="w-52"
              @update:model-value="setCreatedDate"
            />
          </FormField>

            <FormField label="Created by" help="Shown with the card and in exports. Never sent to the AI." name="created_by">
              <UInput
                data-universe-created-by
                :model-value="value.created_by"
                
                class="w-48"
                @update:model-value="setCreatedBy"
              />
            </FormField>
            <FormField label="Version" help="Your own version note, such as 1.2. Never sent to the AI." name="version">
              <UInput
                data-universe-version
                :model-value="value.version"
                
                class="w-28"
                @update:model-value="setVersion"
              />
            </FormField>
            <FormField v-if="hasService || value.data.voice" label="Voice" name="voice" help="Reads this card's replies aloud.">
              <VoiceField
                data-universe-voice
                class="w-56"
                :model-value="value.data.voice ?? ''"
                @update:model-value="setVoice"
              />
            </FormField>
            <BrowserVoiceField
              v-if="byBrowser"
              class="w-56"
              :owner="`universe:${entityId}`"
              label="Browser voice"
              help="Reads this card's replies aloud. Kept in this browser."
              placeholder="Default voice"
            />
          </div>

          <FormField label="Tags" help="Words to find it by in the library. Never sent to the AI." name="tags">
            <TagListInput
              data-universe-tags
              :model-value="value.tags"
              
              aria-label="Universe tags"
              @update:model-value="setTags"
            />
          </FormField>

          <div class="long-text-grid">
          <FormField label="Note" help="For yourself. Never sent to the AI." name="note">
            <UTextarea
              data-universe-note
              :model-value="value.data.note ?? ''"
              :rows="3"
              v-bind="LONG_TEXT_PROPS"
              class="w-full"
              @update:model-value="setDataText('note', $event)"
            />
            <TokenCount :text="value.data.note ?? ''" />
          </FormField>

          <FormField label="Example" help="A sample of how replies should read. Every chat with this card gets it." name="example">
            <UTextarea
              data-universe-example
              :model-value="value.data.example ?? ''"
              :rows="4"
              v-bind="LONG_TEXT_PROPS"
              class="w-full"
              @update:model-value="setDataText('example', $event)"
            />
            <TokenCount :text="value.data.example ?? ''" />
          </FormField>
          </div>
        </UCard>

        <!-- Instructions -->
        <UCard
          as="section"
          v-show="activeTab === 'instructions'"
          data-universe-tab="instructions"
          class="flex min-w-0 flex-col gap-5"
          :ui="{ body: 'flex min-w-0 flex-col gap-5' }"
        >
          <div
            v-for="section in INSTRUCTION_SECTIONS"
            :key="section"
            class="flex min-w-0 flex-col gap-3"
            :data-universe-instruction-section="section"
          >
            <NestedList
              name="universe-instruction"
              :list-key="section"
              :title="section === 'instructions' ? 'Instruction sets' : 'Post instructions'"
              :noun="section === 'instructions' ? 'instruction set' : 'post instruction'"
              :hint="
                section === 'instructions'
                  ? 'Rules at the start of the prompt.'
                  : 'Rules near the end of the prompt, where the model minds them most.'
              "
              :items="value.data[section] ?? []"
              :title-of="(item) => item.name || 'Unnamed'"
              :summary-of="(item) => item.note || firstLine(item.instructions)"
              :text-of="(item) => item.instructions"
              :disabled="draft.saving.value"
              @add="addInstruction(section)"
              @move="(index, direction) => moveInstruction(section, index, direction)"
              @duplicate="(index) => updateInstructionList(section, (list) => duplicateArrayItem(list, index, 'name'))"
              @remove="(index) => removeInstruction(section, index)"
            >
              <template #status="{ item, index }">
                <span
                  v-if="item.default_toggle !== true && item.required !== true"
                  :data-universe-instruction-off="`${section}:${index}`"
                  class="text-xs text-warning"
                  role="status"
                >Off: not sent</span>
              </template>
              <template #default="{ item, index }">
              <div class="@container">
              <div class="grid min-w-0 items-start gap-3 @2xl:grid-cols-[1fr_2fr]">
                <FormField label="Name" help="Shown in this list." name="instruction_name">
                  <UInput
                    :data-universe-instruction-name="`${section}:${index}`"
                    :model-value="item.name"
                    
                    class="w-full"
                    @update:model-value="setInstructionField(section, index, 'name', $event)"
                  />
                </FormField>
                <FormField label="Note" help="For yourself. Never sent to the AI." name="instruction_note">
                  <UTextarea
                    :data-universe-instruction-note="`${section}:${index}`"
                    :model-value="item.note ?? ''"
                    v-bind="NOTE_PROPS"
                    class="w-full"
                    @update:model-value="setInstructionField(section, index, 'note', $event)"
                  />
                </FormField>
              </div>
              </div>

              <FormField label="Instructions" help="Sent as written, every turn." name="instruction_text">
                <UTextarea
                  :data-universe-instruction-text="`${section}:${index}`"
                  :model-value="item.instructions"
                  :rows="4"
                  v-bind="LONG_TEXT_PROPS"
                  class="w-full"
                  @update:model-value="
                    setInstructionField(section, index, 'instructions', $event)
                  "
                />
                <TokenCount :text="item.instructions" />
              </FormField>

              <div class="flex flex-wrap items-center gap-4">
                <WithHelp label="On by default" text="Whether new chats start with this instruction on. Each chat can switch it.">
                  <USwitch
                    :data-universe-instruction-default-toggle="`${section}:${index}`"
                    label="On by default"
                    :model-value="item.default_toggle === true"
                  
                    @update:model-value="
                      setInstructionBool(section, index, 'default_toggle', $event)
                    "
                  />
                </WithHelp>
                <WithHelp label="Required" text="Always sent. A chat cannot switch it off.">
                  <USwitch
                    :data-universe-instruction-required="`${section}:${index}`"
                    label="Required"
                    :model-value="item.required === true"
                  
                    @update:model-value="setInstructionBool(section, index, 'required', $event)"
                  />
                </WithHelp>
              </div>

              <div class="flex flex-col gap-2">
                <span class="inline-flex items-center gap-1 text-sm font-medium text-highlighted">
                  Who gets it
                  <FieldHelp label="Who gets it" text="The reply written for you, party members, or the universe reacting to them. Nothing ticked means everyone." />
                </span>
                <div class="flex flex-wrap gap-4">
                  <UCheckbox
                    v-for="option in PROMPT_SCOPE_ITEMS"
                    :key="option.value"
                    :label="option.label"
                    :model-value="instructionScopeSelected(item, option.value)"
                    
                    :data-universe-instruction-scope="`${section}:${index}:${option.value}`"
                    @update:model-value="
                      toggleInstructionScope(section, index, option.value, $event)
                    "
                  />
                </div>
              </div>
              </template>
            </NestedList>
          </div>
        </UCard>

        <!-- Scenarios -->
        <section
          v-show="activeTab === 'scenarios'"
          data-universe-tab="scenarios"
          class="flex min-w-0 flex-col gap-3"
        >
          <NestedList
            name="universe-scenario"
            title="Scenarios"
            noun="scenario"
            hint="A scenario is one way to start and play this card: its own rules on top of the card's, and its own greetings."
            :items="value.data.scenarios ?? []"
            :title-of="(scenario) => scenarioLabel(scenario.name) || 'Unnamed'"
            :summary-of="scenarioSummary"
            :text-of="(scenario) => [scenario.instruction, scenario.post_instruction].filter(Boolean).join('\n')"
            :disabled="draft.saving.value"
            guided
            :landed="landedIn('scenarios')"
            @guided="guidedAdd('scenario')"
            @add="addScenario"
            @move="moveScenario"
            @duplicate="(index) => updateScenarioList((list) => duplicateArrayItem(list, index, 'name'))"
            @remove="removeScenario"
          >
            <template #default="{ item: scenario, index }">
            <div class="@container flex min-w-0 flex-col gap-3">
              <div class="grid min-w-0 items-start gap-3 @2xl:grid-cols-2 @5xl:grid-cols-[1fr_2fr_1fr]">
                <FormField label="Name" help="Shown when a chat starts and in Change scenario." name="scenario_name" required>
                  <UInput
                    :data-universe-scenario-name="index"
                    :model-value="scenario.name"
                    class="w-full"
                    @update:model-value="setScenarioField(index, 'name', $event)"
                  />
                </FormField>
                <FormField label="Note" help="Shown to you when you pick the scenario. A chat never sends it; guided add reads it to know what the scenario is about." name="scenario_note">
                  <UTextarea
                    :data-universe-scenario-note="index"
                    :model-value="scenario.note ?? ''"
                    v-bind="NOTE_PROPS"
                    class="w-full"
                    @update:model-value="setScenarioField(index, 'note', $event)"
                  />
                </FormField>
                <FormField label="Image style" help="Words added to every picture made in this scenario, such as 'watercolour'." name="scenario_image_style">
                  <UInput
                    :data-universe-scenario-image-style="index"
                    :model-value="scenario.image_style ?? ''"
                    class="w-full"
                    @update:model-value="setScenarioField(index, 'image_style', $event)"
                  />
                </FormField>
              </div>
              <div class="long-text-grid">
                <FormField label="Instruction" help="Rules for this scenario, sent after the card's own." name="scenario_instruction">
                  <UTextarea
                    :data-universe-scenario-instruction="index"
                    :model-value="scenario.instruction ?? ''"
                    :rows="3"
                    v-bind="LONG_TEXT_PROPS"
                    class="w-full"
                    @update:model-value="setScenarioField(index, 'instruction', $event)"
                  />
                  <TokenCount :text="scenario.instruction ?? ''" />
                </FormField>
                <FormField label="Post instruction" help="A rule near the end of the prompt, where the AI minds it most." name="scenario_post_instruction">
                  <UTextarea
                    :data-universe-scenario-post-instruction="index"
                    :model-value="scenario.post_instruction ?? ''"
                    :rows="3"
                    v-bind="LONG_TEXT_PROPS"
                    class="w-full"
                    @update:model-value="setScenarioField(index, 'post_instruction', $event)"
                  />
                  <TokenCount :text="scenario.post_instruction ?? ''" />
                </FormField>
              </div>
            </div>

            <NestedList
              name="universe-greeting"
              :list-key="String(index)"
              title="Greetings"
              noun="greeting"
              hint="The opening message of a new chat. With more than one, you pick when the chat starts."
              empty="No greeting: a chat with this scenario starts empty."
              :items="scenario.greetings ?? []"
              :title-of="(greeting) => firstLine(greeting) || 'Empty'"
              :text-of="(greeting) => greeting"
              :disabled="draft.saving.value"
              guided
              :landed="landedIn(`scenarios/${index}/greetings`)"
              @guided="guidedAdd('greeting', scenario.name)"
              @add="addGreeting(index)"
              @move="(greetingIndex, direction) => moveGreeting(index, greetingIndex, direction)"
              @duplicate="(greetingIndex) => updateScenarioGreetings(index, (list) => duplicateArrayItem(list, greetingIndex))"
              @remove="(greetingIndex) => removeGreeting(index, greetingIndex)"
            >
              <template #default="{ item: greeting, index: greetingIndex }">
                <UTextarea
                  :data-universe-greeting="`${index}:${greetingIndex}`"
                  :model-value="greeting"
                  :rows="3"
                  v-bind="LONG_TEXT_PROPS"
                  class="w-full"
                  @update:model-value="setGreeting(index, greetingIndex, $event)"
                />
                <GuidedAddButton
                  v-if="greeting.trim()"
                  :data-universe-greeting-rewrite="`${index}:${greetingIndex}`"
                  label="Guided rewrite"
                  hint="Say what should change; the AI drafts a new version. This one stays until you accept it."
                  class="self-start"
                  :disabled="draft.saving.value"
                  @click="guidedAdd('greeting', scenario.name, greetingIndex)"
                />
                <p v-if="!greeting.trim()" class="m-0 text-xs text-warning" role="status">
                  This greeting is empty. A chat that starts with it opens with a blank message.
                </p>
              </template>
            </NestedList>
            </template>
          </NestedList>
        </section>

        <!-- Characters -->
        <section
          v-show="activeTab === 'characters'"
          data-universe-tab="characters"
          class="flex min-w-0 flex-col gap-3"
        >
          <WithHelp
            label="Add them to new chats"
            text="What the character switches start from when you create a chat with this universe. You can still choose per chat."
          >
            <USwitch
              data-universe-characters-default
              label="Add them to new chats"
              :model-value="value.data.characters_default_on === true"
              @update:model-value="setDefault('characters_default_on', $event === true)"
            />
          </WithHelp>
          <NestedList
            v-if="charactersSeen"
            name="universe-character"
            title="Characters"
            noun="character"
            hint="Full characters that come with this universe. In a chat they do nothing until they join the party: you choose when you create it, or later in the party panel."
            :items="characters"
            :title-of="(row) => row.name || 'Unnamed'"
            :summary-of="(row) => firstLine(row.data?.description?.description ?? '') || row.data?.note || ''"
            :text-of="(row) => [row.data?.description?.description, row.data?.notes?.description].filter(Boolean).join('\n')"
            :disabled="draft.saving.value"
            guided
            :landed="landedIn('characters')"
            @guided="guidedAdd('character')"
            @add="addCharacter"
            @move="(index, direction) => updateCharacters((list) => moveArrayItem(list, index, direction) ?? list)"
            @duplicate="duplicateCharacter"
            @remove="(index) => updateCharacters((list) => list.filter((_, current) => current !== index))"
          >
            <template #default="{ item: row, index }">
              <BundledCharacterEditor
                :character="row"
                :universe-id="entityId"
                :saved="savedCharacterKeys.has(row.key)"
                :name-error="characterNameError(index)"
                @update="(mutator) => updateCharacters((list) => list.map((item, current) => (current === index ? mutator(item) : item)))"
              />
            </template>
          </NestedList>
        </section>

        <!-- Lorebook -->
        <section
          v-show="activeTab === 'lorebook'"
          data-universe-tab="lorebook"
          class="flex min-w-0 flex-col gap-3"
        >
          <WithHelp
            label="On in new chats"
            text="What the lorebook switch starts from when you create a chat with this universe. You can still choose per chat, and change it later in the Lore panel."
          >
            <USwitch
              data-universe-lorebook-default
              label="On in new chats"
              :model-value="value.data.lorebook_default_off !== true"
              @update:model-value="setDefault('lorebook_default_off', $event !== true)"
            />
          </WithHelp>
          <EmbeddedLoreEntries
            :model-value="loreEntries"
            variant="lorebook"
            list-key="universe"
            title="Lore entries"
            hint="Facts that come with this card. An entry joins the prompt when its keywords come up, or always when it has none."
            empty-text="No lore entries yet."
            guided
            :landed="landedIn('lorebook')"
            @guided="guidedAdd('lorebook')"
            @update:model-value="setLorebookEntries"
          />
        </section>

        <!-- Regex rules -->
        <UniverseRegexSection
          v-show="activeTab === 'regex'"
          data-universe-tab="regex"
          :regex="value.data.regex"
          :issues="regexIssues"
          :saving="draft.saving.value"
          @update="setRegex"
        />

        <!-- Stored data -->
        <UniverseStorageSection
          v-if="storageSeen"
          v-show="activeTab === 'storage'"
          data-universe-tab="storage"
          :extensions="value.data.extensions"
          :card-name="value.name"
          :saving="draft.saving.value"
          @update="setExtensions"
        />

        <!-- Gallery -->
        <section
          v-show="activeTab === 'gallery'"
          data-universe-tab="gallery"
          class="flex min-w-0 flex-col gap-3"
        >
          <EntityGallery
            entity-kind="universe"
            :entity-id="entityId"
            :entity-label="entityLabel"
            :entity="entity"
          />
        </section>

        <!-- Advanced -->
        <UCard
          as="section"
          v-show="activeTab === 'advanced'"
          data-universe-tab="advanced"
          class="flex min-w-0 flex-col gap-3"
          :ui="{ body: 'flex min-w-0 flex-col gap-3' }"
        >
          <h3 class="text-sm font-semibold text-highlighted">The card as JSON</h3>
          <p class="text-xs text-muted">
            The whole card as it is stored. Valid edits go into the form; Save keeps them.
          </p>
          <UAlert
            v-if="json.invalid.value"
            data-universe-json-errors
            color="error"
            variant="subtle"
            title="Draft JSON has errors"
            :description="json.errors.value.join('; ')"
            role="alert"
          />
          <UTextarea
            data-universe-json
            :model-value="json.text.value"
            :rows="20"
            
            spellcheck="false"
            aria-label="Universe draft JSON"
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
    title="Delete universe"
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
