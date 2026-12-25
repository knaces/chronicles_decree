<script setup lang="ts">
// Shared field shell for registered chat settings: label with the control
// directly beneath it, then the help text. An inherited field shows only its
// empty control; an overridden one marks the label row and offers Clear.
// Tabs own the concrete control in the default slot.
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import { useSectionField } from '@/components/container/sections';
import type { ChatSettingDef } from './chat-settings-helpers';

const props = withDefaults(
  defineProps<{
    def: ChatSettingDef;
    override: boolean;
    error?: string | null;
  }>(),
  { error: null },
);

const emit = defineEmits<{ clear: [] }>();

useSectionField(() => ({ changed: props.override }));

// Fixed label-row height: marking a field as overridden never moves its control.
const fieldUi = {
  root: 'min-w-0',
  labelWrapper: 'min-h-6 items-center gap-2',
  help: 'mt-1 text-meta',
} as const;
</script>

<template>
  <div
    :data-setting="props.def.key"
    :data-setting-override="props.override ? 'true' : 'false'"
    class="min-w-0"
  >
    <FormField
      :label="props.def.label"
      :name="props.def.key"
      :error="props.error || undefined"
      :help="props.def.hint"
      :ui="fieldUi"
    >
      <template v-if="props.override" #hint>
        <span data-setting-state class="flex items-center gap-1">
          <UBadge label="Set for this chat" color="primary" variant="subtle" size="sm" />
          <UButton
            :data-setting-clear="props.def.key"
            type="button"
            label="Clear"
            :aria-label="`Clear ${props.def.label} override`"
            title="Use the inherited value"
            size="xs"
            color="neutral"
            variant="ghost"
            class="hit-target"
            @click="emit('clear')"
          />
        </span>
      </template>
      <slot />
    </FormField>
  </div>
</template>
