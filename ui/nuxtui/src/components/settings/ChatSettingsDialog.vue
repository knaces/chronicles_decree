<script setup lang="ts">
// `chat.settings` surface body: a page of the dialog over the chat, or its own
// window. Tabs General/History/Images/Speech/Regex share one draft, one footer
// Save/Cancel, CAS revisions, inline field validation, and 409 conflict Reload.
// Only keys in CHAT_SETTING_DEFS are editable; reserved/creation-only/unknown
// persisted keys stay hidden. Party settings live in `chat.party`; which
// connection writes applies at once, through the same picker as the composer.
import { isPartyChat } from '@/shared/party-run';
import { computed, inject, onBeforeUnmount, onMounted, provide, reactive, ref, Teleport, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import { WRAPPING_TABS } from '@/components/container/wrapping-tabs';
import FormFooter from '@/components/container/FormFooter.vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import ChatSettingsGeneralTab from './ChatSettingsGeneralTab.vue';
import ChatSettingsHistoryTab from './ChatSettingsHistoryTab.vue';
import ChatSettingsImagesTab from './ChatSettingsImagesTab.vue';
import ChatSettingsSpeechTab from './ChatSettingsSpeechTab.vue';
import ChatSettingsRegexTab from './ChatSettingsRegexTab.vue';
import { CHAT_DEFAULTS, useInheritedChatSettings } from './chat-settings-inherited';
import {
  CHAT_SETTING_TAB_LABELS,
  CHAT_SETTINGS_TABS,
  changedFromDefaults,
  chatSettingDef,
  cloneSettingsValues,
  dirtySettingKeys,
  extractChatRegexRules,
  hasOverride,
  instructionToggles,
  initialSettingsDraft,
  nextSettingsExpectedRevision,
  normalizeChatName,
  settingsDraftDiff,
  validateChatName,
  validateSettingsDraft,
} from './chat-settings-helpers';
import type {
  ChatSettingsTab,
  ChatSettingsValues,
  SelectOption,
} from './chat-settings-helpers';
import type { SurfaceContext } from '@/surfaces/types';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import {
  CHAT_CONNECTION_ROLE,
  resolveWorkerBootError,
  useChatsStore,
  useChatStore,
  useCollectionsStore,
  useDraftsStore,
  useSessionStore,
  useSettingsStore,
} from '@/stores';
import { characterInstructions, useChatCharacters } from '@/composables/chat-characters';
import type { UiError } from '@/stores';
import { draftKey } from '@/stores/drafts';
import { isConflictError, jsonEqual } from '@/stores/helpers';
import type { ConnectionDTO } from '@/contracts/wire.generated';

const props = defineProps<{ context?: SurfaceContext }>();

const chats = useChatsStore();
const chat = useChatStore();
const settings = useSettingsStore();
const collections = useCollectionsStore();
const session = useSessionStore();

interface SaveFailure {
  message: string;
  requestId?: string;
  conflict: boolean;
}

function initialTabFromContext(): ChatSettingsTab {
  const raw = props.context?.tab;
  return CHAT_SETTINGS_TABS.find((tab) => tab === raw) ?? 'general';
}

const activeTab = ref<ChatSettingsTab>(initialTabFromContext());
const tabs = CHAT_SETTINGS_TABS.map((tab) => ({
  value: tab,
  label: CHAT_SETTING_TAB_LABELS[tab],
}));

const chatId = computed(() => props.context?.chatId ?? '');

// Chat list mirror first (works in popouts where this window's active chat
// store may be unset); fall back to the active chat document when it matches.
const chatDoc = computed(() => {
  const id = chatId.value;
  if (!id) return null;
  const fromList = chats.get(id);
  if (fromList) return fromList;
  return chat.activeChatId === id ? chat.chat ?? null : null;
});

const chatSettings = computed(() => {
  if (chat.activeChatId === chatId.value && chat.settings) return chat.settings;
  return chatDoc.value?.settings ?? null;
});

const serverSettingsSnapshot = computed<ChatSettingsValues>(() =>
  initialSettingsDraft(chatSettings.value?.values ?? null),
);

const baseline = reactive<{ name: string; values: ChatSettingsValues }>({
  name: '',
  values: {},
});
const draft = reactive<{ name: string; values: ChatSettingsValues }>({
  name: '',
  values: {},
});

const editSeq = ref(0);
const saving = ref(false);
const reloading = ref(false);
const adoptedChatId = ref('');
const knownRevision = ref(0);
const knownSettingsRevision = ref(0);
const saveError = ref<SaveFailure | null>(null);
const saveErrorText = computed(() => {
  const failure = saveError.value;
  if (!failure) return '';
  return failure.requestId ? `${failure.message} (Request ID: ${failure.requestId})` : failure.message;
});
const loadError = ref<string | null>(null);
const universeLoading = ref(false);
const retryingChats = ref(false);

const trimmedDraftName = computed(() => normalizeChatName(draft.name));
const nameDirty = computed(() => trimmedDraftName.value !== baseline.name);
const settingsDirty = computed(() => dirtySettingKeys(baseline.values, draft.values).length > 0);
const dirty = computed(() => nameDirty.value || settingsDirty.value);
const { target: footerTarget } = useOverlayDialogFooter(saving, dirty);
const nameError = computed(() =>
  nameDirty.value ? validateChatName(draft.name) : null,
);

const validationOptions = computed(() => ({
  connections: settings.loaded ? settings.connections : undefined,
}));
const settingsErrors = computed<Record<string, string>>(() =>
  validateSettingsDraft(draft.values, validationOptions.value),
);
const hasFieldErrors = computed(
  () => Object.keys(settingsErrors.value).length > 0 || nameError.value !== null,
);
const saveDisabled = computed(
  () => !dirty.value || hasFieldErrors.value || saving.value || reloading.value,
);

const workerError = computed<UiError | null>(() => resolveWorkerBootError(session));
// The dialog has a margin around its content, a window has none.
const inWindow = inject(WINDOW_CHROME_KEY, null) !== null;
const loadingChat = computed(
  () =>
    !chatDoc.value &&
    workerError.value === null &&
    (chats.loading || !chats.initialized) &&
    !loadError.value,
);

const missingDescription = computed(() => {
  if (!chatId.value) return 'No chat is selected for these settings.';
  if (loadError.value) return loadError.value;
  const failure = workerError.value ?? chats.error;
  if (failure?.message) {
    const meta = failure.requestId
      ? ` (Request ID: ${failure.requestId})`
      : failure.code
        ? ` (Code: ${failure.code})`
        : '';
    return `${failure.message}${meta}`;
  }
  return `Chat #${chatId.value} could not be loaded.`;
});

// --- Connections -------------------------------------------------------------

function formatConnectionLabel(connection: ConnectionDTO): string {
  const name = connection.name.trim() || connection.id;
  const model = connection.model.trim();
  return model.length > 0 ? `${name} (${model})` : name;
}

function connectionOption(connection: ConnectionDTO): SelectOption {
  return { label: formatConnectionLabel(connection), value: connection.id };
}

const connectionOptions = computed<SelectOption[]>(() =>
  settings.connections.map(connectionOption),
);
const chatConnectionOptions = computed<SelectOption[]>(() =>
  settings.chatConnections.map(connectionOption),
);

const speechConnectionOptions = computed<SelectOption[]>(() =>
  settings.connections.filter((entry) => entry.type === 'tts').map(connectionOption),
);

function resolveChatConnection(id: string | null): ConnectionDTO | null {
  if (!id) return null;
  const connection =
    settings.connectionById(id) ?? settings.chatConnections.find((entry) => entry.id === id);
  if (!connection || connection.type !== 'chat') return null;
  return connection;
}

const connectionOverrideId = computed<string | null>(() => {
  const raw = chatSettings.value?.values?.['connection_id'];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
});

const roleDefaultConnectionId = computed(() => {
  const id = settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE);
  return typeof id === 'string' ? id.trim() : '';
});

