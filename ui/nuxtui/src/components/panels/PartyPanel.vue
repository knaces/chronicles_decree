<script setup lang="ts">
// `chat.party` surface body: roster (user + LLM members) and party settings in
// one form with one sticky footer Save. The roster is read from the chat
// store's `party` record mirror and persisted as a whole-roster PUT with
// aggregate expected_revision CAS; chat-level party keys (`party.enabled`,
// `party.response_connection_id`, `party.generation_connection_id`) are edited
// here as a matching chat-settings PATCH/clear. Both edits are drafts in the
// shared draft store, so they outlive the panel and the leave guard sees them.
// The server owns selection and
// triggers; this panel never opens or advances turns. Pure model/validation
// lives in `party-helpers.ts`.
import { computed, onMounted, reactive, ref, useId, watch } from 'vue';
import WithHelp from '@/components/container/WithHelp.vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import PartyUniverseCharacters from '@/components/panels/PartyUniverseCharacters.vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCheckboxGroup from '@nuxt/ui/components/CheckboxGroup.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormSection from '@/components/container/FormSection.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { usePanelSurfaceActive } from '@/composables/panel-surface-active';
import { useDraftBinding } from '@/composables/use-draft-binding';
import { isInteractiveTarget, shortcutBlocked } from '@/app/hotkeys';
import type { ChatSettings, Party, Sheet } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { prefixedId } from '@/shared/ids';
import { initials } from '@/shared/initials';
import type { SurfaceContext } from '@/surfaces/types';
import { useChatStore, useCollectionsStore, useSettingsStore } from '@/stores';
import type { UiError } from '@/stores';
import {
  PARTY_ORDER_OPTIONS,
  PARTY_RESPONSE_MODE_OPTIONS,
  PARTY_TRIGGER_MODE_OPTIONS,
  PARTY_TRIGGER_TURN_BASIS_OPTIONS,
  PARTY_UNIVERSE_REACTION_OPTIONS,
  addableCharacters,
  buildPartyDraft,
  buildPartyPutBody,
  buildPartySettingsDraft,
  buildPartySettingsPatch,
  characterLabel,
  characterSelectItems,
  characterSelectValue,
  characterValueFromSelect,
  connectionSelectItems,
  connectionSelectValue,
  connectionValueFromSelect,
  createMemberFromCharacter,
  declaredToggleNames,
  emptyPartyDraft,
  emptyPartySettingsDraft,
  partyDraftDirty,
  partyRevision,
  partySettingsSummary,
  validatePartyDraft,
  validatePartySettingsDraft,
} from './party-helpers';
import type {
  PartyDraft,
  PartyDraftMember,
  PartyDraftToggle,
  PartyOrderMode,
  PartyResponseMode,
  PartySettingsDraft,
  PartyTriggerMode,
  PartyTriggerTurnBasis,
  PartyUniverseReaction,
} from './party-helpers';

type QuickGroup = 'keyword' | 'turn' | 'probability' | 'toggle';
type PartyViewState = 'unavailable' | 'loading' | 'error' | 'ready';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const settings = useSettingsStore();
const collections = useCollectionsStore();
const uid = useId();
const { target: footerTarget } = useOverlayDialogFooter();
const surfaceActive = usePanelSurfaceActive();
// Panel hosts pin the footer outside the scrolling body via the footer target;
// inactive visited tabs must not leave their footer pinned while hidden.
const teleportFooter = computed(() => footerTarget.value !== null && surfaceActive.value);

const chatId = computed<string>(() => {
  const raw = props.context?.chatId ?? chat.activeChatId ?? '';
  return typeof raw === 'string' ? raw.trim() : '';
});

// --- Drafts ----------------------------------------------------------------

const target = computed(() =>
  chatId.value ? { draftId: chatId.value, entityId: chatId.value, creating: false } : null,
);

/** Snapshots of the chat store belong to its active chat. */
function forSelection<T>(value: T): T | null {
  return !chat.activeChatId || chat.activeChatId === chatId.value ? value : null;
}

const partyDraft = useDraftBinding<PartyDraft, Party>({
  kind: 'party',
  target,
  entity: computed(() => forSelection(chat.party)),
  toValue: buildPartyDraft,
  equals: (value, baseline) => !partyDraftDirty(value, baseline),
  save: async (attempt, expectedRevision) => {
    const echo = await chat.updateParty(buildPartyPutBody(attempt, expectedRevision));
    if (!echo) {
      throw chat.partyError ?? { message: 'Unable to save the party roster.', code: 'error' };
    }
    const saved = buildEchoPartyDraft(echo, attempt);
    keepSavedMembers(saved, attempt);
    return { value: saved, revision: partyRevision(echo) };
  },
});
const settingsDraft = useDraftBinding<PartySettingsDraft, ChatSettings>({
  kind: 'party-settings',
  target,
  entity: computed(() => forSelection(chat.settings)),
  toValue: buildPartySettingsDraft,
  save: async (attempt) => {
    const { patch, clear } = buildPartySettingsPatch(attempt, settingsDraft.baseline.value!);
    // Other chat settings share this revision; only the party keys are sent.
    const expectedRevision = chat.settings?.revision ?? settingsDraft.revision.value;
    const echo = await chat.updateSettings(patch, { clear, expectedRevision });
    if (!echo) {
      const error = chat.error ?? { message: 'Unable to save party settings.', code: 'error' };
      chat.clearError();
      throw error;
    }
    return { value: buildPartySettingsDraft(echo), revision: echo.revision };
  },
});
/** Edited in place; the store tracks what changed. */
const draftParty = computed(() => partyDraft.value.value ?? emptyPartyDraft());
const draftSettings = computed(() => settingsDraft.value.value ?? emptyPartySettingsDraft());

// Roster and party settings are two saves behind one button.
const savingAll = ref(false);
const saving = computed(
  () => savingAll.value || partyDraft.saving.value || settingsDraft.saving.value,
);
const reloading = ref(false);

function errorMeta(err: UiError | null): string {
  if (!err) return '';
  const parts: string[] = [];
  if (err.requestId) parts.push(`Request ID: ${err.requestId}`);
  if (err.code) parts.push(`Code: ${err.code}`);
  return parts.join(' - ');
}

const effectivePartyError = computed<UiError | null>(
  () => chat.partyError ?? partyDraft.error.value ?? partyDraft.conflict.value,
);
const settingsSaveError = computed<UiError | null>(
  () => settingsDraft.error.value ?? settingsDraft.conflict.value,
);

const footerError = computed(() =>
  [effectivePartyError.value, settingsSaveError.value]
    .filter((err) => err !== null)
    .map((err) => [err.message, errorMeta(err)].filter(Boolean).join(' '))
    .join(' '),
);

