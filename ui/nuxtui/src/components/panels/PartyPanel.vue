<script setup lang="ts">
// `chat.party` surface body: roster (user + LLM members) and party settings,
// saved as they are changed, with one Undo for both. The roster is read from the chat
// store's `party` record mirror and persisted as a whole-roster PUT with
// aggregate expected_revision CAS; chat-level party keys (`party.enabled`,
// `party.response_connection_id`, `party.generation_connection_id`,
// `party.world_advance`) are edited
// here as a matching chat-settings PATCH/clear. Both edits are drafts in the
// shared draft store, which joins them with changes made elsewhere meanwhile.
// The server owns selection and
// triggers; this panel never opens or advances turns. Pure model/validation
// lives in `party-helpers.ts`.
import { computed, onMounted, ref, useId, watch } from 'vue';
import PanelEmpty from '@/components/panels/PanelEmpty.vue';
import PartyMemberRow from '@/components/panels/PartyMemberRow.vue';
import WorldTurns from '@/components/panels/WorldTurns.vue';
import PartyRow from '@/components/panels/PartyRow.vue';
import PartyUniverseCharacters from '@/components/panels/PartyUniverseCharacters.vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCheckboxGroup from '@nuxt/ui/components/CheckboxGroup.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import { creatorsNotes, PICKER_FIELDS } from '@/shared/entities';
import FormField from '@/components/container/FormField.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import FormSection from '@/components/container/FormSection.vue';
import AutoSaveBar from '@/components/container/AutoSaveBar.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { usePanelSurfaceActive } from '@/composables/panel-surface-active';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { useAutoSave } from '@/composables/use-auto-save';
import type { AutoSaveResult } from '@/composables/use-auto-save';
import { useDraftBinding } from '@/composables/use-draft-binding';
import type { DraftBinding } from '@/composables/use-draft-binding';
import type { ChatSettings, Party, Sheet } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { prefixedId } from '@/shared/ids';
import { mergeEdits } from '@/shared/merge-edits';
import { WORLD_ID, lineText } from '@/shared/party-run';
import type { SurfaceContext } from '@/surfaces/types';
import {
  UI_NAMESPACE_NAMES,
  useChatLoreStore,
  useChatStore,
  useCollectionsStore,
  usePartyRunStore,
  useSettingsStore,
  useUiStateStore,
} from '@/stores';
import type { UiError } from '@/stores';
import { cloneValue, getByPath, isRecord } from '@/stores/helpers';
import { SCENE_ADVANCE_OPTIONS } from '@/stores/profile-config-core';
import {
  PARTY_FALLBACK_OPTIONS,
  PARTY_ORDER_OPTIONS,
  PARTY_RESPONSE_MODE_OPTIONS,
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
  emptyPartyDraft,
  emptyPartySettingsDraft,
  partyDraftDirty,
  partyRevision,
  partySettingsSummary,
  savableParty,
  savablePartySettings,
  validatePartyDraft,
  validatePartySettingsDraft,
  worldRepliesToParty,
} from './party-helpers';
import type {
  PartyDraft,
  PartyDraftMember,
  PartyResponseMode,
  PartySettingsDraft,
  PartyUniverseReaction,
} from './party-helpers';

type PartyViewState = 'unavailable' | 'loading' | 'error' | 'ready';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const lore = useChatLoreStore();
const run = usePartyRunStore();
const uiState = useUiStateStore();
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

