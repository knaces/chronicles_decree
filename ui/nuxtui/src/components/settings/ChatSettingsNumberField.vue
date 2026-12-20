<script setup lang="ts">
// Numeric chat setting field (int / positive float): wraps the shared field
// shell around a UInput while keeping raw input text editable until Save.
import UInput from '@nuxt/ui/components/Input.vue';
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
  { draftValue: undefined, error: null, placeholder: 'Inherit' },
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
  </ChatSettingsField>
</template>
