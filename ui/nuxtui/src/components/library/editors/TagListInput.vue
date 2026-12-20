<script setup lang="ts">
// Tags text field shared by entity editors, cast rows, and gallery forms:
// keeps raw typed text locally (so separators/trailing commas don't jump) and
// emits the parsed trimmed/deduplicated array on every change.
import { ref, watch } from 'vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import {
  formatTagsText,
  parseTagsText,
  sameStringArray,
} from './editor-helpers';

const props = withDefaults(
  defineProps<{
    modelValue: string[];
    disabled?: boolean;
    placeholder?: string;
    ariaLabel?: string;
  }>(),
  {
    disabled: false,
    placeholder: 'Comma or newline separated tags',
    ariaLabel: 'Tags',
  },
);

const emit = defineEmits<{ 'update:modelValue': [tags: string[]] }>();

const text = ref(formatTagsText(props.modelValue));

watch(
  () => props.modelValue,
  (value) => {
    if (sameStringArray(parseTagsText(text.value), value)) return;
    text.value = formatTagsText(value);
  },
);

function onInput(value: unknown): void {
  const next = value === null || value === undefined ? '' : String(value);
  text.value = next;
  emit('update:modelValue', parseTagsText(next));
}
</script>

<template>
  <UTextarea
    :model-value="text"
    :rows="2"
    :disabled="disabled"
    :placeholder="placeholder"
    :aria-label="ariaLabel"
    class="w-full"
    @update:model-value="onInput"
  />
</template>
