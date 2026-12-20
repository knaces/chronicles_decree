<script setup lang="ts">
// Shared container title bar (page/panel/dialog/window chrome). Emits close /
// back / popout; the drag-handle affordance only renders when a parent enables
// it (DraggableDialog). Per-variant chrome defaults: dialog+panel show Close,
// panel shows Pop Out, Back is opt-in via prop.
// Heading contract: page-root and window-hosted top-level surfaces render h1;
// panel and nested detail contexts render h2. Dialog/slideover/drawer titles
// are decorative (variant dialog or `titleDecorative`): the visible title is an
// aria-hidden non-heading span because the vendor hidden DialogTitle owns the
// accessible name and single heading. `#title` is text-only; controls go in
// `#actions`.
import { computed } from 'vue';
import type { PropType } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import type { ContainerVariant } from './types';

const props = defineProps({
  variant: { type: String as PropType<ContainerVariant>, default: 'page' },
  title: { type: String, default: '' },
  /**
   * Hide the visible title from assistive tech and render it as a non-heading
   * span when another owner names the surface (vendor DialogTitle for dialogs/
   * slideovers, or a drawer's providing slideover). Derived true for dialog.
   */
  titleDecorative: { type: Boolean, default: undefined },
  back: { type: Boolean, default: undefined },
  closable: { type: Boolean, default: undefined },
  allowPopout: { type: Boolean, default: undefined },
  draggable: { type: Boolean, default: false },
});

defineSlots<{
  /** Text-only visible title (no headings/landmarks; controls go in `actions`). */
  title?: () => string | number | null | undefined;
  context?: () => unknown;
  actions?: () => unknown;
}>();

const emit = defineEmits<{ close: []; back: []; popout: [] }>();

const showBack = computed(() => props.back ?? false);
const showClose = computed(() => props.closable ?? (props.variant === 'dialog' || props.variant === 'panel'));
const showPopout = computed(() => props.allowPopout ?? props.variant === 'panel');
const decorativeTitle = computed(() => props.variant === 'dialog' || props.titleDecorative === true);
const titleTag = computed(() => {
  if (decorativeTitle.value) return 'span';
  if (props.variant === 'page' || props.variant === 'window') return 'h1';
  return 'h2';
});
</script>

<template>
  <div
    data-container-header
    :data-variant="variant"
    class="flex min-h-11 shrink-0 items-center gap-1.5 border-b border-default px-3 py-1"
  >
    <UTooltip v-if="showBack" text="Back">
      <UButton
        :icon="icons.chevronLeft"
        color="neutral"
        variant="ghost"
        square
        class="min-h-11 min-w-11"
        aria-label="Back"
        @click="emit('back')"
      />
    </UTooltip>

    <UIcon
      v-if="draggable"
      :name="icons.dragHandle"
      data-drag-handle
      aria-hidden="true"
      class="size-4 shrink-0 text-dimmed"
    />

    <div class="flex min-w-0 flex-1 flex-col">
      <component
        :is="titleTag"
        data-container-title
        :aria-hidden="decorativeTitle ? 'true' : undefined"
        class="block min-w-0 truncate text-sm font-semibold text-highlighted"
      >
        <slot name="title">{{ title }}</slot>
      </component>
      <div v-if="$slots.context" data-container-context class="truncate text-xs text-muted">
        <slot name="context" />
      </div>
    </div>

    <div class="ms-auto flex shrink-0 items-center gap-1">
      <slot name="actions" />
      <UTooltip v-if="showPopout" text="Pop out">
        <UButton
          :icon="icons.popout"
          color="neutral"
          variant="ghost"
          square
          class="min-h-11 min-w-11"
          aria-label="Pop out"
          @click="emit('popout')"
        />
      </UTooltip>
      <UTooltip v-if="showClose" text="Close">
        <UButton
          :icon="icons.close"
          color="neutral"
          variant="ghost"
          square
          class="min-h-11 min-w-11"
          aria-label="Close"
          @click="emit('close')"
        />
      </UTooltip>
    </div>
  </div>
</template>
