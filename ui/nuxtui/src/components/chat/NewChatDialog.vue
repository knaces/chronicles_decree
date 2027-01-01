<script setup lang="ts">
// `chats.new` surface body (OverlaySurfaceDialog owns the DialogContainer).
// First the universe, picked in a browser that then folds to one line; its
// options follow: Style -> Scenario -> Persona -> Greeting -> Name -> Connection -> what
// the universe brings -> the optional extras. Another universe keeps what still
// fits. Blank names resolve to the client default before submit; connection
// preselection uses only a resolvable Normal chat profile role (never a
// fallback); profile promptbook/lorebook defaults are merged by the server on
// create, so only extras are selected here.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import FormField from '@/components/container/FormField.vue';
import PickedList from '@/components/container/PickedList.vue';
import ScrollPane from '@/components/container/ScrollPane.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import ReaderDialog from '@/components/library/ReaderDialog.vue';
import type { ToRead } from '@/components/library/ReaderDialog.vue';
import { LIBRARY_ADAPTERS } from '@/components/library/library-helpers';
import { bookSizeText } from '@/components/panels/lore-helpers';
import WorldTurns from '@/components/panels/WorldTurns.vue';
import { worldTriggerErrors, worldTurnsOf } from '@/components/panels/party-helpers';
import type { WorldTurnsDraft } from '@/components/panels/party-helpers';
import { instructionToggles } from '@/components/settings/chat-settings-helpers';
import { characterInstructions } from '@/composables/chat-characters';
import GreetingPicker from './GreetingPicker.vue';
import InstructionSwitches from './InstructionSwitches.vue';
import CategoryPicker from '@/components/library/CategoryPicker.vue';
import NewChatUniverseParts from './NewChatUniverseParts.vue';
import PersonaPicker from './PersonaPicker.vue';
import UniverseBrowser from './UniverseBrowser.vue';
import ScenarioCover from '@/components/media/ScenarioCover.vue';
import { icons } from '@/design/icons';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { closeOverlay } from '@/surfaces/overlay';
import type { SurfaceContext } from '@/surfaces/types';
import {
  CHAT_CONNECTION_ROLE,
  useChatsStore,
  useCollectionsStore,
  useSettingsStore,
  useUiStateStore,
} from '@/stores';
import { clampGreetingIndex } from '@/stores/chat-core';
import { getByPath } from '@/stores/helpers';
import type { Card } from '@/contracts/wire.generated';
import { CHAT_STYLE_TAGS, fixedChatStyle, taggedStyles } from '@/shared/chat-style';
import type { ChatStyle } from '@/shared/chat-style';
import { creatorsNotes, entityDisplayName, PICKER_FIELDS } from '@/shared/entities';
import { WORLD_SETTINGS } from '@/shared/party-run';
import {
  NO_SCENARIO_VALUE,
  buildNewChatPayload,
  buildScenarioOptions,
  defaultPersonaId,
  scenarioGreetings,
} from './new-chat-helpers';

const props = defineProps<{ context?: SurfaceContext }>();

const chats = useChatsStore();
const collections = useCollectionsStore();
const settings = useSettingsStore();
const uiState = useUiStateStore();
const router = useRouter();