/** A member keeps the key it was added with, so its row stays the same one once it has an id. */
const memberKeys = new Map<string, string>();
function draftOf(party: Party, attempt?: PartyDraft): PartyDraft {
  const draft = buildPartyDraft(party);
  draft.members.forEach((member, index) => {
    const sent = attempt?.members[index];
    if (sent && !sent.id) memberKeys.set(member.id, sent.key);
    member.key = memberKeys.get(member.id) ?? member.key;
  });
  return draft;
}
const partyDraft = useDraftBinding<PartyDraft, Party>({
  kind: 'party',
  target,
  entity: computed(() => forSelection(chat.party)),
  toValue: (party) => draftOf(party),
  equals: (value, baseline) => !partyDraftDirty(value, baseline),
  auto: { merge: mergeEdits, savable: savableParty },
  adopt: (current) => (isRecord(current) ? { value: draftOf(current as Party), revision: partyRevision(current as Party) } : null),
  save: async (attempt, expectedRevision) => {
    const echo = await chat.updateParty(buildPartyPutBody(attempt, expectedRevision));
    if (!echo) {
      throw chat.partyError ?? { message: 'Unable to save the party roster.', code: 'error' };
    }
    return { value: draftOf(echo, attempt), revision: partyRevision(echo) };
  },
});
const partySettings = (from: ChatSettings | null): PartySettingsDraft =>
  buildPartySettingsDraft(from, (path) => getByPath(settings.profileEffective?.values, path));
const settingsDraft = useDraftBinding<PartySettingsDraft, ChatSettings>({
  kind: 'party-settings',
  target,
  entity: computed(() => forSelection(chat.settings)),
  toValue: partySettings,
  auto: { merge: mergeEdits, savable: savablePartySettings },
  adopt: (current) =>
    isRecord(current) ? { value: partySettings(current as ChatSettings), revision: (current as ChatSettings).revision } : null,
  save: async (attempt, known) => {
    const { patch } = buildPartySettingsPatch(attempt, settingsDraft.baseline.value!);
    // Other chat settings share this revision; only the party keys are sent.
    const expectedRevision = Math.max(chat.settings?.revision ?? 0, known);
    const echo = await chat.updateSettings(patch, { expectedRevision });
    if (!echo) {
      const error = chat.error ?? { message: 'Unable to save party settings.', code: 'error' };
      chat.clearError();
      throw error;
    }
    return { value: partySettings(echo), revision: echo.revision };
  },
});
/** Everyone is equal and writes one at a time: no generation mode, order or fallback. */
const partyChat = computed(() => forSelection(chat.isPartyChat) === true);
/** Edited in place; the store tracks what changed. */
const draftParty = computed(() => partyDraft.value.value ?? emptyPartyDraft());
const draftSettings = computed(() => settingsDraft.value.value ?? emptyPartySettingsDraft());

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

const viewState = computed<PartyViewState>(() => {
  if (!chatId.value) return 'unavailable';
  if (chat.party) return 'ready';
  if (effectivePartyError.value) return 'error';
  if (chat.partyLoading || !chat.partyLoaded) return 'loading';
  return 'error';
});

// --- Saving ----------------------------------------------------------------

const panel = ref<HTMLElement | null>(null);

/** Everything a save would send, of the roster and of the settings. */
const pending = computed(() => {
  const parts: unknown[] = [];
  const [party, partyBase] = [partyDraft.value.value, partyDraft.baseline.value];
  if (party && partyBase) {
    const next = savableParty(party, partyBase);
    if (partyDraftDirty(next, partyBase)) parts.push(buildPartyPutBody(next, 0));
  }
  const [own, ownBase] = [settingsDraft.value.value, settingsDraft.baseline.value];
  if (own && ownBase) {
    const { patch, dirty } = buildPartySettingsPatch(savablePartySettings(own, ownBase), ownBase);
    if (dirty) parts.push(patch);
  }
  return parts.length > 0 ? JSON.stringify(parts) : '';
});

async function save(): Promise<AutoSaveResult> {
  chat.clearPartyError();
  chat.clearError();
  const results = await Promise.all([saveDraft(partyDraft, savableParty), saveDraft(settingsDraft, savablePartySettings)]);
  const error = results.map((result) => result.error).filter(Boolean).join(' ');
  const undos = results.flatMap((result) => (result.undo ? [result.undo] : []));
  return { ...(error && { error }), ...(undos.length > 0 && { undo: () => undos.forEach((undo) => undo()) }) };
}

