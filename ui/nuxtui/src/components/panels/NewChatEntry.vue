<script setup lang="ts">
// Adds an entry to the lorebook of the open chat. Until it is added it is only a
// draft: it needs its Add button, and leaving asks. From then on
// ChatEntryEditor.vue has it, which saves by itself.
import { ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import EntryEditor from './EntryEditor.vue';
import TagReaders from './TagReaders.vue';
import { useEntryLeaveGuard } from '@/composables/use-entry-leave-guard';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryEditorValue } from '@/composables/entry-form';
import { useChatLoreStore, useChatStore } from '@/stores';
import { nextEntryPosition } from './lore-helpers';

/** `close`: nothing was added; `added`: the entry by its ref. */
const emit = defineEmits<{ close: []; added: [ref: string] }>();

const chat = useChatStore();
const lore = useChatLoreStore();
const value: EntryEditorValue = { key: '', spec: variantDefaults('lorebook') };
const footerTarget = ref<HTMLElement | null>(null);
const saving = ref(false);
const error = ref('');

const leaveGuard = useEntryLeaveGuard('lorebook', () => emit('close'));
leaveGuard.track('new:chat', value, add);

/** Rejects when nothing was added, as the leave guard expects. */
async function add({ key, spec }: EntryEditorOutput): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  const created = await lore.createEntry({ key, position: nextEntryPosition(lore.entries), spec });
  saving.value = false;
  error.value = created ? '' : (lore.error?.message ?? 'The entry could not be added');
  if (!created) throw { message: error.value, code: 'save_failed' };
  emit('added', `chat:${created.id}`);
}
</script>

<template>
  <div data-chat-entry-new class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      <div class="flex min-w-0 max-w-3xl flex-col gap-3">
        <h2 class="m-0 text-sm font-semibold text-highlighted">New entry for this chat</h2>
        <UAlert v-if="error" data-chat-entry-error color="error" variant="subtle" :title="error" role="alert" />
        <EntryEditor
          :value="value"
          variant="lorebook"
          save-label="Add"
          :saving="saving"
          :footer-target="footerTarget"
          @save="leaveGuard.save"
          @change="leaveGuard.change"
          @cancel="emit('close')"
        >
          <template #under-text="{ text }"><TagReaders :text="text" :chat-id="chat.activeChatId ?? ''" /></template>
        </EntryEditor>
      </div>
    </div>
    <div ref="footerTarget" class="shrink-0" />
  </div>
</template>
