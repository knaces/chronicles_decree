<script setup lang="ts">
// Numeric chat setting field (int / positive float): wraps the shared field
// shell around a UInput while keeping raw input text editable until Save. Where
// 0 has a meaning of its own, that is the first of the quick picks.
import { computed } from 'vue';
import UInput from '@nuxt/ui/components/Input.vue';
import NumberPicks from '@/components/config-form/NumberPicks.vue';
import ChatSettingsField from './ChatSettingsField.vue';
import { formatNumberInput, type ChatSettingDef } from './chat-settings-helpers';

const props = withDefaults(
  defineProps<{
    def: ChatSettingDef;
    draftValue?: unknown;
    override: boolean;
    error?: string | null;
    placeholder?: string;
  }>(),
  { draftValue: undefined, error: null, placeholder: 'From Settings' },
);

const emit = defineEmits<{ 'set-value': [value: string]; clear: [] }>();

const text = computed(() => formatNumberInput(props.draftValue));
const number = computed(() => (text.value.trim() === '' ? null : Number(text.value)));
const picks = computed(() => [
  ...(props.def.zero ? [{ label: props.def.zero, value: 0 }] : []),
  ...(props.def.picks ?? []),
]);

function onInput(value: unknown): void {
  emit('set-value', value === null || value === undefined ? '' : String(value));
}
</script>

<template>
  <ChatSettingsField
    :def="props.def"
    :override="props.override"
    :error="props.error"
    @clear="emit('clear')"
  >
    <UInput
      type="number"
      :data-setting-input="props.def.key"
      :model-value="text"
      :step="props.def.type === 'float-positive' ? 'any' : '1'"
      :placeholder="props.placeholder"
      class="w-full"
      @update:model-value="onInput"
    />
    <NumberPicks
      v-if="picks.length > 0"
      :label="props.def.label"
      :model-value="number"
      :picks="picks"
      class="mt-1.5"
      @update:model-value="onInput"
    />
  </ChatSettingsField>
</template>
