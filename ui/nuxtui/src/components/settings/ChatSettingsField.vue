<script setup lang="ts">
// Shared field shell for registered chat settings: one reserved header block
// (state strip with override/inherited badge and Clear override, then the
// UFormField label + hint), plus the control slot and inline error. Reserved
// header heights keep labels and controls aligned across two-column grids
// regardless of override state or wrapped label/hint text. Tabs own the
// concrete control in the default slot.
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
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

// Reserved header heights: state strip min-h-6 (24px, matching the xs clear
// button) and label/hint wrapper min-h-16 (64px, covering three 20px label
// lines at text-sm/leading-5 or four 16px hint lines at text-xs/leading-4).
// Both columns in a grid row start their control at the same offset regardless
// of override state or wrapped label/hint text.
const fieldUi = {
  root: 'min-w-0',
  labelWrapper: 'min-h-16 items-start',
  label: 'text-sm leading-5',
  hint: 'text-xs leading-4',
} as const;
</script>

<template>
  <div
    :data-setting="props.def.key"
    :data-setting-override="props.override ? 'true' : 'false'"
    class="flex min-w-0 flex-col gap-2"
  >
    <div data-setting-state class="flex min-h-6 items-center justify-between gap-2">
      <UBadge
        :label="props.override ? 'Chat override' : 'Inherited'"
        :color="props.override ? 'primary' : 'neutral'"
        variant="subtle"
        size="sm"
      />
      <UButton
        v-if="props.override"
        :data-setting-clear="props.def.key"
        type="button"
        label="Clear override"
        size="xs"
        color="neutral"
        variant="outline"
        class="hit-target"
        @click="emit('clear')"
      />
    </div>
    <UFormField
      :label="props.def.label"
      :name="props.def.key"
      :error="props.error || undefined"
      :hint="props.def.hint"
      :ui="fieldUi"
    >
      <slot />
    </UFormField>
  </div>
</template>
