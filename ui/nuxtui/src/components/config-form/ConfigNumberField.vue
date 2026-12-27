<script setup lang="ts">
// Reusable numeric config control: keeps local input text editable until a
// valid integer/decimal parses, emits number|null (empty removes the stored
// leaf so the field inherits), and emits update:invalid for non-numeric,
// non-integer, or out-of-range text so Save stays disabled until fixed.
import { onBeforeUnmount, ref, watch } from 'vue';
import UInput from '@nuxt/ui/components/Input.vue';

const props = withDefaults(
  defineProps<{
    modelValue?: number;
    label?: string;
    integer?: boolean;
    min?: number;
    max?: number;
    /** Says why there is a maximum, in place of the plain message. */
    maxMessage?: string;
    placeholder?: string;
    disabled?: boolean;
    syncToken?: number;
    /** `modelValue` is always a value in force: an emptied field keeps it and
     * shows it again on leaving, instead of reporting null. */
    prefilled?: boolean;
  }>(),
  {
    modelValue: undefined,
    label: 'Value',
    integer: false,
    min: undefined,
    max: undefined,
    maxMessage: '',
    placeholder: '',
    disabled: false,
    syncToken: 0,
    prefilled: false,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: number | null];
  'update:invalid': [message: string | null];
}>();

const text = ref(formatNumber(props.modelValue));
let lastError: string | null = null;

function formatNumber(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function emitInvalid(message: string | null): void {
  if (message === lastError) return;
  lastError = message;
  emit('update:invalid', message);
}

function clearInvalid(): void {
  emitInvalid(null);
}

interface ParsedInput {
  value: number | null;
  error: string | null;
}

function parseInput(raw: string): ParsedInput {
  const trimmed = raw.trim();
  const label = props.label || 'Value';
  if (trimmed.length === 0) return { value: null, error: null };
  let parsed: number;
  if (props.integer) {
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return { value: null, error: `${label} must be an integer.` };
    }
    parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      return { value: null, error: `${label} must be an integer.` };
    }
  } else {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      return { value: null, error: `${label} must be a number.` };
    }
    parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return { value: null, error: `${label} must be a number.` };
    }
  }
  if (typeof props.min === 'number' && parsed < props.min) {
    return { value: null, error: `${label} must be at least ${props.min}.` };
  }
  if (typeof props.max === 'number' && parsed > props.max) {
    return { value: null, error: props.maxMessage || `${label} must be at most ${props.max}.` };
  }
  return { value: parsed, error: null };
}

function parseToNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

watch(() => props.syncToken, () => {
  text.value = formatNumber(props.modelValue);
  clearInvalid();
});

watch(
  () => props.modelValue,
  (next) => {
    const target =
      typeof next === 'number' && Number.isFinite(next) ? formatNumber(next) : '';
    if (typeof next === 'number' && Number.isFinite(next)) {
      if (parseToNumber(text.value) === next) {
        clearInvalid();
        return;
      }
    } else if (text.value.trim().length === 0) {
      clearInvalid();
      return;
    }
    if (text.value !== target) text.value = target;
    clearInvalid();
  },
);

function onInput(value: unknown): void {
  if (props.disabled) return;
  const next = value === null || value === undefined ? '' : String(value);
  text.value = next;
  const result = parseInput(next);
  emitInvalid(result.error);
  if (result.error) return;
  if (result.value === null) {
    if (props.prefilled) return;
    if (props.modelValue !== undefined) emit('update:modelValue', null);
    return;
  }
  if (result.value !== props.modelValue) emit('update:modelValue', result.value);
}

// A refused number may fit once the limit moves, or need the new limit named.
watch(
  () => props.max,
  () => {
    if (lastError !== null) onInput(text.value);
  },
);

function onBlur(): void {
  if (props.prefilled && text.value.trim().length === 0) text.value = formatNumber(props.modelValue);
}

onBeforeUnmount(() => {
  if (lastError !== null) emitInvalid(null);
});
</script>

<template>
  <UInput
    type="text"
    :inputmode="props.integer ? 'numeric' : 'decimal'"
    :model-value="text"
    :placeholder="props.placeholder"
    :disabled="props.disabled"
    class="w-full"
    @update:model-value="onInput"
    @blur="onBlur"
  />
</template>
