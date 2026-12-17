<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, nextTick } from 'vue';
import { RouterLink } from 'vue-router';
import {
  Button,
  Checkbox,
  Fieldset,
  InlineMessage,
  InputNumber,
  InputText,
  Message,
  MultiSelect,
  Select,
  Skeleton,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tag,
  ToggleSwitch,
} from 'openvue';
import { normalizeRuleSet, useChatStore, useChatsStore, useCollectionsStore, useSettingsStore } from '@/stores';
import type { UiError } from '@/stores';
import type { JsonValue } from '@/contracts/common';
import type {
  ChatSettings,
  Party,
  PartyMemberInputStrict,
  RuleSet,
} from '@/contracts/wire.generated';
import { openSurfaceWindow } from '@/surfaces';
import { chatConnections, imageConnections } from '@/components/collections/collection-helpers';
import JsonFieldEditor from '@/components/collections/JsonFieldEditor.vue';
import ConflictBanner from './ConflictBanner.vue';
import ErrorAlert from './ErrorAlert.vue';
import {
  CHAT_GENERAL_KEYS,
  CHAT_HISTORY_KEYS,
  CHAT_IMAGE_KEYS,
  CHAT_PARTY_KEYS,
  CHAT_SETTING_DEFS,
  PARTY_MEMBER_MODE_OPTIONS,
  PARTY_ORDER_OPTIONS,
  PARTY_RESPONSE_MODE_OPTIONS,
  UNIVERSE_REACTION_OPTIONS,
  buildChatSettingsPatch,
  buildPartyPutInput,
  chatSettingDef,
  clearOverrideField,
  createChatSettingsDraft,
  createPartyRosterDraft,
  formatTriggerList,
  inputValueToString,
  isChatSettingsDraftDirty,
  isPartyDraftDirty,
  newPartyMemberId,
  parseChatSettingInput,
  parseTriggerList,
  resolvedSectionHint,
  setOverrideField,
} from './chat-settings-helpers';
import type {
  ChatSettingDef,
  ChatSettingsDraft,
  PartyOrder,
  PartyResponseMode,
  PartyRosterDraft,
  UniverseReactionMode,
} from './chat-settings-helpers';
import { cloneJson, isConflictUiError, isPlainObject } from './settings-helpers';
import { useViewState } from '@/composables/useViewState';
import { persistedTab } from '@/composables/view-state';

// Chat-scoped settings editor: tabs General, Party, Images, History, Regex.
// One draft across all channels with one Save (chat.updateSettings +
// chat.updateParty + chats.update name), clear-to-inherit controls, conflict
// Reload/Overwrite, edits during save stay dirty, and popout blocked while
// dirty. Only registered chat setting keys and the party aggregate are sent.

const props = withDefaults(
  defineProps<{
    chatId: string;
    canPopout?: boolean;
  }>(),
  { canPopout: false },
);

const chat = useChatStore();
const chats = useChatsStore();
const collections = useCollectionsStore();
const settings = useSettingsStore();

const CHAT_SETTINGS_TABS = ['general', 'party', 'images', 'history', 'regex'] as const;
type ChatSettingsTab = (typeof CHAT_SETTINGS_TABS)[number];
const settingsViewState = useViewState<{ tab: string }>({
  kind: 'editor',
  surfaceId: 'chat-settings',
  scope: () => `chat:${props.chatId}`,
  defaults: { tab: 'general' },
});
const activeTab = ref<ChatSettingsTab>(
  persistedTab(settingsViewState.state.value.tab, CHAT_SETTINGS_TABS, 'general'),
);
watch(activeTab, (tab) => {
  settingsViewState.state.value.tab = tab;
});
const saving = ref(false);
const conflict = ref(false);
const saveError = ref<UiError | null>(null);
const statusMessage = ref<string | null>(null);
const popoutNote = ref<string | null>(null);
const fieldErrors = reactive<Record<string, string>>({});

const activeMatches = computed(() => chat.activeChatId === props.chatId);
const chatReady = computed(() => activeMatches.value && chat.chat !== null);
const loadingChat = computed(() => activeMatches.value && chat.chat === null && chat.loading);

// --- Baselines and drafts ----------------------------------------------------

const editSeq = ref(0);
function touch(): void {
  editSeq.value += 1;
  statusMessage.value = null;
  saveError.value = null;
}

const baseline = ref<ChatSettings>({ ...(chat.settings ?? { values: {}, revision: 0, updated_at: 0 }) });
const draft = reactive<ChatSettingsDraft>(createChatSettingsDraft(chat.settings));
const nameBaseline = ref(chat.chat?.name ?? '');
const nameDraft = ref(chat.chat?.name ?? '');
const partyBaseline = ref<Party | null>(chat.party ? cloneJson(chat.party) : null);
const partyDraft = reactive<PartyRosterDraft>(createPartyRosterDraft(chat.party));

function adoptSettings(settingsValue: ChatSettings | null | undefined): void {
  const next = settingsValue ?? { values: {}, revision: 0, updated_at: 0 };
  baseline.value = { ...next, values: { ...(next.values ?? {}) } };
  Object.assign(draft, createChatSettingsDraft(next));
}

function adoptName(name: string | undefined): void {
  const next = name ?? '';
  nameBaseline.value = next;
  nameDraft.value = next;
}

function adoptParty(roster: Party | null | undefined): void {
  partyBaseline.value = roster ? cloneJson(roster) : null;
  Object.assign(partyDraft, createPartyRosterDraft(roster));
}

function resetErrors(): void {
  for (const key of Object.keys(fieldErrors)) delete fieldErrors[key];
}

function adoptAllFromState(settingsValue: ChatSettings, name: string, roster: Party | null): void {
  adoptSettings(settingsValue);
  adoptName(name);
  adoptParty(roster);
  resetErrors();
  editSeq.value = 0;
  conflict.value = false;
  saveError.value = null;
}

watch(
  () => [chat.settings, chat.chat?.name] as const,
  ([nextSettings, nextName]) => {
    if (!activeMatches.value) return;
    if (editSeq.value !== 0 || saving.value) return;
    if (nextSettings) {
      baseline.value = { ...nextSettings, values: { ...(nextSettings.values ?? {}) } };
    }
    Object.assign(draft, createChatSettingsDraft(nextSettings));
    adoptName(nextName);
    resetErrors();
  },
  { immediate: true, deep: true },
);

watch(
  () => chat.party,
  (nextParty) => {
    if (!activeMatches.value) return;
    if (editSeq.value !== 0 || saving.value) return;
    adoptParty(nextParty);
  },
  { immediate: true, deep: true },
);

