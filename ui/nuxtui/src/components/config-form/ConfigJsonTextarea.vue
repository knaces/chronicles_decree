<script setup lang="ts">
// Reusable string-list JSON textarea for config leaves: local text stays
// editable while invalid; a JSON array of strings emits the typed array, a
// blank value removes the stored leaf (inherit), invalid JSON or non-string
// arrays emit local errors that block Save.
import { onBeforeUnmount, ref, watch } from 'vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { errorMessage } from '@/shared/errors';
import { jsonEqual } from '@/stores/helpers';

const props = withDefaults(
  defineProps<{
    modelValue?: string[];
    label?: string;
    placeholder?: string;
    rows?: number;
    disabled?: boolean;
    ariaLabel?: string;
    syncToken?: number;
  }>(),
  {
    modelValue: undefined,
    label: 'Value',
    placeholder: '',
    rows: 3,
    disabled: false,
    ariaLabel: '',
    syncToken: 0,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string[] | undefined];
  'update:invalid': [errors: string[]];
}>();

const text = ref(formatValue(props.modelValue));
let lastErrors: string[] = [];

function formatValue(value: string[] | undefined): string {
  if (value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

function emitErrors(errors: string[]): void {
  if (
    errors.length === lastErrors.length &&
    errors.every((entry, index) => entry === lastErrors[index])
  ) {
    return;
  }
  lastErrors = [...errors];
  emit('update:invalid', [...errors]);
}

function clearErrors(): void {
  emitErrors([]);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

watch(() => props.syncToken, () => {
  text.value = formatValue(props.modelValue);
  clearErrors();
});

watch(
  () => props.modelValue,
  (next) => {
    if (next === undefined && text.value.trim() === '') {
      clearErrors();
      return;
    }
    try {
      const parsed = text.value.trim() === '' ? undefined : (JSON.parse(text.value) as unknown);
      if (next === undefined ? parsed === undefined : jsonEqual(parsed, next)) {
        clearErrors();
        return;
      }
    } catch {
      // Keep typed invalid text; only replace on external value changes.
    }
    if (text.value !== formatValue(next)) text.value = formatValue(next);
    clearErrors();
  },
);

function onInput(value: unknown): void {
  const next = value === null || value === undefined ? '' : String(value);
  text.value = next;
  if (next.trim() === '') {
    clearErrors();
    if (props.modelValue !== undefined) emit('update:modelValue', undefined);
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(next);
  } catch (error) {
    const message = errorMessage(error);
    emitErrors([`Invalid JSON: ${message}`]);
    return;
  }
  if (!isStringArray(parsed)) {
    emitErrors([`${props.label || 'Value'} must be a list of strings.`]);
    return;
  }
  clearErrors();
  if (!jsonEqual(parsed, props.modelValue)) emit('update:modelValue', parsed);
}

onBeforeUnmount(() => {
  if (lastErrors.length > 0) emitErrors([]);
});
</script>

<template>
  <UTextarea
    :model-value="text"
    :rows="props.rows"
    :placeholder="props.placeholder"
    :aria-label="props.ariaLabel || props.label"
    :disabled="props.disabled"
    spellcheck="false"
    class="w-full font-mono text-meta"
    @update:model-value="onInput"
  />
</template>