const chatConnection = computed(() =>
  resolveChatConnection(connectionOverrideId.value ?? roleDefaultConnectionId.value),
);

const { inherited, defaultValue, defaultText } = useInheritedChatSettings({
  connection: () => chatConnection.value,
  ownSize: () => {
    const size = Number(draft.values['context.settings.max_tokens']);
    return Number.isFinite(size) && size > 0 ? size : undefined;
  },
});

// Settings the chat holds since it was made, where a new chat would get another
// value now. Known only once the profile is loaded.
const changedDefaults = computed(() =>
  settings.loaded ? changedFromDefaults(draft.values, defaultValue) : [],
);
provide(CHAT_DEFAULTS, {
  value: defaultValue,
  text: defaultText,
  differs: (key) => changedDefaults.value.includes(key),
});

function useCurrentDefaults(): void {
  for (const key of changedDefaults.value) clearDraftValue(key);
}

// Once the server knows what the model of this chat takes; else no limit.
const contextLimit = computed(() => {
  const connection = chatConnection.value;
  const tokens = connection?.model_context_window ?? 0;
  return connection && tokens > 0 ? { model: connection.model, tokens } : null;
});

// --- Promptbook / regex data ------------------------------------------------

const promptbookOptions = computed<SelectOption[]>(() =>
  collections.promptbookEntries.map((entry) => {
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    const display = typeof entry.display_name === 'string' ? entry.display_name.trim() : '';
    return { label: name || display || entry.id, value: entry.id, text: entry.text };
  }),
);
const promptbookLoading = computed(() => Boolean(collections.loading.promptbook));
const promptbookLoaded = computed(() => Boolean(collections.loaded.promptbook));
const promptbookError = computed<string | null>(() => {
  const failure = collections.errors.promptbook;
  return failure ? failureText(failure) : null;
});

