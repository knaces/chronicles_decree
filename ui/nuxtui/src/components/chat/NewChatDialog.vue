<script setup lang="ts">
// `chats.new` surface body (OverlaySurfaceDialog owns the DialogContainer):
// Universe -> Scenario -> Greeting -> Name -> Connection -> Promptbook extras
// -> Lorebook attachments. Blank names resolve to the client default before
// submit; connection preselection uses only a resolvable Normal chat profile
// role (never a fallback); profile promptbook/lorebook defaults are merged by
// the server on create, so only extras are selected here.
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { icons } from '@/design/icons';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { closeOverlay } from '@/surfaces/overlay';
import type { SurfaceContext } from '@/surfaces/types';
import {
  CHAT_CONNECTION_ROLE,
  useChatsStore,
  useCollectionsStore,
  useSettingsStore,
} from '@/stores';
import type { Card } from '@/contracts/wire.generated';
import {
  NO_SCENARIO_VALUE,
  buildGreetingOptions,
  buildNewChatPayload,
  buildScenarioOptions,
  clampGreetingIndex,
  preselectConnection,
  scenarioGreetings,
} from './new-chat-helpers';

const props = defineProps<{ context?: SurfaceContext }>();

const chats = useChatsStore();
const collections = useCollectionsStore();
const settings = useSettingsStore();
const router = useRouter();

const selectedUniverseId = ref('');
const scenarioValue = ref(NO_SCENARIO_VALUE);
const scenarioId = computed(() =>
  scenarioValue.value === NO_SCENARIO_VALUE ? '' : scenarioValue.value,
);
const greetingIndex = ref(0);
const chatName = ref('');
const selectedConnectionId = ref('');
const selectedPromptbookRefs = ref<string[]>([]);
const selectedLorebookRefs = ref<string[]>([]);
const creating = ref(false);
const createError = ref<string | null>(null);
const createErrorRequestId = ref<string | undefined>(undefined);
const { target: footerTarget } = useOverlayDialogFooter(creating);

const universesLoading = computed(() => collections.loading.universes);
const universesLoaded = computed(() => collections.loaded.universes);
const universesError = computed(() => collections.errors.universes?.message ?? null);

const promptbookLoading = computed(() => collections.loading.promptbook);
const promptbookLoaded = computed(() => collections.loaded.promptbook);
const promptbookError = computed(() => collections.errors.promptbook?.message ?? null);

const lorebooksLoading = computed(() => collections.loading.lorebooks);
const lorebooksLoaded = computed(() => collections.loaded.lorebooks);
const lorebookError = computed(() => collections.errors.lorebooks?.message ?? null);

const settingsLoading = computed(() => settings.loading);
const settingsError = computed(() => settings.error?.message ?? null);

const universeOptions = computed(() =>
  collections.universes.map((universe) => ({
    label: universe.display_name || universe.name || universe.id,
    value: universe.id,
  })),
);

const selectedUniverse = computed<Card | null>(
  () => collections.universes.find((universe) => universe.id === selectedUniverseId.value) ?? null,
);

const scenarioOptions = computed(() => buildScenarioOptions(selectedUniverse.value?.data?.scenarios));

const selectedScenario = computed(() => {
  if (!selectedUniverse.value || scenarioId.value === '') return null;
  const scenarios = selectedUniverse.value.data?.scenarios ?? [];
  return scenarios.find((scenario) => scenario.name === scenarioId.value) ?? null;
});

const greetingChoices = computed(() => scenarioGreetings(selectedScenario.value));
const greetingOptions = computed(() => buildGreetingOptions(greetingChoices.value));
const showGreetingPicker = computed(
  () => selectedScenario.value !== null && greetingChoices.value.length > 1,
);
const greetingText = computed(() => greetingChoices.value[greetingIndex.value]?.trim() ?? '');
const scenarioNote = computed(() => selectedScenario.value?.note?.trim() ?? '');

const chatConnections = computed(() => settings.chatConnections);
const connectionOptions = computed(() =>
  chatConnections.value.map((connection) => ({
    label: connection.model ? `${connection.name} (${connection.model})` : connection.name,
    value: connection.id,
  })),
);
const selectedConnection = computed(
  () =>
    chatConnections.value.find((connection) => connection.id === selectedConnectionId.value) ??
    null,
);

