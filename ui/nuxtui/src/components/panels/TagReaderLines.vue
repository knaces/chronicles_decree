<script setup lang="ts">
// The lines of TagReaders: for each tag what reads it, by name and with a way
// there, and whether that is off or not there.
import { computed } from 'vue';
import ULink from '@nuxt/ui/components/Link.vue';
import GuideButton from '@/components/container/GuideButton.vue';
import { useTagReaders } from '@/composables/tag-partners';
import type { TagReader } from '@/composables/tag-partners';
import { APP_TAGS } from '@/shared/reply-tags';

const props = defineProps<{ tags: string[]; chatId: string; cardRegex: unknown }>();

interface Line {
  tag: string;
  state: 'app' | 'on' | 'off' | 'missing';
  /** What the app does with a tag it reads itself. */
  app?: string;
  reader?: TagReader;
}

const { readers, known } = useTagReaders({ chatId: () => props.chatId, cardRegex: () => props.cardRegex });
const lines = computed(() =>
  props.tags.flatMap((tag): Line[] => {
    const app = APP_TAGS[tag];
    if (app) return [{ tag, app, state: 'app' }];
    const found = readers.value.filter((reader) => reader.tags.includes(tag));
    const reader = found.find(({ on }) => on) ?? found[0];
    if (reader) return [{ tag, reader, state: reader.on ? 'on' : 'off' }];
    return known.value ? [{ tag, state: 'missing' }] : [];
  }),
);
</script>

<template>
  <ul data-tag-readers class="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0 text-xs text-muted">
    <li
      v-for="line in lines"
      :key="line.tag"
      :data-tag-reader="line.tag"
      :data-tag-state="line.state"
      class="wrap-anywhere"
      :class="line.state === 'off' && 'text-warning'"
    >
      <code>&lt;{{ line.tag }}&gt;</code>{{ ' ' }}
      <template v-if="line.state === 'app'">needs no rule: the app reads it and {{ line.app }}.</template>
      <template v-else-if="line.state === 'missing'">
        is read by no rule in
        <ULink to="/settings/regex" :active="true" class="underline">Settings &gt; Regex</ULink>{{ props.cardRegex === undefined && !props.chatId ? '' : ' or of the cards here' }}, so it would stay in the reply as text. That is fine if the tag only frames your own text.
        <GuideButton guide="ai-and-app" />
      </template>
      <template v-else>
        {{ line.state === 'on' ? 'is read by the rule' : 'stays in the reply as text, because this rule is off:' }}
        <ULink v-if="line.reader?.path" :to="line.reader.path" :active="true" class="underline">{{ line.reader.name }}</ULink>
        <template v-else>{{ line.reader?.name }} ({{ line.reader?.owner }})</template>.
      </template>
    </li>
  </ul>
</template>
