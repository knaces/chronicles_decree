<script setup lang="ts">
// "Export" of a chat: a file with everything, or without its pictures or its
// music. Shared by the chat menu and the list of chats.
import { ref, watch } from 'vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import FormField from '@/components/container/FormField.vue';
import { downloadBlob, safeExportSlug } from '@/components/library/editors/download';
import { useChatsStore } from '@/stores';

const props = defineProps<{ chatId: string; name: string }>();
const open = defineModel<boolean>('open', { default: false });

const chats = useChatsStore();
const pictures = ref(true);
const music = ref(true);
const busy = ref(false);
const error = ref<string | null>(null);

watch(
  open,
  (next) => {
    if (!next) return;
    pictures.value = true;
    music.value = true;
    error.value = null;
  },
  { immediate: true },
);

async function save(): Promise<void> {
  busy.value = true;
  error.value = null;
  try {
    const blob = await chats.exportArchive(props.chatId, { pictures: pictures.value, music: music.value });
    if (blob) {
      downloadBlob(blob, `${safeExportSlug(props.name, 'chat')}.zip`);
      open.value = false;
      return;
    }
    error.value = chats.error?.message ?? 'The export did not finish.';
    // Shown here; keep it out of the Chats list error state.
    chats.clearError();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ConfirmDialog
    v-model:open="open"
    title="Export chat"
    message="Saves the messages, the party and the settings of this chat as a file."
    confirm-label="Export"
    :busy="busy"
    :error="error"
    @confirm="save"
  >
    <FormField label="With pictures" help="Those made in the chat, also the ones no longer in the story." name="pictures">
      <USwitch v-model="pictures" data-chat-export-pictures aria-label="With pictures" :disabled="busy" />
    </FormField>
    <FormField label="With music" help="The tracks made in the chat. Your own music and that of the universe stay out." name="music">
      <USwitch v-model="music" data-chat-export-music aria-label="With music" :disabled="busy" />
    </FormField>
  </ConfirmDialog>
</template>
