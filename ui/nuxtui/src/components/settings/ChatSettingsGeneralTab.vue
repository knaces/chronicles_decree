<script setup lang="ts">
// Chat settings General tab: name, read-only connection override summary
// (the composer owns the connection picker), promptbook extras, context
// limits, and toggles. Draft state lives in ChatSettingsDialog.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ChatSettingsField from './ChatSettingsField.vue';
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import {
  CHAT_NAME_MAX_LENGTH,
  chatSettingDef,
  chatTabDefs,
  formatBooleanMapInput,
  hasOverride,
  normalizeRefArray,
} from './chat-settings-helpers';
import type {
  ChatSettingDef,
  ChatSettingsValues,
  ConnectionSummary,
  SelectOption,
} from './chat-settings-helpers';

const props = withDefaults(
  defineProps<{
    name: string;
    nameError?: string | null;
    draft: ChatSettingsValues;
    errors: Record<string, string>;
    connectionSummary: ConnectionSummary;
    promptbookOptions: SelectOption[];
    promptbookLoading: boolean;
    promptbookLoaded: boolean;
    promptbookError?: string | null;
  }>(),
  { nameError: null, promptbookError: null },
);

const emit = defineEmits<{
  'set-name': [value: string];
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
  'retry-promptbook': [];
}>();

const promptbookDef = chatSettingDef('promptbook.refs') as ChatSettingDef;
const contextDefs = chatTabDefs('general').filter((def) => def.type === 'int');
const boolMapDefs = chatTabDefs('general').filter((def) => def.type === 'bool-map');
const boolDefs = chatTabDefs('general').filter((def) => def.type === 'bool');
const choiceDefs = chatTabDefs('general').filter((def) => def.choices);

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

function onBoolMapInput(key: string, value: unknown): void {
  setValue(key, value === null || value === undefined ? '' : String(value));
}

function overrideFor(key: string): boolean {
  return hasOverride(key, props.draft);
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <UFormField
      label="Chat name"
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
    </UFormField>

    <section aria-labelledby="chat-settings-connection-heading" class="flex flex-col gap-2">
      <h3 id="chat-settings-connection-heading" class="text-sm font-semibold text-highlighted">
        Connection
      </h3>
      <div class="flex flex-wrap items-center gap-2">
        <UBadge
          v-if="props.connectionSummary.source"
          :label="props.connectionSummary.source === 'override' ? 'Override' : 'Inherited'"
          :color="props.connectionSummary.source === 'override' ? 'primary' : 'neutral'"
          variant="subtle"
          size="sm"
        />
        <UAlert
          v-if="props.connectionSummary.warning"
          data-connection-summary
          color="warning"
          variant="subtle"
          :title="props.connectionSummary.text"
          class="w-full"
        />
        <p
          v-else
          data-connection-summary
          class="text-sm"
          :class="props.connectionSummary.loading ? 'text-muted' : 'text-default'"
        >
          {{ props.connectionSummary.text }}
        </p>
      </div>
      <p class="text-xs text-muted">Change the connection in the chat composer.</p>
    </section>

    <section aria-label="Promptbook" class="flex flex-col gap-3">
      <ChatSettingsField
        :def="promptbookDef"
        :override="overrideFor(promptbookDef.key)"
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
    </section>

    <section aria-labelledby="chat-settings-context-heading" class="flex flex-col gap-3">
      <h3 id="chat-settings-context-heading" class="text-sm font-semibold text-highlighted">
        Context limits
      </h3>
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-x-4 gap-y-3">
        <ChatSettingsNumberField
          v-for="def in contextDefs"
          :key="def.key"
          :def="def"
          :draft-value="props.draft[def.key]"
          :override="overrideFor(def.key)"
          :error="props.errors[def.key]"
          @set-value="(value) => setValue(def.key, value)"
          @clear="clearValue(def.key)"
        />
      </div>
    </section>

    <section aria-labelledby="chat-settings-toggles-heading" class="flex flex-col gap-3">
      <h3 id="chat-settings-toggles-heading" class="text-sm font-semibold text-highlighted">
        Toggles
      </h3>
      <ChatSettingsField
        v-for="def in boolMapDefs"
        :key="def.key"
        :def="def"
        :override="overrideFor(def.key)"
        :error="props.errors[def.key]"
        @clear="clearValue(def.key)"
      >
        <UTextarea
          :data-setting-input="def.key"
          :model-value="formatBooleanMapInput(props.draft[def.key])"
          :rows="3"
          placeholder='Inherit, for example { "name": true }'
          class="w-full"
          @update:model-value="(value) => onBoolMapInput(def.key, value)"
        />
      </ChatSettingsField>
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
            :model-value="props.draft[def.key] === true"
            @update:model-value="(value) => setValue(def.key, Boolean(value))"
          />
          <span class="text-xs text-muted">
            {{ overrideFor(def.key) ? (props.draft[def.key] === true ? 'On for this chat' : 'Off for this chat') : 'Inherited' }}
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
          placeholder="Inherited"
          class="w-full"
          @update:model-value="(value) => setValue(def.key, value)"
        />
      </ChatSettingsField>
    </section>
  </div>
</template>
