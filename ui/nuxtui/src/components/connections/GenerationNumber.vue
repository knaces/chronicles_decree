<script setup lang="ts">
// One number of the generation settings; empty means not sent.
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import FormField from '@/components/container/FormField.vue';
import type { NumberSetting } from './generation-settings';

const props = defineProps<{ setting: NumberSetting; modelValue: unknown; note?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>();

// Two beside each other on a small phone have no room for the buttons.
const NARROW = {
  base: '@max-[9rem]:px-2',
  increment: '@max-[9rem]:hidden',
  decrement: '@max-[9rem]:hidden',
};
const FORMAT = { useGrouping: false, maximumFractionDigits: 4 };
</script>

<template>
  <FormField
    :label="props.setting.label"
    :group-label="props.setting.groupLabel"
    :name="props.setting.key"
    :help="props.setting.help"
    :note="props.note"
  >
    <div class="@container min-w-0">
      <UInputNumber
        :data-connection-setting="props.setting.key"
        :model-value="typeof props.modelValue === 'number' ? props.modelValue : null"
        :min="props.setting.min"
        :max="props.setting.max"
        :step="props.setting.step"
        :step-snapping="false"
        :starting-value="props.setting.neutral"
        :format-options="FORMAT"
        disable-wheel-change
        placeholder="Unset"
        :aria-label="props.setting.label"
        class="w-full"
        :ui="NARROW"
        @update:model-value="(next) => emit('update:modelValue', next ?? null)"
      />
    </div>
  </FormField>
</template>
