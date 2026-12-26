<script setup lang="ts">
// The day a library record was made, beside its name. A card's date is part of
// its name in exports and can be changed; `createdAt` only shows the day the
// app recorded.
import { computed } from 'vue';
import UInput from '@nuxt/ui/components/Input.vue';
import FormField from '@/components/container/FormField.vue';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ modelValue?: string; createdAt?: number; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [date: string] }>();

const day = computed(() =>
  props.createdAt ? new Date(props.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '',
);
</script>

<template>
  <FormField
    v-if="props.modelValue !== undefined"
    label="Created date"
    name="created_date"
    help="Part of the name in exports. Empty keeps the date it has."
    class="w-40"
  >
    <UInput
      v-bind="$attrs"
      type="date"
      min="2000-01-01"
      max="2099-12-31"
      :model-value="props.modelValue"
      :disabled="props.disabled"
      class="w-full"
      @update:model-value="emit('update:modelValue', String($event ?? '').trim())"
    />
  </FormField>
  <FormField v-else-if="day" label="Created date" name="created_date" class="w-40">
    <span data-created-day class="flex min-h-8 items-center text-sm text-muted">{{ day }}</span>
  </FormField>
</template>
