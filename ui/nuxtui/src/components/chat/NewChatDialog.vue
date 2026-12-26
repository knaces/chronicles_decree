<script setup lang="ts">
// `chats.new` surface body (OverlaySurfaceDialog owns the DialogContainer):
// Universe -> Scenario -> Greeting -> Name -> Connection -> Promptbook extras
// -> Lorebook attachments -> own characters -> what the universe brings. Blank names resolve to the client default before
// submit; connection preselection uses only a resolvable Normal chat profile
// role (never a fallback); profile promptbook/lorebook defaults are merged by
// the server on create, so only extras are selected here.
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import GreetingPreview from './GreetingPreview.vue';
import NewChatUniverseParts from './NewChatUniverseParts.vue';
import VariantPager from './VariantPager.vue';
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
import { entityDisplayName } from '@/shared/entities';
import {
  NO_SCENARIO_VALUE,
  buildNewChatPayload,
  buildScenarioOptions,
  clampGreetingIndex,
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
/** Characters of the user's own library that join the party. */
const selectedCharacterIds = ref<string[]>([]);
/** Keys of characters bundled with the universe that join the party. */
const universeCharacters = ref<string[]>([]);
const universeLorebook = ref(true);
const creating = ref(false);
/** The chat this dialog made, when it could not be opened. */
const createdId = ref('');
const createError = ref<string | null>(null);
const createErrorRequestId = ref<string | undefined>(undefined);

const entered = computed(
  () =>
    chatName.value.trim() !== '' ||
    selectedPromptbookRefs.value.length > 0 ||
    selectedLorebookRefs.value.length > 0 ||
    selectedCharacterIds.value.length > 0 ||
    selectedUniverseId.value !==
      (props.context?.entityKind === 'universe' ? (props.context.entityId ?? '') : ''),
);
const { target: footerTarget, close: cancel } = useOverlayDialogFooter(creating, entered);

const universesLoading = computed(() => collections.loading.universes);
const universesLoaded = computed(() => collections.loaded.universes);
const universesError = computed(() => collections.errors.universes?.message ?? null);

const promptbookLoading = computed(() => collections.loading.promptbook);
const promptbookLoaded = computed(() => collections.loaded.promptbook);
const promptbookError = computed(() => collections.errors.promptbook?.message ?? null);

const lorebooksLoading = computed(() => collections.loading.lorebooks);
const lorebooksLoaded = computed(() => collections.loaded.lorebooks);
const lorebookError = computed(() => collections.errors.lorebooks?.message ?? null);

const charactersLoading = computed(() => collections.loading.characters);
const charactersLoaded = computed(() => collections.loaded.characters);
const charactersError = computed(() => collections.errors.characters?.message ?? null);
const characterOptions = computed(() =>
  collections.characters.map((sheet) => ({ label: entityDisplayName(sheet) || sheet.id, value: sheet.id })),
);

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

const resolvedProfileDefault = computed(() => settings.chatConnectionFor(CHAT_CONNECTION_ROLE));
const noChatConnection = computed(
  () => settings.loaded && chatConnections.value.length === 0,
);
const noNormalChatRole = computed(
  () =>
    settings.loaded &&
    chatConnections.value.length > 0 &&
    !chatConnections.value.some(
      ({ id }) => id === settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE),
    ),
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
    return 'No promptbook entries exist yet.';
  }
  return 'Added to the promptbook defaults of your profile.';
});

const lorebookHelp = computed(() => {
  if (lorebooksLoading.value && !lorebooksLoaded.value) return 'Loading lorebooks...';
  if (lorebooksLoaded.value && collections.lorebooks.length === 0) {
    return 'No lorebooks exist yet.';
  }
  return 'Added to the lorebook defaults of your profile.';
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

// The switches start from what the card says; its data may load after the pick.
watch(
  () => {
    const data = selectedUniverse.value?.data;
    const keys = (data?.characters ?? []).map((row) => row.key);
    return JSON.stringify([selectedUniverseId.value, data?.lorebook_default_off === true, data?.characters_default_on === true, keys]);
  },
  () => {
    const data = selectedUniverse.value?.data;
    universeLorebook.value = data?.lorebook_default_off !== true;
    universeCharacters.value =
      data?.characters_default_on === true ? (data.characters ?? []).map((row) => row.key) : [];
  },
  { immediate: true },
);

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
    selectedCharacterIds,
    universeCharacters,
    universeLorebook,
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

function retryCharacters(): void {
  void collections.refresh('characters');
}

function retryLorebooks(): void {
  void collections.refresh('lorebooks');
}

async function submit(): Promise<void> {
  if (creating.value || (!canCreate.value && !createdId.value)) return;
  createError.value = null;
  createErrorRequestId.value = undefined;
  if (createdId.value) {
    creating.value = true;
    await openCreated(createdId.value).finally(() => (creating.value = false));
    return;
  }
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
    characterIds: selectedCharacterIds.value,
    universeCharacters: universeCharacters.value,
    universeLorebook: universeLorebook.value,
  });
  // Held until the chat is open: a second press would create a second chat.
  try {
    const created = await chats.create(payload);
    if (created) await openCreated(created.id);
    else showCreateFailure();
  } finally {
    creating.value = false;
  }
}

