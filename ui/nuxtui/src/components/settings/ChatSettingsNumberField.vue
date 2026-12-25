<script setup lang="ts">
// Numeric chat setting field (int / positive float): wraps the shared field
// shell around a UInput while keeping raw input text editable until Save.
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
      :model-value="formatNumberInput(props.draftValue)"
      :step="props.def.type === 'float-positive' ? 'any' : '1'"
      :placeholder="props.placeholder"
      class="w-full"
      @update:model-value="onInput"
    />
    <NumberPicks
      v-if="props.def.picks"
      :label="props.def.label"
      :model-value="Number(formatNumberInput(props.draftValue)) || null"
      :picks="props.def.picks"
      class="mt-1.5"
      @update:model-value="onInput"
    />
  </ChatSettingsField>
</template>