const viewState = computed<PartyViewState>(() => {
  if (!chatId.value) return 'unavailable';
  if (chat.party) return 'ready';
  if (effectivePartyError.value) return 'error';
  if (chat.partyLoading || !chat.partyLoaded) return 'loading';
  return 'error';
});

// --- Dirty / validation ----------------------------------------------------

const dirty = computed(() => partyDraft.dirty.value || settingsDraft.dirty.value);

const settingsSummary = computed(() => partySettingsSummary(draftParty.value, draftSettings.value));
/** Unsaved changes inside the settings section, which may be closed. */
const settingsUnsaved = computed(() => {
  const party = partyDraft.baseline.value;
  const own = settingsDraft.baseline.value;
  return (
    (party !== null &&
      (party.order !== draftParty.value.order ||
        party.responseMode !== draftParty.value.responseMode ||
        party.universeReaction !== draftParty.value.universeReaction)) ||
    (own !== null &&
      (own.responseConnectionId !== draftSettings.value.responseConnectionId ||
        own.generationConnectionId !== draftSettings.value.generationConnectionId))
  );
});

const connectionIds = computed<string[] | null>(() =>
  settings.loaded ? settings.chatConnections.map((connection) => connection.id) : null,
);
const partyErrors = computed(() =>
  validatePartyDraft(draftParty.value, { connectionIds: connectionIds.value }),
);
const settingsErrors = computed(() =>
  validatePartySettingsDraft(draftSettings.value, { connectionIds: connectionIds.value }),
);
const allErrors = computed<Record<string, string>>(() => ({
  ...partyErrors.value,
  ...settingsErrors.value,
}));
const hasErrors = computed(() => Object.keys(allErrors.value).length > 0);
const canSave = computed(
  () =>
    viewState.value === 'ready' &&
    dirty.value &&
    !saving.value &&
    !reloading.value &&
    !hasErrors.value,
);

// --- Characters / connections (options) ------------------------------------

function characterFor(id: string): Sheet | undefined {
  const trimmed = id.trim();
  if (!trimmed) return undefined;
  return collections.characters.find((character) => character.id === trimmed);
}

const userCharacterItems = computed(() =>
  characterSelectItems(collections.characters, 'No character', draftParty.value.user.characterId),
);
const addableRosterCharacters = computed(() =>
  addableCharacters(collections.characters, draftParty.value),
);
const addCharacterItems = computed(() =>
  addableRosterCharacters.value.map((character) => ({
    label: characterLabel(character),
    value: character.id,
  })),
);
const addCharacterId = ref('');
const selectedAddCharacter = computed(
  () => addableRosterCharacters.value.find((character) => character.id === addCharacterId.value) ?? null,
);
const charactersError = computed(() => collections.errors.characters?.message ?? null);

watch(
  () => addableRosterCharacters.value.map((character) => character.id).join('|'),
  () => {
    if (
      addCharacterId.value &&
      !addableRosterCharacters.value.some((character) => character.id === addCharacterId.value)
    ) {
      addCharacterId.value = '';
    }
  },
);

function memberCharacterItems(member: PartyDraftMember) {
  return characterSelectItems(collections.characters, 'No character', member.characterId);
}

function memberConnectionItems(member: PartyDraftMember) {
  return connectionSelectItems(
    settings.chatConnections,
    'Inherit chat party connection',
    member.connectionId,
  );
}

function responseOverrideItems(member: PartyDraftMember) {
  return connectionSelectItems(
    settings.chatConnections,
    'None (inherit)',
    member.overrides.responseConnectionId,
  );
}

function generationOverrideItems(member: PartyDraftMember) {
  return connectionSelectItems(
    settings.chatConnections,
    'None (inherit)',
    member.overrides.generationConnectionId,
  );
}

const settingsResponseConnectionItems = computed(() =>
  connectionSelectItems(
    settings.chatConnections,
    'Use the one from Settings',
    draftSettings.value.responseConnectionId,
  ),
);
const settingsGenerationConnectionItems = computed(() =>
  connectionSelectItems(
    settings.chatConnections,
    'Use the one from Settings',
    draftSettings.value.generationConnectionId,
  ),
);

const universeId = computed(() => {
  const id = forSelection(chat.settings)?.values.universe_id;
  return typeof id === 'string' ? id : '';
});
const memberCharacterNames = computed(() =>
  draftParty.value.members.flatMap((member) => {
    const character = characterFor(member.characterId);
    return character ? [characterLabel(character)] : [];
  }),
);

// --- Display helpers -------------------------------------------------------

function toText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

const userCharacterText = computed(() => {
  const id = draftParty.value.user.characterId.trim();
  if (!id) return 'No persona character';
  const character = characterFor(id);
  return character ? characterLabel(character) : `${id} (unavailable)`;
});

const userInitials = computed(() => {
  const name = draftParty.value.user.name.trim();
  if (name) return initials(name);
  const character = characterFor(draftParty.value.user.characterId);
  return initials(character ? characterLabel(character) : '');
});

function memberCharacterText(member: PartyDraftMember): string {
  const id = member.characterId.trim();
  if (!id) return 'No character';
  const character = characterFor(id);
  return character ? characterLabel(character) : `${id} (unavailable)`;
}

function memberDisplayLabel(member: PartyDraftMember): string {
  const name = member.name.trim();
  if (name) return name;
  const character = characterFor(member.characterId);
  if (character) return characterLabel(character);
  return member.id ? `Member ${member.id}` : 'New member';
}

function memberInitials(member: PartyDraftMember): string {
  const name = member.name.trim();
  if (name) return initials(name);
  const character = characterFor(member.characterId);
  return initials(character ? characterLabel(character) : '');
}

function toggleStateLabel(toggle: PartyDraftToggle): string {
  const name = toggle.name.trim();
  return name ? `${name} on` : 'Toggle state on';
}

// --- Composer-local state (never persisted) --------------------------------

const triggerInputs = reactive<Record<string, string>>({});
const quickModes = reactive<Record<string, QuickGroup | ''>>({});
const quickKeywords = reactive<Record<string, string>>({});
const quickTurnBases = reactive<Record<string, PartyTriggerTurnBasis>>({});
const quickTurnEvers = reactive<Record<string, string>>({});
const quickProbabilities = reactive<Record<string, string>>({});
const quickToggleNames = reactive<Record<string, string>>({});

function clearRecord(map: Record<string, unknown>): void {
  for (const key of Object.keys(map)) delete map[key];
}

function clearComposerInputs(): void {
  addCharacterId.value = '';
  clearRecord(triggerInputs);
  clearRecord(quickModes);
  clearRecord(quickKeywords);
  clearRecord(quickTurnBases);
  clearRecord(quickTurnEvers);
  clearRecord(quickProbabilities);
  clearRecord(quickToggleNames);
}

