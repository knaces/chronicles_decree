<script setup lang="ts">
// Chat settings Sound tab: how messages of this chat are read aloud, and its music.
import { computed, inject } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import { useVoiceSource } from '@/composables/use-voice-source';
import CategoryPicker from '@/components/library/CategoryPicker.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import { MUSIC_LIMIT_KEYS } from '@/shared/music';
import ChatSettingsField from './ChatSettingsField.vue';
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import { CHAT_DEFAULTS, FROM_SETTINGS, NO_CHAT_DEFAULTS } from './chat-settings-inherited';
import type { InheritedText } from './chat-settings-inherited';
import {
  NO_CONNECTION_VALUE,
  chatSettingDef,
  formatTextInput,
  hasOverride,
  normalizeStringArray,
} from './chat-settings-helpers';
import type { ChatSettingDef, ChatSettingsValues, SelectOption } from './chat-settings-helpers';

const props = withDefaults(defineProps<{
  inherited?: InheritedText;
  chatId: string;
  draft: ChatSettingsValues;
  errors: Record<string, string>;
  /** Speech connections only. */
  connectionOptions: SelectOption[];
  /** Music connections only. */
  musicOptions: SelectOption[];
  connectionsLoading: boolean;
}>(), { inherited: () => FROM_SETTINGS });

const emit = defineEmits<{
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
}>();

const connectionDef = chatSettingDef('speech.connection_id') as ChatSettingDef;
const autoDef = chatSettingDef('speech.auto') as ChatSettingDef;
const readDef = chatSettingDef('speech.read') as ChatSettingDef;
const voiceDef = chatSettingDef('speech.narrator_voice') as ChatSettingDef;

const musicDef = chatSettingDef('music.mode') as ChatSettingDef;
const categoriesDef = chatSettingDef('music.categories') as ChatSettingDef;
const musicConnectionDef = chatSettingDef('music.connection_id') as ChatSettingDef;
const limitDefs = MUSIC_LIMIT_KEYS.map((key) => chatSettingDef(key) as ChatSettingDef);

const defaults = inject(CHAT_DEFAULTS, NO_CHAT_DEFAULTS);

/** What this chat holds; a chat that holds nothing yet uses the default. */
function text(key: string): string {
  return formatTextInput(hasOverride(key, props.draft) ? props.draft[key] : defaults.value(key)).trim();
}

const auto = computed(
  () => (hasOverride(autoDef.key, props.draft) ? props.draft[autoDef.key] : defaults.value(autoDef.key)) === true,
);

const { byBrowser, hasService } = useVoiceSource(() => text(connectionDef.key));

function connectionItems(def: ChatSettingDef, options: SelectOption[]): SelectOption[] {
  const current = text(def.key);
  const known = options.some((option) => option.value === current);
  return [
    { label: 'None', value: NO_CONNECTION_VALUE },
    ...options,
    ...(current && !known ? [{ label: 'Unavailable connection', value: current }] : []),
  ];
}

const speechSelects = computed(() => [
  { def: connectionDef, items: connectionItems(connectionDef, props.connectionOptions) },
  { def: readDef, items: [...(readDef.choices ?? [])] },
]);
const makes = computed(() => text(musicDef.key) === 'create');
const musicSelects = computed(() => [
  { def: musicDef, items: [...(musicDef.choices ?? [])] },
  // Tracks can also be made by hand while music is on.
  ...(text(musicDef.key) === 'off' ? [] : [{ def: musicConnectionDef, items: connectionItems(musicConnectionDef, props.musicOptions) }]),
]);

const categories = computed(() => {
  const key = categoriesDef.key;
  return normalizeStringArray(hasOverride(key, props.draft) ? props.draft[key] : defaults.value(key)) ?? [];
});

