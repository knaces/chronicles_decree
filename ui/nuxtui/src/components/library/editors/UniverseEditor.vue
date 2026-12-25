<script setup lang="ts">
// Universe editor (`library.editor` entityKind='universe'): EditorShell tabs
// Overview, Instructions, Scenarios, Cast, Lorebook, Gallery, Advanced. One
// draft value `{name, created_by, created_date, version, tags, data}` spans all
// tabs (mounted via v-show so state survives switches); Save sends the full
// UniverseUpdateRequestStrict with expected_revision. `name` is the editable
// display name (server canonicalizes `<datecode>_<display>`; created_date is
// the date-picker input and the server stays date-code authority).
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import EntityGallery from '@/components/library/EntityGallery.vue';
import EntityEditorShell from './EntityEditorShell.vue';
import EmbeddedLoreEntries from './EmbeddedLoreEntries.vue';
import TagListInput from './TagListInput.vue';
import ObjectJsonField from './ObjectJsonField.vue';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import { icons } from '@/design/icons';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useVoiceSource } from '@/composables/use-voice-source';
import {
  useCollectionsStore,
  useGuidedStore,
  useLibraryStore,
} from '@/stores';
import { isRecord } from '@/stores/helpers';
import type {
  Card,
  CardData,
  CastRow,
  InstructionSet,
  Scenario,
  UniverseLoreEntry,
} from '@/contracts/wire.generated';
import { openNewChat } from '@/surfaces/openers';
import type { SurfaceContext } from '@/surfaces/types';
import type { SurfaceTab } from '@/components/container/types';
import {
  LONG_TEXT_PROPS,
  PROMPT_SCOPES,
  adoptUniverseCard,
  buildUniverseUpdateBody,
  editorEntityId,
  moveArrayItem,
  uniqueName,
  universeDraftValueFromCard,
  universeEchoFromCard,
} from './editor-helpers';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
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
  | 'cast'
  | 'lorebook'
  | 'gallery'
  | 'advanced';

