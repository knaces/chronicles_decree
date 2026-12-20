<script setup lang="ts">
// Shared field shell for registered chat settings: override/inherited badge,
// clear-to-inherit action, label/hint/error via UFormField. Tabs own the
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
</script>

<template>
  <div
    :data-setting="props.def.key"
    :data-setting-override="props.override ? 'true' : 'false'"
    class="flex flex-col gap-2"
  >
    <div class="flex flex-wrap items-center gap-2">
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
        @click="emit('clear')"
       class="min-h-11 min-w-11"/>
    </div>
    <UFormField
      :label="props.def.label"
      :name="props.def.key"
      :error="props.error || undefined"
      :hint="props.def.hint"
    >
      <slot />
    </UFormField>
  </div>
</template>
