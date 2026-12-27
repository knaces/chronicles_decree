<script setup lang="ts">
// Shared container title bar (page/panel/dialog/window chrome). Emits close /
// back / popout; the drag-handle affordance only renders when a parent enables
// it (FloatingPanel). Per-variant chrome defaults: dialog+panel show Close,
// panel shows Pop Out, Back is opt-in via prop.
// Heading contract: page-root and window-hosted top-level surfaces render h1;
// panel and nested detail contexts render h2. Dialog/slideover/drawer titles
// are decorative (variant dialog or `titleDecorative`): the visible title is an
// aria-hidden non-heading span because the vendor hidden DialogTitle owns the
// accessible name and single heading. `#title` is text-only; controls go in
// `#actions`.
// `titleHidden` (panel variant with tabs) keeps the heading/slot in the tree
// as a screen-reader-only label instead of a clipped visible title, and lets
// the actions slot take the full header row. Container icon tooltips use the
// vendor `ignore-non-keyboard-focus` option so dialog open auto-focus (the
// vendor focus trap landing on Close) does not pop a tooltip; hover and
// keyboard focus still show it.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { PropType } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import type { Position } from './dialog-drag';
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
  /**
   * Visually hide the title (screen-reader-only heading) while keeping it in
   * the tree; used by panel hosts whose tabs already name the active surface.
   */
  titleHidden: { type: Boolean, default: false },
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

const emit = defineEmits<{
  close: [];
  back: [];
  popout: [];
  /** An arrow key on the grip: move by this much. */
  nudge: [step: Position];
}>();

const NUDGE = 24;
const NUDGES: Record<string, Position> = {
  ArrowLeft: { x: -NUDGE, y: 0 },
  ArrowRight: { x: NUDGE, y: 0 },
  ArrowUp: { x: 0, y: -NUDGE },
  ArrowDown: { x: 0, y: NUDGE },
};
function onGripKey(event: KeyboardEvent): void {
  const step = NUDGES[event.key];
  if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  emit('nudge', step);
}

// Container tooltips arm only after explicit pointer or keyboard interaction.
// The vendor dialog focus trap lands on Close on open with programmatic focus;
// without this gate the tooltip would pop immediately on open even with the
// vendor ignore-non-keyboard-focus option (focus-visible heuristics differ by
// browser). Hover and keyboard navigation still arm and show tooltips normally.
const tooltipArmed = ref(false);
function armTooltip(): void {
  tooltipArmed.value = true;
}

function onGlobalKeydown(): void {
  armTooltip();
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown, true);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown, true);
});

const showBack = computed(() => props.back ?? false);
const showClose = computed(() => props.closable ?? (props.variant === 'dialog' || props.variant === 'panel'));
const showPopout = computed(() => props.allowPopout ?? props.variant === 'panel');
const decorativeTitle = computed(() => props.variant === 'dialog' || props.titleDecorative === true);
const titleTag = computed(() => {
  if (decorativeTitle.value) return 'span';
  if (props.variant === 'page' || props.variant === 'window') return 'h1';
  return 'h2';
});
// Panel chrome uses dense icon-only buttons (hit-target keeps the accessible
// hit area >=24px desktop / >=44px narrow without inflating layout); page,
// dialog, and window chrome keep the 44px button targets.
const chromeButtonClass = computed(() =>
  props.variant === 'panel' ? 'hit-target size-8 shrink-0' : 'touch-target touch-square shrink-0',
);
const actionsWrapperClass = computed(() =>
  props.variant === 'panel' && props.titleHidden
    ? 'flex min-w-0 flex-1 items-center gap-1'
    : 'ms-auto flex shrink-0 items-center gap-1',
);
</script>

<template>
  <div
    data-container-header
    :data-variant="variant"
    :data-title-hidden="titleHidden ? 'true' : undefined"
    class="flex min-h-11 shrink-0 items-center gap-1.5 border-b border-default px-3 py-1"
    @pointermove.once="armTooltip"
    @pointerdown.once="armTooltip"
  >
    <UTooltip v-if="showBack" text="Back" ignore-non-keyboard-focus :disabled="!tooltipArmed">
      <UButton
        :icon="icons.chevronLeft"
        color="neutral"
        variant="soft"
        square
        :class="chromeButtonClass"
        aria-label="Back"
        @click="emit('back')"
      />
    </UTooltip>

    <UTooltip v-if="draggable" text="Drag to move, or press the arrow keys" ignore-non-keyboard-focus>
      <UButton
        :icon="icons.dragHandle"
        color="neutral"
        variant="ghost"
        square
        size="xs"
        class="hit-target shrink-0 cursor-move text-dimmed"
        :aria-label="`Move ${title}`"
        data-drag-handle
        @keydown="onGripKey"
      />
    </UTooltip>

    <div
      :class="titleHidden ? 'sr-only' : 'flex min-w-0 flex-1 flex-col'"
    >
      <component
        :is="titleTag"
        data-container-title
        :data-title-hidden="titleHidden ? 'true' : undefined"
        :aria-hidden="decorativeTitle ? 'true' : undefined"
        class="min-w-0 line-clamp-2 wrap-anywhere text-sm font-semibold text-highlighted"
      >
        <slot name="title">{{ title }}</slot>
      </component>
      <div
        v-if="$slots.context"
        data-container-context
        :class="titleHidden ? 'sr-only' : 'line-clamp-2 wrap-anywhere text-xs text-muted'"
      >
        <slot name="context" />
      </div>
    </div>

    <div :class="actionsWrapperClass">
      <slot name="actions" />
      <UTooltip v-if="showPopout" text="Pop out" ignore-non-keyboard-focus :disabled="!tooltipArmed">
        <UButton
          :icon="icons.popout"
          color="neutral"
          variant="ghost"
          square
          :class="chromeButtonClass"
          aria-label="Pop out"
          @click="emit('popout')"
        />
      </UTooltip>
      <UTooltip v-if="showClose" text="Close" ignore-non-keyboard-focus :disabled="!tooltipArmed">
        <UButton
          :icon="icons.close"
          color="neutral"
          variant="ghost"
          square
          :class="chromeButtonClass"
          aria-label="Close"
          @click="emit('close')"
        />
      </UTooltip>
    </div>
  </div>
</template>
