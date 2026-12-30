<script setup lang="ts">
// `chat.settings` surface body: in a dialog of its own over the chat, or in its
// own window. Everything is saved as it is changed: the tabs General/History/
// Images/Speech/Regex share one draft with one Undo, a field with an error waits
// until it is right, and a change made elsewhere meanwhile joins it.
// Only keys in CHAT_SETTING_DEFS are editable; reserved/creation-only/unknown
// persisted keys stay hidden. Party settings live in `chat.party`; which
// connection writes applies at once, through the same picker as the composer.
import { computed, inject, onBeforeUnmount, onMounted, provide, reactive, ref, Teleport, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import { WRAPPING_TABS } from '@/components/container/wrapping-tabs';
import AutoSaveBar from '@/components/container/AutoSaveBar.vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import ChatSettingsGeneralTab from './ChatSettingsGeneralTab.vue';
import ChatSettingsPromptsTab from './ChatSettingsPromptsTab.vue';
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
import { CONNECTIONS_LIST_PATH } from '@/components/chat/connection-helpers';
import { useOpenInApp } from '@/app/open-in-app';
import type { SurfaceContext } from '@/surfaces/types';
import { useAutoSave } from '@/composables/use-auto-save';
import type { AutoSaveResult } from '@/composables/use-auto-save';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import {
  CHAT_CONNECTION_ROLE,
  resolveWorkerBootError,
  useChatsStore,
  useChatStore,
  useCollectionsStore,
  useConnectionsStore,
  useDraftsStore,
  useSessionStore,
  useSettingsStore,
} from '@/stores';
import { useChatCharacters } from '@/composables/chat-characters';
import type { UiError } from '@/stores';
import { draftKey } from '@/stores/drafts';
import { mergeEdits } from '@/shared/merge-edits';
import { isConflictError, isRecord } from '@/stores/helpers';
import type { ConnectionDTO } from '@/contracts/wire.generated';

const props = defineProps<{ context?: SurfaceContext }>();

const chats = useChatsStore();
const chat = useChatStore();
const settings = useSettingsStore();
const collections = useCollectionsStore();
const session = useSessionStore();
const connections = useConnectionsStore();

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

const adoptedChatId = ref('');
const knownRevision = ref(0);
const knownSettingsRevision = ref(0);
const loadError = ref<string | null>(null);
const universeLoading = ref(false);
const retryingChats = ref(false);

const trimmedDraftName = computed(() => normalizeChatName(draft.name));
const nameDirty = computed(() => trimmedDraftName.value !== baseline.name);
const nameError = computed(() =>
  nameDirty.value ? validateChatName(draft.name) : null,
);

const validationOptions = computed(() => ({
  connections: settings.loaded ? settings.connections : undefined,
}));
const settingsErrors = computed<Record<string, string>>(() =>
  validateSettingsDraft(draft.values, validationOptions.value),
);
/** The draft as it can be saved: a field with an error keeps what is stored. */
const savableValues = computed<ChatSettingsValues>(() => {
  const values = { ...draft.values };
  for (const key of Object.keys(settingsErrors.value)) {
    if (hasOverride(key, baseline.values)) values[key] = baseline.values[key];
    else delete values[key];
  }
  return values;
});
const settingsDiff = computed(() => settingsDraftDiff(baseline.values, savableValues.value));
const settingsChanged = computed(
  () => Object.keys(settingsDiff.value.patch).length > 0 || settingsDiff.value.clear.length > 0,
);
const nameChanged = computed(() => nameDirty.value && nameError.value === null);
/** What a save would send; empty when nothing would. */
const pending = computed(() =>
  chatDoc.value && (nameChanged.value || settingsChanged.value)
    ? JSON.stringify([nameChanged.value ? trimmedDraftName.value : null, settingsDiff.value])
    : '',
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

const musicConnectionOptions = computed<SelectOption[]>(() =>
  settings.connections.filter((entry) => entry.type === 'music').map(connectionOption),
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

const { inherited, rebuild, defaultValue, defaultText } = useInheritedChatSettings({
  connection: () => chatConnection.value,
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

// --- Regex data ---------------------------------------------------------------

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
}

function setDraftValue(key: string, value: unknown): void {
  if (!chatSettingDef(key)) return;
  draft.values[key] = value;
}

function clearDraftValue(key: string): void {
  if (!chatSettingDef(key)) return;
  if (!hasOverride(key, draft.values)) return;
  delete draft.values[key];
}

/** Start the draft over from the chat as Dexie has it. */
function adoptServerCopy(): void {
  baseline.name = chatDoc.value?.name ?? '';
  baseline.values = cloneSettingsValues(serverSettingsSnapshot.value);
  draft.name = baseline.name;
  draft.values = cloneSettingsValues(baseline.values);
}

/** The chat was changed elsewhere, or answered a save: what is edited here stays on top. */
function follow(name: string, values: ChatSettingsValues, from: { name: string; values: ChatSettingsValues } = baseline): void {
  draft.name = mergeEdits(from.name, draft.name, name);
  draft.values = cloneSettingsValues(mergeEdits(from.values, draft.values, values));
  baseline.name = name;
  baseline.values = cloneSettingsValues(values);
}

/** The answer to a running save brings what the chat holds by then. */
let saving = false;

// --- Save ----------------------------------------------------------------------

/** Others kept changing the chat at the same moment this often: something is wrong. */
const MAX_JOINS = 3;

/** Sends one part, and once more on top of what the chat has become meanwhile. */
async function send<T extends { revision?: number }>(
  known: typeof knownRevision,
  part: (expectedRevision: number) => Promise<T | null>,
  takeError: () => UiError | null,
): Promise<{ saved: T } | { error: string }> {
  for (let tries = 0; ; tries += 1) {
    const saved = await part(known.value);
    if (saved) {
      known.value = nextSettingsExpectedRevision(known.value, saved.revision);
      return { saved };
    }
    const failure = takeError() ?? { message: 'The change could not be saved.', code: 'error' };
    const current = isRecord(failure.current) ? failure.current.revision : undefined;
    if (!isConflictError(failure) || typeof current !== 'number' || tries === MAX_JOINS) return { error: failureText(failure) };
    known.value = current;
  }
}

async function save(): Promise<AutoSaveResult> {
  const id = chatId.value;
  const doc = chatDoc.value;
  if (!id || !doc) return {};
  const before = { name: baseline.name, values: cloneSettingsValues(baseline.values) };
  const sent = {
    name: nameChanged.value ? trimmedDraftName.value : baseline.name,
    values: cloneSettingsValues(savableValues.value),
  };
  const diff = settingsDiff.value;
  const withSettings = settingsChanged.value;
  saving = true;
  try {
    if (sent.name !== before.name) {
      const activeDoc = chat.activeChatId === id ? chat.chat : null;
      knownRevision.value = nextSettingsExpectedRevision(doc.revision, activeDoc?.revision, knownRevision.value);
      const result = await send(knownRevision, (revision) => chats.update(id, sent.name, revision), () => {
        const failure = chats.error;
        chats.clearError();
        return failure;
      });
      if ('error' in result) return result;
      const name = typeof result.saved.name === 'string' ? result.saved.name : sent.name;
      follow(name, before.values, { name: sent.name, values: before.values });
    }
    if (withSettings) {
      knownSettingsRevision.value = nextSettingsExpectedRevision(chatSettings.value?.revision, knownSettingsRevision.value);
      const result = await send(
        knownSettingsRevision,
        (expectedRevision) => chat.updateSettings(diff.patch, { clear: diff.clear, expectedRevision, chatId: id }),
        () => {
          const failure = chat.error;
          chat.clearError();
          return failure;
        },
      );
      if ('error' in result) return result;
      follow(baseline.name, initialSettingsDraft(result.saved.values ?? null), { name: baseline.name, values: sent.values });
    }
  } finally {
    saving = false;
  }
  return {
    undo: () => {
      draft.name = mergeEdits(sent.name, before.name, draft.name);
      draft.values = cloneSettingsValues(mergeEdits(sent.values, before.values, draft.values));
    },
  };
}

const body = ref<HTMLElement | null>(null);
const auto = useAutoSave({ pending: () => pending.value, save, root: () => body.value });
// A change that was refused is the one thing closing the dialog could lose.
const refused = computed(() => auto.state.value === 'failed' && pending.value !== '');
const { target: footerTarget } = useOverlayDialogFooter(undefined, refused);

// A new chat starts the draft over; a change to this one joins it.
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
      auto.forget();
      adoptServerCopy();
      return;
    }
    knownRevision.value = Math.max(knownRevision.value, chatRevision);
    knownSettingsRevision.value = Math.max(knownSettingsRevision.value, settingsRev);
    if (!saving) follow(name, serverSettingsSnapshot.value);
  },
  { immediate: true },
);

// The leave guard knows the draft only as something that saves itself.
const drafts = useDraftsStore();
const guardKey = draftKey('chat-settings', chatId.value);
type GuardState = 'clean' | 'edited';
function openGuard(): void {
  drafts.open<GuardState>({
    kind: 'chat-settings',
    id: chatId.value,
    value: 'clean',
    revision: 0,
    auto: { merge: mergeEdits },
    save: async () => {
      await auto.flush();
      if (refused.value) throw { message: auto.error.value, code: 'save_failed' } satisfies UiError;
      return { value: 'clean', revision: 0 };
    },
  });
}
watch(
  () => pending.value !== '',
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

const openInApp = useOpenInApp();
/** Leaves this dialog, so unsaved changes are asked about; a window stays. */
function editConnection(): void {
  if (chatConnection.value) connections.select('connection', chatConnection.value.id);
  void openInApp(CONNECTIONS_LIST_PATH);
}

// --- Tab data loading --------------------------------------------------------

function setActiveTab(id: string | number): void {
  activeTab.value = CHAT_SETTINGS_TABS.find((tab) => tab === id) ?? activeTab.value;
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

watch(() => props.context?.tab, () => {
  if (props.context?.tab) activeTab.value = initialTabFromContext();
});

watch(activeTab, (tab) => {
  if (tab === 'regex') void ensureRegexTabData(false);
});

watch(universeId, () => {
  if (activeTab.value === 'regex') void ensureRegexTabData(false);
});

onMounted(() => {
  void settings.ensureLoaded();
  chats.init();
  if (chatId.value && !chatDoc.value && !chats.loading) void refreshChatsBestEffort();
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
    >
      <div
        ref="body"
        data-chat-settings-body
        class="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      >
        <div
          v-if="changedDefaults.length > 0 && activeTab !== 'prompts'"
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
              :rebuild="rebuild"
              @set-name="setDraftName"
              @set-value="setDraftValue"
              @clear-value="clearDraftValue"
              @edit-connection="editConnection"
            />
            <ChatSettingsPromptsTab
              v-else-if="item.value === 'prompts'"
              data-chat-settings-tab="prompts"
              :chat-id="chatId"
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
              v-else-if="item.value === 'sound'"
              data-chat-settings-tab="speech"
              :inherited="inherited"
              :chat-id="chatId"
              :draft="draft.values"
              :errors="settingsErrors"
              :connection-options="speechConnectionOptions"
            :music-options="musicConnectionOptions"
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
      <Teleport v-if="activeTab !== 'prompts'" :to="footerTarget" :disabled="!footerTarget">
        <AutoSaveBar :class="footerTarget ? undefined : 'sticky bottom-0 z-10'" :auto="auto" :waiting="nameError !== null || Object.keys(settingsErrors).length > 0" />
      </Teleport>
    </UForm>
  </div>
</template>
