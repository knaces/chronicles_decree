<script setup lang="ts">
// Whether this chat uses one of its lorebooks (chat setting `toggles.lorebook`;
// a missing key is on). `id` is a chat lorebook, or `universe` for the lorebook
// of the chat's universe. A change reaches the prompt with the next message.
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useChatSwitches } from '@/composables/chat-switches';
import { useChatLoreStore, useChatStore } from '@/stores';

const props = defineProps<{ id: string; name: string }>();

const chat = useChatStore();
const lore = useChatLoreStore();
const { switches, saving, isSaving, save } = useChatSwitches('toggles.lorebook');
</script>

<template>
  <USwitch
    v-if="chat.settings && lore.activeChatId === chat.activeChatId"
    :data-lorebook-switch="props.id"
    :model-value="switches()[props.id] !== false"
    :loading="isSaving(props.id)"
    :disabled="saving !== ''"
    :aria-label="`Use ${props.name} in this chat`"
    title="Use in this chat"
    size="sm"
    class="shrink-0"
    @update:model-value="save({ ...switches(), [props.id]: $event === true }, props.id, props.name)"
  />
</template>
