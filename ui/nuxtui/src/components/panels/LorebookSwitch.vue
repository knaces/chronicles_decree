<script lang="ts">
import { ref } from 'vue';

// The switches share one setting, so they save one at a time.
const saving = ref<string | null>(null);
</script>

<script setup lang="ts">
// Whether this chat uses one of its lorebooks (chat setting `toggles.lorebook`;
// a missing key is on). `id` is a chat lorebook, or `universe` for the lorebook
// of the chat's universe. A change reaches the prompt with the next message.
import { computed } from 'vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useChatLoreStore, useChatStore } from '@/stores';
import { isRecord } from '@/stores/helpers';

const props = defineProps<{ id: string; name: string }>();

const SETTING = 'toggles.lorebook';
const chat = useChatStore();
const lore = useChatLoreStore();
const toasts = useOutcomeToasts();

const toggles = computed<Record<string, unknown>>(() => {
  const stored = chat.settings?.values[SETTING];
  return isRecord(stored) ? stored : {};
});

async function set(on: boolean): Promise<void> {
  if (saving.value !== null) return;
  saving.value = props.id;
  try {
    const saved = await chat.updateSettings({ [SETTING]: { ...toggles.value, [props.id]: on } as Record<string, boolean> });
    if (!saved) toasts.failed(chat.error?.message ?? `${props.name} could not be switched`);
  } finally {
    saving.value = null;
  }
}
</script>

<template>
  <USwitch
    v-if="chat.settings && lore.activeChatId === chat.activeChatId"
    :data-lorebook-switch="props.id"
    :model-value="toggles[props.id] !== false"
    :loading="saving === props.id"
    :disabled="saving !== null"
    :aria-label="`Use ${props.name} in this chat`"
    title="Use in this chat"
    size="sm"
    class="shrink-0"
    @update:model-value="set($event === true)"
  />
</template>
