<script setup lang="ts">
// Chat settings History tab: context history limits. Branch creation starts
// from a turn in the timeline; there are no chat-level branch settings rows.
import ChatSettingsNumberField from './ChatSettingsNumberField.vue';
import { chatTabDefs, hasOverride } from './chat-settings-helpers';
import type { ChatSettingsValues } from './chat-settings-helpers';

const props = defineProps<{
  draft: ChatSettingsValues;
  errors: Record<string, string>;
}>();

const emit = defineEmits<{
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
}>();

const defs = chatTabDefs('history');
</script>

<template>
  <section aria-label="History settings" class="flex flex-col gap-4">
    <p class="text-xs text-muted">
      Branch creation starts from a turn in the timeline; there are no chat-level branch settings.
    </p>
    <div class="grid gap-4 sm:grid-cols-2">
      <ChatSettingsNumberField
        v-for="def in defs"
        :key="def.key"
        :def="def"
        :draft-value="props.draft[def.key]"
        :override="hasOverride(def.key, props.draft)"
        :error="props.errors[def.key]"
        @set-value="(value) => emit('set-value', def.key, value)"
        @clear="emit('clear-value', def.key)"
      />
    </div>
  </section>
</template>
