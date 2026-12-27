<script setup lang="ts">
// Chat settings General tab, in groups that sit side by side where they fit:
// name and connection, context size, instruction sets and promptbook entries,
// records and expressions. The connection applies at once; the rest is the
// draft of ChatSettingsDialog.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ConnectionPicker from '@/components/chat/ConnectionPicker.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import PickedList from '@/components/container/PickedList.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import { scenarioLabel } from '@/stores';
import ChatSettingsField from './ChatSettingsField.vue';
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import { FROM_SETTINGS } from './chat-settings-inherited';
import type { InheritedText } from './chat-settings-inherited';
import {
  CHAT_NAME_MAX_LENGTH,
  chatSettingDef,
  chatTabDefs,
  hasOverride,
  normalizeRefArray,
  parseBooleanMapInput,
  withToggle,
} from './chat-settings-helpers';
import type {
  ChatSettingDef,
  ChatSettingsValues,
  InstructionToggle,
  SelectOption,
} from './chat-settings-helpers';

const props = withDefaults(
  defineProps<{
    name: string;
    nameError?: string | null;
    draft: ChatSettingsValues;
    errors: Record<string, string>;
    /** The one that writes in this chat; null while not known. */
    connection?: ConnectionDTO | null;
    inherited?: InheritedText;
    /** Model of this chat and the most it takes; null while not known. */
    contextLimit?: { model: string; tokens: number } | null;
    instructions: InstructionToggle[];
    promptbookOptions: SelectOption[];
    promptbookLoading: boolean;
    promptbookLoaded: boolean;
    promptbookError?: string | null;
  }>(),
  {
    nameError: null,
    connection: null,
    inherited: () => FROM_SETTINGS,
    contextLimit: null, promptbookError: null },
);

const emit = defineEmits<{
  'set-name': [value: string];
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
  'retry-promptbook': [];
}>();

const promptbookDef = chatSettingDef('promptbook.refs') as ChatSettingDef;
const contextDefs = chatTabDefs('general').filter((def) => def.type === 'int');
const instructionsDef = chatSettingDef('toggles.instructions') as ChatSettingDef;
const promptbookOffDef = chatSettingDef('toggles.promptbook') as ChatSettingDef;
const boolDefs = chatTabDefs('general').filter((def) => def.type === 'bool');
const choiceDefs = chatTabDefs('general').filter((def) => def.choices);

const connectionFacts = computed(() => {
  const now = props.connection;
  if (!now) return '';
  return `${now.model.trim() || 'No model chosen'}, ${now.context_size.toLocaleString('en-US')} tokens of context`;
});

const promptbookSelected = computed<string[]>(() => {
  if (!hasOverride(promptbookDef.key, props.draft)) return [];
  return normalizeRefArray(props.draft[promptbookDef.key]) ?? [];
});

const promptbookPlaceholder = computed(() =>
  props.promptbookLoading && !props.promptbookLoaded
    ? 'Loading promptbook...'
    : 'Add promptbook extras',
);

const promptbookDisabled = computed(
  () => props.promptbookLoading && !props.promptbookLoaded,
);

function onNameInput(value: unknown): void {
  emit('set-name', value === null || value === undefined ? '' : String(value));
}

function setValue(key: string, value: unknown): void {
  emit('set-value', key, value);
}

function clearValue(key: string): void {
  emit('clear-value', key);
}

function onPromptbookRefs(value: unknown): void {
  if (value === null || value === undefined) {
    emit('clear-value', promptbookDef.key);
    return;
  }
  const refs = normalizeRefArray(value);
  if (refs === null) return;
  emit('set-value', promptbookDef.key, refs);
}

const instructionMap = computed(() => parseBooleanMapInput(props.draft[instructionsDef.key]) ?? {});
// An entry is on unless switched off, by id or by name.
const promptbookOff = computed(() => {
  const map = parseBooleanMapInput(props.draft[promptbookOffDef.key]) ?? {};
  return props.promptbookOptions
    .filter(({ value, label }) => (map[value] ?? map[label]) === false)
    .map(({ value }) => value);
});

function setToggle(key: string, name: string, on: boolean, initial: boolean): void {
  const next = withToggle(props.draft[key], name, on, initial);
  if (next) setValue(key, next);
  else clearValue(key);
}
function setPromptbookOff(ids: string[]): void {
  if (ids.length === 0) clearValue(promptbookOffDef.key);
  else setValue(promptbookOffDef.key, Object.fromEntries(ids.map((id) => [id, false])));
}

function overrideFor(key: string): boolean {
  return hasOverride(key, props.draft);
}
</script>

