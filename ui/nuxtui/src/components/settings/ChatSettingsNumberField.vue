<script setup lang="ts">
// Numeric chat setting field (int / positive float): wraps the shared field
// shell around a UInput while keeping raw input text editable until Save. A
// number above `limit` puts the limit in the draft at once and says so; the
// typed text stays readable until typing is done.
import { computed, ref } from 'vue';
import UInput from '@nuxt/ui/components/Input.vue';
import NumberPicks from '@/components/config-form/NumberPicks.vue';
import { contextSizeLimitText, picksWithin, smallContextNote } from '@/shared/number-picks';
import ChatSettingsField from './ChatSettingsField.vue';
import { formatNumberInput, type ChatSettingDef } from './chat-settings-helpers';

const props = withDefaults(
  defineProps<{
    def: ChatSettingDef;
    draftValue?: unknown;
    override: boolean;
    error?: string | null;
    placeholder?: string;
    /** Largest size the model of this chat takes, once known. */
    limit?: { model: string; tokens: number } | null;
  }>(),
  { draftValue: undefined, error: null, placeholder: 'From Settings', limit: null },
);

const emit = defineEmits<{ 'set-value': [value: string]; clear: [] }>();

const max = computed(() => props.limit?.tokens ?? 0);
const isOver = (value: unknown): boolean => max.value > 0 && Number(value) > max.value;

const typed = ref<string | null>(null);
const replaced = ref(false);
const draftText = computed(() => formatNumberInput(props.draftValue));
// A size saved for another model can be larger; the server holds it down too.
const heldText = computed(() => (isOver(draftText.value) ? String(max.value) : draftText.value));
const limitError = computed(() => {
  if (!props.limit || !props.override) return null;
  const atLimit = replaced.value && Number(draftText.value) === max.value;
  return atLimit || isOver(draftText.value)
    ? contextSizeLimitText(props.limit.model, max.value)
    : null;
});
const smallNote = computed(() =>
  props.def.key === 'context.settings.max_tokens' && props.override
    ? smallContextNote(Number(heldText.value))
    : '',
);
const picks = computed(() =>
  props.def.picks ? picksWithin(props.def.picks, max.value, 'Model max') : null,
);

function onInput(value: unknown): void {
  const text = value === null || value === undefined ? '' : String(value);
  replaced.value = isOver(text);
  typed.value = replaced.value ? text : null;
  emit('set-value', replaced.value ? String(max.value) : text);
}
</script>

<template>
  <ChatSettingsField
    :def="props.def"
    :override="props.override"
    :error="props.error || limitError"
    @clear="emit('clear')"
  >
    <UInput
      type="number"
      :data-setting-input="props.def.key"
      :model-value="typed ?? heldText"
      :step="props.def.type === 'float-positive' ? 'any' : '1'"
      :placeholder="props.placeholder"
      class="w-full"
      @update:model-value="onInput"
      @change="typed = null"
    />
    <NumberPicks
      v-if="picks"
      :label="props.def.label"
      :model-value="Number(heldText) || null"
      :picks="picks"
      class="mt-1.5"
      @update:model-value="onInput"
    />
    <p v-if="smallNote" data-context-size-note class="m-0 mt-1 text-xs text-muted">{{ smallNote }}</p>
  </ChatSettingsField>
</template>