watch(
  () => chat.activeChatId,
  () => {
    if (activeMatches.value) {
      adoptSettings(chat.settings);
      adoptName(chat.chat?.name);
      adoptParty(chat.party);
      editSeq.value = 0;
    }
  },
);

// --- Dirty computation -------------------------------------------------------

const settingsPatch = computed(() => buildChatSettingsPatch(baseline.value, draft));
const settingsDirty = computed(() => isChatSettingsDraftDirty(baseline.value, draft));
const nameDirty = computed(() => nameDraft.value !== nameBaseline.value);
const partyDirty = computed(() => isPartyDraftDirty(partyBaseline.value, partyDraft));
const dirty = computed(() => settingsDirty.value || nameDirty.value || partyDirty.value);
const clean = computed(() => !dirty.value);

const nameError = computed(() => (nameDirty.value && nameDraft.value.trim().length === 0 ? 'Chat name is required' : null));

// --- General tab -------------------------------------------------------------

function setName(value: string | undefined): void {
  nameDraft.value = value ?? '';
  touch();
}

function setConnection(value: string | null | undefined): void {
  draft.connectionId = value ?? '';
  touch();
}

const chatConnectionList = computed(() => chatConnections(settings.connections));
const imageConnectionList = computed(() => imageConnections(settings.connections));

const connectionOptions = computed(() => [
  {
    label: `Inherit profile Normal chat default (resolved: ${resolvedRoleConnectionName.value})`,
    value: '',
  },
  ...chatConnectionList.value.map((connection) => ({
    label: `${connection.name}${connection.model ? ` - ${connection.model}` : ''}${connection.context_size ? ` (ctx ${connection.context_size})` : ''}`,
    value: connection.id,
  })),
]);

const resolvedRoleConnectionName = computed(() => {
  const id = settings.defaultConnectionForRole('chat.connection_id');
  if (!id) return 'not set';
  const connection = settings.connectionById(id);
  if (!connection) return `${id} (missing)`;
  return `${connection.name}${connection.model ? ` - ${connection.model}` : ''}`;
});

const selectedConnectionText = computed(() => {
  if (draft.connectionId.length === 0) return `Inherited: ${resolvedRoleConnectionName.value}`;
  const connection = settings.connectionById(draft.connectionId);
  if (!connection) return `${draft.connectionId} (missing)`;
  return `${connection.name}${connection.model ? ` - ${connection.model}` : ''}`;
});

const connectionMissingWarning = computed(() => {
  if (!settings.loaded) return null;
  if (draft.connectionId.length === 0) {
    if (settings.defaultConnectionForRole('chat.connection_id')) return null;
    return 'No profile Normal chat default is set; sending is blocked until a chat connection override or the Normal chat role is configured.';
  }
  const connection = settings.connectionById(draft.connectionId);
  if (!connection) return 'The selected chat connection no longer exists. Choose another connection.';
  if (connection.type !== 'chat') return 'The selected connection is not a chat connection. Choose a chat connection.';
  return null;
});

const promptbookItems = computed(() => collections.listFor('promptbook'));
const promptbookOptions = computed(() =>
  promptbookItems.value.map((entity) => ({
    label: String(entity.title || entity.name || entity.id),
    value: entity.id,
  })),
);
const promptbookValue = computed(() => draft.promptbookRefs);

function setPromptbookRefs(value: unknown): void {
  draft.promptbookRefs = Array.isArray(value) ? value.map(String) : [];
  touch();
}

const greetingCount = computed(() => chat.greetingVariants.length);
const greetingIndex = computed(() => chat.greetingIndex);

// --- Generic override rows ---------------------------------------------------

interface SectionRow {
  key: string;
  def: ChatSettingDef;
  input: string;
  value: JsonValue | undefined;
  hint: string;
  inherited: JsonValue | undefined;
  overridden: boolean;
  error: string | null;
}