const TAB_IDS: readonly UniverseTab[] = [
  'overview',
  'instructions',
  'scenarios',
  'cast',
  'lorebook',
  'gallery',
  'advanced',
];
const tabs: SurfaceTab[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'instructions', label: 'Instructions' },
  { id: 'scenarios', label: 'Scenarios' },
  { id: 'cast', label: 'Cast' },
  { id: 'lorebook', label: 'Lorebook' },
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
    ? draft.error.value.message
    : '',
);
const footerError = computed(() => {
  if (genericError.value) return genericError.value;
  if (duplicateDraftError.value) return duplicateDraftError.value.message;
  if (castConfigInvalid.value) return 'Fix the invalid Cast config JSON before saving.';
  if (json.invalid.value) return 'Fix the errors in the Advanced JSON draft before saving.';
  return '';
});
const saveDisabled = computed(
  () =>
    Boolean(nameLocalError.value) ||
    duplicateDraftError.value !== null ||
    castConfigInvalid.value ||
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

// --- Cast -------------------------------------------------------------------

watch(
  activeTab,
  (tab) => {
    if (tab === 'cast') void collections.ensureLoaded('characters');
  },
  { immediate: true },
);

const characterOptions = computed(() => {
  const options = (collections.characters ?? []).map((sheet) => ({
    label: entityDisplayName(sheet) || sheet.id,
    value: sheet.id,
  }));
  const known = new Set(options.map((option) => option.value));
  // Keep a stored reference visible even when its sheet is gone or not loaded.
  for (const row of castRows.value) {
    const id = row.character_id;
    if (!id || known.has(id)) continue;
    known.add(id);
    options.push({ label: `Unknown character (${id})`, value: id });
  }
  return options;
});

const castRows = computed<CastRow[]>(() => value.value?.data.cast ?? []);
const castOpen = ref<boolean[]>([]);
watch(
  () => castRows.value.length,
  (length) => {
    if (castOpen.value.length === length) return;
    const next = castOpen.value.slice(0, length);
    while (next.length < length) next.push(false);
    castOpen.value = next;
  },
  { immediate: true },
);

function isCastOpen(index: number): boolean {
  return castOpen.value[index] === true;
}

function toggleCast(index: number): void {
  const next = [...castOpen.value];
  next[index] = !next[index];
  castOpen.value = next;
}

function updateCastList(mutator: (list: CastRow[]) => CastRow[]): void {
  updateData((data) => ({
    ...data,
    cast: mutator([...(data.cast ?? [])]),
  }));
}

function addCast(): void {
  const list = value.value?.data.cast ?? [];
  const row: CastRow = {
    key: uniqueName('cast', list.map((item) => item.key)),
    name: uniqueName('New cast member', list.map((item) => item.name)),
    description: { description: '' },
    notes: { description: '' },
  };
  castOpen.value = [...castOpen.value, true];
  updateCastList((current) => [...current, row]);
}

const castConfigErrors = ref<Record<number, string[]>>({});
const castConfigInvalid = computed(() =>
  Object.values(castConfigErrors.value).some((messages) => messages.length > 0),
);

function setCastConfigErrors(index: number, messages: string[]): void {
  const next = { ...castConfigErrors.value };
  if (messages.length === 0) delete next[index];
  else next[index] = messages;
  castConfigErrors.value = next;
}

function removeCast(index: number): void {
  castOpen.value = castOpen.value.filter((_, current) => current !== index);
  updateCastList((list) => list.filter((_, current) => current !== index));
  const shifted: Record<number, string[]> = {};
  for (const [key, messages] of Object.entries(castConfigErrors.value)) {
    const numeric = Number(key);
    if (numeric < index) shifted[numeric] = messages;
    else if (numeric > index) shifted[numeric - 1] = messages;
  }
  castConfigErrors.value = shifted;
}

function moveCast(index: number, direction: 'up' | 'down'): void {
  const target = direction === 'up' ? index - 1 : index + 1;
  const list = castRows.value;
  if (target < 0 || target >= list.length) return;
  const open = [...castOpen.value];
  const movedOpen = open[index];
  open[index] = open[target];
  open[target] = movedOpen;
  castOpen.value = open;
  updateCastList((current) => moveArrayItem(current, index, direction) ?? current);
  const errors = { ...castConfigErrors.value };
  const currentError = errors[index];
  const targetError = errors[target];
  if (currentError === undefined) delete errors[target];
  else errors[target] = currentError;
  if (targetError === undefined) delete errors[index];
  else errors[index] = targetError;
  castConfigErrors.value = errors;
}

function mutateCastRow(index: number, mutator: (row: CastRow) => CastRow): void {
  updateCastList((list) => list.map((row, current) => (current === index ? mutator(row) : row)));
}

const CAST_OPTIONAL_TEXT_FIELDS = [
  'character_id',
  'personality',
  'example',
  'note',
  'version',
  'created_by',
] as const;
type CastOptionalTextField = (typeof CAST_OPTIONAL_TEXT_FIELDS)[number];

function setCastTextField(
  index: number,
  field: 'key' | 'name' | CastOptionalTextField,
  next: unknown,
): void {
  const text = asText(next);
  mutateCastRow(index, (row) => {
    if (field === 'key' || field === 'name') return { ...row, [field]: text };
    if (field === 'note' && !text) {
      const { note: _note, ...others } = row;
      return others as CastRow;
    }
    if (text.length === 0 && row[field] === undefined) return row;
    return { ...row, [field]: text };
  });
}

function setCastBlockContent(
  index: number,
  section: 'description' | 'notes',
  next: unknown,
): void {
  const text = asText(next);
  mutateCastRow(index, (row) => {
    const block = isRecord(row[section]) ? row[section] : { description: '' };
    return { ...row, [section]: { ...block, description: text } } as CastRow;
  });
}

function setCastTags(index: number, tags: string[]): void {
  mutateCastRow(index, (row) => ({ ...row, tags: [...tags] }));
}

function setCastEntries(index: number, entries: UniverseLoreEntry[]): void {
  mutateCastRow(index, (row) => ({ ...row, entries }));
}

function setCastConfig(index: number, config: Record<string, unknown> | undefined): void {
  mutateCastRow(index, (row) => {
    if (config === undefined) {
      const rest = { ...row } as Partial<CastRow>;
      delete rest.config;
      return rest as CastRow;
    }
    return { ...row, config };
  });
}

// --- Embedded lorebook -----------------------------------------------------

const loreEntries = computed<UniverseLoreEntry[]>(() => value.value?.data.lorebook ?? []);

function setLorebookEntries(entries: UniverseLoreEntry[]): void {
  updateData((data) => ({ ...data, lorebook: entries }));
}

// --- Advanced ---------------------------------------------------------------

function onJsonInput(next: unknown): void {
  json.setText(asText(next));
}

// --- Guided launch ----------------------------------------------------------

const guidedOpening = ref(false);
const guidedUnavailableReason = computed(() => {
  if (loadState.value !== 'ready' || !entityId.value) {
    return 'Guided generation is unavailable until this universe is loaded.';
  }
  if (draft.saving.value) return 'Wait for the current save to finish.';
  return '';
});
const guidedDisabled = computed(
  () => guidedUnavailableReason.value.length > 0 || guidedOpening.value,
);

async function openGuided(): Promise<void> {
  if (guidedDisabled.value) return;
  const id = entityId.value;
  if (!id) return;
  guidedOpening.value = true;
  try {
    await guided.openGuidedForHost({ hostKind: 'universe', hostId: id });
  } finally {
    guidedOpening.value = false;
  }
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
    `Delete universe "${entityLabel.value || entityId.value}"? This deletes its scenarios, cast, embedded lorebook entries, and gallery media. This cannot be undone.`,
);

const deletion = useConfirmDelete<void>({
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

const scopeOptions = PROMPT_SCOPES.map((surface) => ({
  value: surface,
  label: surface.charAt(0).toUpperCase() + surface.slice(1),
}));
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
      <div class="flex min-w-0 items-center gap-2">
        <span
          v-if="guidedUnavailableReason"
          data-universe-guided-reason
          class="min-w-0 truncate text-xs text-muted"
          role="status"
        >
          {{ guidedUnavailableReason }}
        </span>
        <UButton
          data-universe-new-chat
          :icon="icons.messageSquare"
          label="New chat"
          aria-label="New chat with this universe"
          size="sm"
          color="neutral"
          variant="outline"
          class="min-h-11 min-w-11"
          :disabled="loadState !== 'ready'"
          @click="openNewChat(entityId)"
        />
        <UButton
          data-universe-guided
          :icon="icons.command"
          label="Guided"
          aria-label="Launch Guided generation"
          size="sm"
          color="primary"
          variant="soft"
          :loading="guidedOpening"
          :disabled="guidedDisabled"
          :title="guidedUnavailableReason || 'Launch guided generation for this universe'"
          @click="openGuided"
         class="min-h-11 min-w-11"/>
      </div>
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
         class="min-h-11 min-w-11"/>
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
          <div class="flex min-w-0 flex-wrap items-start gap-3">
          <UFormField
            label="Display name"
            name="name"
            help="The server derives the internal name."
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
          </UFormField>
          <p
            v-if="nameFieldError"
            data-universe-field-error="name"
            class="text-xs text-error"
            role="alert"
          >
            {{ nameFieldError }}
          </p>

          <UFormField
            label="Created date"
            name="created_date"
            help="UTC. Blank keeps the stored date."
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
          </UFormField>

            <UFormField label="Created by" name="created_by">
              <UInput
                data-universe-created-by
                :model-value="value.created_by"
                
                class="w-48"
                @update:model-value="setCreatedBy"
              />
            </UFormField>
            <UFormField label="Version" name="version">
              <UInput
                data-universe-version
                :model-value="value.version"
                
                class="w-28"
                @update:model-value="setVersion"
              />
            </UFormField>
            <UFormField v-if="hasService || value.data.voice" label="Voice" name="voice" help="Reads this card's replies aloud.">
              <VoiceField
                data-universe-voice
                class="w-56"
                :model-value="value.data.voice ?? ''"
                @update:model-value="setVoice"
              />
            </UFormField>
            <BrowserVoiceField
              v-if="byBrowser"
              class="w-56"
              :owner="`universe:${entityId}`"
              label="Browser voice"
              help="Reads this card's replies aloud. Kept in this browser."
              placeholder="Default voice"
            />
          </div>

          <UFormField label="Tags" name="tags">
            <TagListInput
              data-universe-tags
              :model-value="value.tags"
              
              aria-label="Universe tags"
              @update:model-value="setTags"
            />
          </UFormField>

          <div class="grid min-w-0 gap-3 @4xl:grid-cols-2">
          <UFormField label="Note" name="note">
            <UTextarea
              data-universe-note
              :model-value="value.data.note ?? ''"
              :rows="3"
              v-bind="LONG_TEXT_PROPS"
              class="w-full"
              @update:model-value="setDataText('note', $event)"
            />
            <TokenCount :text="value.data.note ?? ''" />
          </UFormField>

          <UFormField label="Example" name="example">
            <UTextarea
              data-universe-example
              :model-value="value.data.example ?? ''"
              :rows="4"
              v-bind="LONG_TEXT_PROPS"
              class="w-full"
              @update:model-value="setDataText('example', $event)"
            />
            <TokenCount :text="value.data.example ?? ''" />
          </UFormField>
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
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-sm font-semibold text-highlighted">
                {{ section === 'instructions' ? 'Instruction sets' : 'Post instructions' }}
              </h3>
              <UButton
                :data-universe-instruction-add="section"
                :icon="icons.plus"
                label="Add"
                size="sm"
                color="neutral"
                variant="outline"
                
                @click="addInstruction(section)"
               class="min-h-11 min-w-11"/>
            </div>
            <p class="text-xs text-muted">
              Structural instruction blocks. Scope surfaces restrict where a set applies; empty
              means all surfaces.
            </p>
            <p
              v-if="(value.data[section] ?? []).length === 0"
              :data-universe-instruction-empty="section"
              class="text-sm text-muted"
            >
              No {{ section === 'instructions' ? 'instruction sets' : 'post instructions' }} yet.
            </p>
            <div
              v-for="(item, index) in value.data[section] ?? []"
              :key="`${section}:${index}`"
              :data-universe-instruction-row="`${section}:${index}`"
              class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="min-w-0 truncate text-sm font-medium text-highlighted">
                  {{ item.name || 'Untitled instruction set' }}
                </span>
                <div class="flex shrink-0 items-center gap-1">
                  <UButton
                    :data-universe-instruction-move-up="`${section}:${index}`"
                    :icon="icons.chevronUp"
                    :aria-label="`Move ${item.name || 'instruction'} up`"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    square
                    :disabled="draft.saving.value || index === 0"
                    @click="moveInstruction(section, index, 'up')"
                   class="min-h-11 min-w-11"/>
                  <UButton
                    :data-universe-instruction-move-down="`${section}:${index}`"
                    :icon="icons.chevronDown"
                    :aria-label="`Move ${item.name || 'instruction'} down`"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    square
                    :disabled="
                      draft.saving.value || index >= (value.data[section] ?? []).length - 1
                    "
                    @click="moveInstruction(section, index, 'down')"
                   class="min-h-11 min-w-11"/>
                  <UButton
                    :data-universe-instruction-remove="`${section}:${index}`"
                    :icon="icons.trash"
                    :aria-label="`Remove ${item.name || 'instruction'}`"
                    size="xs"
                    color="error"
                    variant="ghost"
                    square
                    
                    @click="removeInstruction(section, index)"
                   class="min-h-11 min-w-11"/>
                </div>
              </div>

              <div class="flex flex-wrap gap-3">
                <UFormField label="Name" name="instruction_name">
                  <UInput
                    :data-universe-instruction-name="`${section}:${index}`"
                    :model-value="item.name"
                    
                    class="w-full max-w-64"
                    @update:model-value="setInstructionField(section, index, 'name', $event)"
                  />
                </UFormField>
                <UFormField label="Note" name="instruction_note">
                  <UInput
                    :data-universe-instruction-note="`${section}:${index}`"
                    :model-value="item.note ?? ''"
                    
                    class="w-full max-w-64"
                    @update:model-value="setInstructionField(section, index, 'note', $event)"
                  />
                </UFormField>
              </div>

              <UFormField label="Instructions" name="instruction_text">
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
              </UFormField>

              <div class="flex flex-wrap items-center gap-4">
                <USwitch
                  :data-universe-instruction-default-toggle="`${section}:${index}`"
                  label="On by default"
                  :model-value="item.default_toggle === true"
                  
                  @update:model-value="
                    setInstructionBool(section, index, 'default_toggle', $event)
                  "
                />
                <USwitch
                  :data-universe-instruction-required="`${section}:${index}`"
                  label="Required"
                  :model-value="item.required === true"
                  
                  @update:model-value="setInstructionBool(section, index, 'required', $event)"
                />
                <span
                  v-if="item.default_toggle !== true && item.required !== true"
                  :data-universe-instruction-off="`${section}:${index}`"
                  class="text-xs text-warning"
                  role="status"
                >
                  Off: not sent
                </span>
              </div>

              <div class="flex flex-col gap-2">
                <span class="text-sm font-medium text-highlighted">Scope surfaces</span>
                <div class="flex flex-wrap gap-4">
                  <UCheckbox
                    v-for="option in scopeOptions"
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
            </div>
          </div>
        </UCard>

        <!-- Scenarios -->
        <section
          v-show="activeTab === 'scenarios'"
          data-universe-tab="scenarios"
          class="flex min-w-0 flex-col gap-3"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-sm font-semibold text-highlighted">Scenarios and greetings</h3>
            <UButton
              data-universe-scenario-add
              :icon="icons.plus"
              label="Add scenario"
              size="sm"
              color="neutral"
              variant="outline"
              
              @click="addScenario"
             class="min-h-11 min-w-11"/>
          </div>
          <p class="text-xs text-muted">
            Scenario overlays carry their own greetings. Greeting switch/replace behavior is
            owned by the server; editing greetings here never stacks them.
          </p>
          <p
            v-if="(value.data.scenarios ?? []).length === 0"
            data-universe-scenario-empty
            class="text-sm text-muted"
          >
            No scenarios yet.
          </p>
          <div
            v-for="(scenario, index) in value.data.scenarios ?? []"
            :key="`scenario:${index}`"
            :data-universe-scenario-row="index"
            class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="min-w-0 truncate text-sm font-medium text-highlighted">
                {{ scenario.name || 'Untitled scenario' }}
              </span>
              <div class="flex shrink-0 items-center gap-1">
                <UButton
                  :data-universe-scenario-move-up="index"
                  :icon="icons.chevronUp"
                  :aria-label="`Move scenario ${scenario.name || 'scenario'} up`"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  square
                  :disabled="draft.saving.value || index === 0"
                  @click="moveScenario(index, 'up')"
                 class="min-h-11 min-w-11"/>
                <UButton
                  :data-universe-scenario-move-down="index"
                  :icon="icons.chevronDown"
                  :aria-label="`Move scenario ${scenario.name || 'scenario'} down`"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  square
                  :disabled="
                    draft.saving.value || index >= (value.data.scenarios ?? []).length - 1
                  "
                  @click="moveScenario(index, 'down')"
                 class="min-h-11 min-w-11"/>
                <UButton
                  :data-universe-scenario-remove="index"
                  :icon="icons.trash"
                  :aria-label="`Remove scenario ${scenario.name || 'scenario'}`"
                  size="xs"
                  color="error"
                  variant="ghost"
                  square
                  
                  @click="removeScenario(index)"
                 class="min-h-11 min-w-11"/>
              </div>
            </div>

            <UFormField label="Name" name="scenario_name" required>
              <UInput
                :data-universe-scenario-name="index"
                :model-value="scenario.name"
                
                class="w-full max-w-80"
                @update:model-value="setScenarioField(index, 'name', $event)"
              />
            </UFormField>

            <UFormField label="Instruction" name="scenario_instruction">
              <UTextarea
                :data-universe-scenario-instruction="index"
                :model-value="scenario.instruction ?? ''"
                :rows="3"
                v-bind="LONG_TEXT_PROPS"
                class="w-full"
                @update:model-value="setScenarioField(index, 'instruction', $event)"
              />
              <TokenCount :text="scenario.instruction ?? ''" />
            </UFormField>

            <UFormField label="Post instruction" name="scenario_post_instruction">
              <UTextarea
                :data-universe-scenario-post-instruction="index"
                :model-value="scenario.post_instruction ?? ''"
                :rows="3"
                v-bind="LONG_TEXT_PROPS"
                class="w-full"
                @update:model-value="setScenarioField(index, 'post_instruction', $event)"
              />
              <TokenCount :text="scenario.post_instruction ?? ''" />
            </UFormField>

            <div class="flex flex-wrap gap-3">
              <UFormField label="Note" name="scenario_note">
                <UInput
                  :data-universe-scenario-note="index"
                  :model-value="scenario.note ?? ''"
                  
                  class="w-full max-w-64"
                  @update:model-value="setScenarioField(index, 'note', $event)"
                />
              </UFormField>
              <UFormField label="Image style" name="scenario_image_style">
                <UInput
                  :data-universe-scenario-image-style="index"
                  :model-value="scenario.image_style ?? ''"
                  
                  class="w-full max-w-64"
                  @update:model-value="setScenarioField(index, 'image_style', $event)"
                />
              </UFormField>
            </div>

            <div class="flex min-w-0 flex-col gap-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-sm font-medium text-highlighted">Greetings</span>
                <UButton
                  :data-universe-greeting-add="index"
                  :icon="icons.plus"
                  label="Add greeting"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  
                  @click="addGreeting(index)"
                 class="min-h-11 min-w-11"/>
              </div>
              <p
                v-if="(scenario.greetings ?? []).length === 0"
                :data-universe-greeting-empty="index"
                class="text-xs text-muted"
              >
                No greetings for this scenario.
              </p>
              <div
                v-for="(greeting, greetingIndex) in scenario.greetings ?? []"
                :key="`greeting:${index}:${greetingIndex}`"
                :data-universe-greeting-row="`${index}:${greetingIndex}`"
                class="flex min-w-0 flex-col gap-1"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs text-muted">Greeting {{ greetingIndex + 1 }}</span>
                  <div class="flex items-center gap-1">
                    <UButton
                      :data-universe-greeting-move-up="`${index}:${greetingIndex}`"
                      :icon="icons.chevronUp"
                      :aria-label="`Move greeting ${greetingIndex + 1} up`"
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      square
                      :disabled="draft.saving.value || greetingIndex === 0"
                      @click="moveGreeting(index, greetingIndex, 'up')"
                     class="min-h-11 min-w-11"/>
                    <UButton
                      :data-universe-greeting-move-down="`${index}:${greetingIndex}`"
                      :icon="icons.chevronDown"
                      :aria-label="`Move greeting ${greetingIndex + 1} down`"
                      size="xs"
                      color="neutral"
                      variant="ghost"
                      square
                      :disabled="
                        draft.saving.value ||
                        greetingIndex >= (scenario.greetings ?? []).length - 1
                      "
                      @click="moveGreeting(index, greetingIndex, 'down')"
                     class="min-h-11 min-w-11"/>
                    <UButton
                      :data-universe-greeting-remove="`${index}:${greetingIndex}`"
                      :icon="icons.trash"
                      :aria-label="`Remove greeting ${greetingIndex + 1}`"
                      size="xs"
                      color="error"
                      variant="ghost"
                      square
                      
                      @click="removeGreeting(index, greetingIndex)"
                     class="min-h-11 min-w-11"/>
                  </div>
                </div>
                <UTextarea
                  :data-universe-greeting="`${index}:${greetingIndex}`"
                  :model-value="greeting"
                  :rows="3"
                  v-bind="LONG_TEXT_PROPS"
                  class="w-full"
                  @update:model-value="setGreeting(index, greetingIndex, $event)"
                />
                <TokenCount :text="greeting" />
              </div>
            </div>
          </div>
        </section>

        <!-- Cast -->
        <section
          v-show="activeTab === 'cast'"
          data-universe-tab="cast"
          class="flex min-w-0 flex-col gap-3"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-sm font-semibold text-highlighted">Cast</h3>
            <UButton
              data-universe-cast-add
              :icon="icons.plus"
              label="Add cast member"
              size="sm"
              color="neutral"
              variant="outline"
              
              @click="addCast"
             class="min-h-11 min-w-11"/>
          </div>
          <p class="text-xs text-muted">
            Cast rows seed party members. Description and notes content are edited here; full
            insertion settings and config stay reachable in Advanced JSON.
          </p>
          <p v-if="castRows.length === 0" data-universe-cast-empty class="text-sm text-muted">
            No cast rows yet.
          </p>

          <div
            v-for="(row, index) in castRows"
            :key="`cast:${index}`"
            :data-universe-cast-row="index"
            class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <UButton
                :data-universe-cast-toggle="index"
                :icon="isCastOpen(index) ? icons.chevronDown : icons.chevronRight"
                :label="`${row.name || 'Untitled cast member'}${row.key ? ` (${row.key})` : ''}`"
                :aria-expanded="isCastOpen(index)"
                color="neutral"
                variant="ghost"
                size="sm"
                class="min-h-11 min-w-0 flex-1 justify-start text-left"
                @click="toggleCast(index)"
              />
              <div class="flex shrink-0 items-center gap-1">
                <UButton
                  :data-universe-cast-move-up="index"
                  :icon="icons.chevronUp"
                  :aria-label="`Move cast member ${row.name || 'member'} up`"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  square
                  :disabled="draft.saving.value || index === 0"
                  @click="moveCast(index, 'up')"
                 class="min-h-11 min-w-11"/>
                <UButton
                  :data-universe-cast-move-down="index"
                  :icon="icons.chevronDown"
                  :aria-label="`Move cast member ${row.name || 'member'} down`"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  square
                  :disabled="draft.saving.value || index >= castRows.length - 1"
                  @click="moveCast(index, 'down')"
                 class="min-h-11 min-w-11"/>
                <UButton
                  :data-universe-cast-remove="index"
                  :icon="icons.trash"
                  :aria-label="`Remove cast member ${row.name || 'member'}`"
                  size="xs"
                  color="error"
                  variant="ghost"
                  square
                  
                  @click="removeCast(index)"
                 class="min-h-11 min-w-11"/>
              </div>
            </div>

            <div v-show="isCastOpen(index)" class="flex min-w-0 flex-col gap-3">
              <div class="flex flex-wrap gap-3">
                <UFormField label="Key" name="cast_key" required>
                  <UInput
                    :data-universe-cast-key="index"
                    :model-value="row.key"
                    
                    class="w-full max-w-48"
                    @update:model-value="setCastTextField(index, 'key', $event)"
                  />
                </UFormField>
                <UFormField label="Name" name="cast_name" required>
                  <UInput
                    :data-universe-cast-name="index"
                    :model-value="row.name"
                    
                    class="w-full max-w-64"
                    @update:model-value="setCastTextField(index, 'name', $event)"
                  />
                </UFormField>
                <UFormField label="Character" name="cast_character_id">
                  <USelectMenu
                    :data-universe-cast-character-id="index"
                    :model-value="row.character_id || undefined"
                    :items="characterOptions"
                    value-key="value"
                    label-key="label"
                    search-input
                    clear
                    placeholder="No linked character"
                    class="w-full max-w-56"
                    @update:model-value="setCastTextField(index, 'character_id', $event)"
                  />
                </UFormField>
              </div>

              <UFormField label="Description content" name="cast_description">
                <UTextarea
                  :data-universe-cast-description="index"
                  :model-value="row.description?.description ?? ''"
                  :rows="3"
                  v-bind="LONG_TEXT_PROPS"
                  class="w-full"
                  @update:model-value="setCastBlockContent(index, 'description', $event)"
                />
                <TokenCount :text="row.description?.description ?? ''" />
              </UFormField>

              <UFormField label="Notes content" name="cast_notes">
                <UTextarea
                  :data-universe-cast-notes="index"
                  :model-value="row.notes?.description ?? ''"
                  :rows="3"
                  v-bind="LONG_TEXT_PROPS"
                  class="w-full"
                  @update:model-value="setCastBlockContent(index, 'notes', $event)"
                />
                <TokenCount :text="row.notes?.description ?? ''" />
              </UFormField>

              <div class="flex flex-wrap gap-3">
                <UFormField label="Personality" name="cast_personality">
                  <UTextarea
                    :data-universe-cast-personality="index"
                    :model-value="row.personality ?? ''"
                    :rows="2"
                    v-bind="LONG_TEXT_PROPS"
                    class="w-full max-w-72"
                    @update:model-value="setCastTextField(index, 'personality', $event)"
                  />
                  <TokenCount :text="row.personality ?? ''" />
                </UFormField>
                <UFormField label="Example" name="cast_example">
                  <UTextarea
                    :data-universe-cast-example="index"
                    :model-value="row.example ?? ''"
                    :rows="2"
                    v-bind="LONG_TEXT_PROPS"
                    class="w-full max-w-72"
                    @update:model-value="setCastTextField(index, 'example', $event)"
                  />
                  <TokenCount :text="row.example ?? ''" />
                </UFormField>
              </div>

              <div class="flex flex-wrap gap-3">
                <UFormField label="Note" name="cast_note">
                  <UInput
                    :data-universe-cast-note="index"
                    :model-value="row.note ?? ''"
                    
                    class="w-full max-w-64"
                    @update:model-value="setCastTextField(index, 'note', $event)"
                  />
                </UFormField>
                <UFormField label="Created by" name="cast_created_by">
                  <UInput
                    :data-universe-cast-created-by="index"
                    :model-value="row.created_by ?? ''"
                    
                    class="w-full max-w-44"
                    @update:model-value="setCastTextField(index, 'created_by', $event)"
                  />
                </UFormField>
                <UFormField label="Version" name="cast_version">
                  <UInput
                    :data-universe-cast-version="index"
                    :model-value="row.version ?? ''"
                    
                    class="w-full max-w-32"
                    @update:model-value="setCastTextField(index, 'version', $event)"
                  />
                </UFormField>
              </div>

              <UFormField label="Tags" name="cast_tags">
                <TagListInput
                  :data-universe-cast-tags="index"
                  :model-value="row.tags ?? []"
                  
                  :aria-label="`Tags for cast member ${row.name || index + 1}`"
                  @update:model-value="setCastTags(index, $event)"
                />
              </UFormField>

              <div class="flex min-w-0 flex-col gap-2">
                <span class="text-sm font-medium text-highlighted">Entries</span>
                <EmbeddedLoreEntries
                  :model-value="row.entries ?? []"
                  variant="lorebook"
                  :data-prefix="`universe-cast-${index}`"
                  add-label="Add cast entry"
                  empty-text="No cast entries."
                  @update:model-value="setCastEntries(index, $event)"
                />
              </div>

              <UFormField
                label="Config (JSON object)"
                name="cast_config"
                help="Optional structured cast config. Leave blank to omit."
              >
                <ObjectJsonField
                  :model-value="row.config"
                  
                  :field-key="`universe-cast-${index}`"
                  :aria-label="`Config JSON for cast member ${row.name || index + 1}`"
                  @update:model-value="setCastConfig(index, $event)"
                  @update:invalid="setCastConfigErrors(index, $event)"
                />
              </UFormField>
            </div>
          </div>
        </section>

        <!-- Lorebook -->
        <section
          v-show="activeTab === 'lorebook'"
          data-universe-tab="lorebook"
          class="flex min-w-0 flex-col gap-3"
        >
          <h3 class="text-sm font-semibold text-highlighted">Embedded lorebook entries</h3>
          <p class="text-xs text-muted">
            Stored as `{key, position, spec}` on the card. Edit each entry with the shared entry
            editor, then Save the entity from the footer.
          </p>
          <EmbeddedLoreEntries
            :model-value="loreEntries"
            variant="lorebook"
            data-prefix="universe-lorebook"
            add-label="Add lore entry"
            empty-text="No embedded lorebook entries yet."
            @update:model-value="setLorebookEntries"
          />
        </section>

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
          <h3 class="text-sm font-semibold text-highlighted">Advanced JSON</h3>
          <p class="text-xs text-muted">
            Structured JSON for the full universe draft value
            `{name, created_by, created_date, version, tags, data}`. Valid edits apply to the
            draft; unknown data keys are preserved.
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