function triggerInput(member: PartyDraftMember): string {
  return triggerInputs[member.key] ?? '';
}

function quickMode(member: PartyDraftMember): QuickGroup | '' {
  return quickModes[member.key] ?? '';
}

function quickKeyword(member: PartyDraftMember): string {
  return quickKeywords[member.key] ?? '';
}

function quickTurnBasis(member: PartyDraftMember): PartyTriggerTurnBasis {
  return quickTurnBases[member.key] ?? 'universe';
}

function quickTurnEvery(member: PartyDraftMember): string {
  return quickTurnEvers[member.key] ?? '1';
}

function quickProbability(member: PartyDraftMember): string {
  return quickProbabilities[member.key] ?? '';
}

function quickToggleItems(member: PartyDraftMember) {
  return declaredToggleNames(member.toggles).map((name) => ({ label: name, value: name }));
}

function quickToggleName(member: PartyDraftMember): string {
  const value = quickToggleNames[member.key] ?? '';
  return declaredToggleNames(member.toggles).includes(value) ? value : '';
}

// Selection-driven reload; the drafts follow the selected chat by themselves.
watch(chatId, clearComposerInputs);
watch(
  () => [props.context?.chatId ?? '', chat.activeChatId ?? ''] as const,
  () => {
    if (chatId.value) void chat.loadParty(chatId.value);
  },
  { immediate: true },
);

// --- Edit mutators ---------------------------------------------------------

function setUserName(value: unknown): void {
  draftParty.value.user.name = toText(value);
}

function setUserCharacter(value: unknown): void {
  draftParty.value.user.characterId = characterValueFromSelect(value);
}

function setOrder(value: unknown): void {
  if (value !== 'roster' && value !== 'random' && value !== 'rotate') return;
  const next: PartyOrderMode = value;
  if (draftParty.value.order === next) return;
  draftParty.value.order = next;
}

function setResponseMode(value: unknown): void {
  if (value !== 'parallel' && value !== 'sequential' && value !== 'grouped') return;
  const next: PartyResponseMode = value;
  if (draftParty.value.responseMode === next) return;
  draftParty.value.responseMode = next;
}

function setUniverseReaction(value: unknown): void {
  if (value !== 'off' && value !== 'user' && value !== 'grouped' && value !== 'individual') return;
  const next: PartyUniverseReaction = value;
  if (draftParty.value.universeReaction === next) return;
  draftParty.value.universeReaction = next;
}

function setSettingsEnabled(value: unknown): void {
  draftSettings.value.enabled = value === true;
}

function setSettingsResponseConnection(value: unknown): void {
  draftSettings.value.responseConnectionId = connectionValueFromSelect(value);
}

function setSettingsGenerationConnection(value: unknown): void {
  draftSettings.value.generationConnectionId = connectionValueFromSelect(value);
}

function setMemberName(member: PartyDraftMember, value: unknown): void {
  member.name = toText(value);
}

function setMemberCharacter(member: PartyDraftMember, value: unknown): void {
  member.characterId = characterValueFromSelect(value);
}

function setMemberConnection(member: PartyDraftMember, value: unknown): void {
  member.connectionId = connectionValueFromSelect(value);
}

function setMemberEnabled(member: PartyDraftMember, value: unknown): void {
  member.enabled = value === true;
}

function setMemberPresent(member: PartyDraftMember, value: unknown): void {
  member.present = value === true;
}

function setMemberTriggerMode(member: PartyDraftMember, value: unknown): void {
  if (value !== 'normal' && value !== 'sticky') return;
  const next: PartyTriggerMode = value;
  if (member.triggerMode === next) return;
  member.triggerMode = next;
}

function setOverrideResponse(member: PartyDraftMember, value: unknown): void {
  member.overrides.responseConnectionId = connectionValueFromSelect(value);
}

function setOverrideGeneration(member: PartyDraftMember, value: unknown): void {
  member.overrides.generationConnectionId = connectionValueFromSelect(value);
}

function setOverrideInstruction(member: PartyDraftMember, value: unknown): void {
  member.overrides.instructionAppend = toText(value);
}

// --- Roster editing (draft-only until Save) ---------------------------------

function setAddCharacter(value: unknown): void {
  addCharacterId.value = typeof value === 'string' ? value : '';
}

function addMemberFromSelection(): void {
  const character = selectedAddCharacter.value;
  if (!character) return;
  draftParty.value.members.push(createMemberFromCharacter(character, prefixedId('new-member')));
  addCharacterId.value = '';
}

/** Characters just copied from the universe; one already in the party stays as it is. */
function addUniverseMembers(characters: { id: string; display_name: string }[]): void {
  const members = draftParty.value.members;
  for (const character of characters) {
    if (members.some((member) => member.characterId === character.id)) continue;
    members.push(createMemberFromCharacter(character, prefixedId('new-member')));
  }
}

function removeMember(index: number): void {
  if (index < 0 || index >= draftParty.value.members.length) return;
  draftParty.value.members.splice(index, 1);
}

function moveMember(index: number, delta: -1 | 1): void {
  const members = draftParty.value.members;
  const target = index + delta;
  if (index < 0 || index >= members.length || target < 0 || target >= members.length) return;
  const moved = members.splice(index, 1)[0];
  if (!moved) return;
  members.splice(target, 0, moved);
}

// --- Reply now --------------------------------------------------------------

/** Members the server knows, in the panel's order. */
const askableMembers = computed(() => draftParty.value.members.filter((member) => member.id));
const askItems = computed(() =>
  askableMembers.value.map((member) => ({ label: memberDisplayLabel(member), value: member.id })),
);
const picked = ref<string[]>([]);
/** In the panel's order, whatever order they were ticked in. */
const pickedMembers = computed(() =>
  askableMembers.value.map((member) => member.id).filter((id) => picked.value.includes(id)),
);
const asking = ref(false);
const askError = ref('');
useOutcomeToasts({ failed: () => askError.value });
const canAsk = computed(
  () => chat.activeChatId === chatId.value && chat.canGenerateParty && !asking.value,
);
const askBlockedReason = computed(() => (canAsk.value ? '' : 'Wait until the running reply is done'));

/** The members reply to the story as it stands; no switch of the party changes. */
async function askForReply(memberIds: string[]): Promise<void> {
  if (!canAsk.value || memberIds.length === 0) return;
  asking.value = true;
  askError.value = '';
  const res = await chat.generateParty(memberIds);
  asking.value = false;
  if (!res.ok) askError.value = res.reason ?? res.error?.message ?? 'The reply could not be started';
}

watch(chatId, () => {
  picked.value = [];
  askError.value = '';
});

// --- Triggers --------------------------------------------------------------

function addTriggerToken(member: PartyDraftMember, token: string): void {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed) return;
  member.triggers.push(trimmed);
}