const resolvedProfileDefault = computed(() =>
  preselectConnection({
    connections: chatConnections.value,
    profileDefaultId: settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE),
  }),
);
const noChatConnection = computed(
  () => settings.loaded && chatConnections.value.length === 0,
);
const noNormalChatRole = computed(
  () =>
    settings.loaded &&
    chatConnections.value.length > 0 &&
    resolvedProfileDefault.value === '',
);

const noUniverse = computed(
  () => universesLoaded.value && collections.universes.length === 0,
);

const promptbookOptions = computed(() =>
  collections.promptbookEntries.map((entry) => ({
    label: entry.name || entry.display_name || entry.id,
    value: entry.id,
  })),
);
const lorebookOptions = computed(() =>
  collections.lorebooks.map((book) => ({
    label: book.display_name || book.name || book.id,
    value: book.id,
  })),
);

const promptbookHelp = computed(() => {
  if (promptbookLoading.value && !promptbookLoaded.value) return 'Loading promptbook entries...';
  if (promptbookLoaded.value && collections.promptbookEntries.length === 0) {
    return 'No promptbook entries exist yet. Profile promptbook defaults are still materialized when the chat is created.';
  }
  return 'Profile promptbook defaults are materialized when the chat is created; entries selected here are added as extras.';
});

const lorebookHelp = computed(() => {
  if (lorebooksLoading.value && !lorebooksLoaded.value) return 'Loading lorebooks...';
  if (lorebooksLoaded.value && collections.lorebooks.length === 0) {
    return 'No lorebooks exist yet. Profile lorebook defaults are still materialized when the chat is created.';
  }
  return 'Profile lorebook defaults are materialized when the chat is created; lorebooks selected here are attached to this chat.';
});

const nameHelp = 'Optional. A blank name creates the chat as "Untitled chat".';

const canCreate = computed(
  () =>
    selectedUniverse.value !== null &&
    (scenarioId.value === '' || selectedScenario.value !== null) &&
    selectedConnection.value !== null &&
    !creating.value &&
    !settingsLoading.value,
);

// Preselect once from the profile Normal chat role default (only when it
// resolves to a loaded chat connection). Explicit user choices are preserved;
// the selection clears when the chosen connection disappears.
const connectionDefaultsApplied = ref(false);
watch(
  [() => settings.loaded, chatConnections],
  () => {
    if (settings.loaded && !connectionDefaultsApplied.value) {
      selectedConnectionId.value = resolvedProfileDefault.value;
      connectionDefaultsApplied.value = true;
    }
    if (
      selectedConnectionId.value &&
      !chatConnections.value.some((connection) => connection.id === selectedConnectionId.value)
    ) {
      selectedConnectionId.value = '';
    }
  },
  { immediate: true },
);

// Each universe selection preselects its first scenario once (card data may
// load later); a later explicit pick, including "No scenario", is kept.
const scenarioDefaultPending = ref(false);

function applyScenarioDefault(): void {
  if (!scenarioDefaultPending.value) return;
  const first = scenarioOptions.value[1];
  if (!first) return;
  scenarioDefaultPending.value = false;
  scenarioValue.value = first.value;
}

function pickScenario(value: string): void {
  scenarioDefaultPending.value = false;
  scenarioValue.value = value;
}

watch(selectedUniverseId, (id) => {
  scenarioValue.value = NO_SCENARIO_VALUE;
  greetingIndex.value = 0;
  scenarioDefaultPending.value = id !== '';
  if (!id) return;
  applyScenarioDefault();
  const card = selectedUniverse.value;
  if (!card || typeof card.data !== 'object' || card.data === null) {
    void collections.loadUniverse(id);
  }
});

watch(scenarioOptions, (options) => {
  if (!options.some((option) => option.value === scenarioValue.value)) {
    scenarioValue.value = NO_SCENARIO_VALUE;
  }
  applyScenarioDefault();
});

watch(scenarioValue, () => {
  greetingIndex.value = 0;
});

watch(
  () => greetingChoices.value.length,
  (count) => {
    greetingIndex.value = clampGreetingIndex(greetingIndex.value, count);
  },
);

watch(
  [
    selectedUniverseId,
    scenarioValue,
    greetingIndex,
    chatName,
    selectedConnectionId,
    selectedPromptbookRefs,
    selectedLorebookRefs,
  ],
  () => {
    if (createError.value) createError.value = null;
    if (createErrorRequestId.value) createErrorRequestId.value = undefined;
  },
);

