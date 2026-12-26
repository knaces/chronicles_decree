<script setup lang="ts">
// One text of the prompt to read, not to change: its name, what lets it in, its
// size, and the text itself when opened.
import UBadge from '@nuxt/ui/components/Badge.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { entryLabelHelp } from '@/components/panels/lore-helpers';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { icons } from '@/design/icons';

const props = withDefaults(
  defineProps<{
    name: string;
    text: string;
    labels?: string[];
    keywords?: string[];
    off?: boolean;
  }>(),
  { labels: () => [], keywords: () => [], off: false },
);
const open = defineModel<boolean>('open', { required: true });
</script>

<template>
  <UCollapsible v-model:open="open" class="min-w-0 border-b border-default py-1">
    <button
      type="button"
      class="touch-target flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-elevated/50 focus-visible:outline-2 focus-visible:outline-primary"
    >
      <UIcon
        :name="icons.chevronRight"
        class="mt-0.5 size-4 shrink-0 text-muted transition-transform"
        :class="open && 'rotate-90'"
        aria-hidden="true"
      />
      <span class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            class="min-w-0 text-sm font-medium wrap-anywhere"
            :class="props.off ? 'text-muted' : 'text-highlighted'"
          >{{ props.name }}</span>
          <UBadge
            v-for="label in props.labels"
            :key="label"
            :label="label"
            :title="entryLabelHelp(label)"
            color="neutral"
            variant="subtle"
            size="sm"
          />
        </span>
        <span v-if="props.keywords.length > 0" class="text-xs wrap-anywhere text-muted">
          Keywords: {{ props.keywords.join(', ') }}
        </span>
      </span>
      <span class="flex shrink-0 items-center gap-1 text-meta text-muted">
        <TokenCount compact :text="props.text" />
        <template v-if="props.text.trim()">tokens</template>
      </span>
    </button>
    <template #content>
      <p data-reading-text class="m-0 px-7.5 pb-2 text-sm whitespace-pre-wrap wrap-anywhere text-default">{{ props.text || 'This entry has no text.' }}</p>
    </template>
  </UCollapsible>
</template>
