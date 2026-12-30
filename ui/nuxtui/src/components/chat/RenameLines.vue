<script setup lang="ts">
// The lines of the story after a message that say a party member goes by
// another name from here on. Deleting one takes the new name back.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { icons } from '@/design/icons';
import { renameText } from '@/shared/party-run';
import { useChatStore } from '@/stores';
import type { Row } from '@/stores';

const props = defineProps<{ row: Row }>();

const chat = useChatStore();
const lines = computed(() => props.row.meta?.renames ?? []);
const busy = ref(false);
const failed = ref('');
useOutcomeToasts({ failed: () => failed.value });

async function remove(memberId: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  failed.value = '';
  if (!(await chat.undoRename(props.row.id, memberId))) {
    failed.value = chat.actionError?.message ?? 'The line could not be deleted.';
  }
  busy.value = false;
}
</script>

<template>
  <div
    v-for="line in lines"
    :key="line.member_id"
    data-rename-line
    class="flex min-w-0 items-center justify-center gap-1.5 text-sm text-muted"
  >
    <UIcon :name="icons.user" class="size-4 shrink-0" aria-hidden="true" />
    <span class="min-w-0 wrap-anywhere">{{ renameText(line) }}</span>
    <UButton
      data-rename-line-delete
      :icon="icons.close"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      class="hit-target shrink-0"
      :aria-label="`Delete this line: ${renameText(line)}`"
      :title="chat.isGenerating ? 'Unavailable during generation' : `Delete this line and go back to ${line.from}`"
      :disabled="busy || chat.isGenerating"
      @click="remove(line.member_id)"
    />
  </div>
</template>
