<script setup lang="ts">
// Optional plain-object JSON field:
// keeps local text, validates inline, and emits a parsed plain object or
// undefined when cleared. Never used for the entity-wide Advanced JSON.
import { ref, watch } from 'vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { useUnfinishedText } from '@/composables/use-unfinished-text';
import { errorMessage } from '@/shared/errors';
import { jsonEqual } from '@/stores/helpers';

const props = withDefaults(
  defineProps<{
    modelValue?: Record<string, unknown>;
    disabled?: boolean;
    ariaLabel?: string;
    fieldKey?: string;
    /** What is wrong with a parsed object; empty when it may be stored. */
    check?: (value: Record<string, unknown>) => string;
  }>(),
  {
    modelValue: undefined,
    disabled: false,
    ariaLabel: 'Config JSON',
    fieldKey: '',
    check: () => '',
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: Record<string, unknown> | undefined];
  'update:invalid': [errors: string[]];
}>();

const text = ref(formatValue(props.modelValue));
const errors = ref<string[]>([]);
useUnfinishedText(() =>
  errors.value.length > 0 ? `${props.ariaLabel} is not valid yet. Stay to fix it, or discard it.` : '',
);

function setErrors(next: string[]): void {
  errors.value = next;
  emit('update:invalid', [...next]);
}

function formatValue(value: Record<string, unknown> | undefined): string {
  if (value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

watch(
  () => props.modelValue,
  (next, previous) => {
    // A form hands over a new object with every edit of any field.
    if (jsonEqual(next, previous)) return;
    if (text.value.trim() === '' && next === undefined) {
      setErrors([]);
      return;
    }
    try {
      const parsed = text.value.trim() === '' ? undefined : (JSON.parse(text.value) as unknown);
      if (jsonEqual(parsed, next)) {
        setErrors([]);
        return;
      }
    } catch {
      // Keep typed invalid text; only replace on external value changes.
    }
    text.value = formatValue(next);
    setErrors([]);
  },
);

function onInput(raw: unknown): void {
  const next = raw === null || raw === undefined ? '' : String(raw);
  text.value = next;
  if (next.trim() === '') {
    setErrors([]);
    if (props.modelValue !== undefined) emit('update:modelValue', undefined);
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(next);
  } catch (error) {
    const message = errorMessage(error);
    setErrors([`Invalid JSON: ${message}`]);
    return;
  }
  if (!isPlainObject(parsed)) {
    setErrors(['Config must be a JSON object']);
    return;
  }
  const problem = props.check(parsed);
  if (problem) {
    setErrors([problem]);
    return;
  }
  setErrors([]);
  if (!jsonEqual(parsed, props.modelValue)) emit('update:modelValue', parsed);
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1">
    <UTextarea
      :data-object-json="fieldKey"
      :model-value="text"
      :rows="3"
      :disabled="disabled"
      :aria-label="ariaLabel"
      placeholder="{}"
      spellcheck="false"
      class="w-full font-mono text-meta"
      @update:model-value="onInput"
    />
    <p
      v-if="errors.length > 0"
      :data-object-json-errors="fieldKey"
      class="text-xs text-error"
      role="alert"
    >
      {{ errors.join('; ') }}
    </p>
  </div>
</template>
