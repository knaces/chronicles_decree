<script setup lang="ts">
// A text field whose value counts once it is finished (Enter or leaving the
// field) and right. A name others refer to must not pass through every half
// typed state. A wrong text stays, with what is wrong and what still holds.
import { ref, watch } from 'vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';

const props = defineProps<{
  modelValue: string;
  /** What is wrong with a text, or nothing. */
  check?: (text: string) => string;
  /** The typed text as it will be kept. */
  clean?: (text: string) => string;
  multiline?: boolean;
  ariaLabel?: string;
  placeholder?: string;
}>();
const emit = defineEmits<{ commit: [text: string] }>();

const typed = ref(props.modelValue);
const error = ref('');
watch(
  () => props.modelValue,
  (next) => {
    typed.value = next;
    error.value = '';
  },
);

function commit(): void {
  const next = props.clean ? props.clean(String(typed.value ?? '')) : String(typed.value ?? '').trim();
  if (next === props.modelValue) {
    typed.value = next;
    error.value = '';
    return;
  }
  error.value = props.check?.(next) ?? '';
  if (!error.value) emit('commit', next);
}
</script>

<template>
  <div class="min-w-0">
    <UTextarea
      v-if="props.multiline"
      v-model="typed"
      autoresize
      :rows="2"
      :maxrows="12"
      spellcheck="false"
      class="w-full font-mono"
      :aria-label="props.ariaLabel"
      :placeholder="props.placeholder"
      :color="error ? 'error' : undefined"
      :highlight="Boolean(error)"
      @blur="commit"
    />
    <UInput
      v-else
      v-model="typed"
      class="w-full"
      :aria-label="props.ariaLabel"
      :placeholder="props.placeholder"
      :color="error ? 'error' : undefined"
      :highlight="Boolean(error)"
      @keydown.enter.prevent="commit"
      @blur="commit"
    />
    <p v-if="error" class="m-0 mt-1 text-xs text-error" role="alert" data-commit-error>
      {{ error }}.{{ props.modelValue ? ` Until then it stays ${props.modelValue}.` : '' }}
    </p>
  </div>
</template>
