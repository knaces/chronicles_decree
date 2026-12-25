<script setup lang="ts">
// Rename dialog for the open chat (chat menu "Rename"): one name field, inline
// save errors, closes on success. The revision is read at save time so a retry
// after a conflict uses the refreshed one.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useChatsStore } from '@/stores';

const props = defineProps<{ chatId: string; name: string; revision: number }>();
const open = defineModel<boolean>('open', { default: false });

const chats = useChatsStore();
const draft = ref('');
const busy = ref(false);
const error = ref<string | null>(null);

const trimmed = computed(() => draft.value.trim());
const canSave = computed(() => trimmed.value.length > 0 && !busy.value);

watch(
  open,
  (next) => {
    if (!next) return;
    draft.value = props.name;
    error.value = null;
  },
  { immediate: true },
);

function onOpen(next: boolean): void {
  if (!next && busy.value) return;
  open.value = next;
}

async function save(): Promise<void> {
  if (!canSave.value) return;
  if (trimmed.value === props.name) {
    open.value = false;
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    const updated = await chats.update(props.chatId, trimmed.value, props.revision);
    if (updated) {
      open.value = false;
      return;
    }
    error.value = chats.error?.message ?? 'Unable to rename this chat.';
    // Shown here; keep it out of the Chats list error state.
    chats.clearError();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="open"
    title="Rename chat"
    :closable="!busy"
    :dismissible="!busy"
    :unsaved="trimmed !== props.name.trim()"
    @update:open="onOpen"
  >
    <template #body>
      <form
        id="chat-rename-form"
        data-chat-rename
        class="flex flex-col gap-3 p-3"
        @submit.prevent="save"
      >
        <FormField label="Name" help="Shown in your list of chats." name="name">
          <UInput
            v-model="draft"
            data-chat-rename-input
            autofocus
            maxlength="200"
            :disabled="busy"
            :ui="{ base: 'touch-target' }"
            class="w-full"
          />
        </FormField>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" role="alert" />
      </form>
    </template>
    <template #footer="{ close }">
      <ContainerFooter>
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          class="touch-target touch-square"
          :disabled="busy"
          @click="close"
        />
        <UButton
          data-chat-rename-save
          form="chat-rename-form"
          type="submit"
          label="Rename"
          class="touch-target touch-square"
          :loading="busy"
          :disabled="!canSave"
        />
      </ContainerFooter>
    </template>
  </DialogContainer>
</template>
