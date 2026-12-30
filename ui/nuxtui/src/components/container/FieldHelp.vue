<script setup lang="ts">
// The one explanation next to a label: a small (?), or another icon where the
// text is about a state, that opens on hover, tap,
// Enter or Space, and closes with Escape. Explanations live here, not as
// paragraphs under every control. `guide` adds the way to the guide's topic.
import { ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { icons } from '@/design/icons';
import GuideButton from './GuideButton.vue';

const props = withDefaults(defineProps<{ text: string; label?: string; icon?: string; guide?: string | undefined }>(), { label: '', icon: icons.help, guide: undefined });

const open = ref(false);
// A click keeps it open after the pointer leaves; hovering alone does not.
let pinned = false;

function onPointer(event: PointerEvent, entered: boolean): void {
  if (event.pointerType !== 'mouse' || pinned) return;
  open.value = entered;
}

function onClick(): void {
  pinned = !pinned;
  open.value = pinned;
}

function onOpen(next: boolean): void {
  open.value = next;
  if (!next) pinned = false;
}
</script>

<template>
  <UPopover
    :open="open"
    :modal="false"
    :content="{ side: 'top', align: 'start', onOpenAutoFocus: (event: Event) => event.preventDefault() }"
    @update:open="onOpen"
  >
    <template #anchor>
      <UButton
        data-field-help
        type="button"
        :icon="props.icon"
        :aria-label="props.label ? `About ${props.label}` : 'About this setting'"
        :aria-expanded="open"
        size="xs"
        color="neutral"
        variant="link"
        class="hit-target shrink-0 p-0 text-dimmed hover:text-default"
        @pointerenter="onPointer($event, true)"
        @pointerleave="onPointer($event, false)"
        @click.prevent.stop="onClick"
      />
    </template>
    <template #content>
      <p
        data-field-help-text
        role="status"
        class="m-0 max-w-[min(22rem,calc(100vw-2rem))] whitespace-pre-line p-3 text-sm text-default"
      >
        {{ props.text }}
      </p>
      <GuideButton v-if="props.guide" :guide="props.guide" class="mx-1 mb-1" @click="onOpen(false)" />
    </template>
  </UPopover>
</template>
