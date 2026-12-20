<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Message, Textarea } from 'openvue';
import {
  deepEqualJson,
  formatJson,
  isPlainObject,
  parseJsonText,
} from './collection-helpers';

// JSON text editor for one structured field (object or array). Parses live,
// emits only valid values in the expected shape, and shows parse errors inline.

const props = withDefaults(
  defineProps<{
    modelValue: unknown;
    expect?: 'object' | 'array' | 'any';
    label: string;
    id?: string;
    rows?: number;
    disabled?: boolean;
  }>(),
  {
    expect: 'any',
    id: '',
    rows: 8,
    disabled: false,
  },
);

const emit = defineEmits<{
  (event: 'update:modelValue', value: unknown): void;
}>();

const text = ref(formatJson(props.modelValue));
const parseError = ref<string | null>(null);
let lastEmitted: unknown = undefined;

const textareaId = computed(() => props.id || `json-field-${props.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);

watch(
  () => props.modelValue,
  (value) => {
    if (parseError.value) return;
    if (lastEmitted !== undefined && deepEqualJson(value, lastEmitted)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.value);
    } catch {
      parsed = undefined;
    }
    if (parsed !== undefined && deepEqualJson(parsed, value)) return;
    text.value = formatJson(value);
    lastEmitted = undefined;
  },
  { deep: true },
);

function checkShape(value: unknown): string | null {
  if (props.expect === 'object' && !isPlainObject(value)) {
    return 'Expected a JSON object ({ ... })';
  }
  if (props.expect === 'array' && !Array.isArray(value)) {
    return 'Expected a JSON array ([ ... ])';
  }
  return null;
}

function onInput(value: string | undefined): void {
  text.value = value ?? '';
  const parsed = parseJsonText(text.value);
  if (!parsed.ok) {
    parseError.value = parsed.error;
    return;
  }
  const shapeError = checkShape(parsed.value);
  if (shapeError) {
    parseError.value = shapeError;
    return;
  }
  parseError.value = null;
  lastEmitted = parsed.value;
  emit('update:modelValue', parsed.value);
}

function formatCurrent(): void {
  if (props.disabled) return;
  text.value = formatJson(props.modelValue);
  parseError.value = null;
  lastEmitted = undefined;
}
</script>

<template>
  <div class="u-col u-gap-1">
    <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
      <label :for="textareaId">{{ label }}</label>
      <Button
        label="Format"
        size="small"
        severity="secondary"
        text
        :disabled="disabled"
        @click="formatCurrent"
      />
    </div>
    <Textarea
      :id="textareaId"
      :model-value="text"
      :rows="rows"
      :disabled="disabled"
      spellcheck="false"
      style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
      @update:model-value="onInput"
    />
    <Message v-if="parseError" severity="error" :closable="false" role="alert">
      {{ parseError }}. The last valid value is kept.
    </Message>
  </div>
</template>
