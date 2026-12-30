<script setup lang="ts">
// Says when two texts that are on in this chat ask the AI for the same tag, such
// as a promptbook entry and a lore entry for pictures. Stored data may well be
// asked for in several places, so <db> does not count.
import { computed } from 'vue';
import { useChatPrompts } from '@/composables/chat-prompts';
import { rowIsOn, useLoreRows } from '@/composables/lore-rows';
import { askedTags } from '@/shared/reply-tags';
import { useChatStore } from '@/stores';

const props = defineProps<{ chatId: string }>();

const chat = useChatStore();
const prompts = useChatPrompts(() => props.chatId);
const { rows } = useLoreRows();

const twice = computed(() => {
  const texts = [
    ...[...prompts.instructions.value, ...prompts.entries.value]
      .filter((row) => prompts.isOn(row))
      .map(({ name, source, text }) => ({ name, source, text })),
    ...(chat.activeChatId === props.chatId ? rows.value : [])
      .filter((row) => !row.removed && rowIsOn(row))
      .map((row) => ({ name: row.key, source: row.source.name, text: row.spec.description })),
  ];
  const byTag = new Map<string, string[]>();
  for (const { name, source, text } of texts) {
    for (const tag of askedTags(text)) {
      if (tag !== 'db') byTag.set(tag, [...(byTag.get(tag) ?? []), `${name} (${source})`]);
    }
  }
  return [...byTag].filter(([, names]) => names.length > 1).map(([tag, names]) => ({ tag, names: names.join(' and ') }));
});
</script>

<template>
  <p v-for="one in twice" :key="one.tag" :data-asked-twice="one.tag" role="status" class="m-0 text-xs wrap-anywhere text-warning">
    <code>&lt;{{ one.tag }}&gt;</code> is asked for more than once in this chat: {{ one.names }}. Usually one is enough.
  </p>
</template>
