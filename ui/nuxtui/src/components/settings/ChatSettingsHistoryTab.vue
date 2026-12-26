<script setup lang="ts">
// Chat settings History tab: context history limits.
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import { FROM_SETTINGS } from './chat-settings-inherited';
import type { InheritedText } from './chat-settings-inherited';
import { chatTabDefs, hasOverride } from './chat-settings-helpers';
import type { ChatSettingsValues } from './chat-settings-helpers';

const props = withDefaults(defineProps<{
  inherited?: InheritedText;
  draft: ChatSettingsValues;
  errors: Record<string, string>;
}>(), { inherited: () => FROM_SETTINGS });

const emit = defineEmits<{
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
}>();

const defs = chatTabDefs('history');
</script>

<template>
  <section aria-label="History settings" class="flex flex-col gap-4">
    <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] items-start gap-x-4 gap-y-3">
      <ChatSettingsNumberField
        v-for="def in defs"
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
</template>
