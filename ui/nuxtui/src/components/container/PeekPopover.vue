<script setup lang="ts">
// A look at a thing where its name stands: press the name to read its text
// beside it, without leaving the page. Only for reading; what takes input is a
// dialog or a panel, which a click elsewhere does not close.
import UPopover from '@nuxt/ui/components/Popover.vue';
import ScrollPane from './ScrollPane.vue';

const props = withDefaults(
  defineProps<{ name: string; text: string; empty?: string }>(),
  { empty: 'It has no text.' },
);
</script>

<template>
  <UPopover :content="{ align: 'start', collisionPadding: 8 }">
    <button
      type="button"
      data-peek
      :title="`Read ${props.name}`"
      class="touch-target min-w-0 cursor-pointer rounded-sm text-left wrap-anywhere underline decoration-dotted underline-offset-4 hover:text-highlighted focus-visible:outline-2 focus-visible:outline-primary"
    >{{ props.name }}</button>
    <template #content>
      <div data-peek-content class="flex max-h-[min(24rem,var(--reka-popover-content-available-height))] w-96 max-w-[calc(100vw-1rem)] flex-col gap-2 p-3 text-sm">
        <p class="m-0 font-semibold wrap-anywhere text-highlighted">{{ props.name }}</p>
        <ScrollPane tabindex="0" role="region" :aria-label="`Text of ${props.name}`" class="flex-1">
          <p class="m-0 whitespace-pre-wrap wrap-anywhere" :class="props.text.trim() ? 'text-default' : 'text-muted'">{{ props.text.trim() || props.empty }}</p>
        </ScrollPane>
      </div>
    </template>
  </UPopover>
</template>
