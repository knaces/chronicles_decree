<script setup lang="ts">
// Landing / explorer (functional spec section 2): last-chat card, chat list
// with filter/resume/delete, and the new-chat panel (universe -> scenario,
// name, connection, promptbook extras, lorebook attachments) with inline
// errors and busy state.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import {
  Button,
  Card,
  Divider,
  InputText,
  Message,
  MultiSelect,
  Select,
  Skeleton,
  Tag,
} from 'openvue';
import { PlusIcon, RefreshIcon, TrashIcon } from '@/design';
import { useChatsStore, useCollectionsStore, useGuidedStore, useSettingsStore, useUiStateStore } from '@/stores';
import type {
  Card as UniverseCard,
  Chat,
  PromptbookEntry,
} from '@/contracts/wire.generated';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import {
  chatConnections,
  lorebookRefsFromProfile,
  mergeGuidedIntoUniverse,
  promptbookRefsFromProfile,
} from '@/components/collections/collection-helpers';
import {
  landingNewUniverseHost,
  newUniverseDraft,
} from '@/components/guided/guided-entry';
import {
  buildChatCreatePayload,
  buildGreetingOptions,
  clampGreetingIndex,
  preselectLandingConnection,
  scenarioGreetings,
} from '@/components/collections/landing-helpers';

const NONE_SCENARIO = '__none__';

const route = useRoute();
const router = useRouter();
const chats = useChatsStore();
const collections = useCollectionsStore();
const settings = useSettingsStore();
const uiState = useUiStateStore();
const guided = useGuidedStore();
const confirmAction = useConfirmAction();

// Landing new-universe entry point: bind a fresh universe draft host so the
// guided dialog merges into a new local draft (never saves) and opens the
// library editor for host Save.
function openGuidedNewUniverse(): void {
  guided.openDialog(landingNewUniverseHost());
}

const unbindGuidedHost = guided.bindHost({
  id: 'landing-new-universe',
  resolve: () => landingNewUniverseHost(),
  apply: (result) => {
    const outcome = mergeGuidedIntoUniverse(newUniverseDraft(), result.artifacts, {
      greetingMode: guided.inputs.greetingMode,
      greetingTarget: guided.inputs.targetScenario,
    });
    if (!outcome || outcome.applied.length === 0) return;
    collections.startCreate('universes', outcome.value);
    void router.push('/library/universes');
  },
});
onBeforeUnmount(unbindGuidedHost);

// --- Explorer: last chat + chat list ---------------------------------------

const search = ref('');
const resumeError = ref<string | null>(null);
const deletingId = ref<string | null>(null);

const allChats = computed(() => chats.chats);
const filteredChats = computed(() => chats.filterChats(search.value));
const hasChats = computed(() => allChats.value.length > 0);
const hasMatches = computed(() => filteredChats.value.length > 0);
const chatsLoading = computed(() => chats.loading && !hasChats.value);
const listError = computed(() => chats.error?.message ?? null);

async function resumeChat(id: string): Promise<void> {
  resumeError.value = null;
  try {
    await router.push(`/chat/${encodeURIComponent(id)}`);
  } catch (err) {
    // Keep the explorer mounted; show the navigation failure inline.
    resumeError.value = err instanceof Error ? err.message : 'Unable to open this chat';
  }
}

function restartLastChat(): void {
  void chats.clearLastChat();
}

function clearFilters(): void {
  search.value = '';
}

function confirmDeleteChat(chat: Chat): void {
  confirmAction({
    header: 'Delete chat',
    message: `Delete chat #${chat.id} "${chat.name}"? This removes its rows, images, and notes and cannot be undone.`,
    acceptLabel: 'Delete chat',
    destructive: true,
    accept: async () => {
      deletingId.value = chat.id;
      chats.clearError();
      try {
        const ok = await chats.remove(chat.id);
        if (!ok) resumeError.value = chats.error?.message ?? `Unable to delete chat #${chat.id}`;
      } finally {
        deletingId.value = null;
      }
    },
  });
}