function effectiveFlatValue(key: string): JsonValue | undefined {
  let cursor: unknown = settings.effective;
  for (const part of key.split('.')) {
    if (cursor && typeof cursor === 'object' && !Array.isArray(cursor) && part in cursor) {
      cursor = (cursor as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cursor === undefined ? undefined : (cursor as JsonValue);
}

const registeredSettingKeys = new Set(CHAT_SETTING_DEFS.map((def) => def.key));

function rowsFor(keys: readonly string[]): SectionRow[] {
  const overrides = draft.overrides as Record<string, JsonValue>;
  const rows: SectionRow[] = [];
  for (const key of keys) {
    const def = chatSettingDef(key);
    // Unknown/unregistered keys are never rendered as guessed string inputs.
    if (!def || !def.editable) continue;
    const profileValue = effectiveFlatValue(key);
    const hintValue = resolvedSectionHint(
      key,
      overrides,
      profileValue === undefined ? null : { [key]: profileValue },
    );
    const overridden = key in overrides;
    rows.push({
      key,
      def,
      input: overridden ? inputValueToString(overrides[key]) : '',
      value: overridden ? overrides[key] : undefined,
      hint: inputValueToString(hintValue).slice(0, 120),
      inherited: profileValue,
      overridden,
      error: fieldErrors[key] ?? null,
    });
  }
  return rows;
}

const generalRows = computed(() => rowsFor(CHAT_GENERAL_KEYS));
const partySettingRows = computed(() => rowsFor(CHAT_PARTY_KEYS));
const imagesRows = computed(() => rowsFor(CHAT_IMAGE_KEYS));
const historyRows = computed(() => rowsFor(CHAT_HISTORY_KEYS));

const unregisteredOverrideKeys = computed(() =>
  Object.keys(draft.overrides).filter((key) => !registeredSettingKeys.has(key)),
);

function setOverride(key: string, value: JsonValue | undefined): void {
  draft.overrides = setOverrideField(draft.overrides, key, value);
  touch();
}

function clearOverride(key: string): void {
  delete fieldErrors[key];
  draft.overrides = clearOverrideField(draft.overrides, key);
  touch();
}

function clearKeys(keys: readonly string[]): void {
  for (const key of keys) {
    delete fieldErrors[key];
    draft.overrides = clearOverrideField(draft.overrides, key);
  }
  touch();
}

function sectionHasOverrides(keys: readonly string[]): boolean {
  return keys.some((key) => key in draft.overrides);
}

function applyOverrideValue(key: string, raw: unknown): void {
  const parsed = parseChatSettingInput(key, raw);
  if (!parsed.ok) {
    fieldErrors[key] = parsed.error;
    return;
  }
  delete fieldErrors[key];
  setOverride(key, parsed.value);
}

function rowPlaceholder(row: SectionRow): string {
  return `Inherit (${row.hint || 'unset'})`;
}

function rowNumberValue(row: SectionRow): number | null {
  return row.overridden && typeof row.value === 'number' ? row.value : null;
}

function rowBoolValue(row: SectionRow): boolean {
  if (row.overridden) return row.value === true;
  return row.inherited === true;
}

function rowSelectValue(row: SectionRow): string {
  return row.overridden && typeof row.value === 'string' ? row.value : '';
}

function rowNumberMin(row: SectionRow): number | undefined {
  if (row.def.min !== undefined) return row.def.min;
  if (row.def.exclusiveMin !== undefined) return row.def.exclusiveMin;
  return undefined;
}

function connectionOptionsFor(def: ChatSettingDef): Array<{ label: string; value: string }> {
  if (def.kind === 'image-connection' || def.connectionType === 'image') {
    return [
      { label: 'Inherit image connection', value: '' },
      ...imageConnectionList.value.map((connection) => ({
        label: `${connection.name}${connection.model ? ` - ${connection.model}` : ''}`,
        value: connection.id,
      })),
    ];
  }
  return [
    { label: 'Inherit profile default', value: '' },
    ...chatConnectionList.value.map((connection) => ({
      label: `${connection.name}${connection.model ? ` - ${connection.model}` : ''}`,
      value: connection.id,
    })),
  ];
}

// --- Party tab ---------------------------------------------------------------

const characterOptions = computed(() =>
  collections.listFor('characters').map((entity) => ({
    label: String(entity.display_name || entity.name || entity.id),
    value: entity.id,
  })),
);

const addMemberCharacterId = ref('');
const addMemberOptions = computed(() => {
  const existing = new Set(
    partyDraft.members
      .map((member) => member.character_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  return characterOptions.value.filter((option) => !existing.has(option.value));
});
const userCharacterOptions = computed(() => [
  { label: 'No persona character', value: '' },
  ...characterOptions.value,
]);
const connectionChoices = computed(() => [
  { label: 'Inherit connection', value: '' },
  ...chatConnectionList.value.map((connection) => ({
    label: connection.name,
    value: connection.id,
  })),
]);

function setResponseMode(value: string | null | undefined): void {
  const next: PartyResponseMode =
    value === 'individual-turn' || value === 'grouped' ? value : 'individual';
  partyDraft.response_mode = next;
  touch();
}
function setUniverseReaction(value: string | null | undefined): void {
  const next: UniverseReactionMode =
    value === 'off' || value === 'user' || value === 'grouped' || value === 'individual'
      ? value
      : 'grouped';
  partyDraft.universe_reaction = next;
  touch();
}
function setPartyOrder(value: string | null | undefined): void {
  const next: PartyOrder = value === 'random' ? 'random' : 'roster';
  partyDraft.order = next;
  touch();
}
function setPartyUserName(value: string | undefined): void {
  partyDraft.user = { ...partyDraft.user, name: value ?? '' };
  touch();
}
function setPartyUserCharacter(value: string | null | undefined): void {
  partyDraft.user = { ...partyDraft.user, character_id: value ?? '' };
  touch();
}
function updateMember(index: number, patch: Partial<PartyMemberInputStrict>): void {
  const current = partyDraft.members[index];
  if (!current) return;
  partyDraft.members[index] = { ...current, ...patch };
  touch();
}
function removeMember(index: number): void {
  partyDraft.members.splice(index, 1);
  touch();
}
function addMember(): void {
  const id = addMemberCharacterId.value;
  if (id.length === 0) return;
  const character = collections.listFor('characters').find((entity) => entity.id === id);
  if (!character) return;
  partyDraft.members.push({
    id: newPartyMemberId(),
    character_id: character.id,
    connection_id: '',
    name: String(character.display_name || character.name || character.id),
    enabled: true,
    present: false,
    trigger_mode: 'normal',
    triggers: [],
    toggles: {},
    toggle_state: {},
    overrides: {},
  });
  addMemberCharacterId.value = '';
  touch();
}

// --- Regex tab ---------------------------------------------------------------

interface RegexRuleRow {
  key: string;
  id: string;
  name: string;
  find: string;
  flags: string;
  section: 'request' | 'response';
  source: 'profile' | 'universe';
  enabled: boolean;
}

const universeRegexRows = computed<Array<{ id: string; name: string; find: string; flags: string; section: 'request' | 'response' }>>(() => {
  const universeId = chat.chat?.universe_id;
  if (!universeId) return [];
  const universe = collections.listFor('universes').find((entity) => entity.id === universeId);
  const data = universe?.data;
  if (!isPlainObject(data)) return [];
  const rawRegex = data.regex;
  if (!isPlainObject(rawRegex)) return [];
  if (!Array.isArray(rawRegex.request) && !Array.isArray(rawRegex.response)) return [];
  const set = normalizeRuleSet(rawRegex as unknown as RuleSet);
  const rows: Array<{ id: string; name: string; find: string; flags: string; section: 'request' | 'response' }> = [];
  for (const side of ['request', 'response'] as const) {
    for (const rule of set[side]) {
      if (!rule.id || rule.id.startsWith('legacy:')) continue;
      rows.push({
        id: rule.id,
        name: rule.name || rule.id,
        find: rule.find,
        flags: rule.flags ?? '',
        section: side,
      });
    }
  }
  return rows;
});

const regexRuleRows = computed<RegexRuleRow[]>(() => {
  const disabled = new Set(
    draft.disabledRegexIds ??
      (Array.isArray(baseline.value.values?.['regex.disabled'])
        ? (baseline.value.values?.['regex.disabled'] as unknown[]).map(String)
        : []),
  );
  const rows: RegexRuleRow[] = [];
  for (const side of ['request', 'response'] as const) {
    for (const rule of settings.regexRuleSet[side]) {
      if (!rule.id || rule.id.startsWith('legacy:')) continue;
      rows.push({
        key: `profile:${rule.id}`,
        id: rule.id,
        name: rule.name || rule.id,
        find: rule.find,
        flags: rule.flags ?? '',
        section: side,
        source: 'profile',
        enabled: !disabled.has(rule.id),
      });
    }
  }
  for (const rule of universeRegexRows.value) {
    rows.push({
      key: `universe:${rule.id}`,
      ...rule,
      source: 'universe',
      enabled: !disabled.has(rule.id),
    });
  }
  return rows;
});

const regexInherit = computed(() => draft.disabledRegexIds === null);

function toggleRegexRule(ruleId: string, enabled: unknown): void {
  const wantEnabled = Boolean(enabled);
  const current =
    draft.disabledRegexIds !== null
      ? [...draft.disabledRegexIds]
      : Array.isArray(baseline.value.values?.['regex.disabled'])
        ? (baseline.value.values?.['regex.disabled'] as unknown[]).map(String)
        : [];
  let next: string[];
  if (wantEnabled) next = current.filter((id) => id !== ruleId);
  else next = current.includes(ruleId) ? current : [...current, ruleId];
  draft.disabledRegexIds = next;
  touch();
}

function inheritRegexToggles(): void {
  draft.disabledRegexIds = null;
  touch();
}

// --- Popout ------------------------------------------------------------------

function openPopout(): void {
  popoutNote.value = null;
  if (!clean.value) return;
  const win = openSurfaceWindow('chat-settings', { surfaceId: 'chat-settings', chatId: props.chatId });
  if (!win) {
    popoutNote.value = 'The browser blocked the settings window. Allow popups for this site and try again.';
  }
}

// --- Save / cancel / conflict ------------------------------------------------

function cancelDraft(): void {
  if (saving.value) return;
  adoptSettings(baseline.value);
  adoptName(nameBaseline.value);
  adoptParty(partyBaseline.value);
  resetErrors();
  editSeq.value = 0;
  conflict.value = false;
  saveError.value = null;
  statusMessage.value = null;
}

async function reloadFromServer(): Promise<void> {
  conflict.value = false;
  saveError.value = null;
  statusMessage.value = null;
  const state = await chat.resyncChat();
  const roster = await chat.loadParty(props.chatId);
  if (state) {
    adoptAllFromState(state.settings, state.chat.name ?? '', roster);
  } else {
    editSeq.value = 0;
    adoptSettings(chat.settings);
    adoptName(chat.chat?.name);
    adoptParty(roster ?? chat.party);
    resetErrors();
  }
}

async function overwrite(): Promise<void> {
  if (saving.value) return;
  conflict.value = false;
  saveError.value = null;
  statusMessage.value = null;
  const pendingName = nameDraft.value;
  const state = await chat.resyncChat();
  const roster = await chat.loadParty(props.chatId);
  await nextTick();
  if (state) {
    baseline.value = { ...state.settings, values: { ...(state.settings.values ?? {}) } };
    nameBaseline.value = state.chat.name ?? '';
  } else {
    baseline.value = { ...(chat.settings ?? { values: {}, revision: 0, updated_at: 0 }) };
    nameBaseline.value = chat.chat?.name ?? '';
  }
  partyBaseline.value = roster ? cloneJson(roster) : null;
  // Keep the user's draft values (settings, name, party); only baselines advance.
  nameDraft.value = pendingName;
  if (editSeq.value === 0) editSeq.value = 1;
  await saveInternal();
}

async function save(): Promise<void> {
  if (!dirty.value || saving.value) return;
  await saveInternal();
}

async function saveInternal(): Promise<void> {
  if (saving.value) return;
  if (nameDirty.value && nameDraft.value.trim().length === 0) {
    saveError.value = { message: 'Chat name is required', code: 'validation' };
    return;
  }
  saving.value = true;
  conflict.value = false;
  saveError.value = null;
  statusMessage.value = null;
  const seqAtStart = editSeq.value;
  try {
    if (settingsDirty.value) {
      const built = settingsPatch.value;
      const res = await chat.updateSettings(built.patch, {
        clear: built.clear,
        expectedRevision: baseline.value.revision ?? 0,
      });
      if (!res) {
        const err = chat.error ?? { message: 'Chat settings save failed', code: 'error' };
        if (isConflictUiError(err)) conflict.value = true;
        saveError.value = err;
        return;
      }
      baseline.value = { ...res, values: { ...(res.values ?? {}) } };
      if (editSeq.value === seqAtStart) Object.assign(draft, createChatSettingsDraft(res));
    }
    if (partyDirty.value) {
      const input = buildPartyPutInput(
        partyDraft as PartyRosterDraft,
        partyBaseline.value?.revision ?? 0,
      );
      const res = await chat.updateParty(input);
      if (!res) {
        const err = chat.partyError ?? { message: 'Party save failed', code: 'error' };
        if (isConflictUiError(err)) conflict.value = true;
        saveError.value = err;
        return;
      }
      partyBaseline.value = cloneJson(res);
      if (editSeq.value === seqAtStart) Object.assign(partyDraft, createPartyRosterDraft(res));
    }
    if (nameDirty.value) {
      const expected = chat.chat?.revision;
      const res = await chats.update(props.chatId, nameDraft.value.trim(), expected);
      if (!res) {
        const err = chats.error ?? { message: 'Chat name update failed', code: 'error' };
        if (isConflictUiError(err)) conflict.value = true;
        saveError.value = err;
        return;
      }
      nameBaseline.value = res.name ?? nameDraft.value.trim();
      if (editSeq.value === seqAtStart) nameDraft.value = nameBaseline.value;
    }
    if (editSeq.value === seqAtStart) editSeq.value = 0;
    statusMessage.value = 'Saved';
  } finally {
    saving.value = false;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (!activeMatches.value) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 's') {
    event.preventDefault();
    void save();
  }
}

function setTab(value: string | number): void {
  activeTab.value =
    value === 'party' || value === 'images' || value === 'history' || value === 'regex'
      ? value
      : 'general';
}

onMounted(() => {
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKeydown);
  if (!activeMatches.value) return;
  void settings.ensureLoaded();
  void collections.ensureLoaded('promptbook');
  void collections.ensureLoaded('characters');
  void collections.ensureLoaded('universes');
  if (!chat.party) void chat.loadParty(props.chatId);
});

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="chat-settings-editor u-col u-gap-3 u-grow" aria-label="Chat settings editor">
    <Message v-if="!activeMatches" severity="info" :closable="false">
      Chat settings are scoped to the active chat. Open chat {{ chatId }} in this window to edit its
      settings.
    </Message>

    <div v-else-if="loadingChat" class="u-col u-gap-2" aria-busy="true" aria-label="Loading chat settings">
      <Skeleton width="40%" height="1.2rem" />
      <Skeleton width="100%" height="10rem" border-radius="8px" />
    </div>

    <template v-else-if="chatReady">
      <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <strong style="font-size: 1rem">Chat settings</strong>
          <span v-if="dirty" class="dirty-dot" role="img" aria-label="Unsaved changes" />
          <span class="u-muted" role="status" aria-live="polite" style="font-size: 0.82rem">
            {{ saving ? 'Saving...' : dirty ? 'Unsaved changes' : statusMessage ?? 'Saved' }}
          </span>
        </div>
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <Button
            v-if="canPopout"
            label="Open in window"
            size="small"
            severity="secondary"
            outlined
            :disabled="!clean || saving"
            :title="dirty ? 'Save or discard changes before opening in a window' : 'Open chat settings in its own window'"
            @click="openPopout"
          />
          <Button
            v-if="dirty"
            label="Cancel"
            size="small"
            severity="secondary"
            text
            :disabled="saving"
            @click="cancelDraft"
          />
          <Button
            label="Save"
            size="small"
            :loading="saving"
            :disabled="!dirty || saving"
            :title="!dirty ? 'No unsaved changes' : 'Save (Ctrl/Cmd+S)'"
            @click="save"
          />
        </div>
      </header>

      <Message v-if="canPopout && dirty" severity="info" :closable="false">
        Opening chat settings in another window is blocked while there are unsaved changes. Save or
        cancel first.
      </Message>
      <Message v-if="popoutNote" severity="warn" :closable="false">{{ popoutNote }}</Message>
      <ConflictBanner :visible="conflict" :busy="saving" @reload="reloadFromServer" @overwrite="overwrite" />
      <ErrorAlert :error="saveError" title="Chat settings save failed" :retry-label="dirty ? 'Retry save' : ''" @retry="save" />

      <Tabs :value="activeTab" @update:value="setTab">
        <TabList>
          <Tab value="general">General</Tab>
          <Tab value="party">Party</Tab>
          <Tab value="images">Images</Tab>
          <Tab value="history">History</Tab>
          <Tab value="regex">Regex</Tab>
        </TabList>
        <TabPanels>
          <TabPanel value="general">
            <div class="u-col u-gap-3">
              <Fieldset legend="General">
                <div class="u-col u-gap-3">
                  <div class="u-col u-gap-1" style="max-width: 26rem">
                    <label for="chat-settings-name">Chat name</label>
                    <InputText
                      id="chat-settings-name"
                      :model-value="nameDraft"
                      :invalid="Boolean(nameError)"
                      :aria-invalid="Boolean(nameError)"
                      style="width: 100%"
                      @update:model-value="setName"
                    />
                    <small v-if="nameError" class="field-error" role="alert">{{ nameError }}</small>
                  </div>

                  <div class="u-col u-gap-1" style="max-width: 30rem">
                    <label for="chat-settings-connection">Connection override</label>
                    <Select
                      input-id="chat-settings-connection"
                      :model-value="draft.connectionId"
                      :options="connectionOptions"
                      option-label="label"
                      option-value="value"
                      :disabled="chat.isGenerating"
                      style="width: 100%"
                      @update:model-value="setConnection"
                    />
                    <small class="u-muted">
                      Resolved: {{ selectedConnectionText }}. Clear to inherit the profile Normal
                      chat role default (`chat.connection_id`); switching selects a new cache identity.
                    </small>
                    <InlineMessage v-if="connectionMissingWarning" severity="warn" role="alert">
                      {{ connectionMissingWarning }}
                      <RouterLink to="/settings/roles" style="margin-left: 0.25rem">Connection roles</RouterLink>
                    </InlineMessage>
                    <InlineMessage v-if="chat.isGenerating" severity="info">
                      Connection changes are disabled while a text generation is active. Stop the
                      generation or wait for it to finish.
                    </InlineMessage>
                  </div>

                  <div class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <strong style="font-size: 0.86rem">Promptbook extras (`promptbook.refs`)</strong>
                    </div>
                    <MultiSelect
                      input-id="chat-settings-promptbook-refs"
                      :model-value="promptbookValue"
                      :options="promptbookOptions"
                      option-label="label"
                      option-value="value"
                      display="chip"
                      placeholder="Choose promptbook extras"
                      style="width: 100%"
                      @update:model-value="setPromptbookRefs"
                    />
                    <small class="u-muted">
                      Materialized at chat creation from the profile promptbook default
                      (`prompting.promptbook`) merged with the chosen extras; later profile edits do
                      not change this chat. Edit the list here to change this chat only.
                    </small>
                  </div>

                  <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                    <Tag :value="`${greetingCount} greeting variant${greetingCount === 1 ? '' : 's'}`" severity="secondary" />
                    <span class="u-muted" style="font-size: 0.8rem">
                      Current greeting index: {{ greetingIndex }}. Swipe greeting variants from the
                      turn 0 greeting card; greeting text comes from the scenario/chat settings.
                    </span>
                  </div>

                  <Message severity="info" :closable="false">
                    UI preferences (theme, confirm stop, quick-reply send mode, history filter
                    defaults, debug toggles) live per profile, not per chat:
                    <RouterLink to="/settings/profile" style="margin-left: 0.25rem">Profile UI preferences</RouterLink>
                    ,
                    <RouterLink to="/settings/debug" style="margin-left: 0.25rem">Debug</RouterLink>.
                  </Message>
                </div>
              </Fieldset>

              <Fieldset legend="General overrides (clear to inherit)">
                <div class="u-col u-gap-2">
                  <div v-for="row in generalRows" :key="row.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`chat-general-override-${row.key}`">{{ row.def.label }}</label>
                      <span class="u-muted" style="font-size: 0.72rem">{{ row.key }}</span>
                      <Tag v-if="row.overridden" value="Override" severity="warn" />
                      <span v-else class="u-muted" style="font-size: 0.76rem">
                        Inherit: {{ row.hint || '(unset)' }}
                      </span>
                      <Button
                        v-if="row.overridden"
                        label="Clear"
                        size="small"
                        severity="secondary"
                        text
                        :aria-label="`Clear ${row.key} override`"
                        @click="clearOverride(row.key)"
                      />
                    </div>
                    <ToggleSwitch
                      v-if="row.def.kind === 'boolean'"
                      :input-id="`chat-general-override-${row.key}`"
                      :model-value="rowBoolValue(row)"
                      :aria-label="row.def.label"
                      @update:model-value="(value: boolean) => applyOverrideValue(row.key, value)"
                    />
                    <InputNumber
                      v-else-if="row.def.kind === 'integer' || row.def.kind === 'number'"
                      :input-id="`chat-general-override-${row.key}`"
                      :model-value="rowNumberValue(row)"
                      :min="rowNumberMin(row)"
                      :step="row.def.step"
                      :max-fraction-digits="row.def.kind === 'integer' ? 0 : undefined"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 14rem"
                      @update:model-value="(value: number | null | undefined) => applyOverrideValue(row.key, value)"
                    />
                    <Select
                      v-else-if="row.def.kind === 'connection' || row.def.kind === 'image-connection'"
                      :input-id="`chat-general-override-${row.key}`"
                      :model-value="rowSelectValue(row)"
                      :options="connectionOptionsFor(row.def)"
                      option-label="label"
                      option-value="value"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 24rem"
                      @update:model-value="(value: string | null | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <JsonFieldEditor
                      v-else-if="row.def.kind === 'boolmap'"
                      label="Toggle map JSON"
                      expect="object"
                      :id="`chat-general-override-${row.key}`"
                      :model-value="row.overridden ? row.value : {}"
                      :rows="3"
                      @update:model-value="(value: unknown) => applyOverrideValue(row.key, value)"
                    />
                    <InputText
                      v-else
                      :id="`chat-general-override-${row.key}`"
                      :model-value="row.input"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 28rem"
                      @update:model-value="(value: string | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <small class="u-muted" style="font-size: 0.74rem">{{ row.def.help }}</small>
                    <small v-if="row.error" class="field-error" role="alert">{{ row.error }}</small>
                  </div>
                  <div v-if="sectionHasOverrides(CHAT_GENERAL_KEYS)">
                    <Button
                      label="Clear general section overrides"
                      size="small"
                      severity="secondary"
                      text
                      @click="clearKeys(CHAT_GENERAL_KEYS)"
                    />
                  </div>
                </div>
              </Fieldset>

              <Fieldset
                v-if="unregisteredOverrideKeys.length > 0"
                legend="Unregistered chat settings (read-only)"
              >
                <div class="u-col u-gap-2">
                  <Message severity="info" :closable="false" size="small">
                    These keys are stored in chat settings but are not in the server registry.
                    Editing is disabled and Save preserves them untouched.
                  </Message>
                  <div v-for="key in unregisteredOverrideKeys" :key="key" class="u-col u-gap-1">
                    <label :for="`chat-general-unregistered-${key}`">{{ key }}</label>
                    <InputText
                      :id="`chat-general-unregistered-${key}`"
                      :model-value="inputValueToString(draft.overrides[key])"
                      disabled
                      style="width: 100%; max-width: 28rem"
                    />
                  </div>
                </div>
              </Fieldset>
            </div>
          </TabPanel>

          <TabPanel value="party">
            <div class="u-col u-gap-3">
              <Fieldset legend="Party response modes">
                <div class="u-col u-gap-3">
                  <div class="u-grid-fields">
                    <div class="u-col u-gap-1">
                      <label for="chat-party-response-mode">Party response mode</label>
                      <Select
                        input-id="chat-party-response-mode"
                        :model-value="partyDraft.response_mode"
                        :options="PARTY_RESPONSE_MODE_OPTIONS"
                        option-label="label"
                        option-value="value"
                        style="width: 100%"
                        @update:model-value="setResponseMode"
                      />
                    </div>
                    <div class="u-col u-gap-1">
                      <label for="chat-party-universe-reaction">Universe reaction</label>
                      <Select
                        input-id="chat-party-universe-reaction"
                        :model-value="partyDraft.universe_reaction"
                        :options="UNIVERSE_REACTION_OPTIONS"
                        option-label="label"
                        option-value="value"
                        style="width: 100%"
                        @update:model-value="setUniverseReaction"
                      />
                    </div>
                    <div class="u-col u-gap-1">
                      <label for="chat-party-order">Speaking order</label>
                      <Select
                        input-id="chat-party-order"
                        :model-value="partyDraft.order"
                        :options="PARTY_ORDER_OPTIONS"
                        option-label="label"
                        option-value="value"
                        style="width: 100%"
                        @update:model-value="setPartyOrder"
                      />
                    </div>
                  </div>
                  <div class="u-grid-fields">
                    <div class="u-col u-gap-1">
                      <label for="chat-party-user-name">User persona name</label>
                      <InputText
                        id="chat-party-user-name"
                        :model-value="partyDraft.user.name"
                        style="width: 100%"
                        @update:model-value="setPartyUserName"
                      />
                    </div>
                    <div class="u-col u-gap-1">
                      <label for="chat-party-user-character">User persona character</label>
                      <Select
                        input-id="chat-party-user-character"
                        :model-value="partyDraft.user.character_id"
                        :options="userCharacterOptions"
                        option-label="label"
                        option-value="value"
                        style="width: 100%"
                        @update:model-value="setPartyUserCharacter"
                      />
                    </div>
                  </div>
                </div>
              </Fieldset>

              <Fieldset legend="Party roster">
                <div class="u-col u-gap-2">
                  <Message v-if="partyDraft.members.length === 0" severity="info" :closable="false">
                    No party members in this chat. Add a character below to build the party roster.
                  </Message>
                  <div
                    v-for="(member, index) in partyDraft.members"
                    :key="member.id"
                    class="member-row u-col u-gap-2"
                  >
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
                      <InputText
                        :id="`chat-party-member-name-${index}`"
                        :model-value="member.name"
                        :aria-label="`Member ${index + 1} name`"
                        style="flex: 1 1 10rem; min-width: 8rem"
                        @update:model-value="(next: string | undefined) => updateMember(index, { name: next ?? '' })"
                      />
                      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                        <label :for="`chat-party-member-enabled-${index}`" class="u-flex u-gap-1" style="align-items: center">
                          <Checkbox
                            :input-id="`chat-party-member-enabled-${index}`"
                            :model-value="member.enabled !== false"
                            binary
                            @update:model-value="(next: unknown) => updateMember(index, { enabled: Boolean(next) })"
                          />
                          Enabled
                        </label>
                        <label :for="`chat-party-member-present-${index}`" class="u-flex u-gap-1" style="align-items: center">
                          <Checkbox
                            :input-id="`chat-party-member-present-${index}`"
                            :model-value="member.present === true"
                            binary
                            @update:model-value="(next: unknown) => updateMember(index, { present: Boolean(next) })"
                          />
                          Present
                        </label>
                        <Button
                          label="Remove"
                          size="small"
                          severity="danger"
                          text
                          :aria-label="`Remove ${member.name}`"
                          @click="removeMember(index)"
                        />
                      </div>
                    </div>
                    <div class="u-grid-fields">
                      <div class="u-col u-gap-1">
                        <label :for="`chat-party-member-mode-${index}`">Trigger mode</label>
                        <Select
                          :input-id="`chat-party-member-mode-${index}`"
                          :model-value="member.trigger_mode ?? 'normal'"
                          :options="PARTY_MEMBER_MODE_OPTIONS"
                          option-label="label"
                          option-value="value"
                          style="width: 100%"
                          @update:model-value="(next: string | null | undefined) => updateMember(index, { trigger_mode: next === 'sticky' ? 'sticky' : 'normal' })"
                        />
                      </div>
                      <div class="u-col u-gap-1">
                        <label :for="`chat-party-member-connection-${index}`">Connection override</label>
                        <Select
                          :input-id="`chat-party-member-connection-${index}`"
                          :model-value="member.connection_id ?? ''"
                          :options="connectionChoices"
                          option-label="label"
                          option-value="value"
                          style="width: 100%"
                          @update:model-value="(next: string | null | undefined) => updateMember(index, { connection_id: next ?? '' })"
                        />
                      </div>
                      <div class="u-col u-gap-1">
                        <label :for="`chat-party-member-triggers-${index}`">Triggers (comma separated)</label>
                        <InputText
                          :id="`chat-party-member-triggers-${index}`"
                          :model-value="formatTriggerList(member.triggers)"
                          placeholder="always, keyword:hi, turn:any:2"
                          style="width: 100%"
                          @update:model-value="(next: string | undefined) => updateMember(index, { triggers: parseTriggerList(next ?? '') })"
                        />
                      </div>
                    </div>
                  </div>
                  <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                    <div style="min-width: 12rem; flex: 1 1 12rem">
                      <Select
                        input-id="chat-party-add-member"
                        :model-value="addMemberCharacterId"
                        :options="addMemberOptions"
                        option-label="label"
                        option-value="value"
                        placeholder="Choose a character to add"
                        aria-label="Character to add to the party"
                        style="width: 100%"
                        @update:model-value="(next: string | null | undefined) => { addMemberCharacterId = next ?? ''; }"
                      />
                    </div>
                    <Button
                      label="Add member"
                      size="small"
                      :disabled="addMemberCharacterId.length === 0"
                      @click="addMember"
                    />
                  </div>
                </div>
              </Fieldset>

              <Fieldset legend="Party settings overrides (clear to inherit)">
                <div class="u-col u-gap-2">
                  <div v-for="row in partySettingRows" :key="row.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`chat-party-override-${row.key}`">{{ row.def.label }}</label>
                      <span class="u-muted" style="font-size: 0.72rem">{{ row.key }}</span>
                      <Tag v-if="row.overridden" value="Override" severity="warn" />
                      <span v-else class="u-muted" style="font-size: 0.76rem">
                        Inherit: {{ row.hint || '(unset)' }}
                      </span>
                      <Button
                        v-if="row.overridden"
                        label="Clear"
                        size="small"
                        severity="secondary"
                        text
                        :aria-label="`Clear ${row.key} override`"
                        @click="clearOverride(row.key)"
                      />
                    </div>
                    <ToggleSwitch
                      v-if="row.def.kind === 'boolean'"
                      :input-id="`chat-party-override-${row.key}`"
                      :model-value="rowBoolValue(row)"
                      :aria-label="row.def.label"
                      @update:model-value="(value: boolean) => applyOverrideValue(row.key, value)"
                    />
                    <InputNumber
                      v-else-if="row.def.kind === 'integer' || row.def.kind === 'number'"
                      :input-id="`chat-party-override-${row.key}`"
                      :model-value="rowNumberValue(row)"
                      :min="rowNumberMin(row)"
                      :step="row.def.step"
                      :max-fraction-digits="row.def.kind === 'integer' ? 0 : undefined"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 14rem"
                      @update:model-value="(value: number | null | undefined) => applyOverrideValue(row.key, value)"
                    />
                    <Select
                      v-else-if="row.def.kind === 'connection' || row.def.kind === 'image-connection'"
                      :input-id="`chat-party-override-${row.key}`"
                      :model-value="rowSelectValue(row)"
                      :options="connectionOptionsFor(row.def)"
                      option-label="label"
                      option-value="value"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 24rem"
                      @update:model-value="(value: string | null | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <JsonFieldEditor
                      v-else-if="row.def.kind === 'boolmap'"
                      label="Toggle map JSON"
                      expect="object"
                      :id="`chat-party-override-${row.key}`"
                      :model-value="row.overridden ? row.value : {}"
                      :rows="3"
                      @update:model-value="(value: unknown) => applyOverrideValue(row.key, value)"
                    />
                    <InputText
                      v-else
                      :id="`chat-party-override-${row.key}`"
                      :model-value="row.input"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 28rem"
                      @update:model-value="(value: string | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <small class="u-muted" style="font-size: 0.74rem">{{ row.def.help }}</small>
                    <small v-if="row.error" class="field-error" role="alert">{{ row.error }}</small>
                  </div>
                  <div v-if="sectionHasOverrides(CHAT_PARTY_KEYS)">
                    <Button
                      label="Clear party section overrides"
                      size="small"
                      severity="secondary"
                      text
                      @click="clearKeys(CHAT_PARTY_KEYS)"
                    />
                  </div>
                </div>
              </Fieldset>
            </div>
          </TabPanel>

          <TabPanel value="images">
            <div class="u-col u-gap-2">
              <Message severity="info" :closable="false">
                Chat image overrides layer over profile image defaults; clear a field to inherit the
                profile value. Per-row image overrides layer above this chat.
              </Message>
              <Fieldset legend="Image overrides (clear to inherit)">
                <div class="u-col u-gap-2">
                  <div v-for="row in imagesRows" :key="row.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`chat-images-override-${row.key}`">{{ row.def.label }}</label>
                      <span class="u-muted" style="font-size: 0.72rem">{{ row.key }}</span>
                      <Tag v-if="row.overridden" value="Override" severity="warn" />
                      <span v-else class="u-muted" style="font-size: 0.76rem">
                        Inherit: {{ row.hint || '(unset)' }}
                      </span>
                      <Button
                        v-if="row.overridden"
                        label="Clear"
                        size="small"
                        severity="secondary"
                        text
                        :aria-label="`Clear ${row.key} override`"
                        @click="clearOverride(row.key)"
                      />
                    </div>
                    <ToggleSwitch
                      v-if="row.def.kind === 'boolean'"
                      :input-id="`chat-images-override-${row.key}`"
                      :model-value="rowBoolValue(row)"
                      :aria-label="row.def.label"
                      @update:model-value="(value: boolean) => applyOverrideValue(row.key, value)"
                    />
                    <InputNumber
                      v-else-if="row.def.kind === 'integer' || row.def.kind === 'number'"
                      :input-id="`chat-images-override-${row.key}`"
                      :model-value="rowNumberValue(row)"
                      :min="rowNumberMin(row)"
                      :step="row.def.step"
                      :max-fraction-digits="row.def.kind === 'integer' ? 0 : undefined"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 14rem"
                      @update:model-value="(value: number | null | undefined) => applyOverrideValue(row.key, value)"
                    />
                    <Select
                      v-else-if="row.def.kind === 'connection' || row.def.kind === 'image-connection'"
                      :input-id="`chat-images-override-${row.key}`"
                      :model-value="rowSelectValue(row)"
                      :options="connectionOptionsFor(row.def)"
                      option-label="label"
                      option-value="value"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 24rem"
                      @update:model-value="(value: string | null | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <JsonFieldEditor
                      v-else-if="row.def.kind === 'boolmap'"
                      label="Toggle map JSON"
                      expect="object"
                      :id="`chat-images-override-${row.key}`"
                      :model-value="row.overridden ? row.value : {}"
                      :rows="3"
                      @update:model-value="(value: unknown) => applyOverrideValue(row.key, value)"
                    />
                    <InputText
                      v-else
                      :id="`chat-images-override-${row.key}`"
                      :model-value="row.input"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 28rem"
                      @update:model-value="(value: string | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <small class="u-muted" style="font-size: 0.74rem">{{ row.def.help }}</small>
                    <small v-if="row.error" class="field-error" role="alert">{{ row.error }}</small>
                  </div>
                  <div v-if="sectionHasOverrides(CHAT_IMAGE_KEYS)">
                    <Button
                      label="Clear image section overrides"
                      size="small"
                      severity="secondary"
                      text
                      @click="clearKeys(CHAT_IMAGE_KEYS)"
                    />
                  </div>
                </div>
              </Fieldset>
            </div>
          </TabPanel>

          <TabPanel value="history">
            <div class="u-col u-gap-3">
              <Fieldset legend="History overrides (clear to inherit)">
                <div class="u-col u-gap-2">
                  <div v-for="row in historyRows" :key="row.key" class="u-col u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <label :for="`chat-history-override-${row.key}`">{{ row.def.label }}</label>
                      <span class="u-muted" style="font-size: 0.72rem">{{ row.key }}</span>
                      <Tag v-if="row.overridden" value="Override" severity="warn" />
                      <span v-else class="u-muted" style="font-size: 0.76rem">
                        Inherit: {{ row.hint || '(unset)' }}
                      </span>
                      <Button
                        v-if="row.overridden"
                        label="Clear"
                        size="small"
                        severity="secondary"
                        text
                        :aria-label="`Clear ${row.key} override`"
                        @click="clearOverride(row.key)"
                      />
                    </div>
                    <ToggleSwitch
                      v-if="row.def.kind === 'boolean'"
                      :input-id="`chat-history-override-${row.key}`"
                      :model-value="rowBoolValue(row)"
                      :aria-label="row.def.label"
                      @update:model-value="(value: boolean) => applyOverrideValue(row.key, value)"
                    />
                    <InputNumber
                      v-else-if="row.def.kind === 'integer' || row.def.kind === 'number'"
                      :input-id="`chat-history-override-${row.key}`"
                      :model-value="rowNumberValue(row)"
                      :min="rowNumberMin(row)"
                      :step="row.def.step"
                      :max-fraction-digits="row.def.kind === 'integer' ? 0 : undefined"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 14rem"
                      @update:model-value="(value: number | null | undefined) => applyOverrideValue(row.key, value)"
                    />
                    <Select
                      v-else-if="row.def.kind === 'connection' || row.def.kind === 'image-connection'"
                      :input-id="`chat-history-override-${row.key}`"
                      :model-value="rowSelectValue(row)"
                      :options="connectionOptionsFor(row.def)"
                      option-label="label"
                      option-value="value"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 24rem"
                      @update:model-value="(value: string | null | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <JsonFieldEditor
                      v-else-if="row.def.kind === 'boolmap'"
                      label="Toggle map JSON"
                      expect="object"
                      :id="`chat-history-override-${row.key}`"
                      :model-value="row.overridden ? row.value : {}"
                      :rows="3"
                      @update:model-value="(value: unknown) => applyOverrideValue(row.key, value)"
                    />
                    <InputText
                      v-else
                      :id="`chat-history-override-${row.key}`"
                      :model-value="row.input"
                      :placeholder="rowPlaceholder(row)"
                      :aria-label="row.def.label"
                      style="width: 100%; max-width: 28rem"
                      @update:model-value="(value: string | undefined) => applyOverrideValue(row.key, value ?? '')"
                    />
                    <small class="u-muted" style="font-size: 0.74rem">{{ row.def.help }}</small>
                    <small v-if="row.error" class="field-error" role="alert">{{ row.error }}</small>
                  </div>
                  <div v-if="sectionHasOverrides(CHAT_HISTORY_KEYS)">
                    <Button
                      label="Clear history section overrides"
                      size="small"
                      severity="secondary"
                      text
                      @click="clearKeys(CHAT_HISTORY_KEYS)"
                    />
                  </div>
                </div>
              </Fieldset>
              <Message severity="info" :closable="false">
                Scroll and compression settings are owned by the profile and connection, not chat
                settings; edit them on the profile Scroll/Compression pages.
              </Message>
            </div>
          </TabPanel>

          <TabPanel value="regex">
            <div class="u-col u-gap-2">
              <Message severity="info" :closable="false">
                Disabled regex rule ids (`regex.disabled`) are skipped for this chat only. Profile
                rules come from the profile regex rule set; universe rules come from the chat's
                universe card. Clear to inherit the chat default (no disabled ids) when no override
                exists.
              </Message>
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <Tag
                  :value="regexInherit ? 'Inherited (no chat override)' : 'Chat override'"
                  :severity="regexInherit ? 'secondary' : 'warn'"
                />
                <Button
                  v-if="!regexInherit"
                  label="Inherit regex toggles"
                  size="small"
                  severity="secondary"
                  text
                  @click="inheritRegexToggles"
                />
              </div>
              <Message v-if="regexRuleRows.length === 0" severity="info" :closable="false">
                No profile or universe regex rules with ids are loaded for this chat.
              </Message>
              <ul v-else class="regex-toggle-list">
                <li
                  v-for="rule in regexRuleRows"
                  :key="rule.key"
                  class="regex-toggle-row u-flex u-gap-2"
                  style="align-items: center; flex-wrap: wrap"
                >
                  <Checkbox
                    :input-id="`chat-regex-toggle-${rule.source}-${rule.id}`"
                    :model-value="rule.enabled"
                    binary
                    :aria-label="`${rule.enabled ? 'Disable' : 'Enable'} regex rule ${rule.name}`"
                    @update:model-value="(next: unknown) => toggleRegexRule(rule.id, next)"
                  />
                  <div class="u-col u-grow" style="min-width: 10rem">
                    <span style="font-weight: 600">{{ rule.name }}</span>
                    <span class="u-muted regex-pattern">/{{ rule.find }}/{{ rule.flags }}</span>
                  </div>
                  <Tag :value="rule.section" :severity="rule.section === 'request' ? 'info' : 'secondary'" />
                  <Tag :value="rule.source" :severity="rule.source === 'universe' ? 'info' : 'secondary'" />
                </li>
              </ul>
            </div>
          </TabPanel>
        </TabPanels>
      </Tabs>
    </template>
  </div>
</template>

<style scoped>
.chat-settings-editor {
  min-width: 0;
  min-height: 0;
}
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.member-row {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.22));
  border-radius: 7px;
}
.regex-toggle-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.regex-toggle-row {
  padding: 0.35rem 0.45rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
}
.regex-pattern {
  font-size: 0.76rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow-wrap: anywhere;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