async function saveDraft<T>(draft: DraftBinding<T>, savable: (value: T, baseline: T) => T): Promise<AutoSaveResult> {
  if (!draft.dirty.value) return {};
  const before = cloneValue(draft.baseline.value!);
  const sent = cloneValue(savable(draft.value.value!, before));
  const result = await draft.save();
  if (result.reason === 'clean') return {};
  if (!result.ok) {
    const failure = result.error;
    return { error: [failure?.message ?? 'The change could not be saved.', errorMeta(failure ?? null)].filter(Boolean).join(' ') };
  }
  return { undo: () => draft.setValue((now) => mergeEdits(sent, before, now)) };
}

const auto = useAutoSave({ pending: () => pending.value, save, root: () => panel.value });

const settingsSummary = computed(() =>
  !partyChat.value
    ? partySettingsSummary(draftParty.value, draftSettings.value)
    : [
        `Waiting counts ${draftSettings.value.waiting}`,
        `Names count ${draftSettings.value.mentions}`,
        `Variety ${draftSettings.value.variety}`,
        ...(draftSettings.value.responseConnectionId || draftSettings.value.generationConnectionId ? ['Own connections'] : []),
      ].join('; '),
);
/** Where someone stands in the turn order of the newest message, and why. */
const inLine = (id: string): string => (partyChat.value ? lineText(run.run?.next?.line ?? [], id) : '');
/** Who takes turns: the round the world may count in. */
const speakers = computed(() => draftParty.value.members.filter((member) => member.enabled).length);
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
    description: creatorsNotes(character),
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

const settingsResponseConnectionItems = computed(() =>
  connectionSelectItems(
    settings.chatConnections,
    'Same as the chat',
    draftSettings.value.responseConnectionId,
  ),
);
const settingsGenerationConnectionItems = computed(() =>
  connectionSelectItems(
    settings.chatConnections,
    'Same as the chat',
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
  if (!id) return '';
  const character = characterFor(id);
  return character ? characterLabel(character) : `${id} (unavailable)`;
});


function memberDisplayLabel(member: PartyDraftMember): string {
  const name = member.name.trim();
  if (name) return name;
  const character = characterFor(member.characterId);
  if (character) return characterLabel(character);
  return member.id ? `Member ${member.id}` : 'New member';
}

// Selection-driven reload; the drafts follow the selected chat by themselves.
watch(chatId, () => {
  auto.forget();
  memberKeys.clear();
  addCharacterId.value = '';
});
watch(
  () => [props.context?.chatId ?? '', chat.activeChatId ?? ''] as const,
  () => {
    if (!chatId.value) return;
    void chat.loadParty(chatId.value);
    void lore.load(chatId.value);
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
  if (value === 'roster' || value === 'random') draftParty.value.order = value;
}

function setFallback(value: unknown): void {
  if (value === 'none' || value === 'longest_waiting') draftParty.value.fallback = value;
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

// --- Roster editing ---------------------------------------------------------

function setAddCharacter(value: unknown): void {
  addCharacterId.value = typeof value === 'string' ? value : '';
}

function addMemberFromSelection(): void {
  const character = selectedAddCharacter.value;
  if (!character) return;
  draftParty.value.members.push(createMemberFromCharacter(character, prefixedId('new-member'), partyChat.value));
  addCharacterId.value = '';
}

/** Characters just copied from the universe; one already in the party stays as it is. */
function addUniverseMembers(characters: { id: string; display_name: string }[]): void {
  const members = draftParty.value.members;
  for (const character of characters) {
    if (members.some((member) => member.characterId === character.id)) continue;
    members.push(createMemberFromCharacter(character, prefixedId('new-member'), partyChat.value));
  }
}

function removeMember(index: number): void {
  if (index < 0 || index >= draftParty.value.members.length) return;
  draftParty.value.members.splice(index, 1);
}

/** Someone else in the same place: triggers and settings stay, the name is theirs. */
function setCharacter(member: PartyDraftMember, id: string): void {
  const character = characterFor(id);
  if (!character) return;
  member.characterId = id;
  member.name = characterLabel(character);
}

/** Changes made just before go first: a rename counts on the newest party. */
async function renameMember(id: string, name: string, tell: boolean): Promise<string> {
  await auto.flush();
  return (await chat.renameMember(id, name, tell))?.message ?? '';
}

const ORDER_UNLOCKED = 'party-order-unlocked';
/** The grips of the roster, hidden at first; the choice is the profile's, for every chat. */
const orderUnlocked = computed(() => uiState.getValue(UI_NAMESPACE_NAMES.layout, ORDER_UNLOCKED) === true);
function toggleOrderLock(): void {
  void uiState.setValue(UI_NAMESPACE_NAMES.layout, ORDER_UNLOCKED, 'ui', !orderUnlocked.value);
}

const memberOrder = useDragOrder(
  () => draftParty.value.members.map((member) => member.key),
  (id, beforeId) => {
    draftParty.value.members = placeBefore(draftParty.value.members, id, beforeId, (member) => member.key);
  },
);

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

const askOpen = ref(false);
function askTogether(): void {
  askOpen.value = false;
  void askForReply(pickedMembers.value);
}

/** Members are matched by id; one not saved yet has nothing running. */
function activityOf(member: PartyDraftMember) {
  return chat.activeChatId === chatId.value ? chat.partyActivity[member.id] : undefined;
}

watch(chatId, () => {
  picked.value = [];
  askError.value = '';
});

// --- Reload ------------------------------------------------------------------

async function reload(): Promise<void> {
  if (reloading.value) return;
  const id = chatId.value;
  if (!id) return;
  reloading.value = true;
  chat.clearError();
  await chat.loadParty(id);
  if (chatId.value === id) await chat.resyncChat();
  reloading.value = false;
  if (chatId.value !== id || chat.partyError || chat.error) return;
  addCharacterId.value = '';
}

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('characters');
});
</script>

