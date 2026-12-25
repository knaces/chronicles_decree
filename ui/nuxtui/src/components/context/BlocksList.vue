<script setup lang="ts">
// Ordered prompt blocks shared by the context inspector and payload preview:
// title + badges visible; block text collapsed behind a vendor UCollapsible so
// long text is opt-in and wraps without a nested vertical scroll container.
import { computed, ref } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import { icons } from '@/design/icons';
import { blockViews } from './context-helpers';
import type { Block } from '@/contracts/wire.generated';

const props = withDefaults(
  defineProps<{
    blocks?: Block[];
    emptyText?: string;
  }>(),
  {
    blocks: () => [],
    emptyText: 'No prompt blocks.',
  },
);

const viewModels = computed(() => blockViews(props.blocks));
const openMap = ref<Record<number, boolean>>({});

function isOpen(index: number): boolean {
  return openMap.value[index] === true;
}

function setOpen(index: number, open: boolean): void {
  openMap.value = { ...openMap.value, [index]: open };
}
</script>

<template>
  <div data-blocks-list class="flex min-w-0 flex-col gap-2">
    <p v-if="viewModels.length === 0" class="m-0 text-meta text-muted" data-blocks-empty>
      {{ props.emptyText }}
    </p>
    <ol v-else class="m-0 list-none p-0 grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] items-start gap-2">
      <li
        v-for="(block, index) in viewModels"
        :key="block.key"
        class="flex min-w-0 flex-col gap-1 rounded-md border border-default p-2"
        data-block-item
      >
        <div class="flex min-w-0 flex-wrap items-center gap-1">
          <strong class="min-w-0 break-words text-meta font-semibold text-highlighted">
            {{ block.title }}
          </strong>
          <UBadge
            v-for="(badge, badgeIndex) in block.badges"
            :key="`${badge.label}:${badgeIndex}`"
            :label="badge.label"
            :color="badge.color"
            variant="subtle"
            size="sm"
            class="max-w-full break-all"
          />
        </div>
        <UCollapsible
          v-if="block.hasText"
          :open="isOpen(index)"
          @update:open="setOpen(index, $event)"
        >
          <template v-slot:default="{ open }">
            <UButton
              :icon="open ? icons.chevronDown : icons.chevronRight"
              :label="open ? 'Hide text' : 'Show text'"
              :aria-expanded="open"
              :aria-label="`${open ? 'Hide' : 'Show'} block text for ${block.title}`"
              color="neutral"
              variant="ghost"
              size="xs"
              class="self-start touch-target"
              data-block-toggle
            />
          </template>
          <template #content>
            <pre
              data-block-text
              class="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
            >{{ block.text }}</pre>
          </template>
        </UCollapsible>
        <p v-else class="m-0 text-meta text-muted" data-block-no-text>No text.</p>
      </li>
    </ol>
  </div>
</template>