function failureText(failure: UiError): string {
  return failure.requestId
    ? `${failure.message} (Request ID: ${failure.requestId})`
    : failure.message;
}

const universeId = computed(() => {
  const raw = chatSettings.value?.values?.['universe_id'];
  return typeof raw === 'string' ? raw.trim() : '';
});
const universeCard = computed(
  () => collections.universes.find((universe) => universe.id === universeId.value) ?? null,
);
const characters = useChatCharacters(() => chatId.value);
const instructionSets = computed(() =>
  instructionToggles([
    ...(universeCard.value?.data?.instructions ?? []),
    ...(universeCard.value?.data?.post_instructions ?? []),
    ...characterInstructions(characters.value),
  ], isPartyChat(chatSettings.value?.values) ? 'party' : 'story'),
);
const regexRules = computed(() =>
  extractChatRegexRules(settings.profileRegex?.rules ?? null, universeCard.value?.data?.regex, characters.value),
);
const regexTabLoading = computed(() => {
  const profilePending = !settings.regexLoaded && !settings.regexError;
  return profilePending || settings.regexLoading || universeLoading.value;
});
const regexTabError = computed<string | null>(() => {
  const parts: string[] = [];
  if (settings.regexError) parts.push(failureText(settings.regexError));
  const universeFailure = collections.errors.universes;
  if (universeFailure) parts.push(failureText(universeFailure));
  return parts.length > 0 ? parts.join(' ') : null;
});

// --- Draft / baseline mutations ---------------------------------------------

function setDraftName(value: unknown): void {
  const next = value === null || value === undefined ? '' : String(value);
  if (next === draft.name) return;
  draft.name = next;
  editSeq.value += 1;
  saveError.value = null;
}

function setDraftValue(key: string, value: unknown): void {
  if (!chatSettingDef(key)) return;
  draft.values[key] = value;
  editSeq.value += 1;
  saveError.value = null;
}

function clearDraftValue(key: string): void {
  if (!chatSettingDef(key)) return;
  if (!hasOverride(key, draft.values)) return;
  delete draft.values[key];
  editSeq.value += 1;
  saveError.value = null;
}

function resetDraftToBaseline(): void {
  draft.name = baseline.name;
  draft.values = cloneSettingsValues(baseline.values);
  editSeq.value = 0;
  saveError.value = null;
}

/** Start the draft over from the chat as Dexie has it. */
function adoptServerCopy(): void {
  baseline.name = chatDoc.value?.name ?? '';
  baseline.values = cloneSettingsValues(serverSettingsSnapshot.value);
  resetDraftToBaseline();
}

function cancelDraft(): void {
  if (saving.value || reloading.value) return;
  resetDraftToBaseline();
}