<template>
  <UForm data-party-panel class="flex min-w-0 flex-col">
    <div v-if="viewState === 'ready'" ref="panel" class="contents">
    <template v-if="viewState === 'ready'">
      <div class="flex min-w-0 flex-col gap-4 p-3">
        <section :aria-labelledby="`${uid}-roster`" class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-2">
          <div class="col-span-full flex min-w-0 items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
              <h3 :id="`${uid}-roster`" class="text-sm font-semibold text-highlighted">Roster</h3>
              <USwitch
                v-if="draftParty.members.length > 0"
                data-party-settings-enabled
                size="sm"
                aria-label="The party replies automatically"
                :title="draftSettings.enabled ? 'Mute everyone. They stay in the story with their lore, and Reply now still works.' : 'Everyone is muted. They stay in the story with their lore, and Reply now still works. Turn on to let triggers decide again.'"
                :checked-icon="icons.readAloud"
                :unchecked-icon="icons.stopReading"
                :model-value="draftSettings.enabled"
                @update:model-value="setSettingsEnabled($event)"
              />
              <UButton
                v-if="draftParty.members.length > 1"
                data-party-order-lock
                :icon="orderUnlocked ? icons.lockOpen : icons.lock"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                class="touch-target touch-square text-muted"
                aria-label="Lock the order"
                :aria-pressed="!orderUnlocked"
                :title="orderUnlocked ? 'Lock the order and hide the handles that move members' : 'The order is locked. Unlock it to show the handles that move members.'"
                @click="toggleOrderLock"
              />
            </div>
            <!-- Several members at once; one member has the button on its row -->
            <UPopover v-if="askItems.length > 1 && !partyChat" v-model:open="askOpen" :content="{ side: 'bottom', align: 'end' }">
              <UButton
                data-party-ask-open
                label="Reply together"
                :icon="icons.messagesSquare"
                color="neutral"
                variant="ghost"
                size="xs"
                class="touch-target"
                title="Let several members reply now, in one go"
              />
              <template #content>
                <div data-party-ask class="flex max-w-[calc(100vw-2rem)] flex-col gap-3 p-3">
                  <UCheckboxGroup
                    v-model="picked"
                    data-party-ask-members
                    :items="askItems"
                    aria-label="Who replies now"
                  />
                  <UButton
                    data-party-ask-reply
                    label="Reply now"
                    :icon="icons.messagesSquare"
                    color="primary"
                    variant="soft"
                    size="sm"
                    class="touch-target self-end"
                    :disabled="!canAsk || pickedMembers.length === 0"
                    :title="askBlockedReason || (pickedMembers.length === 0 ? 'Pick who replies first' : 'Lets them reply to the story as it stands, muted or not')"
                    @click="askTogether"
                  />
                </div>
              </template>
            </UPopover>
          </div>
          <p v-if="askError" data-party-ask-error class="col-span-full text-meta text-error" role="alert">
            {{ askError }}
          </p>

          <PartyRow
            data-party-user
            class="col-span-full"
            :name="draftParty.user.name.trim() || userCharacterText || 'You'"
            :character="characterFor(draftParty.user.characterId)"
          >
            <template #line>
              <span data-party-user-role class="line-clamp-2 wrap-anywhere text-meta text-muted">
                {{ userCharacterText ? `You, playing ${userCharacterText}` : 'You, without a persona' }}
              </span>
            </template>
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
                :filter-fields="PICKER_FIELDS"
                data-party-user-character
                value-key="value"
                :items="userCharacterItems"
                :model-value="characterSelectValue(draftParty.user.characterId)"
                :loading="collections.loading.characters && !collections.loaded.characters"
                class="w-full"
                @update:model-value="setUserCharacter"
              >
                <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
              </USelectMenu>
            </FormField>
          </PartyRow>

          <PartyMemberRow
            v-for="(member, memberIndex) in draftParty.members"
            :key="member.key"
            :member="member"
            :name="memberDisplayLabel(member)"
            :character="characterFor(member.characterId)"
            :errors="allErrors"
            :activity="activityOf(member)"
            :can-ask="canAsk"
            :ask-blocked-reason="askBlockedReason"
            :order="memberOrder"
            :movable="orderUnlocked"
            :party-chat="partyChat"
            :in-line="inLine(member.id)"
            @ask="askForReply([member.id])"
            @stop="chat.stop()"
            @now="Object.assign(member, $event)"
            :party-muted="!draftSettings.enabled"
            :rename="(name, tell) => renameMember(member.id, name, tell)"
            @character="setCharacter(member, $event)"
            @remove="removeMember(memberIndex)"
          />

          <PanelEmpty
            v-if="draftParty.members.length === 0"
            data-party-empty
            guide="party"
            class="order-last col-span-full"
            :icon="icons.users"
            title="Party"
            :text="partyChat ? 'Nobody has joined yet. Add characters, and they talk with you and each other.' : 'Nobody has joined yet. Add a character and the AI plays them beside the story. Each member has triggers of their own that say when they reply.'"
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
                :filter-fields="PICKER_FIELDS"
                data-party-add-character
                value-key="value"
                :items="addCharacterItems"
                :model-value="addCharacterId"
                placeholder="Select a character"
                :loading="collections.loading.characters && !collections.loaded.characters"
                :disabled="addCharacterItems.length === 0"
                class="w-full"
                @update:model-value="setAddCharacter"
              >
                <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
              </USelectMenu>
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
            @add="addUniverseMembers"
          />
        </section>

        <section aria-label="Party settings" data-party-settings class="flex min-w-0 flex-col gap-3">
          <WorldTurns
            v-if="partyChat"
            v-model:on="draftSettings.world"
            v-model:triggers="draftSettings.worldTriggers"
            :members="speakers"
          >
            <p v-if="inLine(WORLD_ID)" data-party-world-line class="m-0 text-meta text-muted">{{ inLine(WORLD_ID) }}</p>
          </WorldTurns>

          <FormSection
            title="Party settings"
            name="party-settings"
            closed
            :summary="settingsSummary"
            body-class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-3"
          >
            <FormField
              v-if="!partyChat"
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

            <FormField
              v-if="!partyChat"
              label="Order"
              name="party-order"
              help="Each member's own triggers decide who replies. When several do, they reply in the order of the list or shuffled each turn."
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
              v-if="!partyChat"
              label="If nobody is triggered"
              name="party-fallback"
              help="Only for a turn in which no member's trigger matches: nobody replies, or the one who has been silent the longest does. Muted members are skipped."
            >
              <USelect
                data-party-fallback
                :items="PARTY_FALLBACK_OPTIONS"
                :model-value="draftParty.fallback"
                class="w-full"
                @update:model-value="setFallback($event)"
              />
            </FormField>

            <FormField v-if="!partyChat" label="World reacts" help="What happens after the party spoke. Off: nothing. With your next message: the next reply takes it into account. Once for all, or to each: an extra reply right away." name="party-universe-reaction">
              <USelect
                data-party-universe-reaction
                :items="PARTY_UNIVERSE_REACTION_OPTIONS"
                :model-value="draftParty.universeReaction"
                class="w-full"
                @update:model-value="setUniverseReaction($event)"
              />
            </FormField>

            <FormField
              v-if="!partyChat"
              label="How far it may move the scene"
              name="party-world-advance"
              help="The most the story may move on in a reaction of the world. None: it only reacts. Micro-beat: one small action or line. Half-beat: an action and its direct effect. Beat: one complete exchange. Full turn: like a normal reply. Works with Once for all and To each."
            >
              <USelect
                data-party-world-advance
                :items="SCENE_ADVANCE_OPTIONS"
                :model-value="draftSettings.worldAdvance"
                :disabled="!worldRepliesToParty(draftParty.universeReaction)"
                class="w-full"
                @update:model-value="draftSettings.worldAdvance = $event"
              />
            </FormField>

            <template v-if="partyChat">
              <FormField
                label="How much waiting counts"
                name="party-chat-waiting"
                help="Whoever waited longest moves forward, so nobody is forgotten. Higher: more equal shares. Lower: a lively exchange between a few runs longer. 1 is normal. It adjusts itself to the size of the party."
              >
                <UInputNumber
                  v-model="draftSettings.waiting"
                  data-party-waiting
                  :min="0.25"
                  :step="0.25"
                  :step-snapping="false"
                  class="w-full"
                />
              </FormField>
              <FormField
                label="How much names count"
                name="party-chat-mentions"
                help="Being named moves someone forward: by you more than by others, and less with each repeat. 1 is normal, 0 ignores names."
              >
                <UInputNumber
                  v-model="draftSettings.mentions"
                  data-party-mentions
                  :min="0"
                  :step="0.25"
                  :step-snapping="false"
                  class="w-full"
                />
              </FormField>
              <FormField
                label="Variety"
                name="party-chat-variety"
                help="How much chance mixes up the order. 0 is none: with equal triggers and names at 0 too, they take turns in the order of the list."
              >
                <UInputNumber
                  v-model="draftSettings.variety"
                  data-party-variety
                  :min="0"
                  :step="0.25"
                  :step-snapping="false"
                  class="w-full"
                />
              </FormField>
            </template>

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
                :label="partyChat ? 'For the members' : 'For individual replies'"
                name="party-response-connection"
                :error="allErrors['settings.responseConnectionId']"
                :help="partyChat ? 'The model that writes the members. One with a connection of their own uses that.' : 'The model that writes one member at a time, parallel or sequential, and Reply now.'"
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
                :label="partyChat ? 'For the world' : 'For consolidated replies and reactions'"
                name="party-generation-connection"
                :error="allErrors['settings.generationConnectionId']"
                :help="partyChat ? 'The model that writes the turns of the world.' : 'The model that writes the whole party at once, and the world reacting to them.'"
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
        <AutoSaveBar
          data-party-footer
          :class="teleportFooter ? 'shrink-0' : 'sticky bottom-0 z-10'"
          :auto="auto"
        />
      </Teleport>
    </template>
    </div>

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
            :disabled="reloading"
            @click="reload"
          />
        </template>
      </UAlert>
    </div>
  </UForm>
</template>
