<script setup lang="ts">
// The one field for a list of short words: tags and keywords. Enter, a comma or
// leaving the field adds what is typed; a pasted list is split.
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInputTags from '@nuxt/ui/components/InputTags.vue';
import { icons } from '@/design/icons';

withDefaults(
  defineProps<{
    modelValue: readonly string[];
    disabled?: boolean;
    placeholder?: string;
    ariaLabel?: string;
  }>(),
  { disabled: false, placeholder: 'Type and press Enter', ariaLabel: 'Tags' },
);
const emit = defineEmits<{ 'update:modelValue': [tags: string[]] }>();

function onChange(values: unknown): void {
  const words = (Array.isArray(values) ? values : []).map((value) => String(value).trim());
  emit('update:modelValue', [...new Set(words.filter(Boolean))]);
}
</script>

<template>
  <UInputTags
    :model-value="[...modelValue]"
    :disabled="disabled"
    :placeholder="placeholder"
    :aria-label="ariaLabel"
    :delimiter="/[,\n]/"
    add-on-paste
    add-on-blur
    class="w-full"
    @update:model-value="onChange"
  >
    <template #item-delete>
      <UIcon :name="icons.close" title="Remove" class="size-3.5" />
    </template>
  </UInputTags>
</template>