function refreshChats(): void {
  void chats.refresh();
}

// --- New chat panel ---------------------------------------------------------

const universes = computed<UniverseCard[]>(
  () => collections.listFor('universes') as unknown as UniverseCard[],
);
const promptbookEntries = computed<PromptbookEntry[]>(
  () => collections.listFor('promptbook') as unknown as PromptbookEntry[],
);
const lorebookEntries = computed(() => collections.listFor('lorebooks'));

const universesLoading = computed(() => collections.workspaces.universes?.loading ?? false);
const universesLoaded = computed(() => collections.workspaces.universes?.loaded ?? false);
const universesError = computed(() => collections.workspaces.universes?.error?.message ?? null);
const promptbookLoaded = computed(() => collections.workspaces.promptbook?.loaded ?? false);
const lorebookLoaded = computed(() => collections.workspaces.lorebooks?.loaded ?? false);

const universeOptions = computed(() =>
  universes.value.map((universe) => ({
    label: universe.display_name || universe.name || universe.id,
    value: universe.id,
  })),
);

const promptbookOptions = computed(() =>
  promptbookEntries.value.map((entry) => ({
    label: entry.name || entry.id,
    value: entry.id,
  })),
);
const lorebookOptions = computed(() =>
  lorebookEntries.value.map((book) => ({
    label: String(book.title || book.name || book.id),
    value: String(book.id),
  })),
);

const chatConnectionsList = computed(() => chatConnections(settings.connections));
const connectionOptions = computed(() =>
  chatConnectionsList.value.map((connection) => ({
    label: connection.model ? `${connection.name} (${connection.model})` : connection.name,
    value: connection.id,
  })),
);

const selectedUniverseId = ref('');
const scenarioId = ref(NONE_SCENARIO);
const chatName = ref('');
const selectedConnectionId = ref('');
const selectedPromptbookRefs = ref<string[]>([]);
const selectedLorebookRefs = ref<string[]>([]);
const creating = ref(false);
const createError = ref<string | null>(null);
const newChatPanel = ref<HTMLElement | null>(null);

const selectedUniverse = computed<UniverseCard | null>(
  () => universes.value.find((universe) => universe.id === selectedUniverseId.value) ?? null,
);

const selectedScenario = computed(() => {
  if (!selectedUniverse.value || scenarioId.value === NONE_SCENARIO) return null;
  const scenarios = selectedUniverse.value.data?.scenarios ?? [];
  return scenarios.find((scenario) => scenario.name === scenarioId.value) ?? null;
});

const greetingChoices = computed(() => scenarioGreetings(selectedScenario.value));
const greetingIndex = ref(0);
const greetingOptions = computed(() => buildGreetingOptions(greetingChoices.value));
const showGreetingPicker = computed(
  () => selectedScenario.value !== null && greetingChoices.value.length > 1,
);

const scenarioOptions = computed(() => {
  const scenarios = selectedUniverse.value?.data?.scenarios ?? [];
  const seen = new Set<string>();
  const options: Array<{ label: string; value: string }> = [
    { label: 'No scenario', value: NONE_SCENARIO },
  ];
  for (const scenario of scenarios) {
    const name = scenario.name;
    if (typeof name !== 'string' || name.trim().length === 0 || seen.has(name)) continue;
    seen.add(name);
    options.push({ label: name, value: name });
  }
  return options;
});

const selectedConnection = computed(
  () => chatConnectionsList.value.find((connection) => connection.id === selectedConnectionId.value) ?? null,
);
const canCreate = computed(
  () =>
    selectedUniverse.value !== null &&
    selectedConnection.value !== null &&
    !creating.value,
);
const noUniverse = computed(() => universesLoaded.value && universes.value.length === 0);
const noChatConnection = computed(
  () => settings.loaded && chatConnectionsList.value.length === 0,
);
const noNormalChatRole = computed(
  () =>
    settings.loaded &&
    chatConnectionsList.value.length > 0 &&
    !settings.defaultConnectionForRole('chat.connection_id'),
);

