<script setup lang="ts">
// `chat.party` surface body: roster (user + LLM members) and party settings in
// one form with one sticky footer Save. The roster is read from the chat
// store's `party` record mirror and persisted as a whole-roster PUT with
// aggregate expected_revision CAS; chat-level party keys (`party.enabled`,
// `party.response_connection_id`, `party.generation_connection_id`) are edited
// here as a matching chat-settings PATCH/clear. The server owns selection and
// triggers; this panel never opens or advances turns. Pure model/validation
// lives in `party-helpers.ts`.
import { computed, onMounted, reactive, ref, useId, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { usePanelSurfaceActive } from '@/composables/panel-surface-active';
import { isInteractiveTarget, shortcutBlocked } from '@/app/hotkeys';
import type { ChatSettings, Party, Sheet } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import type { SurfaceContext } from '@/surfaces/types';
import { toUiError, useChatStore, useCollectionsStore, useSettingsStore } from '@/stores';
import { cloneValue } from '@/stores/helpers';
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
  initialsForName,
  partyDraftDirty,
  partyRevision,
  partySettingsDirty,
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

// --- Draft / baseline state ------------------------------------------------

const baselineParty = ref<PartyDraft>(emptyPartyDraft());
const baselinePartyRevision = ref(0);
const draftParty = ref<PartyDraft>(emptyPartyDraft());
const baselineSettings = ref<PartySettingsDraft>(emptyPartySettingsDraft());
const draftSettings = ref<PartySettingsDraft>(emptyPartySettingsDraft());
const baselineSettingsRevision = ref(0);
const knownSettingsRevision = ref(0);

const saving = ref(false);
const reloading = ref(false);
const localPartySaveError = ref<UiError | null>(null);
const settingsSaveError = ref<UiError | null>(null);

function settingsRevisionOf(snapshot: ChatSettings | null | undefined): number {
  const revision = snapshot?.revision;
  if (typeof revision !== 'number' || !Number.isFinite(revision)) return 0;
  return Math.max(0, Math.trunc(revision));
}

function snapshotError(err: UiError | null | undefined, fallbackMessage: string): UiError {
  const base: Partial<UiError> = err ?? {};
  const message =
    typeof err?.message === 'string' && err.message.trim().length > 0 ? err.message : fallbackMessage;
  const code = typeof err?.code === 'string' && err.code.length > 0 ? err.code : 'error';
  return { ...base, message, code };
}

function errorMeta(err: UiError | null): string {
  if (!err) return '';
  const parts: string[] = [];
  if (err.requestId) parts.push(`Request ID: ${err.requestId}`);
  if (err.code) parts.push(`Code: ${err.code}`);
  return parts.join(' - ');
}

const effectivePartyError = computed<UiError | null>(
  () => localPartySaveError.value ?? chat.partyError ?? null,
);

const viewState = computed<PartyViewState>(() => {
  if (!chatId.value) return 'unavailable';
  if (chat.party) return 'ready';
  if (effectivePartyError.value) return 'error';
  if (chat.partyLoading || !chat.partyLoaded) return 'loading';
  return 'error';
});

// --- Dirty / validation ----------------------------------------------------

const partyDirty = computed(() => partyDraftDirty(draftParty.value, baselineParty.value));
const settingsDirty = computed(() => partySettingsDirty(draftSettings.value, baselineSettings.value));
const dirty = computed(() => partyDirty.value || settingsDirty.value);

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
    'Inherit profile party response role',
    draftSettings.value.responseConnectionId,
  ),
);
const settingsGenerationConnectionItems = computed(() =>
  connectionSelectItems(
    settings.chatConnections,
    'Inherit profile party generation role',
    draftSettings.value.generationConnectionId,
  ),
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
  if (name) return initialsForName(name);
  const character = characterFor(draftParty.value.user.characterId);
  return initialsForName(character ? characterLabel(character) : '');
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
  if (name) return initialsForName(name);
  const character = characterFor(member.characterId);
  return initialsForName(character ? characterLabel(character) : '');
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

let newMemberSeq = 0;
let newToggleSeq = 0;

function clearRecord(map: Record<string, unknown>): void {
  for (const key of Object.keys(map)) delete map[key];
}

function clearComposerInputs(): void {
  addCharacterId.value = '';
  newMemberSeq = 0;
  newToggleSeq = 0;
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

// --- Server adoption -------------------------------------------------------

function storeChatMatchesSelection(): boolean {
  return !chat.activeChatId || chat.activeChatId === chatId.value;
}

function applyPartySnapshot(force = false): void {
  const party = chat.party;
  if (!party) return;
  if (!force && !storeChatMatchesSelection()) return;
  const revision = partyRevision(party);
  // Ignore a stale mirror snapshot (e.g. an observable echo behind a save echo).
  if (!force && revision < baselinePartyRevision.value) return;
  if (saving.value && !force) return;
  if (!force && partyDraftDirty(draftParty.value, baselineParty.value)) return;
  const next = buildPartyDraft(party);
  baselineParty.value = next;
  baselinePartyRevision.value = revision;
  draftParty.value = cloneValue(next);
}

function applySettingsSnapshot(force = false): void {
  const snapshot = chat.settings;
  if (!snapshot) return;
  if (!force && !storeChatMatchesSelection()) return;
  const revision = settingsRevisionOf(snapshot);
  knownSettingsRevision.value = Math.max(knownSettingsRevision.value, revision);
  if (!force && revision < baselineSettingsRevision.value) return;
  if (saving.value && !force) return;
  if (!force && partySettingsDirty(draftSettings.value, baselineSettings.value)) return;
  const next = buildPartySettingsDraft(snapshot);
  baselineSettings.value = next;
  baselineSettingsRevision.value = revision;
  draftSettings.value = { ...next };
}

function resetDraftState(): void {
  baselineParty.value = emptyPartyDraft();
  baselinePartyRevision.value = 0;
  draftParty.value = emptyPartyDraft();
  baselineSettings.value = emptyPartySettingsDraft();
  draftSettings.value = emptyPartySettingsDraft();
  baselineSettingsRevision.value = 0;
  knownSettingsRevision.value = 0;
  localPartySaveError.value = null;
  settingsSaveError.value = null;
  clearComposerInputs();
}

// Selection-driven reload: reset local drafts when the selected chat changes,
// reload the party for the selected chat, and adopt clean server snapshots.
let loadedChatId = '';
watch(
  () => [props.context?.chatId ?? '', chat.activeChatId ?? ''] as const,
  () => {
    const id = chatId.value;
    if (id !== loadedChatId) {
      loadedChatId = id;
      resetDraftState();
    }
    if (!id) return;
    void chat.loadParty(id);
    applyPartySnapshot(false);
    applySettingsSnapshot(false);
  },
  { immediate: true },
);

watch(
  () => chat.party,
  (party) => {
    if (party) applyPartySnapshot(false);
  },
  { immediate: true },
);

watch(
  () => chat.settings,
  () => {
    applySettingsSnapshot(false);
  },
  { immediate: true },
);

// --- Edit mutators ---------------------------------------------------------

function touchEdit(): void {
  localPartySaveError.value = null;
  settingsSaveError.value = null;
}

function setUserName(value: unknown): void {
  draftParty.value.user.name = toText(value);
  touchEdit();
}

function setUserCharacter(value: unknown): void {
  draftParty.value.user.characterId = characterValueFromSelect(value);
  touchEdit();
}

function setOrder(value: unknown): void {
  if (value !== 'roster' && value !== 'random') return;
  const next: PartyOrderMode = value;
  if (draftParty.value.order === next) return;
  draftParty.value.order = next;
  touchEdit();
}

function setResponseMode(value: unknown): void {
  if (value !== 'individual' && value !== 'individual-turn' && value !== 'grouped') return;
  const next: PartyResponseMode = value;
  if (draftParty.value.responseMode === next) return;
  draftParty.value.responseMode = next;
  touchEdit();
}

function setUniverseReaction(value: unknown): void {
  if (value !== 'off' && value !== 'user' && value !== 'grouped' && value !== 'individual') return;
  const next: PartyUniverseReaction = value;
  if (draftParty.value.universeReaction === next) return;
  draftParty.value.universeReaction = next;
  touchEdit();
}

function setSettingsEnabled(value: unknown): void {
  draftSettings.value.enabled = value === true;
  touchEdit();
}

function setSettingsResponseConnection(value: unknown): void {
  draftSettings.value.responseConnectionId = connectionValueFromSelect(value);
  touchEdit();
}

function setSettingsGenerationConnection(value: unknown): void {
  draftSettings.value.generationConnectionId = connectionValueFromSelect(value);
  touchEdit();
}

function setMemberName(member: PartyDraftMember, value: unknown): void {
  member.name = toText(value);
  touchEdit();
}

function setMemberCharacter(member: PartyDraftMember, value: unknown): void {
  member.characterId = characterValueFromSelect(value);
  touchEdit();
}

function setMemberConnection(member: PartyDraftMember, value: unknown): void {
  member.connectionId = connectionValueFromSelect(value);
  touchEdit();
}

function setMemberEnabled(member: PartyDraftMember, value: unknown): void {
  member.enabled = value === true;
  touchEdit();
}

function setMemberPresent(member: PartyDraftMember, value: unknown): void {
  member.present = value === true;
  touchEdit();
}

function setMemberTriggerMode(member: PartyDraftMember, value: unknown): void {
  if (value !== 'normal' && value !== 'sticky') return;
  const next: PartyTriggerMode = value;
  if (member.triggerMode === next) return;
  member.triggerMode = next;
  touchEdit();
}

function setOverrideResponse(member: PartyDraftMember, value: unknown): void {
  member.overrides.responseConnectionId = connectionValueFromSelect(value);
  touchEdit();
}

function setOverrideGeneration(member: PartyDraftMember, value: unknown): void {
  member.overrides.generationConnectionId = connectionValueFromSelect(value);
  touchEdit();
}

function setOverrideInstruction(member: PartyDraftMember, value: unknown): void {
  member.overrides.instructionAppend = toText(value);
  touchEdit();
}

// --- Roster editing (draft-only until Save) ---------------------------------

function setAddCharacter(value: unknown): void {
  addCharacterId.value = typeof value === 'string' ? value : '';
}

function addMemberFromSelection(): void {
  const character = selectedAddCharacter.value;
  if (!character) return;
  newMemberSeq += 1;
  draftParty.value.members.push(
    createMemberFromCharacter(character, `new-member:${newMemberSeq}`),
  );
  addCharacterId.value = '';
  touchEdit();
}

function removeMember(index: number): void {
  if (index < 0 || index >= draftParty.value.members.length) return;
  draftParty.value.members.splice(index, 1);
  touchEdit();
}

function moveMember(index: number, delta: -1 | 1): void {
  const members = draftParty.value.members;
  const target = index + delta;
  if (index < 0 || index >= members.length || target < 0 || target >= members.length) return;
  const moved = members.splice(index, 1)[0];
  if (!moved) return;
  members.splice(target, 0, moved);
  touchEdit();
}

// --- Triggers --------------------------------------------------------------

function addTriggerToken(member: PartyDraftMember, token: string): void {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed) return;
  member.triggers.push(trimmed);
  touchEdit();
}

function setTriggerValue(member: PartyDraftMember, index: number, value: unknown): void {
  if (index < 0 || index >= member.triggers.length) return;
  member.triggers[index] = toText(value);
  touchEdit();
}

function removeTrigger(member: PartyDraftMember, index: number): void {
  if (index < 0 || index >= member.triggers.length) return;
  member.triggers.splice(index, 1);
  touchEdit();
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
  newToggleSeq += 1;
  member.toggles.push({
    key: `new-toggle:${newToggleSeq}`,
    name: '',
    defaultActive: false,
    state: false,
  });
  touchEdit();
}

function setToggleName(member: PartyDraftMember, toggle: PartyDraftToggle, value: unknown): void {
  toggle.name = toText(value);
  touchEdit();
}

function setToggleState(
  member: PartyDraftMember,
  toggle: PartyDraftToggle,
  value: unknown,
): void {
  toggle.state = value === true;
  touchEdit();
}

function removeToggle(member: PartyDraftMember, toggle: PartyDraftToggle): void {
  const index = member.toggles.indexOf(toggle);
  if (index < 0) return;
  member.toggles.splice(index, 1);
  touchEdit();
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

function adoptPartyEcho(echo: Party, attempt: PartyDraft): void {
  const echoDraft = buildEchoPartyDraft(echo, attempt);
  baselineParty.value = echoDraft;
  baselinePartyRevision.value = partyRevision(echo);
  if (!partyDraftDirty(draftParty.value, attempt)) {
    draftParty.value = cloneValue(echoDraft);
    return;
  }
  // Edits arrived while the save was in flight: keep them, but adopt the
  // server-assigned ids and flow state so a follow-up save updates in place.
  const savedByKey = new Map<string, { saved: PartyDraftMember; attempt: PartyDraftMember }>();
  if (echoDraft.members.length === attempt.members.length) {
    attempt.members.forEach((attemptMember, index) => {
      const saved = echoDraft.members[index];
      if (saved) savedByKey.set(attemptMember.key, { saved, attempt: attemptMember });
    });
  }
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

function adoptSettingsEcho(echo: ChatSettings, attempt: PartySettingsDraft): void {
  const next = buildPartySettingsDraft(echo);
  const revision = settingsRevisionOf(echo);
  baselineSettings.value = next;
  baselineSettingsRevision.value = revision;
  knownSettingsRevision.value = Math.max(knownSettingsRevision.value, revision);
  if (!partySettingsDirty(draftSettings.value, attempt)) {
    draftSettings.value = { ...next };
  }
}

async function save(): Promise<void> {
  if (saving.value || reloading.value) return;
  const id = chatId.value;
  if (!id || !chat.party || hasErrors.value) return;
  const partyAttempt = partyDirty.value ? cloneValue(draftParty.value) : null;
  const settingsAttempt = settingsDirty.value ? cloneValue(draftSettings.value) : null;
  if (!partyAttempt && !settingsAttempt) return;
  saving.value = true;
  localPartySaveError.value = null;
  settingsSaveError.value = null;
  chat.clearPartyError();
  chat.clearError();
  try {
    if (partyAttempt) {
      const body = buildPartyPutBody(partyAttempt, baselinePartyRevision.value);
      try {
        const echo = await chat.updateParty(body);
        if (chatId.value === id) {
          if (echo) {
            adoptPartyEcho(echo, partyAttempt);
          } else if (!chat.partyError) {
            localPartySaveError.value = snapshotError(
              null,
              'Unable to save the party roster.',
            );
          }
        }
      } catch (err) {
        if (chatId.value === id) {
          localPartySaveError.value = snapshotError(
            toUiError(err),
            'Unable to save the party roster.',
          );
        }
      }
    }
    if (settingsAttempt) {
      const plan = buildPartySettingsPatch(settingsAttempt, baselineSettings.value);
      if (plan.dirty) {
        const expectedRevision = chat.settings?.revision ?? knownSettingsRevision.value;
        try {
          const echo = await chat.updateSettings(plan.patch, {
            clear: plan.clear,
            expectedRevision,
          });
          if (chatId.value === id) {
            if (echo) {
              adoptSettingsEcho(echo, settingsAttempt);
            } else {
              settingsSaveError.value = snapshotError(
                chat.error ?? null,
                'Unable to save party settings.',
              );
              chat.clearError();
            }
          }
        } catch (err) {
          if (chatId.value === id) {
            settingsSaveError.value = snapshotError(
              toUiError(err),
              'Unable to save party settings.',
            );
          }
        }
      }
    }
  } finally {
    saving.value = false;
  }
}

function cancelDraft(): void {
  if (saving.value) return;
  draftParty.value = cloneValue(baselineParty.value);
  draftSettings.value = { ...baselineSettings.value };
  localPartySaveError.value = null;
  settingsSaveError.value = null;
  chat.clearPartyError();
  chat.clearError();
  // Adopt any newer server state that was held back while the draft was dirty.
  applyPartySnapshot(false);
  applySettingsSnapshot(false);
}

async function reload(): Promise<void> {
  if (reloading.value || saving.value) return;
  const id = chatId.value;
  if (!id) return;
  reloading.value = true;
  localPartySaveError.value = null;
  settingsSaveError.value = null;
  chat.clearPartyError();
  chat.clearError();
  try {
    await chat.loadParty(id);
    if (chatId.value === id) await chat.resyncChat();
    if (chatId.value !== id) return;
    applyPartySnapshot(true);
    applySettingsSnapshot(true);
    clearComposerInputs();
    if (chat.error) {
      settingsSaveError.value = snapshotError(
        chat.error,
        'Unable to reload party settings.',
      );
      chat.clearError();
    }
  } catch (err) {
    if (chatId.value === id) {
      localPartySaveError.value = snapshotError(toUiError(err), 'Unable to reload the party.');
    }
  } finally {
    reloading.value = false;
  }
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
        <UAlert
          v-if="effectivePartyError"
          data-party-error
          color="error"
          variant="subtle"
          :title="effectivePartyError.message"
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
              :loading="reloading"
              :disabled="reloading || saving"
              @click="reload"
            />
          </template>
        </UAlert>

        <UAlert
          v-if="settingsSaveError"
          data-party-settings-error
          color="error"
          variant="subtle"
          :title="settingsSaveError.message"
          :description="errorMeta(settingsSaveError) || undefined"
          role="alert"
        >
          <template v-if="!effectivePartyError" #actions>
            <UButton
              data-party-settings-reload
              label="Reload"
              size="xs"
              color="neutral"
              variant="outline"
              :loading="reloading"
              :disabled="reloading || saving"
              @click="reload"
            />
          </template>
        </UAlert>

        <section :aria-labelledby="`${uid}-roster`" class="flex min-w-0 flex-col gap-3">
          <h3 :id="`${uid}-roster`" class="text-sm font-semibold text-highlighted">Roster</h3>

          <!-- User / persona row -->
          <div
            data-party-user
            class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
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

            <UFormField
              label="Your name"
              name="party-user-name"
              help="Blank resolves from the selected persona character when one is set."
            >
              <UInput
                data-party-user-name
                :model-value="draftParty.user.name"
                placeholder="User name"
                class="w-full"
                @update:model-value="setUserName"
              />
            </UFormField>

            <UFormField label="Persona character" name="party-user-character">
              <USelect
                data-party-user-character
                :items="userCharacterItems"
                :model-value="characterSelectValue(draftParty.user.characterId)"
                :loading="collections.loading.characters && !collections.loaded.characters"
                class="w-full"
                @update:model-value="setUserCharacter"
              />
            </UFormField>
          </div>

          <!-- LLM member cards -->
          <div
            v-for="(member, memberIndex) in draftParty.members"
            :key="member.key"
            data-party-member
            :data-member-id="member.id"
            :data-member-key="member.key"
            class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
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
                  @click="removeMember(memberIndex)"
                />
              </div>
            </div>

            <UFormField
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
            </UFormField>

            <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
              <USwitch
                data-party-member-enabled
                label="Enabled"
                :model-value="member.enabled"
                @update:model-value="setMemberEnabled(member, $event)"
              />
              <USwitch
                data-party-member-present
                label="Present"
                :model-value="member.present"
                @update:model-value="setMemberPresent(member, $event)"
              />
            </div>
            <p class="text-meta text-muted">
              Sticky members marked present speak every turn until taken offstage; normal members
              fire through triggers and toggles.
            </p>

            <div class="flex min-w-0 flex-col gap-3">
              <UFormField
                label="Character"
                :name="`party-member-${member.key}-character`"
              >
                <USelect
                  data-party-member-character
                  :items="memberCharacterItems(member)"
                  :model-value="characterSelectValue(member.characterId)"
                  :loading="collections.loading.characters && !collections.loaded.characters"
                  class="w-full"
                  @update:model-value="setMemberCharacter(member, $event)"
                />
              </UFormField>

              <UFormField
                label="Connection"
                :name="`party-member-${member.key}-connection`"
                :error="allErrors[`members.${member.key}.connectionId`]"
                help="Blank inherits the chat party connection."
              >
                <USelect
                  data-party-member-connection
                  :items="memberConnectionItems(member)"
                  :model-value="connectionSelectValue(member.connectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setMemberConnection(member, $event)"
                />
              </UFormField>

              <UFormField label="Trigger mode" :name="`party-member-${member.key}-trigger-mode`">
                <USelect
                  data-party-member-trigger-mode
                  :items="PARTY_TRIGGER_MODE_OPTIONS"
                  :model-value="member.triggerMode"
                  class="w-full"
                  @update:model-value="setMemberTriggerMode(member, $event)"
                />
              </UFormField>
            </div>

            <!-- Triggers editor -->
            <div data-party-triggers class="flex min-w-0 flex-col gap-2">
              <span class="text-sm font-medium text-highlighted">Triggers</span>
              <p class="text-meta text-muted">
                Any matching trigger fires the member. No triggers and no toggles fires every turn.
                Grammar is checked here for guidance; the server is authoritative.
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
                      class="min-h-11 min-w-11"
                      :aria-label="`Remove trigger ${triggerIndex + 1} for ${memberDisplayLabel(member)}`"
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
                    class="min-h-11 min-w-11"
                    :aria-label="`Remove toggle ${toggle.name.trim() || 'unnamed'}`"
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
              <span class="text-sm font-medium text-highlighted">Overrides</span>
              <UFormField
                label="Response connection override"
                :name="`party-member-${member.key}-override-response`"
                :error="allErrors[`members.${member.key}.overrides.responseConnectionId`]"
              >
                <USelect
                  data-party-override-response
                  :items="responseOverrideItems(member)"
                  :model-value="connectionSelectValue(member.overrides.responseConnectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setOverrideResponse(member, $event)"
                />
              </UFormField>
              <UFormField
                label="Generation connection override"
                :name="`party-member-${member.key}-override-generation`"
                :error="allErrors[`members.${member.key}.overrides.generationConnectionId`]"
              >
                <USelect
                  data-party-override-generation
                  :items="generationOverrideItems(member)"
                  :model-value="connectionSelectValue(member.overrides.generationConnectionId)"
                  :loading="settings.loading && !settings.loaded"
                  class="w-full"
                  @update:model-value="setOverrideGeneration(member, $event)"
                />
              </UFormField>
              <UFormField
                label="Instruction append"
                :name="`party-member-${member.key}-override-instruction`"
                help="Appended to the party instructions for this member only."
              >
                <UTextarea
                  data-party-override-instruction
                  :model-value="member.overrides.instructionAppend"
                  :rows="3"
                  placeholder="Additional instructions"
                  class="w-full"
                  @update:model-value="setOverrideInstruction(member, $event)"
                />
              </UFormField>
            </div>
          </div>

          <p v-if="draftParty.members.length === 0" data-party-empty class="text-meta text-muted">
            No party members yet. Add a character from the library.
          </p>

          <!-- Add member (characters not already in the roster) -->
          <div
            data-party-add
            class="flex min-w-0 flex-col gap-2 rounded-md border border-dashed border-default p-3"
          >
            <span class="text-sm font-medium text-highlighted">Add member</span>
            <UFormField
              label="Character"
              name="party-add-character"
              :help="
                collections.loaded.characters && addCharacterItems.length === 0
                  ? 'No characters are available to add.'
                  : 'Only characters not already in the roster are offered.'
              "
            >
              <USelect
                data-party-add-character
                :items="addCharacterItems"
                :model-value="addCharacterId"
                placeholder="Select a character"
                :loading="collections.loading.characters && !collections.loaded.characters"
                :disabled="addCharacterItems.length === 0"
                class="w-full"
                @update:model-value="setAddCharacter"
              />
            </UFormField>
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
          </div>
        </section>

        <section
          :aria-labelledby="`${uid}-settings`"
          data-party-settings
          class="flex min-w-0 flex-col gap-3"
        >
          <h3 :id="`${uid}-settings`" class="text-sm font-semibold text-highlighted">
            Party settings
          </h3>

          <div class="flex flex-col gap-1">
            <USwitch
              data-party-settings-enabled
              label="Party enabled"
              :model-value="draftSettings.enabled"
              @update:model-value="setSettingsEnabled($event)"
            />
            <p class="text-meta text-muted">
              When off, party members and universe reactions do not run for this chat. Absent means
              enabled.
            </p>
          </div>

          <UFormField
            label="Order"
            name="party-order"
            help="Roster order keeps the list order; random shuffles who speaks first."
          >
            <USelect
              data-party-order
              :items="PARTY_ORDER_OPTIONS"
              :model-value="draftParty.order"
              class="w-full"
              @update:model-value="setOrder($event)"
            />
          </UFormField>

          <UFormField label="Response mode" name="party-response-mode">
            <USelect
              data-party-response-mode
              :items="PARTY_RESPONSE_MODE_OPTIONS"
              :model-value="draftParty.responseMode"
              class="w-full"
              @update:model-value="setResponseMode($event)"
            />
          </UFormField>

          <UFormField label="Universe reaction" name="party-universe-reaction">
            <USelect
              data-party-universe-reaction
              :items="PARTY_UNIVERSE_REACTION_OPTIONS"
              :model-value="draftParty.universeReaction"
              class="w-full"
              @update:model-value="setUniverseReaction($event)"
            />
          </UFormField>

          <div
            data-party-settings-connections
            class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3"
          >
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
            <UFormField
              label="Party response connection"
              name="party-response-connection"
              :error="allErrors['settings.responseConnectionId']"
              help="Overrides the profile party response role; inherit restores the profile default."
            >
              <USelect
                data-party-response-connection
                :items="settingsResponseConnectionItems"
                :model-value="connectionSelectValue(draftSettings.responseConnectionId)"
                :loading="settings.loading && !settings.loaded"
                class="w-full"
                @update:model-value="setSettingsResponseConnection($event)"
              />
            </UFormField>
            <UFormField
              label="Party group connection"
              name="party-generation-connection"
              :error="allErrors['settings.generationConnectionId']"
              help="Grouped party calls and universe reactions; inherit restores the profile default."
            >
              <USelect
                data-party-generation-connection
                :items="settingsGenerationConnectionItems"
                :model-value="connectionSelectValue(draftSettings.generationConnectionId)"
                :loading="settings.loading && !settings.loaded"
                class="w-full"
                @update:model-value="setSettingsGenerationConnection($event)"
              />
            </UFormField>
          </div>
        </section>
      </div>

      <Teleport :to="footerTarget" :disabled="!teleportFooter">
        <ContainerFooter
          data-party-footer
          :class="teleportFooter ? 'shrink-0' : 'sticky bottom-0 z-10'"
          :dirty="dirty"
        >
          <UButton
            v-if="dirty"
            data-party-cancel
            data-footer-cancel
            label="Cancel"
            color="neutral"
            variant="ghost"
            :disabled="saving"
            class="min-h-11"
            @click="cancelDraft"
          />
          <UButton
            data-party-save
            data-footer-save
            :data-dirty="dirty ? 'true' : 'false'"
            :color="dirty ? 'primary' : 'neutral'"
            :variant="dirty ? 'solid' : 'subtle'"
            label="Save"
            :loading="saving"
            :disabled="!canSave"
            class="min-h-11"
            @click="save"
          />
        </ContainerFooter>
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
