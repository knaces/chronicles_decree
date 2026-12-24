<script setup lang="ts">
// Dialog skeleton wrapping UModal or USlideover. Mounted through useOverlay at
// usage sites (this component never imports the overlay stack): `open` is
// controlled by the parent and closed via `update:open`. `draggable` delegates
// to DraggableDialog (modal only; slideovers are edge-anchored); `fullscreen`
// passes through to UModal (modal only). Below md, modal content fills the
// viewport (full width/height, no floating margin) through responsive classes
// while UModal/USlideover keep overlay/focus-trap/Esc/scroll-lock ownership.
// Native vendor slots own ordinary title, actions, body, footer, and close
// button. The draggable exception retains DialogSurface for coordinate
// placement. Slots: title | actions | body | footer (body/footer scopes
// carry `close`).
import { computed } from 'vue';
import UModal from '@nuxt/ui/components/Modal.vue';
import USlideover from '@nuxt/ui/components/Slideover.vue';
import DraggableDialog from './DraggableDialog.vue';
import { MODAL_RESPONSIVE_CLASS } from './dialog-responsive';

// Consumer bodies and form/action footers already own their internal spacing.
// Keep the vendor regions compact, with one scrolling body and fixed chrome.
const dialogUi = {
  content: 'min-h-0 min-w-0 overflow-hidden divide-y-0',
  header: 'min-h-11 min-w-0 shrink-0 border-b border-default px-3 py-1 sm:px-3',
  wrapper: 'min-w-0 flex-1',
  title: 'truncate text-sm font-semibold',
  body: 'flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-0 sm:p-0',
  footer: 'block min-w-0 shrink-0 p-0 sm:px-0',
  close: 'static min-h-11 min-w-11 shrink-0 justify-center',
};

const props = withDefaults(
  defineProps<{
    mode?: 'modal' | 'slideover';
    open?: boolean;
    title?: string;
    draggable?: boolean;
    fullscreen?: boolean;
    dismissible?: boolean;
    closable?: boolean;
    side?: 'left' | 'right';
  }>(),
  {
    mode: 'modal',
    open: false,
    title: '',
    draggable: false,
    fullscreen: false,
    dismissible: true,
    closable: true,
    side: 'right',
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

if (props.draggable && props.mode === 'slideover') {
  throw new Error('DialogContainer: draggable is only supported in modal mode');
}
if (props.draggable && props.fullscreen) {
  throw new Error('DialogContainer: fullscreen cannot be combined with draggable');
}
if (props.fullscreen && props.mode === 'slideover') {
  throw new Error('DialogContainer: fullscreen is only supported in modal mode');
}

const useDraggableModal = computed(() => props.mode === 'modal' && props.draggable);
const frameComponent = computed(() => (props.mode === 'slideover' ? USlideover : UModal));

function updateOpen(open: boolean) {
  emit('update:open', open);
}
</script>

<template>
  <DraggableDialog
    v-if="useDraggableModal"
    :open="open"
    :title="title"
    :closable="closable"
    :dismissible="dismissible"
    @update:open="updateOpen"
  >
    <template v-if="$slots.title" #title><slot name="title" /></template>
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template v-if="$slots.body" #body="scope">
      <slot name="body" v-bind="scope" />
    </template>
    <template v-if="$slots.footer" #footer="scope">
      <slot name="footer" v-bind="scope" />
    </template>
  </DraggableDialog>

  <component
    :is="frameComponent"
    v-else
    :open="open"
    :title="title"
    :close="closable"
    :ui="dialogUi"
    :dismissible="dismissible"
    :fullscreen="mode === 'modal' ? fullscreen : undefined"
    :side="mode === 'slideover' ? side : undefined"
    :class="mode === 'modal' ? MODAL_RESPONSIVE_CLASS : undefined"
    @update:open="updateOpen"
  >
    <template v-if="$slots.title" #title><slot name="title" /></template>
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template v-if="$slots.body" #body="scope">
      <slot name="body" v-bind="scope" />
    </template>
    <template v-if="$slots.footer" #footer="scope">
      <slot name="footer" v-bind="scope" />
    </template>
  </component>
</template>
