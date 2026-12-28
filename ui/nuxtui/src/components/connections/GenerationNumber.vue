<script setup lang="ts">
// One number of the generation settings; empty means not sent.
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import FormField from '@/components/container/FormField.vue';
import type { NumberSetting } from './generation-settings';

const props = defineProps<{ setting: NumberSetting; modelValue: unknown; note?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>();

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
      placeholder="Not set"
      :aria-label="props.setting.label"
      class="w-full"
      @update:model-value="(next) => emit('update:modelValue', next ?? null)"
    />
  </FormField>
</template>