watch(selectedUniverseId, () => {
  scenarioId.value = NONE_SCENARIO;
  greetingIndex.value = 0;
});

watch(scenarioId, () => {
  greetingIndex.value = 0;
});

watch(
  () => greetingChoices.value.length,
  (count) => {
    greetingIndex.value = clampGreetingIndex(greetingIndex.value, count);
  },
);

// Preselect: profile Normal chat role default, else single connection, else
// last used, else first. The explicit choice is posted on chat creation.
const connectionDefaultsApplied = ref(false);
watch(
  [() => settings.loaded, chatConnectionsList, () => uiState.prefs.lastConnectionId],
  () => {
    if (settings.loaded && !connectionDefaultsApplied.value) {
      selectedConnectionId.value = preselectLandingConnection({
        connections: chatConnectionsList.value,
        profileDefaultId: settings.defaultConnectionForRole('chat.connection_id'),
        lastUsedId: uiState.prefs.lastConnectionId,
      });
      connectionDefaultsApplied.value = true;
    }
    if (
      selectedConnectionId.value &&
      !chatConnectionsList.value.some((connection) => connection.id === selectedConnectionId.value)
    ) {
      selectedConnectionId.value = '';
    }
  },
  { immediate: true },
);

function defaultPromptbookRefs(): string[] {
  const fromEffective = promptbookRefsFromProfile(settings.effective);
  if (fromEffective.length > 0) return fromEffective;
  return promptbookRefsFromProfile(settings.profileConfig);
}

function defaultLorebookRefs(): string[] {
  const fromEffective = lorebookRefsFromProfile(settings.effective);
  if (fromEffective.length > 0) return fromEffective;
  return lorebookRefsFromProfile(settings.profileConfig);
}

// Preselect default promptbook extras once settings + promptbook list are ready.
const promptbookDefaultsApplied = ref(false);
watch(
  [() => settings.loaded, promptbookLoaded, promptbookOptions],
  ([settingsLoaded, bookLoaded]) => {
    if (promptbookDefaultsApplied.value || !settingsLoaded || !bookLoaded) return;
    promptbookDefaultsApplied.value = true;
    const available = new Set(promptbookOptions.value.map((option) => option.value));
    selectedPromptbookRefs.value = defaultPromptbookRefs().filter((id) => available.has(id));
  },
  { immediate: true },
);

// Preselect default lorebook attachments once settings + lorebooks are ready.
const lorebookDefaultsApplied = ref(false);
watch(
  [() => settings.loaded, lorebookLoaded, lorebookOptions],
  ([settingsLoaded, booksLoaded]) => {
    if (lorebookDefaultsApplied.value || !settingsLoaded || !booksLoaded) return;
    lorebookDefaultsApplied.value = true;
    const available = new Set(lorebookOptions.value.map((option) => option.value));
    selectedLorebookRefs.value = defaultLorebookRefs().filter((id) => available.has(id));
  },
  { immediate: true },
);