function setText(key: string, value: unknown): void {
  const next = typeof value === 'string' ? value : '';
  emit('set-value', key, next === NO_CONNECTION_VALUE ? '' : next);
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <section aria-labelledby="chat-settings-speech-heading" class="flex flex-col gap-3">
      <h3 id="chat-settings-speech-heading" class="text-sm font-semibold text-highlighted">Reading aloud</h3>
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] items-start gap-x-4 gap-y-3">
        <ChatSettingsField
          :def="autoDef"
          :override="hasOverride(autoDef.key, props.draft)"
          :error="props.errors[autoDef.key]"
          @clear="emit('clear-value', autoDef.key)"
        >
          <USwitch
            :data-setting-input="autoDef.key"
            :aria-label="autoDef.label"
            :model-value="auto"
            @update:model-value="(value) => emit('set-value', autoDef.key, Boolean(value))"
          />
        </ChatSettingsField>
        <ChatSettingsField
          v-for="{ def, items } in speechSelects"
          :key="def.key"
          :def="def"
          :override="hasOverride(def.key, props.draft)"
          :error="props.errors[def.key]"
          @clear="emit('clear-value', def.key)"
        >
          <USelectMenu
            :data-setting-input="def.key"
            :model-value="text(def.key) || NO_CONNECTION_VALUE"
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
            :connection-id="text(connectionDef.key)"
            :model-value="text(voiceDef.key)"
            placeholder="The voice of the speaker"
            @update:model-value="(value) => setText(voiceDef.key, value)"
          />
        </ChatSettingsField>
        <BrowserVoiceField
          v-if="byBrowser"
          :owner="`chat:${props.chatId}`"
          label="Browser narrator voice"
          help="Voice for text outside quotes. Applies at once, kept in this browser."
          placeholder="From Settings"
          class="[&_[data-slot=labelWrapper]]:min-h-6 [&_[data-slot=labelWrapper]]:items-center"
        />
      </div>
    </section>

    <section aria-labelledby="chat-settings-music-heading" class="flex flex-col gap-3">
      <h3 id="chat-settings-music-heading" class="text-sm font-semibold text-highlighted">Music</h3>
      <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] items-start gap-x-4 gap-y-3">
        <ChatSettingsField
          v-for="{ def, items } in musicSelects"
          :key="def.key"
          :def="def"
          :override="hasOverride(def.key, props.draft)"
          :error="props.errors[def.key]"
          @clear="emit('clear-value', def.key)"
        >
          <USelectMenu
            :data-setting-input="def.key"
            :model-value="text(def.key) || NO_CONNECTION_VALUE"
            value-key="value"
            :items="items"
            :disabled="props.connectionsLoading"
            class="w-full"
            @update:model-value="(value) => setText(def.key, value)"
          />
        </ChatSettingsField>
        <ChatSettingsField
          v-if="text(musicDef.key) !== 'off'"
          :def="categoriesDef"
          :override="hasOverride(categoriesDef.key, props.draft)"
          :error="props.errors[categoriesDef.key]"
          @clear="emit('clear-value', categoriesDef.key)"
        >
          <CategoryPicker
            bare
            :label="categoriesDef.label"
            :help="categoriesDef.hint"
            :data-setting-input="categoriesDef.key"
            :model-value="categories"
            @update:model-value="(value) => emit('set-value', categoriesDef.key, value)"
          />
        </ChatSettingsField>
      </div>
      <div v-if="makes" class="flex min-w-0 flex-wrap">
        <FieldGroup
          title="New tracks"
          hint="Made when the story names a mood that has too few tracks. They belong to this chat and are deleted with it, unless you add one to your music."
          :fields="limitDefs.length"
        >
          <ChatSettingsNumberField
            v-for="def in limitDefs"
            :key="def.key"
            :def="def"
            :draft-value="props.draft[def.key]"
            :override="hasOverride(def.key, props.draft)"
            :error="props.errors[def.key]"
            :placeholder="props.inherited(def.key)"
            @set-value="(value) => emit('set-value', def.key, value)"
            @clear="emit('clear-value', def.key)"
          />
        </FieldGroup>
      </div>
    </section>
  </div>
</template>
