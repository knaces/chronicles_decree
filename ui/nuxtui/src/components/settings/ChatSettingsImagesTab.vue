<script setup lang="ts">
// Chat settings Images tab: connections, style, and what each picture asks for.
// Connection options come from settings store connections (any connection for
// image.connection_id, chat connections only for image.text_connection_id).
import { computed, inject } from 'vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import { AUTO_PICTURE_KEYS, autoPictureSummary } from '@/stores/auto-pictures';
import ChatSettingsField from './ChatSettingsField.vue';
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import { CHAT_DEFAULTS, FROM_SETTINGS, NO_CHAT_DEFAULTS } from './chat-settings-inherited';
import type { InheritedText } from './chat-settings-inherited';
import {
  NO_CONNECTION_VALUE,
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
const autoKeys: readonly string[] = AUTO_PICTURE_KEYS;
const isNumber = (def: ChatSettingDef): boolean => def.type === 'int' || def.type === 'float-positive';
const numericDefs = chatTabDefs('images').filter((def) => isNumber(def) && !autoKeys.includes(def.key));
const autoDefs = chatTabDefs('images').filter((def) => isNumber(def) && autoKeys.includes(def.key));
const switchDefs = ['image.auto_per_speaker', 'image.scene_backgrounds'].map(
  (key) => chatSettingDef(key) as ChatSettingDef,
);

const defaults = inject(CHAT_DEFAULTS, NO_CHAT_DEFAULTS);

/** What this chat holds; a chat that holds nothing yet uses the default. */
const current = (key: string): unknown =>
  hasOverride(key, props.draft) ? props.draft[key] : defaults.value(key);
const autoSummary = computed(() => autoPictureSummary(current));

function currentConnectionId(key: string): string {
  const raw = current(key);
  return typeof raw === 'string' ? raw.trim() : '';
}

function optionsFor(def: ChatSettingDef): SelectOption[] {
  const base = def.connectionKind === 'chat' ? props.chatConnectionOptions : props.connectionOptions;
  const items: SelectOption[] = [
    { label: 'None', value: NO_CONNECTION_VALUE },
    ...base,
  ];
  const chosen = currentConnectionId(def.key);
  if (chosen.length > 0 && !base.some((option) => option.value === chosen)) {
    items.push({ label: `Unavailable connection "${chosen}"`, value: chosen });
  }
  return items;
}

function onConnectionSelect(key: string, value: unknown): void {
  if (typeof value !== 'string') return;
  emit('set-value', key, value === NO_CONNECTION_VALUE ? '' : value.trim());
}

function onStyleInput(value: unknown): void {
  emit('set-value', styleDef.key, value === null || value === undefined ? '' : String(value));
}

const connectionsPlaceholder = (): string =>
  props.connectionsLoading && !props.connectionsLoaded
    ? 'Loading connections...'
    : 'None';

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
            :model-value="currentConnectionId(connectionDef.key) || NO_CONNECTION_VALUE"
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
            :model-value="currentConnectionId(textConnectionDef.key) || NO_CONNECTION_VALUE"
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
        Making pictures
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
      <div class="flex min-w-0 flex-wrap">
      <FieldGroup title="Automatic pictures" :hint="autoSummary" :fields="autoDefs.length + 1">
        <ChatSettingsNumberField
          v-for="def in autoDefs"
          :key="def.key"
          :def="def"
          :draft-value="props.draft[def.key]"
          :override="hasOverride(def.key, props.draft)"
          :error="props.errors[def.key]"
          :placeholder="props.inherited(def.key)"
          @set-value="(value) => emit('set-value', def.key, value)"
          @clear="emit('clear-value', def.key)"
        />
        <ChatSettingsField
          v-for="def in switchDefs"
          :key="def.key"
          :def="def"
          :override="hasOverride(def.key, props.draft)"
          :error="props.errors[def.key]"
          @clear="emit('clear-value', def.key)"
        >
          <USwitch
            :data-setting-input="def.key"
            :aria-label="def.label"
            :model-value="current(def.key) === true"
            @update:model-value="(value) => emit('set-value', def.key, Boolean(value))"
          />
        </ChatSettingsField>
      </FieldGroup>
      </div>
    </section>
  </div>
</template>