async function createChat(): Promise<void> {
  if (!canCreate.value) return;
  if (creating.value) return;
  createError.value = null;
  chats.clearError();
  const universe = selectedUniverse.value;
  const connection = selectedConnection.value;
  if (!universe || !connection) {
    createError.value = 'Select a universe and a connection before creating a chat.';
    return;
  }
  creating.value = true;
  const trimmedName = chatName.value.trim();
  const payload = buildChatCreatePayload({
    name: trimmedName.length > 0 ? trimmedName : 'Untitled chat',
    universeId: universe.id,
    scenario: scenarioId.value === NONE_SCENARIO ? '' : scenarioId.value,
    connectionId: connection.id,
    promptbookRefs: selectedPromptbookRefs.value,
    lorebookRefs: selectedLorebookRefs.value,
    greetingIndex: selectedScenario.value
      ? clampGreetingIndex(greetingIndex.value, greetingChoices.value.length)
      : null,
  });
  const info = await chats.create(payload);
  creating.value = false;
  if (!info) {
    createError.value = chats.error?.message ?? 'Unable to create the chat. Check the fields and try again.';
    return;
  }
  void uiState.setPref('lastConnectionId', connection.id);
  try {
    await router.push(`/chat/${encodeURIComponent(info.id)}`);
  } catch (err) {
    createError.value = err instanceof Error ? err.message : 'Chat created, but opening it failed.';
  }
}

// --- Deep link `?new=1` focuses the new-chat panel --------------------------

function isNewQuery(value: unknown): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined || raw === null) return false;
  const text = String(raw).toLowerCase();
  return text !== '0' && text !== 'false';
}

function focusNewChat(): void {
  void nextTick(() => {
    const el = newChatPanel.value;
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
  });
}

watch(
  () => route.query.new,
  (value) => {
    if (isNewQuery(value)) focusNewChat();
  },
);

onMounted(() => {
  chats.init();
  void collections.ensureLoaded('universes');
  void collections.ensureLoaded('promptbook');
  void collections.ensureLoaded('lorebooks');
  void settings.ensureLoaded();
  if (isNewQuery(route.query.new)) focusNewChat();
});

function rowMeta(chat: Chat): string {
  const parts: string[] = [`#${chat.id}`];
  const when = formatDateTime(chat.updated_at);
  if (when) parts.push(when);
  return parts.join(' / ');
}
</script>

