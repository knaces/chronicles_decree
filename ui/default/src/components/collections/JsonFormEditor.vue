<script setup lang="ts">
import { ref, watch } from 'vue';
import { Button, Message, Textarea } from 'openvue';
import {
  deepEqualJson,
  formatJson,
  isPlainObject,
  parseJsonObject,
} from './collection-helpers';

// Segmented Form/JSON editor for an entity draft. Default slot renders the
// form; JSON mode shows the whole entity with inline parse errors. Valid JSON
// parses live and emits the new object; invalid text never overwrites the
// draft and switching back to Form drops unparsed text.

const props = withDefaults(
  defineProps<{
    modelValue: Record<string, unknown>;
    disabled?: boolean;
    id?: string;
    hint?: string;
  }>(),
  {
    disabled: false,
    id: 'entity-json-editor',
    hint: '',
  },
);

const emit = defineEmits<{
  (event: 'update:modelValue', value: Record<string, unknown>): void;
}>();

const mode = ref<'form' | 'json'>('form');
const jsonText = ref(formatJson(props.modelValue));
const parseError = ref<string | null>(null);
let lastEmitted: Record<string, unknown> | null = null;

function parsedCurrent(): unknown {
  try {
    return JSON.parse(jsonText.value);
  } catch {
    return undefined;
  }
}

function currentParsedEquals(value: Record<string, unknown>): boolean {
  const parsed = parsedCurrent();
  return isPlainObject(parsed) && deepEqualJson(parsed, value);
}

watch(
  () => props.modelValue,
  (value) => {
    if (mode.value === 'form') {
      jsonText.value = formatJson(value);
      parseError.value = null;
      lastEmitted = null;
      return;
    }
    // Our own valid emit echoed back: keep the user's JSON text formatting.
    // Once a parse error is shown the incoming model can only be external
    // (invalid text never emits), so resync and clear the stale error.
    if (!parseError.value && lastEmitted !== null && deepEqualJson(value, lastEmitted)) return;
    // External model change (guided merge, reload, Form edits): always
    // resync JSON text and clear any stale parse error.
    if (!parseError.value && currentParsedEquals(value)) return;
    jsonText.value = formatJson(value);
    parseError.value = null;
    lastEmitted = null;
  },
  { deep: true },
);

function setMode(next: 'form' | 'json'): void {
  if (props.disabled || mode.value === next) return;
  if (next === 'json') {
    jsonText.value = formatJson(props.modelValue);
    parseError.value = null;
    lastEmitted = null;
    mode.value = 'json';
    return;
  }
  // Leaving JSON with a parse error drops the unparsed text; the draft keeps
  // the last valid value.
  parseError.value = null;
  lastEmitted = null;
  jsonText.value = formatJson(props.modelValue);
  mode.value = 'form';
}

function onJsonInput(value: string | undefined): void {
  jsonText.value = value ?? '';
  const result = parseJsonObject(jsonText.value);
  if (!result.ok) {
    parseError.value = result.error;
    return;
  }
  parseError.value = null;
  lastEmitted = result.value;
  emit('update:modelValue', result.value);
}
</script>

<template>
  <div class="u-col u-gap-2">
    <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
      <div
        class="u-flex u-gap-1"
        role="group"
        aria-label="Editor mode"
      >
        <Button
          label="Form"
          size="small"
          :severity="mode === 'form' ? undefined : 'secondary'"
          :outlined="mode !== 'form'"
          :aria-pressed="mode === 'form'"
          :disabled="disabled"
          @click="setMode('form')"
        />
        <Button
          label="JSON"
          size="small"
          :severity="mode === 'json' ? undefined : 'secondary'"
          :outlined="mode !== 'json'"
          :aria-pressed="mode === 'json'"
          :disabled="disabled"
          @click="setMode('json')"
        />
      </div>
      <span v-if="hint" class="u-muted" style="font-size: 0.85rem">{{ hint }}</span>
      <span v-else-if="mode === 'json'" class="u-muted" style="font-size: 0.85rem">
        Valid JSON applies live; invalid text is never applied.
      </span>
    </div>

    <div v-show="mode === 'form'">
      <slot />
    </div>

    <div v-show="mode === 'json'" class="u-col u-gap-2">
      <label :for="`${id}-json`">Entity JSON</label>
      <Textarea
        :id="`${id}-json`"
        :model-value="jsonText"
        :disabled="disabled"
        :rows="18"
        spellcheck="false"
        style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
        @update:model-value="onJsonInput"
      />
      <Message v-if="parseError" severity="error" :closable="false" role="alert">
        Invalid JSON: {{ parseError }}
      </Message>
    </div>
  </div>
</template>
