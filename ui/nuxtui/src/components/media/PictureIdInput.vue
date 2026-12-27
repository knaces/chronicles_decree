<script setup lang="ts">
// The id of one picture, to change or to copy. Attributes go to the text field.
import { ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  modelValue: string;
  /** What Copy copies: the id as it is stored, not an unsaved one. */
  saved: string;
  disabled?: boolean;
  /** Why the typed id cannot be saved. */
  error?: string | null;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const copied = ref(false);
watch(() => props.saved, () => (copied.value = false));
async function copy(): Promise<void> {
  copied.value = await copyToClipboard(props.saved);
}
</script>

<template>
  <UInput
    v-bind="$attrs"
    :model-value="modelValue"
    :disabled="disabled"
    class="w-full"
    @update:model-value="emit('update:modelValue', String($event ?? ''))"
  >
    <template #trailing>
      <UButton
        data-picture-copy-id
        :icon="copied ? icons.check : icons.copy"
        :aria-label="copied ? 'Id copied' : 'Copy the id'"
        :title="copied ? 'Id copied' : 'Copy the id'"
        size="xs"
        color="neutral"
        variant="ghost"
        square
        class="hit-target"
        @click="copy"
      />
    </template>
  </UInput>
  <p v-if="error" data-picture-id-error class="m-0 text-xs text-error" role="alert">{{ error }}</p>
</template>
