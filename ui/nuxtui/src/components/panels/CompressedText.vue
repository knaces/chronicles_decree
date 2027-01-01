<script setup lang="ts">
// The short text older history sends in place of one message: shown, written by
// hand, corrected, or cleared. It is not part of the chat rows, so it is read
// when the panel shows the message and again when the message changes.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormField from '@/components/container/FormField.vue';
import ScrollPane from '@/components/container/ScrollPane.vue';
import { useChatStore } from '@/stores';
import type { CompressedTextView, Row } from '@/stores';

const props = defineProps<{ chatId: string; row: Row }>();
const chat = useChatStore();

const stored = ref<CompressedTextView | null>(null);
const draft = ref<string | null>(null);
const busy = ref(false);
const error = ref('');

const origin = computed(() => {
  if (!stored.value?.text) return '';
  const by = stored.value.model === 'command' ? 'by hand or by a command' : `by ${stored.value.model}`;
  const share = Math.round((stored.value.text.length / Math.max(props.row.text.length, 1)) * 100);
  return `Written ${by}, ${share}% of the length`;
});

async function run(work: Promise<{ value?: CompressedTextView; error?: string }>): Promise<boolean> {
  const row = props.row.id;
  const result = await work;
  if (props.row.id !== row) return false;
  error.value = result.error ?? '';
  if (result.value) stored.value = result.value;
  return !result.error;
}

watch(
  [() => props.chatId, () => props.row.id, () => props.row.revision, () => chat.contextPreview],
  ([, id], old) => {
    if (id !== old?.[1]) {
      stored.value = null;
      draft.value = null;
      busy.value = false;
    }
    void run(chat.readCompressed(props.chatId, props.row.id));
  },
  { immediate: true },
);

async function save(text: string): Promise<void> {
  const row = props.row.id;
  busy.value = true;
  const saved = await run(chat.writeCompressed(props.chatId, row, text));
  if (props.row.id !== row) return;
  busy.value = false;
  if (saved) draft.value = null;
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1" :data-compressed-text="props.row.id">
    <FormField
      label="Compressed text"
      help="Sent to the model in place of this message once it is old and compression is on. Changing the message clears it."
    >
      <UTextarea
        v-if="draft !== null"
        v-model="draft"
        data-compressed-input
        class="w-full"
        :rows="3"
        autoresize
        :maxrows="12"
        :disabled="busy"
        @keydown.ctrl.enter.prevent="save(draft)"
        @keydown.meta.enter.prevent="save(draft)"
      />
      <ScrollPane
        v-else-if="stored?.text"
        data-compressed-value
        class="max-h-48 whitespace-pre-wrap wrap-anywhere text-sm text-toned"
      >{{ stored.text }}</ScrollPane>
      <p v-else-if="stored" class="m-0 text-meta text-muted">None: the message is sent as it is.</p>
    </FormField>
    <p v-if="origin && draft === null" class="m-0 text-meta text-muted">{{ origin }}</p>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" role="alert" />
    <div v-if="stored" class="flex flex-wrap gap-2">
      <template v-if="draft !== null">
        <UButton label="Save" size="xs" :loading="busy" :disabled="!draft.trim()" @click="save(draft.trim())" />
        <UButton
          label="Cancel" size="xs" color="neutral" variant="ghost" :disabled="busy"
          @click="draft = null; error = ''"
        />
      </template>
      <template v-else>
        <UButton
          :label="stored.text ? 'Edit' : 'Write one'" size="xs" color="neutral" variant="outline"
          data-compressed-edit @click="draft = stored.text"
        />
        <UButton
          v-if="stored.text" label="Clear" size="xs" color="neutral" variant="ghost" :loading="busy"
          data-compressed-clear @click="save('')"
        />
      </template>
    </div>
  </div>
</template>