// Adopt the server chat name + settings for a new/clean chat; a dirty draft
// holds until save or an explicit conflict Reload (clean adopts external
// changes, dirty holds).
watch(
  [
    chatId,
    () => chatDoc.value?.id ?? null,
    () => chatDoc.value?.name ?? null,
    () => chatDoc.value?.revision ?? 0,
    () => chatSettings.value?.revision ?? 0,
    serverSettingsSnapshot,
  ],
  ([id, docId, name, revision, settingsRevision]) => {
    if (!id || docId === null || name === null) return;
    const chatRevision = typeof revision === 'number' && Number.isFinite(revision) ? revision : 0;
    const settingsRev =
      typeof settingsRevision === 'number' && Number.isFinite(settingsRevision)
        ? settingsRevision
        : 0;
    if (adoptedChatId.value !== id) {
      adoptedChatId.value = id;
      knownRevision.value = Math.max(0, chatRevision);
      knownSettingsRevision.value = Math.max(0, settingsRev);
      loadError.value = null;
      adoptServerCopy();
      return;
    }
    knownRevision.value = Math.max(knownRevision.value, chatRevision);
    knownSettingsRevision.value = Math.max(knownSettingsRevision.value, settingsRev);
    if (saving.value || reloading.value) return;
    if (nameDirty.value || settingsDirty.value) return;
    adoptServerCopy();
  },
  { immediate: true },
);

// --- Save / reload -----------------------------------------------------------

function failureFrom(failure: UiError | null | undefined, fallback: string): SaveFailure {
  const source: UiError = failure ?? { message: fallback, code: 'error' };
  const message = source.message?.trim().length ? source.message : fallback;
  return { message, requestId: source.requestId, conflict: isConflictError(source) };
}

async function save(): Promise<void> {
  if (saving.value || reloading.value) return;
  const id = chatId.value;
  const doc = chatDoc.value;
  if (!id || !doc) return;
  if (hasFieldErrors.value) return;
  if (!dirty.value) return;

  const attemptName = trimmedDraftName.value;
  const seqAtStart = editSeq.value;
  const draftValuesAtStart = cloneSettingsValues(draft.values);
  const diff = settingsDraftDiff(baseline.values, draft.values);
  const settingsChanged = Object.keys(diff.patch).length > 0 || diff.clear.length > 0;
  const nameChanged = nameDirty.value;
  if (!nameChanged && !settingsChanged) return;

  saving.value = true;
  saveError.value = null;
  try {
    if (nameChanged) {
      const activeDoc = chat.activeChatId === id ? chat.chat : null;
      const expectedRevision = nextSettingsExpectedRevision(
        doc.revision ?? 0,
        activeDoc?.revision ?? 0,
        knownRevision.value,
      );
      const saved = await chats.update(id, attemptName, expectedRevision);
      if (!saved) {
        saveError.value = failureFrom(chats.error, 'Unable to rename the chat.');
        chats.clearError();
        return;
      }
      const echoed = typeof saved.name === 'string' ? saved.name : attemptName;
      knownRevision.value = Math.max(knownRevision.value, saved.revision ?? 0);
      baseline.name = echoed;
      if (editSeq.value === seqAtStart || normalizeChatName(draft.name) === attemptName) {
        draft.name = echoed;
      }
    }

    if (settingsChanged) {
      const expectedRevision = nextSettingsExpectedRevision(
        chatSettings.value?.revision ?? 0,
        knownSettingsRevision.value,
      );
      const saved = await chat.updateSettings(diff.patch, {
        clear: diff.clear,
        expectedRevision,
      });
      if (!saved) {
        saveError.value = failureFrom(chat.error, 'Unable to update chat settings.');
        chat.clearError();
        return;
      }
      const echoValues = initialSettingsDraft(saved.values ?? null);
      knownSettingsRevision.value = Math.max(knownSettingsRevision.value, saved.revision ?? 0);
      baseline.values = cloneSettingsValues(echoValues);
      if (editSeq.value === seqAtStart || jsonEqual(draft.values, draftValuesAtStart)) {
        draft.values = cloneSettingsValues(echoValues);
      }
    }
    saveError.value = null;
  } finally {
    saving.value = false;
  }
}