// Opened from a universe card: that universe is picked.
watch(
  () => (props.context?.entityKind === 'universe' ? props.context.entityId : undefined),
  (id) => {
    if (id) selectedUniverseId.value = id;
  },
  { immediate: true },
);

function retrySettings(): void {
  void settings.refresh();
}

function retryUniverses(): void {
  void collections.refresh('universes');
}

function retryPromptbook(): void {
  void collections.refresh('promptbook');
}

function retryLorebooks(): void {
  void collections.refresh('lorebooks');
}

async function submit(): Promise<void> {
  if (!canCreate.value || creating.value) return;
  createError.value = null;
  createErrorRequestId.value = undefined;
  const universe = selectedUniverse.value;
  const connection = selectedConnection.value;
  if (!universe || !connection) {
    createError.value = 'Select a universe and a connection before creating a chat.';
    return;
  }
  creating.value = true;
  const payload = buildNewChatPayload({
    name: chatName.value,
    universeId: universe.id,
    scenario: scenarioId.value,
    connectionId: connection.id,
    promptbookRefs: selectedPromptbookRefs.value,
    lorebookRefs: selectedLorebookRefs.value,
    greetingIndex: greetingIndex.value,
    greetings: greetingChoices.value,
  });
  let created = null;
  try {
    created = await chats.create(payload);
  } finally {
    creating.value = false;
  }
  if (!created) {
    const failure = chats.error;
    createError.value =
      failure?.message ?? 'Unable to create the chat. Check the fields and try again.';
    createErrorRequestId.value = failure?.requestId;
    // Snapshot the shared error into local state so it never surfaces as a
    // list-refresh error in the view behind the dialog.
    chats.clearError();
    return;
  }
  try {
    await router.push(`/chat/${encodeURIComponent(created.id)}`);
  } catch {
    createError.value = 'Chat created, but opening it failed.';
    return;
  }
  closeOverlay();
}

function cancel(): void {
  if (creating.value) return;
  closeOverlay();
}

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('universes');
  void collections.ensureLoaded('promptbook');
  void collections.ensureLoaded('lorebooks');
});
</script>

