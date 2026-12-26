<script setup lang="ts">
// Chat settings Images tab: chat image defaults (connection references, style,
// generation caps). Connection options come from settings store connections
// (any connection for image.connection_id, chat connections only for
// image.text_connection_id); selecting "From Settings" clears the override.
import TokenCount from '@/components/tokens/TokenCount.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import ChatSettingsField from './ChatSettingsField.vue';
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import { FROM_SETTINGS } from './chat-settings-inherited';
import type { InheritedText } from './chat-settings-inherited';
import {
  INHERIT_SELECT_VALUE,
  chatSettingDef,
  chatTabDefs,
  formatTextInput,
  hasOverride,
} from './chat-settings-helpers';
import type {
  ChatSettingDef,
  ChatSettingsValues,
  SelectOption,
} from './chat-settings-helpers';

const props = withDefaults(defineProps<{
  inherited?: InheritedText;
  draft: ChatSettingsValues;
  errors: Record<string, string>;
  connectionOptions: SelectOption[];
  chatConnectionOptions: SelectOption[];
  connectionsLoading: boolean;
  connectionsLoaded: boolean;
}>(), { inherited: () => FROM_SETTINGS });

const emit = defineEmits<{
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
}>();

const connectionDef = chatSettingDef('image.connection_id') as ChatSettingDef;
const textConnectionDef = chatSettingDef('image.text_connection_id') as ChatSettingDef;
const styleDef = chatSettingDef('image.style') as ChatSettingDef;
const numericDefs = chatTabDefs('images').filter(
  (def) => def.type === 'int' || def.type === 'float-positive',
);

function currentConnectionId(key: string): string {
  const raw = props.draft[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function selectValue(key: string): string {
  if (!hasOverride(key, props.draft)) return INHERIT_SELECT_VALUE;
  const current = currentConnectionId(key);
  return current.length > 0 ? current : INHERIT_SELECT_VALUE;
}

function optionsFor(def: ChatSettingDef): SelectOption[] {
  const base = def.connectionKind === 'chat' ? props.chatConnectionOptions : props.connectionOptions;
  const items: SelectOption[] = [
    {
      label: props.inherited(def.key),
      value: INHERIT_SELECT_VALUE,
    },
    ...base,
  ];
  const current = currentConnectionId(def.key);
  if (current.length > 0 && !base.some((option) => option.value === current)) {
    items.push({ label: `Unavailable connection "${current}"`, value: current });
  }
  return items;
}

function onConnectionSelect(key: string, value: unknown): void {
  if (typeof value !== 'string') return;
  const selected = value.trim();
  if (selected.length === 0 || selected === INHERIT_SELECT_VALUE) {
    emit('clear-value', key);
    return;
  }
  emit('set-value', key, selected);
}

function onStyleInput(value: unknown): void {
  emit('set-value', styleDef.key, value === null || value === undefined ? '' : String(value));
}

const connectionsPlaceholder = (): string =>
  props.connectionsLoading && !props.connectionsLoaded
    ? 'Loading connections...'
    : 'From Settings';

const connectionsDisabled = (): boolean => props.connectionsLoading && !props.connectionsLoaded;
</script>

<template>
  <div class="flex flex-col gap-4">
    <section aria-labelledby="chat-settings-image-connections-heading" class="flex flex-col gap-3">
      <h3 id="chat-settings-image-connections-heading" class="text-sm font-semibold text-highlighted">
        Image connections
      </h3>
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] items-start gap-x-4 gap-y-3">
        <ChatSettingsField
          :def="connectionDef"
          :override="hasOverride(connectionDef.key, props.draft)"
          :error="props.errors[connectionDef.key]"
          @clear="emit('clear-value', connectionDef.key)"
        >
          <USelectMenu
            :data-setting-input="connectionDef.key"
            :model-value="selectValue(connectionDef.key)"
            value-key="value"
            :items="optionsFor(connectionDef)"
            :placeholder="connectionsPlaceholder()"
            :loading="props.connectionsLoading"
            :disabled="connectionsDisabled()"
            class="w-full"
            @update:model-value="(value) => onConnectionSelect(connectionDef.key, value)"
          />
        </ChatSettingsField>
        <ChatSettingsField
          :def="textConnectionDef"
          :override="hasOverride(textConnectionDef.key, props.draft)"
          :error="props.errors[textConnectionDef.key]"
          @clear="emit('clear-value', textConnectionDef.key)"
        >
          <USelectMenu
            :data-setting-input="textConnectionDef.key"
            :model-value="selectValue(textConnectionDef.key)"
            value-key="value"
            :items="optionsFor(textConnectionDef)"
            :placeholder="connectionsPlaceholder()"
            :loading="props.connectionsLoading"
            :disabled="connectionsDisabled()"
            class="w-full"
            @update:model-value="(value) => onConnectionSelect(textConnectionDef.key, value)"
          />
        </ChatSettingsField>
      </div>
    </section>

    <section aria-label="Image style" class="flex flex-col gap-3">
      <ChatSettingsField
        :def="styleDef"
        :override="hasOverride(styleDef.key, props.draft)"
        :error="props.errors[styleDef.key]"
        @clear="emit('clear-value', styleDef.key)"
      >
        <UTextarea
          :data-setting-input="styleDef.key"
          :model-value="formatTextInput(props.draft[styleDef.key])"
          :rows="2"
          :placeholder="props.inherited(styleDef.key)"
          class="w-full"
          @update:model-value="onStyleInput"
        />
        <TokenCount :text="formatTextInput(props.draft[styleDef.key])" />
      </ChatSettingsField>
    </section>

    <section aria-labelledby="chat-settings-image-defaults-heading" class="flex flex-col gap-3">
      <h3 id="chat-settings-image-defaults-heading" class="text-sm font-semibold text-highlighted">
        Generation defaults
      </h3>
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] items-start gap-x-4 gap-y-3">
        <ChatSettingsNumberField
          v-for="def in numericDefs"
          :key="def.key"
          :def="def"
          :draft-value="props.draft[def.key]"
          :override="hasOverride(def.key, props.draft)"
          :error="props.errors[def.key]"
          :placeholder="props.inherited(def.key)"
          @set-value="(value) => emit('set-value', def.key, value)"
          @clear="emit('clear-value', def.key)"
        />
      </div>
    </section>
  </div>
</template>