// Leaving with unsaved changes is asked about like in every other form: the
// drafts store holds whether there are any, the values stay here.
const drafts = useDraftsStore();
const guardKey = draftKey('chat-settings', chatId.value);
type GuardState = 'clean' | 'edited';
function openGuard(): void {
  drafts.open<GuardState>({
    kind: 'chat-settings',
    id: chatId.value,
    value: 'clean',
    revision: 0,
    save: async () => {
      await save();
      if (dirty.value) {
        throw {
          message: saveErrorText.value || 'Check the marked fields first.',
          code: 'save_failed',
        } satisfies UiError;
      }
      return { value: 'clean', revision: 0 };
    },
  });
}
watch(
  dirty,
  (now) => {
    if (!drafts.get(guardKey)) openGuard();
    if (!drafts.get(guardKey)?.saving) drafts.setValue(guardKey, now ? 'edited' : 'clean');
  },
  { immediate: true, flush: 'sync' },
);
onBeforeUnmount(() => drafts.close(guardKey, { discard: true }));

async function refreshChatsBestEffort(): Promise<void> {
  // Forced refresh: a previously stuck loading flag must never turn Retry into
  // a silent no-op; the store refresh itself has no loading guard.
  retryingChats.value = true;
  loadError.value = null;
  try {
    const list = await chats.refresh();
    if (list) return;
    const failure = chats.error ?? workerError.value;
    loadError.value = failure
      ? failure.requestId
        ? `${failure.message} (Request ID: ${failure.requestId})`
        : failure.message
      : 'Unable to load the chat.';
  } finally {
    retryingChats.value = false;
  }
}

async function reloadChat(): Promise<void> {
  if (saving.value || reloading.value) return;
  const id = chatId.value;
  if (!id) return;
  reloading.value = true;
  saveError.value = null;
  try {
    const list = await chats.refresh();
    if (!list) {
      saveError.value = failureFrom(chats.error, 'Unable to reload the chat.');
      chats.clearError();
      return;
    }
    if (!list.some((entry) => entry.id === id)) {
      saveError.value = {
        message: `Chat #${id} is no longer available.`,
        conflict: false,
      };
      return;
    }
    if (chat.activeChatId === id && !(await chat.resyncChat()) && chat.error) {
      saveError.value = failureFrom(chat.error, 'Unable to reload the chat.');
      chat.clearError();
      return;
    }
    // From here the draft is clean, so it follows what Dexie shows.
    adoptServerCopy();
  } finally {
    reloading.value = false;
  }
}

// --- Tab data loading --------------------------------------------------------

function setActiveTab(id: string | number): void {
  activeTab.value = CHAT_SETTINGS_TABS.find((tab) => tab === id) ?? activeTab.value;
}

function loadPromptbook(): void {
  void collections.ensureLoaded('promptbook');
}

function retryPromptbook(): void {
  void collections.refresh('promptbook');
}

async function ensureUniverseCard(force = false): Promise<void> {
  const id = universeId.value;
  if (!id) return;
  if (!force && universeCard.value) return;
  universeLoading.value = true;
  try {
    await collections.loadUniverse(id);
  } finally {
    universeLoading.value = false;
  }
}

async function ensureRegexTabData(force = false): Promise<void> {
  const jobs: Array<Promise<unknown>> = [];
  if (force) {
    jobs.push(settings.loadProfileRegex(true));
    jobs.push(ensureUniverseCard(true));
  } else {
    jobs.push(settings.ensureRegexLoaded());
    jobs.push(ensureUniverseCard(false));
  }
  await Promise.allSettled(jobs);
}

function retryRegex(): void {
  void ensureRegexTabData(true);
}

watch(activeTab, (tab) => {
  if (tab === 'general') loadPromptbook();
  if (tab === 'regex') void ensureRegexTabData(false);
});

watch(universeId, () => {
  if (activeTab.value === 'regex') void ensureRegexTabData(false);
});

onMounted(() => {
  void settings.ensureLoaded();
  chats.init();
  if (chatId.value && !chatDoc.value && !chats.loading) void refreshChatsBestEffort();
  loadPromptbook();
  if (activeTab.value === 'regex') void ensureRegexTabData(false);
});
</script>