<template>
  <UForm
    id="new-chat-form"
    data-new-chat-form
    class="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] items-start gap-4"
    @submit="submit"
  >
    <UFormField label="Universe" name="universe">
      <USelect
        v-model="selectedUniverseId"
        :items="universeOptions"
        :placeholder="universesLoading ? 'Loading universes...' : 'Select a universe'"
        :loading="universesLoading"
        :disabled="creating || (universesLoading && !universesLoaded)"
        class="w-full"
      />
      <div v-if="universesError" class="mt-2">
        <UAlert color="error" variant="subtle" title="Universes unavailable" :description="universesError" role="alert">
          <template #actions>
            <UButton
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="universesLoading"
              @click="retryUniverses"
            />
          </template>
        </UAlert>
      </div>
      <div v-else-if="noUniverse" class="mt-2">
        <UAlert color="info" variant="subtle" title="No universes yet.">
          <template #description>
            <ULink to="/library/universes" :active="true" class="underline">
              Create a universe
            </ULink>
          </template>
        </UAlert>
      </div>
    </UFormField>

    <UFormField label="Scenario" name="scenario">
      <USelect
        :model-value="scenarioValue"
        :items="scenarioOptions"
        placeholder="No scenario"
        :disabled="!selectedUniverse || creating"
        class="w-full"
        @update:model-value="pickScenario"
      />
      <p
        v-if="scenarioNote"
        data-new-chat-scenario-note
        class="mt-2 whitespace-pre-wrap break-words text-sm text-muted"
      >
        {{ scenarioNote }}
      </p>
    </UFormField>

    <UFormField
      v-if="showGreetingPicker"
      label="Opening greeting"
      name="greeting"
      class="col-span-full"
    >
      <USelect
        v-model="greetingIndex"
        :items="greetingOptions"
        :disabled="creating"
        class="w-full"
      />
    </UFormField>
    <section
      v-if="greetingText"
      data-new-chat-greeting
      aria-label="Opening greeting text"
      class="col-span-full whitespace-pre-wrap break-words rounded-md border border-default p-3 text-sm text-default"
    >{{ greetingText }}</section>

    <UFormField label="Name" name="name" :help="nameHelp">
      <UInput
        v-model="chatName"
        placeholder="Untitled chat"
        maxlength="200"
        :disabled="creating"
        class="w-full"
      />
    </UFormField>

    <UFormField label="Connection" name="connection">
      <USelect
        v-model="selectedConnectionId"
        :items="connectionOptions"
        :placeholder="settingsLoading && !settings.loaded ? 'Loading connections...' : 'Select a connection'"
        :loading="settingsLoading"
        :disabled="creating || settingsLoading || !settings.loaded"
        class="w-full"
      />
      <div v-if="settingsError" class="mt-2">
        <UAlert color="error" variant="subtle" title="Connections unavailable" :description="settingsError" role="alert">
          <template #actions>
            <UButton
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="settingsLoading"
              @click="retrySettings"
            />
          </template>
        </UAlert>
      </div>
      <div v-else-if="noChatConnection" class="mt-2">
        <UAlert
          color="warning"
          variant="subtle"
          title="No chat connection is configured."
        >
          <template #description>
            Add a chat connection before creating a chat.
            <ULink to="/connections/connections" :active="true" class="underline">
              Configure connections
            </ULink>
          </template>
        </UAlert>
      </div>
      <div v-else-if="noNormalChatRole" class="mt-2">
        <UAlert
          color="warning"
          variant="subtle"
          title="No valid Normal chat default connection is set."
        >
          <template #description>
            The connection you select is stored as this chat's connection override.
            <ULink to="/connections/defaults" :active="true" class="underline">
              Set Normal chat role
            </ULink>
          </template>
        </UAlert>
      </div>
    </UFormField>

    <UFormField label="Promptbook extras" name="promptbook" :help="promptbookHelp">
      <USelectMenu
        v-model="selectedPromptbookRefs"
        :items="promptbookOptions"
        multiple
        value-key="value"
        label-key="label"
        search-input
        clear
        :placeholder="promptbookLoading && !promptbookLoaded ? 'Loading promptbook...' : 'Add promptbook extras'"
        :loading="promptbookLoading"
        :disabled="creating || promptbookLoading || !promptbookLoaded"
        class="w-full"
      />
      <div v-if="promptbookError" class="mt-2">
        <UAlert color="error" variant="subtle" title="Promptbook unavailable" :description="promptbookError" role="alert">
          <template #actions>
            <UButton
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="promptbookLoading"
              @click="retryPromptbook"
            />
          </template>
        </UAlert>
      </div>
    </UFormField>

    <UFormField label="Lorebook attachments" name="lorebooks" :help="lorebookHelp">
      <USelectMenu
        v-model="selectedLorebookRefs"
        :items="lorebookOptions"
        multiple
        value-key="value"
        label-key="label"
        search-input
        clear
        :placeholder="lorebooksLoading && !lorebooksLoaded ? 'Loading lorebooks...' : 'Attach lorebooks'"
        :loading="lorebooksLoading"
        :disabled="creating || lorebooksLoading || !lorebooksLoaded"
        class="w-full"
      />
      <div v-if="lorebookError" class="mt-2">
        <UAlert color="error" variant="subtle" title="Lorebooks unavailable" :description="lorebookError" role="alert">
          <template #actions>
            <UButton
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="lorebooksLoading"
              @click="retryLorebooks"
            />
          </template>
        </UAlert>
      </div>
    </UFormField>

    <UAlert
      v-if="createError"
      class="col-span-full"
      color="error"
      variant="subtle"
      :title="createError"
      :description="createErrorRequestId ? `Request ID: ${createErrorRequestId}` : undefined"
      role="alert"
    />
  </UForm>

  <Teleport v-if="footerTarget" :to="footerTarget">
    <div
      data-new-chat-footer
      class="flex flex-wrap items-center gap-2 border-t border-default p-2"
    >
      <UButton
        form="new-chat-form"
        type="submit"
        label="Create chat"
        :icon="icons.plus"
        :loading="creating"
        :disabled="!canCreate"
        class="min-w-32 touch-target"
      />
      <UButton
        label="Cancel"
        color="neutral"
        variant="ghost"
        class="touch-target"
        :disabled="creating"
        @click="cancel"
      />
      <span v-if="!selectedUniverse" class="text-xs text-muted">Select a universe to start.</span>
      <span v-else-if="!selectedConnection" class="text-xs text-muted">
        Select a connection to start.
      </span>
    </div>
  </Teleport>
</template>
