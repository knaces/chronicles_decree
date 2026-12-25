<script setup lang="ts">
// The choices offered by the newest reply (row meta, written by the /choices
// command): one press answers with it, the pencil puts it in the message box.
// Typing any other answer is always possible. Choices are model text and are
// shown as plain text only.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import type { TurnVM } from '@/stores';

const props = defineProps<{ turn: TurnVM }>();

const chat = useChatStore();

const choices = computed<string[]>(() => {
  if (!props.turn.isTail || props.turn.hasLive || chat.isGenerating) return [];
  for (const row of [...props.turn.rows].reverse()) {
    if (row.role === 'user') return [];
    if (row.meta?.choices?.length) return row.meta.choices;
  }
  return [];
});
const blocked = computed(() => chat.sendBlockFor(choices.value[0] ?? ''));
</script>

<template>
  <div
    v-if="choices.length > 0"
    class="flex min-w-0 flex-col gap-2"
    role="group"
    aria-label="Choices for your answer"
    data-turn-choices
  >
    <div v-for="choice in choices" :key="choice" class="flex min-w-0 items-stretch gap-1">
      <UButton
        color="neutral"
        variant="outline"
        class="touch-target min-w-0 flex-1 justify-start whitespace-normal break-words text-left"
        :disabled="blocked !== null"
        :title="blocked ?? undefined"
        data-turn-choice
        @click="chat.send(choice)"
      >
        {{ choice }}
      </UButton>
      <UButton
        :icon="icons.pencil"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="touch-target touch-square shrink-0 justify-center"
        title="Edit before sending"
        :aria-label="`Edit before sending: ${choice}`"
        data-turn-choice-edit
        @click="chat.addToDraft(choice)"
      />
    </div>
  </div>
</template>