<template>
  <div data-chat-settings-dialog class="flex min-h-0 min-w-0 flex-1 flex-col" :class="inWindow && 'p-3'">
    <template v-if="!chatDoc">
      <div
        v-if="loadingChat"
        data-chat-settings-loading
        class="flex flex-col gap-2"
        aria-busy="true"
        aria-live="polite"
      >
        <USkeleton class="h-4 w-1/3" />
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-4 w-1/2" />
      </div>
      <UAlert
        v-else
        data-chat-settings-unavailable
        color="error"
        variant="subtle"
        title="Chat unavailable"
        :description="missingDescription"
        role="alert"
      >
        <template #actions>
          <UButton
            v-if="chatId"
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="retryingChats"
            @click="refreshChatsBestEffort"
           class="touch-target touch-square"/>
        </template>
      </UAlert>
    </template>

    <UForm
      v-else
      data-chat-settings-form
      class="flex min-h-0 min-w-0 flex-1 flex-col"
      @submit="save"
    >
      <div
        data-chat-settings-body
        class="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      >
        <div
          v-if="changedDefaults.length > 0"
          data-chat-settings-defaults
          class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted"
        >
          <span>
            {{ changedDefaults.length === 1 ? '1 setting differs' : `${changedDefaults.length} settings differ` }}
            from what a new chat gets now.
          </span>
          <UButton
            type="button"
            label="Use current defaults"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="useCurrentDefaults"
          />
        </div>
        <UTabs
          data-chat-settings-tabs
          :data-active-tab="activeTab"
          :items="tabs"
          :model-value="activeTab"
          :unmount-on-hide="false"
          variant="link"
          size="sm"
          :ui="{ ...WRAPPING_TABS, root: 'min-w-0 items-stretch gap-3', content: 'min-w-0' }"
          @update:model-value="setActiveTab"
        >
          <template #content="{ item }">
            <ChatSettingsGeneralTab
              v-if="item.value === 'general'"
              data-chat-settings-tab="general"
              :name="draft.name"
              :name-error="nameError"
              :draft="draft.values"
              :errors="settingsErrors"
              :connection="chatConnection"
              :inherited="inherited"
              :context-limit="contextLimit"
              :instructions="instructionSets"
              :promptbook-options="promptbookOptions"
              :promptbook-loading="promptbookLoading"
              :promptbook-loaded="promptbookLoaded"
              :promptbook-error="promptbookError"
              @set-name="setDraftName"
              @set-value="setDraftValue"
              @clear-value="clearDraftValue"
              @retry-promptbook="retryPromptbook"
            />
            <ChatSettingsHistoryTab
              v-else-if="item.value === 'history'"
              data-chat-settings-tab="history"
              :inherited="inherited"
              :draft="draft.values"
              :errors="settingsErrors"
              @set-value="setDraftValue"
              @clear-value="clearDraftValue"
            />
            <ChatSettingsImagesTab
              v-else-if="item.value === 'images'"
              data-chat-settings-tab="images"
              :inherited="inherited"
              :draft="draft.values"
              :errors="settingsErrors"
              :connection-options="connectionOptions"
              :chat-connection-options="chatConnectionOptions"
              :connections-loading="settings.loading"
              :connections-loaded="settings.loaded"
              @set-value="setDraftValue"
              @clear-value="clearDraftValue"
            />
            <ChatSettingsSpeechTab
              v-else-if="item.value === 'speech'"
              data-chat-settings-tab="speech"
              :inherited="inherited"
              :chat-id="chatId"
              :draft="draft.values"
              :errors="settingsErrors"
              :connection-options="speechConnectionOptions"
              :connections-loading="settings.loading && !settings.loaded"
              @set-value="setDraftValue"
              @clear-value="clearDraftValue"
            />
            <ChatSettingsRegexTab
              v-else-if="item.value === 'regex'"
              data-chat-settings-tab="regex"
              :rules="regexRules"
              :loading="regexTabLoading"
              :error="regexTabError"
              :draft="draft.values"
              :baseline="baseline.values"
              :errors="settingsErrors"
              @set-value="setDraftValue"
              @clear-value="clearDraftValue"
              @retry="retryRegex"
            />
          </template>
        </UTabs>
      </div>
      <Teleport :to="footerTarget" :disabled="!footerTarget">
        <FormFooter
          :class="footerTarget ? undefined : 'sticky bottom-0 z-10'"
          :dirty="dirty"
          :saving="saving"
          :save-disabled="saveDisabled"
          :error="saveErrorText"
          @save="save"
          @cancel="cancelDraft"
        >
          <template v-if="saveError?.conflict" #actions>
            <UButton
              data-chat-settings-reload
              type="button"
              label="Reload"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="reloading"
              :disabled="saving || reloading"
              @click="reloadChat"
            />
          </template>
        </FormFooter>
      </Teleport>
    </UForm>
  </div>
</template>
