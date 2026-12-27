<script setup lang="ts">
// A side panel's tab as a window over the chat workspace: moved by its title bar
// or with the arrow keys on its grip, sized at its corner. What is stored is
// where the person left it; what shows is the nearest place and size that fits
// the workspace, so a smaller browser window never puts it out of reach and a
// larger one brings it back where it was.
import { computed, onBeforeUnmount, ref } from 'vue';
import { useDraggable, useResizeObserver } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import ContainerHeader from './ContainerHeader.vue';
import { clampPosition, isInteractiveDragTarget } from './dialog-drag';
import type { Position, Size } from './dialog-drag';

const MIN: Size = { width: 260, height: 180 };
const RESIZE_REST_MS = 200;

const props = defineProps<{
  title: string;
  box: Position & Size;
  /** The workspace it moves in. */
  bounds: Size;
}>();

const emit = defineEmits<{
  change: [box: Position & Size];
  /** Pressed anywhere: it comes in front of the others. */
  raise: [];
  popout: [];
  dock: [];
  close: [];
}>();

const root = ref<HTMLElement | null>(null);
const header = ref<HTMLElement | null>(null);
const bodyTarget = ref<HTMLElement | null>(null);
const footerTarget = ref<HTMLElement | null>(null);

/** Where the drag is now; saved once it ends. */
const dragged = ref<Position | null>(null);

const shown = computed<Position & Size>(() => {
  const size = {
    width: Math.min(props.box.width, props.bounds.width),
    height: Math.min(props.box.height, props.bounds.height),
  };
  return { ...clampPosition(dragged.value ?? props.box, size, props.bounds), ...size };
});
const style = computed(() => ({
  left: `${shown.value.x}px`,
  top: `${shown.value.y}px`,
  width: `${shown.value.width}px`,
  height: `${shown.value.height}px`,
  minWidth: `${Math.min(MIN.width, props.bounds.width)}px`,
  minHeight: `${Math.min(MIN.height, props.bounds.height)}px`,
  // The corner cannot be pulled past the edge of the workspace.
  maxWidth: `${props.bounds.width - shown.value.x}px`,
  maxHeight: `${props.bounds.height - shown.value.y}px`,
}));

function place(position: Position): void {
  emit('change', { ...props.box, ...clampPosition(position, shown.value, props.bounds) });
}

useDraggable(root, {
  handle: header,
  containerElement: () => root.value?.parentElement,
  onStart: (_position, event) => (isInteractiveDragTarget(event.target) ? false : undefined),
  onMove: ({ x, y }) => {
    dragged.value = { x, y };
  },
  onEnd: () => {
    if (dragged.value) place(dragged.value);
    dragged.value = null;
  },
});

function nudge(step: Position): void {
  place({ x: shown.value.x + step.x, y: shown.value.y + step.y });
}

// The browser's own resize corner writes the size into the element's style.
let resizeRest: ReturnType<typeof setTimeout> | undefined;
useResizeObserver(root, () => {
  clearTimeout(resizeRest);
  resizeRest = setTimeout(saveSize, RESIZE_REST_MS);
});
function saveSize(): void {
  const element = root.value;
  if (!element) return;
  if (element.style.width === style.value.width && element.style.height === style.value.height) return;
  emit('change', { x: shown.value.x, y: shown.value.y, width: element.offsetWidth, height: element.offsetHeight });
}
onBeforeUnmount(() => clearTimeout(resizeRest));

defineExpose({ bodyTarget, footerTarget });
</script>

<template>
  <section
    ref="root"
    data-floating-panel
    :aria-label="title"
    class="pointer-events-auto absolute flex resize flex-col overflow-hidden rounded-lg bg-default shadow-lg ring ring-accented"
    :style="style"
    @pointerdown.capture="emit('raise')"
    @focusin="emit('raise')"
  >
    <div ref="header" class="shrink-0 cursor-move touch-none select-none">
      <ContainerHeader
        variant="panel"
        :title="title"
        draggable
        @nudge="nudge"
        @popout="emit('popout')"
        @close="emit('close')"
      >
        <template #actions>
          <UTooltip text="Put back in the side panel" ignore-non-keyboard-focus>
            <UButton
              :icon="icons.dock"
              color="neutral"
              variant="ghost"
              square
              class="hit-target size-8 shrink-0"
              :aria-label="`Put ${title} back in the side panel`"
              data-floating-dock
              @click="emit('dock')"
            />
          </UTooltip>
        </template>
      </ContainerHeader>
    </div>
    <div ref="bodyTarget" data-floating-body class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto" />
    <div ref="footerTarget" class="shrink-0" />
  </section>
</template>
