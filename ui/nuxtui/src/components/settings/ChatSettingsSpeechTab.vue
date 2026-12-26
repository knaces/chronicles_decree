<script setup lang="ts">
// Chat settings Speech tab: this chat's overrides for reading messages aloud.
// Emptying a control returns it to the profile's value.
import { computed } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import { useVoiceSource } from '@/composables/use-voice-source';
import ChatSettingsField from './ChatSettingsField.vue';
import { FROM_SETTINGS } from './chat-settings-inherited';
import type { InheritedText } from './chat-settings-inherited';
import {
  INHERIT_SELECT_VALUE,
  chatSettingDef,
  formatTextInput,
  hasOverride,
} from './chat-settings-helpers';
import type { ChatSettingDef, ChatSettingsValues, SelectOption } from './chat-settings-helpers';

const props = withDefaults(defineProps<{
  inherited?: InheritedText;
  chatId: string;
  draft: ChatSettingsValues;
  errors: Record<string, string>;
  /** Speech connections only. */
  connectionOptions: SelectOption[];
  connectionsLoading: boolean;
}>(), { inherited: () => FROM_SETTINGS });

const emit = defineEmits<{
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
}>();

const connectionDef = chatSettingDef('speech.connection_id') as ChatSettingDef;
const readDef = chatSettingDef('speech.read') as ChatSettingDef;
const voiceDef = chatSettingDef('speech.narrator_voice') as ChatSettingDef;

function text(key: string): string {
  return formatTextInput(props.draft[key]).trim();
}

const { byBrowser, hasService } = useVoiceSource(() => text(connectionDef.key));

const selects = computed(() => {
  const current = text(connectionDef.key);
  const known = props.connectionOptions.some((option) => option.value === current);
  const inherit = (key: string) => ({ label: props.inherited(key), value: INHERIT_SELECT_VALUE });
  return [
    {
      def: connectionDef,
      items: [
        inherit(connectionDef.key),
        ...props.connectionOptions,
        ...(current && !known ? [{ label: 'Unavailable connection', value: current }] : []),
      ],
    },
    { def: readDef, items: [inherit(readDef.key), ...(readDef.choices ?? [])] },
  ];
});

function setText(key: string, value: unknown): void {
  const next = typeof value === 'string' ? value : '';
  if (next.trim() === '' || next === INHERIT_SELECT_VALUE) emit('clear-value', key);
  else emit('set-value', key, next);
}
</script>

<template>
  <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] items-start gap-x-4 gap-y-3">
    <ChatSettingsField
      v-for="{ def, items } in selects"
      :key="def.key"
      :def="def"
      :override="hasOverride(def.key, props.draft)"
      :error="props.errors[def.key]"
      @clear="emit('clear-value', def.key)"
    >
      <USelectMenu
        :data-setting-input="def.key"
        :model-value="text(def.key) || INHERIT_SELECT_VALUE"
        value-key="value"
        :items="items"
        :disabled="props.connectionsLoading"
        class="w-full"
        @update:model-value="(value) => setText(def.key, value)"
      />
    </ChatSettingsField>
    <ChatSettingsField
      v-if="hasService || text(voiceDef.key)"
      :def="voiceDef"
      :override="hasOverride(voiceDef.key, props.draft)"
      :error="props.errors[voiceDef.key]"
      @clear="emit('clear-value', voiceDef.key)"
    >
      <VoiceField
        :data-setting-input="voiceDef.key"
        :connection-id="text(connectionDef.key) || undefined"
        :model-value="formatTextInput(props.draft[voiceDef.key])"
        :placeholder="props.inherited(voiceDef.key)"
        @update:model-value="(value) => setText(voiceDef.key, value)"
      />
    </ChatSettingsField>
    <BrowserVoiceField
      v-if="byBrowser"
      :owner="`chat:${props.chatId}`"
      label="Browser narrator voice"
      help="Voice for text outside quotes. Applies at once, kept in this browser."
      placeholder="From Settings"
    />
  </div>
</template>