function showCreateFailure(): void {
  const failure = chats.error;
  createError.value = failure?.message ?? 'Unable to create the chat. Check the fields and try again.';
  createErrorRequestId.value = failure?.requestId;
  // Snapshot the shared error into local state so it never surfaces as a
  // list-refresh error in the view behind the dialog.
  chats.clearError();
}

/** Open the new chat. If that fails, the next press opens it instead of making another. */
async function openCreated(id: string): Promise<void> {
  createdId.value = id;
  const failure = await router.push(`/chat/${encodeURIComponent(id)}`).catch((err: unknown) => err);
  if (failure) createError.value = 'Chat created, but opening it failed.';
  else closeOverlay();
}

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('universes');
  void collections.ensureLoaded('promptbook');
  void collections.ensureLoaded('lorebooks');
  void collections.ensureLoaded('characters'); // to pick from, and the name {{user}} stands for
});
</script>

<template>
  <UForm
    id="new-chat-form"
    data-new-chat-form
    class="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] items-start gap-4"
    @submit="submit"
  >
    <FormField label="Universe" help="The card you play: its rules, world and characters." name="universe">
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
    </FormField>

    <FormField label="Scenario" help="One way to start this card, with its own rules and greetings." name="scenario">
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
    </FormField>

    <GreetingPreview
      v-if="greetingText"
      data-new-chat-greeting
      class="col-span-full"
      :text="greetingText"
      :universe="selectedUniverse"
    />
    <VariantPager
      v-if="showGreetingPicker"
      noun="greeting"
      class="col-span-full -mt-2"
      :index="greetingIndex"
      :total="greetingChoices.length"
      :busy="creating"
      @step="greetingIndex += $event"
    />

    <FormField label="Name" name="name" :help="nameHelp">
      <UInput
        v-model="chatName"
        placeholder="Untitled chat"
        maxlength="200"
        :disabled="creating"
        class="w-full"
      />
    </FormField>

    <FormField label="Connection" help="The model that writes the replies. You can change it in the chat." name="connection">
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
      <p v-else-if="noNormalChatRole" data-new-chat-no-default class="mt-1 text-xs text-muted">
        No default is set.
        <ULink to="/connections/defaults" :active="true" class="underline">Choose one</ULink>
        to have it filled in here.
      </p>
    </FormField>

    <FormField label="Promptbook entries" name="promptbook" :help="promptbookHelp">
      <USelectMenu
        v-model="selectedPromptbookRefs"
        :items="promptbookOptions"
        multiple
        value-key="value"
        label-key="label"
        search-input
        clear
        :placeholder="promptbookLoading && !promptbookLoaded ? 'Loading promptbook...' : 'Add entries'"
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
    </FormField>

    <FormField label="Lorebooks" name="lorebooks" :help="lorebookHelp">
      <USelectMenu
        v-model="selectedLorebookRefs"
        :items="lorebookOptions"
        multiple
        value-key="value"
        label-key="label"
        search-input
        clear
        :placeholder="lorebooksLoading && !lorebooksLoaded ? 'Loading lorebooks...' : 'Add lorebooks'"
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
    </FormField>

    <FormField label="Your characters" name="characters" help="Characters of your library that join the party and speak for themselves.">
      <USelectMenu
        v-model="selectedCharacterIds"
        data-new-chat-characters
        :items="characterOptions"
        multiple
        value-key="value"
        label-key="label"
        search-input
        clear
        :placeholder="charactersLoading && !charactersLoaded ? 'Loading characters...' : 'Add characters'"
        :loading="charactersLoading"
        :disabled="creating || charactersLoading || !charactersLoaded"
        class="w-full"
      />
      <div v-if="charactersError" class="mt-2">
        <UAlert color="error" variant="subtle" title="Characters unavailable" :description="charactersError" role="alert">
          <template #actions>
            <UButton
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="charactersLoading"
              @click="retryCharacters"
            />
          </template>
        </UAlert>
      </div>
    </FormField>

    <NewChatUniverseParts
      v-if="selectedUniverse"
      v-model:lorebook="universeLorebook"
      v-model:characters="universeCharacters"
      :universe="selectedUniverse"
      :disabled="creating"
    />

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
      class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2"
    >
      <span v-if="!selectedUniverse" class="text-xs text-muted">Select a universe to start.</span>
      <span v-else-if="!selectedConnection" class="text-xs text-muted">
        Select a connection to start.
      </span>
      <UButton
        label="Cancel"
        color="neutral"
        variant="ghost"
        class="touch-target"
        :disabled="creating"
        @click="cancel"
      />
      <UButton
        form="new-chat-form"
        type="submit"
        label="Create chat"
        :icon="icons.plus"
        :loading="creating"
        :disabled="!canCreate"
        class="touch-target"
      />
    </div>
  </Teleport>
</template>