/** Style the user picked here; null follows the profile and the universe. */
const pickedType = ref<ChatStyle | null>(null);
const CHAT_TYPES = [
  {
    value: 'story',
    label: 'Narrative',
    description: 'The universe tells the story and answers you. Party members add to it, and the story waits for you.',
  },
  {
    value: 'party',
    label: 'Free-form party',
    description: 'No narrator, and everyone is equal. The members answer you and each other, and keep talking until you pause or join in.',
  },
];
/** The world's turns as changed here; null leaves them to the profile. */
const pickedWorld = ref<WorldTurnsDraft | null>(null);
const world = computed(() => pickedWorld.value ?? worldTurnsOf({}, (path) => getByPath(settings.effectiveValues, path)));
const selectedUniverseId = ref('');
/** The browser is open again to pick another universe. */
const changingUniverse = ref(false);
const scenarioValue = ref(NO_SCENARIO_VALUE);
const scenarioId = computed(() =>
  scenarioValue.value === NO_SCENARIO_VALUE ? '' : scenarioValue.value,
);
const greetingIndex = ref(0);
/** Persona the user picked here; null follows the default. */
const pickedPersona = ref<string | null>(null);
const chatName = ref('');
const selectedConnectionId = ref('');
const selectedPromptbookRefs = ref<string[]>([]);
const selectedLorebookRefs = ref<string[]>([]);
/** Characters of the user's own library that join the party. */
const selectedCharacterIds = ref<string[]>([]);
/** Keys of characters bundled with the universe that join the party. */
const universeCharacters = ref<string[]>([]);
const universeLorebook = ref(true);
/** Entries switched for this chat, by lorebook: its id, or `universe`. */
const entrySwitches = ref<Record<string, Record<string, boolean>>>({});
/** Optional instructions that differ from what their card says. */
const instructionSwitches = ref<Record<string, boolean>>({});
const creating = ref(false);
/** The chat this dialog made, when it could not be opened. */
const createdId = ref('');
const createError = ref<string | null>(null);
const createErrorRequestId = ref<string | undefined>(undefined);

const entered = computed(
  () =>
    pickedType.value !== null ||
    pickedWorld.value !== null ||
    chatName.value.trim() !== '' ||
    pickedPersona.value !== null ||
    selectedPromptbookRefs.value.length > 0 ||
    selectedLorebookRefs.value.length > 0 ||
    selectedCharacterIds.value.length > 0 ||
    Object.keys(instructionSwitches.value).length > 0 ||
    Object.values(entrySwitches.value).some((map) => Object.keys(map).length > 0) ||
    selectedUniverseId.value !==
      (props.context?.entityKind === 'universe' ? (props.context.entityId ?? '') : ''),
);
const { target: footerTarget, close: cancel } = useOverlayDialogFooter(creating, entered);

const promptbookLoading = computed(() => collections.loading.promptbook);
const promptbookLoaded = computed(() => collections.loaded.promptbook);
const promptbookError = computed(() => collections.errors.promptbook?.message ?? null);

const lorebooksLoading = computed(() => collections.loading.lorebooks);
const lorebooksLoaded = computed(() => collections.loaded.lorebooks);
const lorebookError = computed(() => collections.errors.lorebooks?.message ?? null);

const charactersLoading = computed(() => collections.loading.characters);
const charactersLoaded = computed(() => collections.loaded.characters);
const charactersError = computed(() => collections.errors.characters?.message ?? null);

// The default waits for all it depends on, so it never flips under the user.
const defaultPersona = computed(() =>
  settings.loaded && charactersLoaded.value && uiState.hydrated
    ? defaultPersonaId(
        getByPath(settings.effectiveValues, 'party.user_character_id'),
        uiState.prefs.lastPersonaId,
        collections.characters,
      )
    : null,
);
const personaId = computed(() => pickedPersona.value ?? defaultPersona.value);
const personaName = computed(() => {
  if (personaId.value === null) return undefined;
  const sheet = collections.characters.find((entry) => entry.id === personaId.value);
  return sheet ? entityDisplayName(sheet) : '';
});
/** Who joins beside the user: the persona is never one of them. */
const partyCharacterIds = computed(() =>
  selectedCharacterIds.value.filter((id) => id !== personaId.value),
);
const partySize = computed(() => partyCharacterIds.value.length + universeCharacters.value.length);
const characterOptions = computed(() =>
  collections.characters.filter((sheet) => sheet.id !== personaId.value).map((sheet) => ({ label: entityDisplayName(sheet) || sheet.id,
    value: sheet.id,
    text: sheet.data?.description?.description ?? '',
    description: creatorsNotes(sheet),
  })),
);

