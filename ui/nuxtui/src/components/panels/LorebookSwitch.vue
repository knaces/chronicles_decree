<script setup lang="ts">
// Whether this chat uses one of its lorebooks (chat setting `toggles.lorebook`;
// a missing key is on). `id` is a chat lorebook, or `universe` for the lorebook
// of the chat's universe. A change reaches the prompt with the next message.
import { computed, ref } from 'vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useChatLoreStore, useChatStore } from '@/stores';
import { isRecord } from '@/stores/helpers';

const props = defineProps<{ id: string; name: string }>();

const SETTING = 'toggles.lorebook';
const chat = useChatStore();
const lore = useChatLoreStore();
const saving = ref(false);

const toggles = computed<Record<string, unknown>>(() => {
  const stored = chat.settings?.values[SETTING];
  return isRecord(stored) ? stored : {};
});

async function set(on: boolean): Promise<void> {
  saving.value = true;
  try {
    await chat.updateSettings({ [SETTING]: { ...toggles.value, [props.id]: on } as Record<string, boolean> });
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <USwitch
    v-if="chat.settings && lore.activeChatId === chat.activeChatId"
    :data-lorebook-switch="props.id"
    :model-value="toggles[props.id] !== false"
    :loading="saving"
    :aria-label="`Use ${props.name} in this chat`"
    title="Use in this chat"
    size="sm"
    class="shrink-0"
    @update:model-value="set($event === true)"
  />
</template>
