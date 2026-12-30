<script setup lang="ts">
// Chat settings General tab, in groups that sit side by side where they fit:
// name and connection, lore and recall, example messages, records and pictures. The connection
// applies at once and what it holds is only shown; the rest is the draft of
// ChatSettingsDialog.
import { computed, inject } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ConnectionPicker from '@/components/chat/ConnectionPicker.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { icons } from '@/design/icons';
import type { ConnectionDTO } from '@/contracts/wire.generated';
import ChatSettingsField from './ChatSettingsField.vue';
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import { CHAT_DEFAULTS, FROM_SETTINGS, NO_CHAT_DEFAULTS } from './chat-settings-inherited';
import type { InheritedText } from './chat-settings-inherited';
import {
  CHAT_NAME_MAX_LENGTH,
  chatTabDefs,
  hasOverride,
} from './chat-settings-helpers';
import type { ChatSettingsValues } from './chat-settings-helpers';

const props = withDefaults(
  defineProps<{
    name: string;
    nameError?: string | null;
    draft: ChatSettingsValues;
    errors: Record<string, string>;
    /** The one that writes in this chat; null while not known. */
    connection?: ConnectionDTO | null;
    inherited?: InheritedText;
    /** After how many turns its prompt is built anew, in words. */
    rebuild?: string;
  }>(),
  {
    nameError: null,
    connection: null,
    inherited: () => FROM_SETTINGS,
    rebuild: '',
  },
);

const emit = defineEmits<{
  'set-name': [value: string];
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
  'edit-connection': [];
}>();

const isExample = (key: string): boolean => key.startsWith('scroll.examples.');
const exampleDefs = chatTabDefs('general').filter((def) => isExample(def.key));
const contextDefs = chatTabDefs('general').filter((def) => def.type === 'int' && !isExample(def.key));
const boolDefs = chatTabDefs('general').filter((def) => def.type === 'bool');
const choiceDefs = chatTabDefs('general').filter((def) => def.choices && !isExample(def.key));

const connectionFacts = computed(() => {
  const now = props.connection;
  if (!now) return [];
  return [
    { label: 'Model', value: now.model.trim() || 'None chosen' },
    { label: 'Context size', value: `${now.context_size.toLocaleString('en-US')} tokens` },
    ...(props.rebuild ? [{ label: 'Prompt rebuilt after', value: props.rebuild }] : []),
  ];
});

const defaults = inject(CHAT_DEFAULTS, NO_CHAT_DEFAULTS);
/** The number of turns counts for Periodic only; one that blocks saving stays to be fixed. */
const shownExampleDefs = computed(() => {
  const mode = props.draft['scroll.examples.mode'] ?? defaults.value('scroll.examples.mode');
  return exampleDefs.filter((def) => def.choices || mode === 'periodic' || props.errors[def.key]);
});
/** How the two lore fields work together, with the numbers of this chat. */
const loreLimit = computed(() => {
  const held = (key: string): number => Number(props.draft[key] ?? defaults.value(key)) || 0;
  const count = (value: number): string => value.toLocaleString('en-US');
  const percent = held('scroll.lore.percent');
  const tokens = held('scroll.lore.tokens');
  const size = props.connection?.context_size ?? 0;
  const share = Math.round((percent * size) / 100);
  const shareText = size > 0 ? `${percent}% of the context (${count(share)} tokens)` : `${percent}% of the context`;
  if (percent <= 0 && tokens <= 0) return 'Lore has no limit of its own.';
  if (tokens <= 0) return `Lore gets at most ${shareText}.`;
  if (percent <= 0) return `Lore gets at most ${count(tokens)} tokens.`;
  if (size <= 0) return `Lore gets at most ${shareText} or ${count(tokens)} tokens, whichever is less.`;
  return `Lore gets at most ${count(Math.min(share, tokens))} tokens: the smaller of ${shareText} and ${count(tokens)} tokens.`;
});

function onNameInput(value: unknown): void {
  emit('set-name', value === null || value === undefined ? '' : String(value));
}

function setValue(key: string, value: unknown): void {
  emit('set-value', key, value);
}

function clearValue(key: string): void {
  emit('clear-value', key);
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
        <p class="m-0 text-meta text-muted">Applies at once; the box below the messages is the same choice.</p>
      </div>
      <div v-if="connectionFacts.length > 0" data-connection-facts class="flex min-w-0 flex-col items-start gap-2">
        <dl class="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
          <template v-for="fact in connectionFacts" :key="fact.label">
            <dt class="text-muted">{{ fact.label }}</dt>
            <dd class="m-0 wrap-anywhere text-default">{{ fact.value }}</dd>
          </template>
        </dl>
        <UButton
          type="button"
          :icon="icons.pencil"
          label="Edit connection"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target"
          data-connection-edit
          @click="emit('edit-connection')"
        />
      </div>
    </FormSection>
    <FormSection title="Lore and recall" name="chat-settings-context" form :fields="2">
      <p data-lore-limit class="m-0 text-sm text-default">{{ loreLimit }}</p>
      <ChatSettingsNumberField
        v-for="def in contextDefs"
        :key="def.key"
        data-form-cell
        :def="def"
        :draft-value="props.draft[def.key]"
        :override="overrideFor(def.key)"
        :error="props.errors[def.key]"
        :placeholder="props.inherited(def.key)"
        @set-value="(value) => setValue(def.key, value)"
        @clear="clearValue(def.key)"
      />
    </FormSection>
    <FormSection title="Example messages" name="chat-settings-examples" form :fields="2">
      <template v-for="def in shownExampleDefs" :key="def.key">
        <ChatSettingsField
          v-if="def.choices"
          data-form-cell
          :def="def"
          :override="overrideFor(def.key)"
          :error="props.errors[def.key]"
          @clear="clearValue(def.key)"
        >
          <USelect
            :data-setting-input="def.key"
            :model-value="(props.draft[def.key] as string | undefined) ?? undefined"
            :items="[...def.choices]"
            :placeholder="props.inherited(def.key)"
            class="w-full"
            @update:model-value="(value) => setValue(def.key, value)"
          />
        </ChatSettingsField>
        <ChatSettingsNumberField
          v-else
          data-form-cell
          :def="def"
          :draft-value="props.draft[def.key]"
          :override="overrideFor(def.key)"
          :error="props.errors[def.key]"
          :placeholder="props.inherited(def.key)"
          @set-value="(value) => setValue(def.key, value)"
          @clear="clearValue(def.key)"
        />
      </template>
    </FormSection>
    <FormSection title="Records and pictures" name="chat-settings-records" form :fields="2">
      <ChatSettingsField
        v-for="def in boolDefs"
        :key="def.key"
        data-form-cell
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
        data-form-cell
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