<template>
  <div class="u-grow u-scroll-y landing" style="padding: 1rem">
    <div class="landing-grid">
      <!-- Explorer column -->
      <section class="u-col u-gap-3" aria-label="Chat explorer">
        <Card v-if="chats.lastChat">
          <template #title>Continue</template>
          <template #content>
            <div class="u-col u-gap-2">
              <div class="u-flex u-gap-2" style="align-items: baseline; flex-wrap: wrap">
                <strong>{{ chats.lastChat.name || `Chat #${chats.lastChat.id}` }}</strong>
                <Tag :value="`#${chats.lastChat.id}`" severity="secondary" />
              </div>
              <div class="u-muted u-truncate">{{ rowMeta(chats.lastChat) }}</div>
              <div class="u-flex u-gap-2">
                <Button label="Resume" @click="resumeChat(chats.lastChat.id)" />
                <Button
                  label="Restart chat"
                  severity="secondary"
                  outlined
                  v-tooltip.top="'Clears the resume shortcut; the chat is kept'"
                  @click="restartLastChat"
                />
              </div>
            </div>
          </template>
        </Card>

        <Card>
          <template #title>Chats</template>
          <template #content>
            <div class="u-col u-gap-3">
              <div class="u-flex u-gap-2" style="align-items: center">
                <InputText
                  v-model="search"
                  placeholder="Filter by name or #id"
                  aria-label="Filter chats"
                  style="flex: 1 1 auto; min-width: 0"
                />
                <Button
                  text
                  rounded
                  aria-label="Refresh chat list"
                  v-tooltip.top="'Refresh chat list'"
                  :loading="chats.loading"
                  @click="refreshChats"
                >
                  <template #icon><RefreshIcon /></template>
                </Button>
              </div>

              <Message v-if="resumeError" severity="error" :closable="false">
                {{ resumeError }}
              </Message>

              <div v-if="chatsLoading" class="u-col u-gap-2" aria-busy="true">
                <Skeleton width="40%" height="1rem" />
                <Skeleton width="100%" height="2.5rem" />
                <Skeleton width="100%" height="2.5rem" />
              </div>

              <Message v-else-if="!hasChats && listError" severity="error" :closable="false">
                <div class="u-col u-gap-2">
                  <span>{{ listError }}</span>
                  <div>
                    <Button label="Retry" size="small" @click="refreshChats" />
                  </div>
                </div>
              </Message>

              <div v-else-if="!hasChats" class="u-col u-gap-2">
                <Message severity="info" :closable="false">
                  No chats yet. Pick a universe on the right and create your first chat.
                </Message>
              </div>

              <div v-else-if="!hasMatches" class="u-col u-gap-2">
                <Message severity="info" :closable="false">
                  No chats match "{{ search }}".
                </Message>
                <div>
                  <Button label="Clear filter" size="small" text @click="clearFilters" />
                </div>
              </div>

              <ul v-else class="u-col u-gap-2 chat-list" style="list-style: none; padding: 0; margin: 0">
                <li
                  v-for="chat in filteredChats"
                  :key="chat.id"
                  class="chat-row u-flex u-gap-2"
                >
                  <div class="u-col u-grow u-gap-1">
                    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                      <span class="u-truncate">{{ chat.name || `Chat #${chat.id}` }}</span>
                    </div>
                    <span class="u-muted u-truncate" style="font-size: 0.875rem">{{ rowMeta(chat) }}</span>
                  </div>
                  <div class="u-flex u-gap-1" style="align-items: center">
                    <Button label="Resume" size="small" @click="resumeChat(chat.id)" />
                    <Button
                      text
                      rounded
                      severity="danger"
                      size="small"
                      :aria-label="`Delete chat #${chat.id}`"
                      v-tooltip.top="'Delete chat'"
                      :loading="deletingId === chat.id"
                      @click="confirmDeleteChat(chat)"
                    >
                      <template #icon><TrashIcon /></template>
                    </Button>
                  </div>
                </li>
              </ul>
              <Message v-if="listError && hasChats" severity="error" :closable="false">
                <div class="u-col u-gap-2">
                  <span>{{ listError }}</span>
                  <div>
                    <Button label="Retry" size="small" @click="refreshChats" />
                  </div>
                </div>
              </Message>
            </div>
          </template>
        </Card>
      </section>

      <!-- New chat column -->
      <section aria-label="New chat">
        <div ref="newChatPanel" tabindex="-1" class="new-chat-focus">
          <Card>
            <template #title>New chat</template>
            <template #content>
              <form class="u-col u-gap-3" @submit.prevent="createChat">
                <div class="u-col u-gap-1">
                  <label for="new-chat-universe">Universe</label>
                  <Select
                    v-model="selectedUniverseId"
                    inputId="new-chat-universe"
                    :options="universeOptions"
                    optionLabel="label"
                    optionValue="value"
                    placeholder="Select a universe"
                    filter
                    :loading="universesLoading"
                    :emptyMessage="'No universes available'"
                    style="width: 100%"
                  />
                  <Message v-if="universesError" severity="error" :closable="false">
                    {{ universesError }}
                  </Message>
                  <Message v-else-if="noUniverse" severity="info" :closable="false">
                    No universes yet.
                    <RouterLink to="/library/universes">Create a universe</RouterLink>
                  </Message>
                  <div>
                    <Button
                      label="Generate a universe with guided"
                      size="small"
                      severity="secondary"
                      outlined
                      @click="openGuidedNewUniverse"
                    />
                  </div>
                </div>

                <div class="u-col u-gap-1">
                  <label for="new-chat-scenario">Scenario</label>
                  <Select
                    v-model="scenarioId"
                    inputId="new-chat-scenario"
                    :options="scenarioOptions"
                    optionLabel="label"
                    optionValue="value"
                    :disabled="!selectedUniverse"
                    placeholder="No scenario"
                    style="width: 100%"
                  />
                </div>

                <div v-if="showGreetingPicker" class="u-col u-gap-1">
                  <label for="new-chat-greeting">Opening greeting</label>
                  <Select
                    v-model="greetingIndex"
                    inputId="new-chat-greeting"
                    :options="greetingOptions"
                    optionLabel="label"
                    optionValue="value"
                    style="width: 100%"
                  />
                </div>

                <div class="u-col u-gap-1">
                  <label for="new-chat-name">Name (optional)</label>
                  <InputText
                    id="new-chat-name"
                    v-model="chatName"
                    placeholder="Untitled chat"
                    maxlength="200"
                    style="width: 100%"
                  />
                </div>

                <div class="u-col u-gap-1">
                  <label for="new-chat-connection">Connection</label>
                  <Select
                    v-model="selectedConnectionId"
                    inputId="new-chat-connection"
                    :options="connectionOptions"
                    optionLabel="label"
                    optionValue="value"
                    placeholder="Select a connection"
                    :loading="settings.loading"
                    style="width: 100%"
                  />
                  <Message v-if="noChatConnection" severity="warn" :closable="false">
                    No chat connection is configured.
                    <RouterLink to="/settings/connections">Configure connections</RouterLink>
                    or
                    <RouterLink to="/settings/roles">Connection roles</RouterLink>
                  </Message>
                  <Message v-else-if="noNormalChatRole" severity="info" :closable="false">
                    No profile Normal chat default is set; the selection for this chat is stored as
                    its connection override.
                    <RouterLink to="/settings/roles">Set Normal chat role</RouterLink>
                  </Message>
                </div>

                <div class="u-col u-gap-1">
                  <label for="new-chat-promptbook">Promptbook extras</label>
                  <MultiSelect
                    v-model="selectedPromptbookRefs"
                    inputId="new-chat-promptbook"
                    :options="promptbookOptions"
                    optionLabel="label"
                    optionValue="value"
                    display="chip"
                    filter
                    placeholder="Default entries"
                    :maxSelectedLabels="4"
                    :loading="!promptbookLoaded"
                    style="width: 100%"
                  />
                  <span class="u-muted" style="font-size: 0.8125rem">
                    Materialized at creation from the profile promptbook default merged with these
                    extras; later profile edits do not change this chat.
                  </span>
                </div>

                <div class="u-col u-gap-1">
                  <label for="new-chat-lorebook">Lorebooks</label>
                  <MultiSelect
                    v-model="selectedLorebookRefs"
                    inputId="new-chat-lorebook"
                    :options="lorebookOptions"
                    optionLabel="label"
                    optionValue="value"
                    display="chip"
                    filter
                    placeholder="Default attachments"
                    :maxSelectedLabels="4"
                    :loading="!lorebookLoaded"
                    style="width: 100%"
                  />
                  <span class="u-muted" style="font-size: 0.8125rem">
                    User lorebooks attached to this chat; defaults come from the profile lorebook list.
                  </span>
                </div>

                <Message v-if="createError" severity="error" :closable="false">
                  {{ createError }}
                </Message>

                <Divider />

                <div class="u-flex u-gap-2" style="align-items: center">
                  <Button
                    type="submit"
                    label="Create chat"
                    :loading="creating"
                    :disabled="!canCreate"
                  >
                    <template #icon><PlusIcon /></template>
                  </Button>
                  <span v-if="!selectedUniverse" class="u-muted" style="font-size: 0.8125rem">
                    Select a universe to start.
                  </span>
                  <span
                    v-else-if="!selectedConnection"
                    class="u-muted"
                    style="font-size: 0.8125rem"
                  >
                    Select a connection to start.
                  </span>
                </div>
              </form>
            </template>
          </Card>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.landing-grid {
  display: grid;
  gap: 1rem;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  align-items: start;
  max-width: 72rem;
  margin: 0 auto;
}
@media (max-width: 960px) {
  .landing-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.chat-row {
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 6px;
  align-items: center;
}
.new-chat-focus:focus {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: 2px;
  border-radius: 8px;
}
</style>
