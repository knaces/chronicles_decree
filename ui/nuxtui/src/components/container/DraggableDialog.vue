<script setup lang="ts">
// Draggable modal: UModal keeps focus trap / Esc / dismiss / scroll lock
// ownership; the `content` slot exposes no ref, so this wraps a DialogSurface
// inside it and drives that surface with VueUse `useDraggable` (title bar =
// handle). The vendor hidden DialogTitle remains the accessible name while
// DialogSurface renders the visible title decoratively. Position is centered
// on open and clamped during drag and viewport resize; dragging is disabled on
// touch/narrow viewports.
// No screen uses this yet. Keep it, with DialogSurface and dialog-drag: it is for
// "Draggable windows and empty side panels" in docs/plans/backlog.md.
import { computed, nextTick, ref, watch } from 'vue';
import { useDraggable, useEventListener, useMediaQuery } from '@vueuse/core';
import UModal from '@nuxt/ui/components/Modal.vue';
import DialogSurface from './DialogSurface.vue';
import { centerDialogPosition, clampDialogPosition, isInteractiveDragTarget } from './dialog-drag';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    title?: string;
    closable?: boolean;
    dismissible?: boolean;
    /** Vendor content options (see DialogContainer). */
    content?: object;
  }>(),
  {
    open: false,
    title: '',
    closable: true,
    dismissible: true,
    content: undefined,
  },
);

defineSlots<{
  /** Text-only visible title (no headings/landmarks; controls go in `actions`). */
  title?: () => string | number | null | undefined;
  actions?: () => unknown;
  body?: (scope: { close: () => void }) => unknown;
  footer?: (scope: { close: () => void }) => unknown;
}>();

const emit = defineEmits<{ 'update:open': [open: boolean] }>();

// Neutralize the vendor DialogContent shell so the inner floating surface owns
// position/chrome (UModal's content slot replaces header/body/footer). The shell
// must stay transform-, translate- and animation-free: any non-none translate
// or running transform animation makes it the containing block and stacking
// context for the fixed DialogSurface, displacing the surface out of the
// viewport and behind the overlay (pointerdown then dismisses the modal).
const NEUTRAL_CONTENT_CLASS =
  'static! w-auto! max-w-none! max-h-none! overflow-visible! bg-transparent! ring-0! shadow-none! rounded-none! translate-none! animate-none!';

const surface = ref<InstanceType<typeof DialogSurface> | null>(null);

const isWideViewport = useMediaQuery('(min-width: 768px)');
const hasFinePointer = useMediaQuery('(hover: hover) and (pointer: fine)');
const dragEnabled = computed(() => isWideViewport.value && hasFinePointer.value);

const { position } = useDraggable(
  () => surface.value?.rootEl ?? null,
  {
    handle: () => surface.value?.handleEl ?? null,
    axis: 'both',
    disabled: computed(() => !dragEnabled.value),
    preventDefault: false,
    stopPropagation: false,
    onStart: (_position, event) => {
      if (isInteractiveDragTarget(event.target)) return false;
      return undefined;
    },
    onMove: (current) => {
      const el = surface.value?.rootEl;
      const rect = el?.getBoundingClientRect();
      const clamped = clampDialogPosition(
        current,
        { width: rect?.width ?? 0, height: rect?.height ?? 0 },
        { width: window.innerWidth, height: window.innerHeight },
      );
      current.x = clamped.x;
      current.y = clamped.y;
    },
  },
);

function centerSurface() {
  const el = surface.value?.rootEl;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  position.value = centerDialogPosition(
    { width: rect.width, height: rect.height },
    { width: window.innerWidth, height: window.innerHeight },
  );
}

function clampSurface() {
  const el = surface.value?.rootEl;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  position.value = clampDialogPosition(
    position.value,
    { width: rect.width, height: rect.height },
    { width: window.innerWidth, height: window.innerHeight },
  );
}

useEventListener(window, 'resize', () => {
  void nextTick(clampSurface);
});

// Reset to the centered default whenever the dialog opens (new instance or reopen).
watch(
  [() => props.open, surface],
  ([open, surfaceInstance]) => {
    if (!open || !surfaceInstance) return;
    void nextTick(centerSurface);
  },
  { immediate: true, flush: 'post' },
);

const dialogStyle = computed(() => ({
  left: `${position.value.x}px`,
  top: `${position.value.y}px`,
}));
</script>

<template>
  <UModal
    :open="open"
    :title="title"
    :dismissible="dismissible"
    :content="content"
    :class="NEUTRAL_CONTENT_CLASS"
    @update:open="(value: boolean) => emit('update:open', value)"
  >
    <template v-if="$slots.title" #title><slot name="title" /></template>
    <template #content>
      <DialogSurface
        ref="surface"
        :title="title"
        :closable="closable"
        :draggable="dragEnabled"
        :style="dialogStyle"
        @close="emit('update:open', false)"
      >
        <template v-if="$slots.title" #title><slot name="title" /></template>
        <template v-if="$slots.actions" #actions><slot name="actions" /></template>
        <template v-if="$slots.body" #body="{ close }">
          <slot name="body" :close="close" />
        </template>
        <template v-if="$slots.footer" #footer="{ close }">
          <slot name="footer" :close="close" />
        </template>
      </DialogSurface>
    </template>
  </UModal>
</template>