const settingsLoading = computed(() => settings.loading);
const settingsError = computed(() => settings.error?.message ?? null);

const selectedUniverse = computed<Card | null>(
  () => collections.universes.find((universe) => universe.id === selectedUniverseId.value) ?? null,
);

const fixedType = computed(() => fixedChatStyle(getByPath(settings.effectiveValues, 'chat.new_type')));
const universeTypes = computed(() => taggedStyles(selectedUniverse.value));
const chatType = computed<ChatStyle>({
  get: () =>
    pickedType.value ??
    fixedType.value ??
    universeTypes.value[0] ??
    'story',
  set: (type) => (pickedType.value = type),
});
/** What the tags of the universe say about the style, next to the choice. */
const styleNote = computed(() => {
  const [first, second] = universeTypes.value;
  if (first && second) {
    return { text: `This universe suits both styles and leans to ${CHAT_STYLE_TAGS[first]}.`, tone: 'text-success' };
  }
  if (!first || pickedType.value || fixedType.value) return null;
  return { text: 'Selected because this universe is tagged for it.', tone: 'text-muted' };
});

const browsing = computed(() => changingUniverse.value || selectedUniverse.value === null);

const changeButton = ref<{ $el?: HTMLElement } | null>(null);
/** Back from the browser to the options, with the focus where it was. */
async function closeBrowser(): Promise<void> {
  changingUniverse.value = false;
  await nextTick();
  changeButton.value?.$el?.focus?.();
}
function pickUniverse(id: string): void {
  selectedUniverseId.value = id;
  void closeBrowser();
}

const scenarioOptions = computed(() => buildScenarioOptions(selectedUniverse.value?.data?.scenarios));

const selectedScenario = computed(() => {
  if (!selectedUniverse.value || scenarioId.value === '') return null;
  const scenarios = selectedUniverse.value.data?.scenarios ?? [];
  return scenarios.find((scenario) => scenario.name === scenarioId.value) ?? null;
});

const greetingChoices = computed(() => scenarioGreetings(selectedScenario.value));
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

const promptbookOptions = computed(() =>
  collections.promptbookEntries.map((entry) => ({
    label: entry.name || entry.display_name || entry.id,
    value: entry.id,
    text: entry.text,
    description: creatorsNotes(entry),
  })),
);
const lorebookOptions = computed(() =>
  collections.lorebooks.map((book) => ({
    label: book.display_name || book.name || book.id,
    value: book.id,
    description: creatorsNotes(book),
  })),
);

/** Which of the user's own tracks the chat plays, as changed here; null leaves it to the profile. */
const pickedCategories = ref<string[] | null>(null);
const musicOn = computed(() => (getByPath(settings.effectiveValues, 'music.mode') ?? 'off') !== 'off');
const musicCategories = computed(() => {
  const own = getByPath(settings.effectiveValues, 'music.categories');
  return pickedCategories.value ?? (Array.isArray(own) ? own.map(String) : []);
});

/** The lorebook or character open for reading on top of the form. */
const reading = ref<ToRead | null>(null);
/** The lorebooks the chat gets: those of the profile, then the ones picked here. */
const pickedLorebooks = computed(() => {
  const defaults = getByPath(settings.effectiveValues, 'prompting.lorebook');
  const own = Array.isArray(defaults) ? defaults : [];
  return [...new Set([...own, ...selectedLorebookRefs.value])].flatMap((id) => {
    const book = collections.lorebooks.find((item) => item.id === id);
    return book ? [{ ...book, fromProfile: own.includes(id) }] : [];
  });
});

const readingBook = computed(() =>
  reading.value?.kind === 'universe' ? 'universe' : reading.value?.kind === 'lorebook' ? reading.value.id : '',
);
const switchedIn = (book: string): number => Object.keys(entrySwitches.value[book] ?? {}).length;
const entryChoices = computed<Record<string, boolean>>(() =>
  Object.assign({}, ...['universe', ...pickedLorebooks.value.map((book) => book.id)].map((id) => entrySwitches.value[id])),
);