function setTriggerValue(member: PartyDraftMember, index: number, value: unknown): void {
  if (index < 0 || index >= member.triggers.length) return;
  member.triggers[index] = toText(value);
}

function removeTrigger(member: PartyDraftMember, index: number): void {
  if (index < 0 || index >= member.triggers.length) return;
  member.triggers.splice(index, 1);
}

function setTriggerInput(member: PartyDraftMember, value: unknown): void {
  triggerInputs[member.key] = toText(value);
}

function addRawTrigger(member: PartyDraftMember): boolean {
  const raw = triggerInput(member).trim();
  if (!raw) return false;
  addTriggerToken(member, raw);
  triggerInputs[member.key] = '';
  return true;
}

function onTriggerEnter(member: PartyDraftMember, event: KeyboardEvent): void {
  if (shortcutBlocked(event, 'Enter')) return;
  if (isInteractiveTarget(event.target)) return;
  if (!addRawTrigger(member)) return;
  event.preventDefault();
}

function setQuickMode(member: PartyDraftMember, mode: QuickGroup): void {
  quickModes[member.key] = mode;
}

function setQuickKeyword(member: PartyDraftMember, value: unknown): void {
  quickKeywords[member.key] = toText(value);
}

function setQuickTurnBasis(member: PartyDraftMember, value: unknown): void {
  if (value === 'universe' || value === 'round' || value === 'any') {
    quickTurnBases[member.key] = value;
  }
}

function setQuickTurnEvery(member: PartyDraftMember, value: unknown): void {
  quickTurnEvers[member.key] = toText(value);
}

function setQuickProbability(member: PartyDraftMember, value: unknown): void {
  quickProbabilities[member.key] = toText(value);
}

function setQuickToggleName(member: PartyDraftMember, value: unknown): void {
  quickToggleNames[member.key] = toText(value);
}

function addKeywordQuick(member: PartyDraftMember): void {
  const raw = quickKeyword(member);
  const keywords = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (keywords.length === 0) return;
  addTriggerToken(member, `keyword:${keywords.join(', ')}`);
  quickKeywords[member.key] = '';
}

function addTurnQuick(member: PartyDraftMember): void {
  const every = quickTurnEvery(member).trim();
  if (!every) return;
  addTriggerToken(member, `turn:${quickTurnBasis(member)}:${every}`);
}

function addProbabilityQuick(member: PartyDraftMember): void {
  const raw = quickProbability(member).trim();
  if (!raw) return;
  addTriggerToken(member, `probability:${raw}`);
  quickProbabilities[member.key] = '';
}

function addToggleQuick(member: PartyDraftMember): void {
  const name = quickToggleName(member);
  if (!name) return;
  addTriggerToken(member, `toggle:${name}`);
  quickToggleNames[member.key] = '';
}

// --- Toggles ---------------------------------------------------------------

function addToggle(member: PartyDraftMember): void {
  member.toggles.push({
    key: prefixedId('new-toggle'),
    name: '',
    defaultActive: false,
    state: false,
  });
}

function setToggleName(member: PartyDraftMember, toggle: PartyDraftToggle, value: unknown): void {
  toggle.name = toText(value);
}

function setToggleState(
  member: PartyDraftMember,
  toggle: PartyDraftToggle,
  value: unknown,
): void {
  toggle.state = value === true;
}

function removeToggle(member: PartyDraftMember, toggle: PartyDraftToggle): void {
  const index = member.toggles.indexOf(toggle);
  if (index < 0) return;
  member.toggles.splice(index, 1);
}

// --- Save / cancel / reload ------------------------------------------------

function buildEchoPartyDraft(echo: Party, attempt?: PartyDraft): PartyDraft {
  const base = buildPartyDraft(echo);
  if (!attempt || attempt.members.length !== base.members.length) return base;
  const keys = attempt.members.map((member) => member.key);
  return {
    ...base,
    members: base.members.map((member, index) => ({
      ...member,
      key: keys[index] ?? member.key,
    })),
  };
}

/**
 * Edits that arrived while the save ran stay, but take over the ids and flow
 * state the server assigned, so the next save updates the same members.
 */
function keepSavedMembers(saved: PartyDraft, attempt: PartyDraft): void {
  if (!partyDraftDirty(draftParty.value, attempt)) return;
  if (saved.members.length !== attempt.members.length) return;
  const savedByKey = new Map(
    attempt.members.map((member, index) => [
      member.key,
      { saved: saved.members[index]!, attempt: member },
    ]),
  );
  for (const member of draftParty.value.members) {
    const entry = savedByKey.get(member.key);
    if (!entry) continue;
    member.id = entry.saved.id;
    if (typeof entry.saved.lastSpokeTurn === 'number') {
      member.lastSpokeTurn = entry.saved.lastSpokeTurn;
    }
    if (entry.attempt.name.trim() === member.name.trim()) {
      member.name = entry.saved.name;
    }
  }
}

async function save(): Promise<void> {
  if (!canSave.value) return;
  chat.clearPartyError();
  chat.clearError();
  savingAll.value = true;
  try {
    if (partyDraft.dirty.value) await partyDraft.save();
    if (settingsDraft.dirty.value) await settingsDraft.save();
  } finally {
    savingAll.value = false;
  }
}

/** Drop a draft's edits for what the chat store holds now. */
function adoptServer(draft: typeof partyDraft | typeof settingsDraft): void {
  draft.close({ discard: true });
  draft.ensureOpen();
}

function cancelDraft(): void {
  if (saving.value) return;
  chat.clearPartyError();
  chat.clearError();
  for (const draft of [partyDraft, settingsDraft]) {
    if (draft.stale.value) adoptServer(draft);
    else draft.discard();
  }
}

async function reload(): Promise<void> {
  if (reloading.value || saving.value) return;
  const id = chatId.value;
  if (!id) return;
  reloading.value = true;
  chat.clearError();
  await chat.loadParty(id);
  if (chatId.value === id) await chat.resyncChat();
  reloading.value = false;
  if (chatId.value !== id || chat.partyError || chat.error) return;
  adoptServer(partyDraft);
  adoptServer(settingsDraft);
  clearComposerInputs();
}

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('characters');
});
</script>

