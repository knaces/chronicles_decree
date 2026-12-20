<script setup lang="ts">
// Active chat title + menu for the shell header (rename, starred notes, debug
// diagnostics, open in new window, close chat). Search/context/extensions/chat
// settings live in the ChatView main bar; turn details live in turn actions.
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Dialog, InputText, Menu, Message, useToast } from 'openvue';
import type { MenuItem } from 'openvue/menuitem';
import { AngleDownIcon } from '@/design';
import { useChatStore, useChatsStore } from '@/stores';
import { openDebugDiagnostics, openOverlay, openPageWindow } from '@/surfaces';
import { useConfirmAction } from '@/composables/useConfirmAction';

const props = defineProps<{ chatId: string }>();

const router = useRouter();
const toast = useToast();
const confirmAction = useConfirmAction();
const chatStore = useChatStore();
const chats = useChatsStore();
const menu = ref<InstanceType<typeof Menu> | null>(null);

const currentChat = computed(() => {
  if (chatStore.activeChatId === props.chatId && chatStore.chat) return chatStore.chat;
  return chats.get(props.chatId) ?? null;
});
const currentName = computed(() => currentChat.value?.name || `Chat #${props.chatId}`);

const renameVisible = ref(false);
const renameValue = ref('');
const renameError = ref<string | null>(null);
const renaming = ref(false);

function toggle(event: Event): void {
  menu.value?.toggle(event);
}

function openRename(): void {
  renameValue.value = currentName.value;
  renameError.value = null;
  renameVisible.value = true;
}

async function saveRename(): Promise<void> {
  const trimmed = renameValue.value.trim();
  if (trimmed.length === 0) {
    renameError.value = 'Enter a chat name.';
    return;
  }
  if (renaming.value) return;
  renaming.value = true;
  renameError.value = null;
  chats.clearError();
  const expected = currentChat.value?.revision;
  const info = await chats.update(props.chatId, trimmed, expected);
  renaming.value = false;
  if (!info) {
    renameError.value = chats.error?.message ?? 'Unable to rename the chat.';
    return;
  }
  renameVisible.value = false;
  toast.add({ severity: 'success', summary: 'Chat renamed', detail: trimmed, life: 2500 });
}

function openStarred(): void {
  openOverlay('starred', { surfaceId: 'starred', chatId: props.chatId });
}

function openDebug(): void {
  openDebugDiagnostics(props.chatId);
}

function popOutChat(): void {
  const win = openPageWindow(`/chat/${encodeURIComponent(props.chatId)}`);
  if (!win) {
    toast.add({
      severity: 'warn',
      summary: 'Popup blocked',
      detail: 'Allow popups for this site to open the chat in a new window.',
      life: 4000,
    });
  }
}

function closeChat(): void {
  if (props.chatId) {
    confirmAction({
      header: 'Close chat',
      message: `Close chat "${currentName.value}"? The chat stays saved in the explorer.`,
      acceptLabel: 'Close chat',
      rejectLabel: 'Stay',
      accept: () => {
        void router.push('/');
      },
    });
    return;
  }
  void router.push('/');
}

const items = computed<MenuItem[]>(() => [
  { label: 'Rename...', command: openRename },
  { label: 'Starred notes', command: openStarred },
  { label: 'Debug diagnostics', command: openDebug },
  { label: 'Open in new window', command: popOutChat },
  { separator: true },
  { label: 'Close chat', command: closeChat },
]);
</script>

<template>
  <div class="chat-header-menu">
    <Button
      text
      size="small"
      :label="currentName"
      :title="currentName"
      aria-label="Chat menu"
      v-tooltip.bottom="'Chat menu'"
      @click="toggle"
    >
      <template #icon><AngleDownIcon /></template>
    </Button>
    <Menu ref="menu" :model="items" popup />

    <Dialog
      v-model:visible="renameVisible"
      modal
      header="Rename chat"
      :style="{ width: 'min(26rem, 92vw)' }"
    >
      <form class="u-col u-gap-3" @submit.prevent="saveRename">
        <div class="u-col u-gap-1">
          <label for="chat-rename-input">Chat name</label>
          <InputText
            id="chat-rename-input"
            v-model="renameValue"
            maxlength="200"
            autofocus
            style="width: 100%"
          />
        </div>
        <Message v-if="renameError" severity="error" :closable="false">
          {{ renameError }}
        </Message>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button
            type="button"
            label="Cancel"
            severity="secondary"
            text
            @click="renameVisible = false"
          />
          <Button type="submit" label="Save" :loading="renaming" :disabled="renaming" />
        </div>
      </form>
    </Dialog>
  </div>
</template>

<style scoped>
.chat-header-menu {
  max-width: 16rem;
  min-width: 0;
  overflow: hidden;
}
</style>