/** The server gives a picked universe character its library id when the chat is made. */
const universeInstructions = computed(() => {
  const data = selectedUniverse.value?.data;
  return instructionToggles(
    [
      ...(data?.instructions ?? []),
      ...(data?.post_instructions ?? []),
      ...characterInstructions(
        (data?.characters ?? [])
          .filter((row) => universeCharacters.value.includes(row.key))
          .map((row) => ({ id: `universe:${row.key}`, name: row.name, data: row.data })),
      ),
    ],
    chatType.value,
  );
});
const libraryInstructions = computed(() =>
  instructionToggles(
    characterInstructions(
      [personaId.value, ...partyCharacterIds.value].flatMap((id) => {
        const sheet = collections.characters.find((item) => item.id === id);
        return sheet?.data ? [{ id: sheet.id, name: entityDisplayName(sheet), data: sheet.data }] : [];
      }),
    ),
    chatType.value,
  ),
);
/** The choices for the instructions this chat has now. */
const instructionChoices = computed(() => {
  const names = new Set([...universeInstructions.value, ...libraryInstructions.value].map((set) => set.name));
  return Object.fromEntries(Object.entries(instructionSwitches.value).filter(([name]) => names.has(name)));
});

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
    !browsing.value &&
    (scenarioId.value === '' || selectedScenario.value !== null) &&
    selectedConnection.value !== null &&
    (chatType.value !== 'party' || Object.keys(worldTriggerErrors(world.value.on, world.value.triggers)).length === 0) &&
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
  // What was switched in the last universe says nothing about this one.
  const { universe: _, ...books } = entrySwitches.value;
  entrySwitches.value = books;
  const kept = new Set(libraryInstructions.value.map((set) => set.name));
  instructionSwitches.value = Object.fromEntries(Object.entries(instructionSwitches.value).filter(([name]) => kept.has(name)));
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
    pickedPersona,
    chatName,
    selectedConnectionId,
    selectedPromptbookRefs,
    selectedLorebookRefs,
    selectedCharacterIds,
    universeCharacters,
    universeLorebook,
    entrySwitches,
    instructionSwitches,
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
  const chosen = {
    ...(chatType.value === 'party' && pickedWorld.value
      ? { [WORLD_SETTINGS.on]: pickedWorld.value.on, [WORLD_SETTINGS.triggers]: pickedWorld.value.triggers }
      : {}),
    ...(musicOn.value && pickedCategories.value ? { 'music.categories': pickedCategories.value } : {}),
    ...(Object.keys(entryChoices.value).length > 0 ? { 'toggles.lore_entries': entryChoices.value } : {}),
    ...(Object.keys(instructionChoices.value).length > 0 ? { 'toggles.instructions': instructionChoices.value } : {}),
  };
  const payload = buildNewChatPayload({
    type: chatType.value,
    name: chatName.value,
    universeId: universe.id,
    scenario: scenarioId.value,
    personaId: personaId.value,
    connectionId: connection.id,
    promptbookRefs: selectedPromptbookRefs.value,
    lorebookRefs: selectedLorebookRefs.value,
    greetingIndex: greetingIndex.value,
    greetings: greetingChoices.value,
    characterIds: partyCharacterIds.value,
    universeCharacters: universeCharacters.value,
    universeLorebook: universeLorebook.value,
    settings: Object.keys(chosen).length > 0 ? chosen : null,
  });
  // Held until the chat is open: a second press would create a second chat.
  try {
    const created = await chats.create(payload);
    if (created) {
      const persona = payload.user_character_id;
      if (typeof persona === 'string' && persona !== uiState.prefs.lastPersonaId) {
        void uiState.setPref('lastPersonaId', persona);
      }
      await openCreated(created.id);
    } else showCreateFailure();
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
  <ScrollPane class="flex-1">
    <UForm
      id="new-chat-form"
      data-new-chat-form
      class="grid min-w-0 grid-cols-1 items-start gap-4 p-1 pe-3 sm:grid-cols-2"
      @submit="submit"
    >
      <UniverseBrowser
        v-if="browsing"
        class="col-span-full"
        :chat-type="pickedType ?? fixedType"
        :selected="selectedUniverse"
        @pick="pickUniverse"
        @keep="closeBrowser"
      />
      <template v-else-if="selectedUniverse">
        <div
          data-new-chat-universe
          class="col-span-full flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-default bg-elevated/40 px-3 py-2"
        >
          <div class="min-w-0 flex-1 basis-56">
            <p class="m-0 font-semibold wrap-anywhere text-highlighted">{{ LIBRARY_ADAPTERS.universes.label(selectedUniverse) }}</p>
            <p class="m-0 text-xs wrap-anywhere text-muted">{{ LIBRARY_ADAPTERS.universes.metaText(selectedUniverse) }}</p>
            <CreatorsNotes class="text-xs text-muted" :text="creatorsNotes(selectedUniverse)" />
          </div>
          <UButton
            ref="changeButton"
            data-new-chat-universe-change
            label="Change"
            title="Pick another universe; what you entered stays"
            aria-label="Change universe"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="creating"
            @click="changingUniverse = true"
          />
        </div>

        <div class="col-span-full flex min-w-0 flex-col gap-2">
          <URadioGroup
            v-model="chatType"
            data-new-chat-type
            :items="CHAT_TYPES"
            legend="Style of the chat"
            orientation="horizontal"
            variant="card"
            :disabled="creating"
            :ui="{ fieldset: 'gap-3 max-sm:flex-col', item: 'min-w-0 flex-1', label: 'font-semibold' }"
          />
          <p v-if="styleNote" data-new-chat-style-note class="m-0 text-xs" :class="styleNote.tone">{{ styleNote.text }}</p>
        </div>

        <WorldTurns
          v-if="chatType === 'party'"
          class="col-span-full"
          :on="world.on"
          :triggers="world.triggers"
          :members="partySize || undefined"
          :disabled="creating"
          @update:on="pickedWorld = { ...world, on: $event }"
          @update:triggers="pickedWorld = { ...world, triggers: $event }"
        />

        <FormField label="Scenario" help="One way to start this card, with its own rules and greetings." name="scenario">
          <USelectMenu
            :filter-fields="PICKER_FIELDS"
            :model-value="scenarioValue"
            value-key="value"
            :items="scenarioOptions"
            placeholder="No scenario"
            :disabled="creating"
            class="w-full"
            @update:model-value="pickScenario"
          >
            <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          </USelectMenu>
          <p
            v-if="scenarioNote"
            data-new-chat-scenario-note
            class="mt-2 whitespace-pre-wrap break-words text-sm text-muted"
          >
            {{ scenarioNote }}
          </p>
          <ScenarioCover class="mt-2" :universe-id="selectedUniverse.id" :scenario="scenarioId" :label="scenarioId" />
        </FormField>

        <FormField label="Your persona" help="The character you play. The AI gets their description, and {{user}} becomes their name." name="persona">
          <PersonaPicker
            :model-value="personaId ?? ''"
            :loading="personaId === null"
            :disabled="creating || !charactersLoaded"
            @update:model-value="pickedPersona = $event"
          />
        </FormField>

        <GreetingPicker
          v-if="greetingChoices.length > 0"
          v-model:index="greetingIndex"
          data-new-chat-greeting
          class="col-span-full"
          :greetings="greetingChoices"
          :universe="selectedUniverse"
          :user-name="personaName"
          :disabled="creating"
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
          <USelectMenu
            v-model="selectedConnectionId"
            value-key="value"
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

        <NewChatUniverseParts
          v-model:lorebook="universeLorebook"
          v-model:characters="universeCharacters"
          v-model:instructions="instructionSwitches"
          :instruction-sets="universeInstructions"
          :switched-entries="switchedIn('universe')"
          :universe="selectedUniverse"
          :connection-id="selectedConnectionId"
          :disabled="creating"
          @view-lorebook="reading = { kind: 'universe', id: selectedUniverse.id }"
          @view-character="reading = { kind: 'character', universeId: selectedUniverse.id, key: $event }"
        />

        <fieldset
          data-new-chat-extras
          class="col-span-full m-0 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] items-start gap-4 rounded-md border border-default px-3 pt-1 pb-3"
        >
          <legend class="px-1 text-sm font-semibold text-toned">Add from your library</legend>
          <FormField label="Promptbook entries" name="promptbook" :help="promptbookHelp">
            <USelectMenu
              :filter-fields="PICKER_FIELDS"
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
            >
              <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
            </USelectMenu>
            <PickedList
              v-model="selectedPromptbookRefs"
              :items="promptbookOptions"
              label="Added promptbook entries, in the order of the prompt"
              :disabled="creating"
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
              :filter-fields="PICKER_FIELDS"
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
            >
              <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
            </USelectMenu>
            <ul v-if="pickedLorebooks.length > 0" data-new-chat-lorebooks class="mt-2 mb-0 flex list-none flex-col gap-1 p-0">
              <li v-for="book in pickedLorebooks" :key="book.id" class="flex min-w-0 items-center gap-2 text-xs">
                <span class="min-w-0 flex-1 wrap-anywhere text-muted">
                  <span class="text-default">{{ entityDisplayName(book) || book.id }}</span>
                  <template v-if="book.size">: {{ bookSizeText(book.size.entries, book.size.tokens) }}</template>
                  <template v-if="book.fromProfile">, from your profile</template>
                  <template v-if="switchedIn(book.id) > 0">, {{ switchedIn(book.id) }} switched for this chat</template>
                </span>
                <UButton
                  :data-new-chat-lorebook-view="book.id"
                  label="View entries"
                  title="Read its entries and switch them for this chat"
                  :aria-label="`View entries of ${entityDisplayName(book) || book.id}`"
                  :icon="icons.eye"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  class="touch-target"
                  @click="reading = { kind: 'lorebook', id: book.id }"
                />
              </li>
            </ul>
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
              :filter-fields="PICKER_FIELDS"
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
            >
              <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
            </USelectMenu>
            <PickedList
              v-model="selectedCharacterIds"
              :items="characterOptions"
              label="Added characters, in the order of the party"
              :disabled="creating"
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

          <CategoryPicker
            v-if="musicOn"
            :model-value="musicCategories"
            :disabled="creating"
            help="Which of your own tracks this chat plays. None chosen: all of them. You can change it in the chat at any time."
            @update:model-value="(value) => (pickedCategories = value)"
          />

          <InstructionSwitches
            v-model="instructionSwitches"
            class="col-span-full"
            title="Optional instructions of these characters"
            :sets="libraryInstructions"
            :disabled="creating"
          />
        </fieldset>
      </template>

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
  </ScrollPane>

  <ReaderDialog
    v-model="reading"
    :switches="entrySwitches[readingBook] ?? {}"
    :book-off="readingBook === 'universe' && !universeLorebook"
    :disabled="creating"
    @update:switches="entrySwitches = { ...entrySwitches, [readingBook]: $event }"
  />

  <Teleport v-if="footerTarget" :to="footerTarget">
    <div
      data-new-chat-footer
      class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2"
    >
      <span v-if="browsing" class="text-xs text-muted">Pick a universe to start.</span>
      <span v-else-if="!selectedConnection" class="text-xs text-muted">
        Select a connection to start.
      </span>
      <span v-else-if="chatType === 'party' && partySize < 2" data-new-chat-party-hint class="text-xs text-muted">
        {{ partySize === 0 ? 'Nobody is in the party yet.' : 'Only one character is in the party.' }} Add characters above, or later in the party panel.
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