<template>
  <UForm data-party-panel class="flex min-w-0 flex-col" @submit="save">
    <template v-if="viewState === 'ready'">
      <div class="flex min-w-0 flex-col gap-4 p-3">
        <section :aria-labelledby="`${uid}-roster`" class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-3">
          <h3 :id="`${uid}-roster`" class="col-span-full text-sm font-semibold text-highlighted">Roster</h3>

          <!-- Several members at once; one member has the button on its card -->
          <div
            v-if="askItems.length > 1"
            data-party-ask
            class="col-span-full flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-elevated px-3 py-2"
          >
            <UCheckboxGroup
              v-model="picked"
              data-party-ask-members
              :items="askItems"
              orientation="horizontal"
              aria-label="Who replies now"
              :ui="{ fieldset: 'flex-wrap gap-x-4 gap-y-1' }"
              class="min-w-0"
            />
            <UButton
              data-party-ask-reply
              :label="pickedMembers.length > 1 ? 'Reply now together' : 'Reply now'"
              :icon="icons.messagesSquare"
              color="primary"
              variant="soft"
              size="sm"
              class="touch-target ms-auto shrink-0"
              :disabled="!canAsk || pickedMembers.length === 0"
              :title="askBlockedReason || (pickedMembers.length === 0 ? 'Pick who replies first' : 'Lets them reply to the story as it stands, muted or not')"
              @click="askForReply(pickedMembers)"
            />
          </div>
          <p v-if="askError" data-party-ask-error class="col-span-full text-meta text-error" role="alert">
            {{ askError }}
          </p>

          <!-- User / persona row -->
          <UCard
            data-party-user
            :ui="{ body: 'flex min-w-0 flex-col gap-3 p-3 sm:p-3' }"
            class="min-w-0"
          >
            <div class="flex min-w-0 items-start gap-2">
              <span
                data-party-avatar
                class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated text-xs font-semibold text-highlighted"
                aria-hidden="true"
              >
                {{ userInitials }}
              </span>
              <div data-party-user-identity class="flex min-w-0 flex-1 flex-col gap-1">
                <span class="min-w-0 break-words text-sm font-medium text-highlighted">
                  User / persona
                </span>
                <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <UBadge label="User" size="sm" color="neutral" variant="subtle" />
                  <span data-party-user-role class="min-w-0 break-words text-meta text-muted">
                    {{ userCharacterText }}
                  </span>
                </div>
              </div>
            </div>

            <FormField
              label="Your name"
              name="party-user-name"
              help="What the story calls you. Empty takes the name of the persona below."
            >
              <UInput
                data-party-user-name
                :model-value="draftParty.user.name"
                placeholder="User name"
                class="w-full"
                @update:model-value="setUserName"
              />
            </FormField>

            <FormField label="Your persona" help="The character you play. The AI gets their description." name="party-user-character">
              <USelectMenu
                data-party-user-character
                value-key="value"
                :items="userCharacterItems"
                :model-value="characterSelectValue(draftParty.user.characterId)"
                :loading="collections.loading.characters && !collections.loaded.characters"
                class="w-full"
                @update:model-value="setUserCharacter"
              />
            </FormField>
          </UCard>

          <!-- LLM member cards -->
          <UCard
            v-for="(member, memberIndex) in draftParty.members"
            :key="member.key"
            data-party-member
            :data-member-id="member.id"
            :data-member-key="member.key"
            :ui="{ body: 'flex min-w-0 flex-col gap-3 p-3 sm:p-3' }"
            class="min-w-0"
          >
            <div data-party-member-header class="flex min-w-0 flex-wrap items-start gap-2">
              <span
                data-party-avatar
                class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated text-xs font-semibold text-highlighted"
                aria-hidden="true"
              >
                {{ memberInitials(member) }}
              </span>
              <div
                data-party-member-identity
                class="flex min-w-28 flex-1 flex-col gap-1"
              >
                <span
                  data-party-member-label
                  class="min-w-0 break-words text-sm font-medium text-highlighted"
                >
                  {{ memberDisplayLabel(member) }}
                </span>
                <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <UBadge label="LLM member" size="sm" color="neutral" variant="subtle" />
                  <span data-party-member-role class="min-w-0 break-words text-meta text-muted">
                    {{ memberCharacterText(member) }}
                  </span>
                </div>
              </div>
              <div data-party-member-actions class="ms-auto flex shrink-0 flex-wrap items-center gap-0.5">
                <UButton
                  data-party-member-up
                  :icon="icons.chevronUp"
                  color="neutral"
                  variant="ghost"
                  square
                  size="xs"
                  class="hit-target size-8 shrink-0"
                  :disabled="memberIndex === 0"
                  :aria-label="`Move ${memberDisplayLabel(member)} up`"
                  :title="`Move ${memberDisplayLabel(member)} up`"
                  @click="moveMember(memberIndex, -1)"
                />
                <UButton
                  data-party-member-down
                  :icon="icons.chevronDown"
                  color="neutral"
                  variant="ghost"
                  square
                  size="xs"
                  class="hit-target size-8 shrink-0"
                  :disabled="memberIndex === draftParty.members.length - 1"
                  :aria-label="`Move ${memberDisplayLabel(member)} down`"
                  :title="`Move ${memberDisplayLabel(member)} down`"
                  @click="moveMember(memberIndex, 1)"
                />
                <UButton
                  data-party-member-remove
                  :icon="icons.trash"
                  color="error"
                  variant="ghost"
                  square
                  size="xs"
                  class="hit-target size-8 shrink-0"
                  :aria-label="`Remove ${memberDisplayLabel(member)}`"
                  :title="`Remove ${memberDisplayLabel(member)}`"
                  @click="removeMember(memberIndex)"
                />
              </div>
            </div>

            <FormField
              label="Name"
              :name="`party-member-${member.key}-name`"
              help="Blank resolves from the character sheet when one is selected."
            >
              <UInput
                data-party-member-name
                :model-value="member.name"
                placeholder="Member name"
                class="w-full"
                @update:model-value="setMemberName(member, $event)"
              />
            </FormField>

            <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
              <UButton
                data-party-member-ask
                label="Reply now"
                :icon="icons.messageSquare"
                color="primary"
                variant="soft"
                size="sm"
                class="touch-target shrink-0"
                :disabled="!canAsk || !member.id"
                :aria-label="`Reply now: ${memberDisplayLabel(member)}`"
                :title="!member.id ? 'Save the party first' : askBlockedReason || 'Replies to the story as it stands, muted or not'"
                @click="askForReply([member.id])"
              />
              <WithHelp
                label="Replies automatically"
                :text="member.enabled ? 'Replies automatically' : 'Muted: stays in the story, replies only when you ask'"
              >
                <USwitch
                  data-party-member-enabled
                  :label="member.enabled ? 'Replies automatically' : 'Muted'"
                  aria-label="Replies automatically"
                  :checked-icon="icons.readAloud"
                  :unchecked-icon="icons.stopReading"
                  :model-value="member.enabled"
                  @update:model-value="setMemberEnabled(member, $event)"
                />
              </WithHelp>
              <WithHelp
                v-if="member.triggerMode === 'sticky'"
                label="In the scene"
                text="They reply every turn until they leave the scene."
              >
                <USwitch
                  data-party-member-present
                  label="In the scene"
                  :model-value="member.present"
                  @update:model-value="setMemberPresent(member, $event)"
                />
              </WithHelp>
            </div>

            <div class="flex min-w-0 flex-col gap-3">
              <FormField
                label="Character"
                help="The character sheet this member plays. The AI gets its description."
                :name="`party-member-${member.key}-character`"
              >
                <USelectMenu
                  data-party-member-character
                  value-key="value"
                  :items="memberCharacterItems(member)"
                  :model-value="characterSelectValue(member.characterId)"
                  :loading="collections.loading.characters && !collections.loaded.characters"
                  class="w-full"
                  @update:model-value="setMemberCharacter(member, $event)"
                />
              </FormField>

              <FormField
                label="Connection"
                :name="`party-member-${member.key}-connection`"
                :error="allErrors[`members.${member.key}.connectionId`]"
                help="Blank inherits the chat party connection."
              >
                <USelectMenu
                  data-party-member-connection
                  value-key="value"
                  :items="memberConnectionItems(member)"
                  :model-value="connectionSelectValue(member.connectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setMemberConnection(member, $event)"
                />
              </FormField>

              <FormField label="Speaks" help="When a trigger matches: this character answers that turn. Stays in the scene: once triggered they answer every turn until they leave." :name="`party-member-${member.key}-trigger-mode`">
                <USelect
                  data-party-member-trigger-mode
                  :items="PARTY_TRIGGER_MODE_OPTIONS"
                  :model-value="member.triggerMode"
                  class="w-full"
                  @update:model-value="setMemberTriggerMode(member, $event)"
                />
              </FormField>
            </div>

            <!-- Triggers editor -->
            <div data-party-triggers class="flex min-w-0 flex-col gap-2">
              <span class="text-sm font-medium text-highlighted">Triggers</span>
              <p class="text-meta text-muted">
                Any one of these brings the member in. With none, they answer every turn.
              </p>
              <ul v-if="member.triggers.length > 0" class="flex min-w-0 flex-col gap-2">
                <li
                  v-for="(token, triggerIndex) in member.triggers"
                  :key="triggerIndex"
                  data-party-trigger-token
                  :data-trigger-index="triggerIndex"
                  class="flex min-w-0 flex-col gap-1"
                >
                  <div class="flex min-w-0 items-center gap-1">
                    <UInput
                      data-party-trigger-value
                      :model-value="token"
                      :aria-label="`Trigger ${triggerIndex + 1} for ${memberDisplayLabel(member)}`"
                      placeholder="Trigger token"
                      class="min-w-0 flex-1"
                      @update:model-value="setTriggerValue(member, triggerIndex, $event)"
                    />
                    <UButton
                      data-party-trigger-remove
                      :icon="icons.close"
                      color="neutral"
                      variant="ghost"
                      square
                      size="sm"
                      class="touch-target touch-square"
                      :aria-label="`Remove trigger ${triggerIndex + 1} for ${memberDisplayLabel(member)}`"
                      :title="`Remove trigger ${triggerIndex + 1} for ${memberDisplayLabel(member)}`"
                      @click="removeTrigger(member, triggerIndex)"
                    />
                  </div>
                  <p
                    v-if="allErrors[`members.${member.key}.triggers.${triggerIndex}`]"
                    data-party-trigger-error
                    class="text-meta text-error"
                    role="alert"
                  >
                    {{ allErrors[`members.${member.key}.triggers.${triggerIndex}`] }}
                  </p>
                </li>
              </ul>
              <p
                v-if="allErrors[`members.${member.key}.triggers`]"
                data-party-trigger-count-error
                class="text-meta text-error"
                role="alert"
              >
                {{ allErrors[`members.${member.key}.triggers`] }}
              </p>

              <div class="flex min-w-0 items-center gap-1">
                <UInput
                  data-party-trigger-input
                  :model-value="triggerInput(member)"
                  :aria-label="`New trigger for ${memberDisplayLabel(member)}`"
                  placeholder="e.g. keyword:sword, magic"
                  class="min-w-0 flex-1"
                  @update:model-value="setTriggerInput(member, $event)"
                  @keydown.enter="onTriggerEnter(member, $event)"
                />
                <UButton
                  data-party-trigger-add
                  label="Add"
                  color="neutral"
                  variant="outline"
                  :disabled="triggerInput(member).trim().length === 0"
                  @click="addRawTrigger(member)"
                />
              </div>

              <div
                data-party-trigger-helper
                class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-2"
              >
                <span class="text-meta font-medium text-muted">Quick add</span>
                <div class="flex flex-wrap gap-1">
                  <UButton
                    data-party-quick="always"
                    label="Always"
                    size="xs"
                    color="neutral"
                    variant="soft"
                    @click="addTriggerToken(member, 'always')"
                  />
                  <UButton
                    data-party-quick="keyword"
                    label="Keyword"
                    size="xs"
                    color="neutral"
                    :variant="quickMode(member) === 'keyword' ? 'solid' : 'soft'"
                    @click="setQuickMode(member, 'keyword')"
                  />
                  <UButton
                    data-party-quick="turn"
                    label="Turn cadence"
                    size="xs"
                    color="neutral"
                    :variant="quickMode(member) === 'turn' ? 'solid' : 'soft'"
                    @click="setQuickMode(member, 'turn')"
                  />
                  <UButton
                    data-party-quick="probability"
                    label="Probability"
                    size="xs"
                    color="neutral"
                    :variant="quickMode(member) === 'probability' ? 'solid' : 'soft'"
                    @click="setQuickMode(member, 'probability')"
                  />
                  <UButton
                    data-party-quick="toggle"
                    label="Toggle"
                    size="xs"
                    color="neutral"
                    :variant="quickMode(member) === 'toggle' ? 'solid' : 'soft'"
                    @click="setQuickMode(member, 'toggle')"
                  />
                </div>

                <div
                  v-if="quickMode(member) === 'keyword'"
                  class="flex min-w-0 flex-wrap items-center gap-1"
                >
                  <UInput
                    data-party-quick-keyword
                    :model-value="quickKeyword(member)"
                    :aria-label="`Keywords for ${memberDisplayLabel(member)}`"
                    placeholder="keywords, comma separated"
                    class="min-w-0 flex-1"
                    @update:model-value="setQuickKeyword(member, $event)"
                  />
                  <UButton
                    data-party-quick-add
                    label="Add keyword"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :disabled="quickKeyword(member).trim().length === 0"
                    @click="addKeywordQuick(member)"
                  />
                </div>
                <div
                  v-else-if="quickMode(member) === 'turn'"
                  class="flex min-w-0 flex-wrap items-center gap-1"
                >
                  <USelect
                    data-party-quick-turn-basis
                    :items="PARTY_TRIGGER_TURN_BASIS_OPTIONS"
                    :model-value="quickTurnBasis(member)"
                    class="w-32"
                    @update:model-value="setQuickTurnBasis(member, $event)"
                  />
                  <UInput
                    data-party-quick-turn-every
                    type="number"
                    min="1"
                    :model-value="quickTurnEvery(member)"
                    :aria-label="`Turn interval for ${memberDisplayLabel(member)}`"
                    placeholder="Every N"
                    class="w-20"
                    @update:model-value="setQuickTurnEvery(member, $event)"
                  />
                  <UButton
                    data-party-quick-add
                    label="Add turn cadence"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :disabled="quickTurnEvery(member).trim().length === 0"
                    @click="addTurnQuick(member)"
                  />
                </div>
                <div
                  v-else-if="quickMode(member) === 'probability'"
                  class="flex min-w-0 flex-wrap items-center gap-1"
                >
                  <UInput
                    data-party-quick-probability
                    :model-value="quickProbability(member)"
                    :aria-label="`Probability for ${memberDisplayLabel(member)}`"
                    placeholder="Chance 0-1"
                    class="min-w-0 flex-1"
                    @update:model-value="setQuickProbability(member, $event)"
                  />
                  <UButton
                    data-party-quick-add
                    label="Add probability"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :disabled="quickProbability(member).trim().length === 0"
                    @click="addProbabilityQuick(member)"
                  />
                </div>
                <div
                  v-else-if="quickMode(member) === 'toggle'"
                  class="flex min-w-0 flex-col gap-1"
                >
                  <div class="flex min-w-0 flex-wrap items-center gap-1">
                    <USelect
                      data-party-quick-toggle
                      :items="quickToggleItems(member)"
                      :model-value="quickToggleName(member)"
                      placeholder="Declared toggle"
                      :disabled="quickToggleItems(member).length === 0"
                      class="min-w-0 flex-1"
                      @update:model-value="setQuickToggleName(member, $event)"
                    />
                    <UButton
                      data-party-quick-add
                      label="Add toggle trigger"
                      size="xs"
                      color="neutral"
                      variant="outline"
                      :disabled="quickToggleName(member).length === 0"
                      @click="addToggleQuick(member)"
                    />
                  </div>
                  <p v-if="quickToggleItems(member).length === 0" class="text-meta text-muted">
                    Declare a toggle first.
                  </p>
                </div>
              </div>
            </div>

            <!-- Toggles -->
            <div data-party-toggles class="flex min-w-0 flex-col gap-2">
              <span class="text-sm font-medium text-highlighted">Toggles</span>
              <p class="text-meta text-muted">
                Toggle names must be non-empty and unique; toggle state seeds each declared toggle
                and removed toggles drop their state.
              </p>
              <p v-if="member.toggles.length === 0" class="text-meta text-muted">
                No toggles declared.
              </p>
              <div
                v-for="toggle in member.toggles"
                :key="toggle.key"
                data-party-toggle
                :data-toggle-key="toggle.key"
                class="flex min-w-0 flex-col gap-1"
              >
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                  <UInput
                    data-party-toggle-name
                    :model-value="toggle.name"
                    :aria-label="`Toggle name for ${memberDisplayLabel(member)}`"
                    placeholder="Toggle name"
                    class="min-w-0 flex-1"
                    @update:model-value="setToggleName(member, toggle, $event)"
                  />
                  <USwitch
                    data-party-toggle-state
                    :label="toggleStateLabel(toggle)"
                    :model-value="toggle.state"
                    @update:model-value="setToggleState(member, toggle, $event)"
                  />
                  <UButton
                    data-party-toggle-remove
                    :icon="icons.close"
                    color="neutral"
                    variant="ghost"
                    square
                    size="sm"
                    class="touch-target touch-square"
                    :aria-label="`Remove toggle ${toggle.name.trim() || 'unnamed'}`"
                    :title="`Remove toggle ${toggle.name.trim() || 'unnamed'}`"
                    @click="removeToggle(member, toggle)"
                  />
                </div>
                <p
                  v-if="allErrors[`members.${member.key}.toggles.${toggle.key}`]"
                  data-party-toggle-error
                  class="text-meta text-error"
                  role="alert"
                >
                  {{ allErrors[`members.${member.key}.toggles.${toggle.key}`] }}
                </p>
              </div>
              <UButton
                data-party-toggle-add
                label="Add toggle"
                :icon="icons.plus"
                size="sm"
                color="neutral"
                variant="outline"
                class="self-start"
                @click="addToggle(member)"
              />
            </div>

            <!-- Overrides -->
            <div data-party-overrides class="flex min-w-0 flex-col gap-2">
              <span class="text-sm font-medium text-highlighted">Only for this member</span>
              <FormField
                label="Connection for their replies" help="A model of their own for what they say. Goes before the connection above."
                :name="`party-member-${member.key}-override-response`"
                :error="allErrors[`members.${member.key}.overrides.responseConnectionId`]"
              >
                <USelectMenu
                  data-party-override-response
                  value-key="value"
                  :items="responseOverrideItems(member)"
                  :model-value="connectionSelectValue(member.overrides.responseConnectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setOverrideResponse(member, $event)"
                />
              </FormField>
              <FormField
                label="Connection for reactions to them" help="Used when the world answers this character alone."
                :name="`party-member-${member.key}-override-generation`"
                :error="allErrors[`members.${member.key}.overrides.generationConnectionId`]"
              >
                <USelectMenu
                  data-party-override-generation
                  value-key="value"
                  :items="generationOverrideItems(member)"
                  :model-value="connectionSelectValue(member.overrides.generationConnectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setOverrideGeneration(member, $event)"
                />
              </FormField>
              <FormField
                label="Extra instructions"
                :name="`party-member-${member.key}-override-instruction`"
                help="Added to the party instructions, for this member only."
              >
                <UTextarea
                  data-party-override-instruction
                  :model-value="member.overrides.instructionAppend"
                  :rows="3"
                  placeholder="Additional instructions"
                  class="w-full"
                  @update:model-value="setOverrideInstruction(member, $event)"
                />
              </FormField>
            </div>
          </UCard>

          <PanelEmpty
            v-if="draftParty.members.length === 0"
            data-party-empty
            class="order-last col-span-full"
            :icon="icons.users"
            title="Party"
            text="Nobody has joined yet. Add a character and the AI plays them beside the story, each with their own turn."
          />

          <!-- Add member (characters not already in the roster) -->
          <UCard
            data-party-add
            :ui="{ body: 'flex min-w-0 flex-col gap-2 p-3 sm:p-3' }"
            class="min-w-0 border-dashed"
          >
            <span class="text-sm font-medium text-highlighted">Add member</span>
            <FormField
              label="Character"
              name="party-add-character"
              :help="
                collections.loaded.characters && addCharacterItems.length === 0
                  ? 'No characters are available to add.'
                  : 'Only characters not already in the roster are offered.'
              "
            >
              <USelectMenu
                data-party-add-character
                value-key="value"
                :items="addCharacterItems"
                :model-value="addCharacterId"
                placeholder="Select a character"
                :loading="collections.loading.characters && !collections.loaded.characters"
                :disabled="addCharacterItems.length === 0"
                class="w-full"
                @update:model-value="setAddCharacter"
              />
            </FormField>
            <UAlert
              v-if="charactersError"
              data-party-characters-error
              color="warning"
              variant="subtle"
              title="Characters unavailable"
              :description="charactersError"
              role="alert"
            >
              <template #actions>
                <UButton
                  label="Retry"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :loading="collections.loading.characters"
                  @click="collections.refresh('characters')"
                />
              </template>
            </UAlert>
            <UButton
              data-party-add-member
              label="Add member"
              :icon="icons.plus"
              color="neutral"
              variant="outline"
              :disabled="!selectedAddCharacter"
              class="self-start"
              @click="addMemberFromSelection"
            />
          </UCard>

          <PartyUniverseCharacters
            :universe-id="universeId"
            :member-names="memberCharacterNames"
            :disabled="saving"
            @add="addUniverseMembers"
          />
        </section>

        <section aria-label="Party settings" data-party-settings class="flex min-w-0 flex-col gap-3">
          <div class="flex flex-col gap-1">
            <USwitch
              data-party-settings-enabled
              label="Party takes part"
              :model-value="draftSettings.enabled"
              @update:model-value="setSettingsEnabled($event)"
            />
            <p class="text-meta text-muted">
              Off keeps the members but nobody of the party speaks by itself. Reply now still works.
            </p>
          </div>

          <FormSection
            title="Party settings"
            name="party-settings"
            closed
            :summary="settingsSummary"
            :changed="settingsUnsaved"
            changed-label="Unsaved"
            body-class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-3"
          >
            <FormField
              label="Who replies"
              name="party-order"
              help="All: every member who is due this turn, in the order of the list or shuffled each turn. One per turn: only the one who has waited longest."
            >
              <USelect
                data-party-order
                :items="PARTY_ORDER_OPTIONS"
                :model-value="draftParty.order"
                class="w-full"
                @update:model-value="setOrder($event)"
              />
            </FormField>

            <FormField
              label="Generation"
              name="party-response-mode"
              help="Individual writes each member on their own, which costs more. Parallel: all at the same time, without seeing each other's reply of this turn; a connection limited to one call still goes in order. Sequential: one after another, each seeing the replies before; you wait longer. Single consolidated: one generation, after the main reply, writes all members."
            >
              <USelect
                data-party-response-mode
                :items="PARTY_RESPONSE_MODE_OPTIONS"
                :model-value="draftParty.responseMode"
                class="w-full"
                @update:model-value="setResponseMode($event)"
              />
            </FormField>

            <FormField label="World reacts" help="What happens after the party spoke. Off: nothing. With your next message: the next reply takes it into account. Once for all, or to each: an extra reply right away." name="party-universe-reaction">
              <USelect
                data-party-universe-reaction
                :items="PARTY_UNIVERSE_REACTION_OPTIONS"
                :model-value="draftParty.universeReaction"
                class="w-full"
                @update:model-value="setUniverseReaction($event)"
              />
            </FormField>

            <div data-party-settings-connections class="col-span-full flex min-w-0 flex-col gap-3">
              <h4 class="text-sm font-medium text-highlighted">Party connections</h4>
              <UAlert
                v-if="settings.error"
                data-party-connections-error
                color="warning"
                variant="subtle"
                title="Connections unavailable"
                :description="settings.error.message"
                role="alert"
              >
                <template #actions>
                  <UButton
                    label="Retry"
                    size="xs"
                    color="neutral"
                    variant="outline"
                    :loading="settings.loading"
                    @click="settings.refresh()"
                  />
                </template>
              </UAlert>
              <FormField
                label="For individual replies"
                name="party-response-connection"
                :error="allErrors['settings.responseConnectionId']"
                help="The model that writes one member at a time, parallel or sequential, and Reply now."
              >
                <USelectMenu
                  data-party-response-connection
                  value-key="value"
                  :items="settingsResponseConnectionItems"
                  :model-value="connectionSelectValue(draftSettings.responseConnectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setSettingsResponseConnection($event)"
                />
              </FormField>
              <FormField
                label="For consolidated replies and reactions"
                name="party-generation-connection"
                :error="allErrors['settings.generationConnectionId']"
                help="The model that writes the whole party at once, and the world reacting to them."
              >
                <USelectMenu
                  data-party-generation-connection
                  value-key="value"
                  :items="settingsGenerationConnectionItems"
                  :model-value="connectionSelectValue(draftSettings.generationConnectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setSettingsGenerationConnection($event)"
                />
              </FormField>
            </div>
          </FormSection>
        </section>
      </div>

      <Teleport :to="footerTarget" :disabled="!teleportFooter">
        <FormFooter
          data-party-footer
          :class="teleportFooter ? 'shrink-0' : 'sticky bottom-0 z-10'"
          :dirty="dirty"
          :saving="saving"
          :save-disabled="!canSave"
          :error="footerError"
          @save="save"
          @cancel="cancelDraft"
        >
          <template v-if="footerError" #actions>
            <UButton
              data-party-reload
              label="Reload"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="reloading"
              :disabled="reloading || saving"
              @click="reload"
            />
          </template>
        </FormFooter>
      </Teleport>
    </template>

    <div v-else-if="viewState === 'unavailable'" class="p-3">
      <UAlert
        data-party-unavailable
        color="warning"
        variant="subtle"
        title="Party unavailable"
        description="No chat is selected for the party panel."
        role="status"
      />
    </div>

    <div
      v-else-if="viewState === 'loading'"
      data-party-loading
      class="flex flex-col gap-2 p-3"
      aria-busy="true"
      aria-live="polite"
    >
      <USkeleton class="h-4 w-1/3" />
      <USkeleton class="h-20 w-full" />
      <USkeleton class="h-20 w-full" />
      <USkeleton class="h-4 w-1/2" />
    </div>

    <div v-else class="p-3">
      <UAlert
        data-party-error
        color="error"
        variant="subtle"
        :title="effectivePartyError?.message ?? 'Party roster unavailable'"
        :description="errorMeta(effectivePartyError) || undefined"
        role="alert"
      >
        <template #actions>
          <UButton
            data-party-reload
            label="Reload"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="reloading || chat.partyLoading"
            :disabled="reloading || saving"
            @click="reload"
          />
        </template>
      </UAlert>
    </div>
  </UForm>
</template>