<template>
  <div class="flex min-w-0 flex-wrap items-start gap-4">
    <FormSection title="Name and connection" name="chat-settings-name" form :fields="1">
      <FormField
        label="Chat name"
        help="Shown in your list of chats."
        name="name"
        :error="props.nameError || undefined"
      >
        <UInput
          data-chat-settings-name
          :model-value="props.name"
          placeholder="Chat name"
          :maxlength="CHAT_NAME_MAX_LENGTH"
          class="w-full"
          @update:model-value="onNameInput"
        />
      </FormField>
      <div data-chat-settings-connection class="flex min-w-0 flex-col gap-1">
        <span class="text-sm font-medium text-default">Connection</span>
        <ConnectionPicker />
        <p v-if="connectionFacts" data-connection-facts class="m-0 text-meta wrap-anywhere text-muted">{{ connectionFacts }}</p>
        <p class="m-0 text-meta text-muted">Applies at once; the box below the messages is the same choice.</p>
      </div>
    </FormSection>
    <FormSection title="Context, lore and recall" name="chat-settings-context" form :fields="2">
      <ChatSettingsNumberField
        v-for="def in contextDefs"
        :key="def.key"
        :def="def"
        :draft-value="props.draft[def.key]"
        :override="overrideFor(def.key)"
        :error="props.errors[def.key]"
        :limit="def.key === 'context.settings.max_tokens' ? props.contextLimit : null"
        :placeholder="props.inherited(def.key)"
        @set-value="(value) => setValue(def.key, value)"
        @clear="clearValue(def.key)"
      />
    </FormSection>
    <FormSection title="Instructions and promptbook" name="chat-settings-instructions" form :fields="2">
      <ChatSettingsField
        v-if="props.instructions.length > 0"
        :def="instructionsDef"
        :override="overrideFor(instructionsDef.key)"
        :error="props.errors[instructionsDef.key]"
        @clear="clearValue(instructionsDef.key)"
      >
        <ul :data-setting-input="instructionsDef.key" class="m-0 flex list-none flex-col gap-1.5 p-0">
          <li v-for="set in props.instructions" :key="set.name">
            <USwitch
              size="sm"
              :label="set.label ?? scenarioLabel(set.name)"
              :model-value="instructionMap[set.name] ?? set.initial"
              @update:model-value="setToggle(instructionsDef.key, set.name, $event, set.initial)"
            />
          </li>
        </ul>
      </ChatSettingsField>
      <ChatSettingsField
        :def="promptbookOffDef"
        :override="overrideFor(promptbookOffDef.key)"
        :error="props.errors[promptbookOffDef.key]"
        @clear="clearValue(promptbookOffDef.key)"
      >
        <USelectMenu
          :data-setting-input="promptbookOffDef.key"
          :model-value="promptbookOff"
          :items="props.promptbookOptions"
          multiple
          value-key="value"
          label-key="label"
          search-input
          placeholder="None"
          :disabled="promptbookDisabled"
          class="w-full"
          @update:model-value="setPromptbookOff"
        />
      </ChatSettingsField>
      <ChatSettingsField
        :def="promptbookDef"
        :override="promptbookSelected.length > 0"
        :error="props.errors[promptbookDef.key]"
        @clear="clearValue(promptbookDef.key)"
      >
        <USelectMenu
          :model-value="promptbookSelected"
          :items="props.promptbookOptions"
          multiple
          value-key="value"
          label-key="label"
          search-input
          clear
          :placeholder="promptbookPlaceholder"
          :loading="props.promptbookLoading"
          :disabled="promptbookDisabled"
          class="w-full"
          @update:model-value="onPromptbookRefs"
        />
        <PickedList
          :model-value="promptbookSelected"
          :items="props.promptbookOptions"
          label="Added promptbook entries, in the order of the prompt"
          @update:model-value="onPromptbookRefs"
        />
        <div v-if="props.promptbookError" class="mt-2">
          <UAlert
            data-promptbook-error
            color="error"
            variant="subtle"
            title="Promptbook unavailable"
            :description="props.promptbookError"
            role="alert"
          >
            <template #actions>
              <UButton
                type="button"
                label="Retry"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="props.promptbookLoading"
                @click="emit('retry-promptbook')"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
        </div>
        <p
          v-else-if="props.promptbookLoaded && props.promptbookOptions.length === 0"
          data-promptbook-empty
          class="mt-2 text-xs text-muted"
        >
          No promptbook entries exist yet.
        </p>
      </ChatSettingsField>
    </FormSection>
    <FormSection title="Records and expressions" name="chat-settings-records" form :fields="1">
      <ChatSettingsField
        v-for="def in boolDefs"
        :key="def.key"
        :def="def"
        :override="overrideFor(def.key)"
        :error="props.errors[def.key]"
        @clear="clearValue(def.key)"
      >
        <div class="flex items-center gap-2">
          <USwitch
            :data-setting-input="def.key"
            :model-value="overrideFor(def.key) ? props.draft[def.key] === true : true"
            @update:model-value="(value) => setValue(def.key, Boolean(value))"
          />
          <span class="text-xs text-muted">
            {{ overrideFor(def.key) ? (props.draft[def.key] === true ? 'On for this chat' : 'Off for this chat') : 'On (default)' }}
          </span>
        </div>
      </ChatSettingsField>
      <ChatSettingsField
        v-for="def in choiceDefs"
        :key="def.key"
        :def="def"
        :override="overrideFor(def.key)"
        :error="props.errors[def.key]"
        @clear="clearValue(def.key)"
      >
        <USelect
          :data-setting-input="def.key"
          :model-value="(props.draft[def.key] as string | undefined) ?? undefined"
          :items="[...(def.choices ?? [])]"
          :placeholder="props.inherited(def.key)"
          class="w-full"
          @update:model-value="(value) => setValue(def.key, value)"
        />
      </ChatSettingsField>
    </FormSection>
  </div>
</template>
