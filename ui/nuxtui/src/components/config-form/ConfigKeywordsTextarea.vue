<script setup lang="ts">
// Expression keywords as lines of "name: word, word". A blank value removes
// the stored leaf (inherit); a line without a name or words blocks Save.
import { onBeforeUnmount, ref, watch } from 'vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { jsonEqual } from '@/stores/helpers';
import { formatKeywords, parseKeywords, type ExpressionKeyword } from './config-form-helpers';

const props = withDefaults(
  defineProps<{
    modelValue?: ExpressionKeyword[];
    placeholder?: string;
    disabled?: boolean;
    ariaLabel?: string;
    syncToken?: number;
  }>(),
  { modelValue: undefined, placeholder: '', disabled: false, ariaLabel: '', syncToken: 0 },
);

const emit = defineEmits<{
  'update:modelValue': [value: ExpressionKeyword[] | undefined];
  'update:invalid': [errors: string[]];
}>();

const text = ref(formatKeywords(props.modelValue));
let invalid = false;

function report(error: string | null): void {
  if (!error && !invalid) return;
  invalid = error !== null;
  emit('update:invalid', error ? [error] : []);
}

function reset(): void {
  text.value = formatKeywords(props.modelValue);
  report(null);
}

watch(() => props.syncToken, reset);
watch(
  () => props.modelValue,
  (next) => {
    // Keep what is being typed unless the value changed from outside.
    const typed = parseKeywords(text.value);
    if (typed.error === null && !jsonEqual(typed.value, next)) reset();
  },
);

function onInput(value: unknown): void {
  text.value = value === null || value === undefined ? '' : String(value);
  const parsed = parseKeywords(text.value);
  report(parsed.error);
  if (parsed.error === null && !jsonEqual(parsed.value, props.modelValue)) {
    emit('update:modelValue', parsed.value);
  }
}

onBeforeUnmount(() => report(null));
</script>

<template>
  <UTextarea
    :model-value="text"
    :rows="8"
    :placeholder="props.placeholder"
    :aria-label="props.ariaLabel"
    :disabled="props.disabled"
    spellcheck="false"
    class="w-full font-mono text-meta"
    @update:model-value="onInput"
  />
</template>
