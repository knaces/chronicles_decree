<script setup lang="ts">
// Dialog skeleton wrapping UModal or USlideover. Mounted through useOverlay at
// usage sites (this component never imports the overlay stack): `open` is
// controlled by the parent and closed via `update:open`. `draggable` delegates
// to DraggableDialog (modal only; slideovers are edge-anchored); `fullscreen`
// passes through to UModal (modal only). Below md, modal content fills the
// viewport (full width/height, no floating margin) through responsive classes
// while UModal/USlideover keep overlay/focus-trap/Esc/scroll-lock ownership.
// The vendor hidden DialogTitle carries the dialog's accessible name (title
// prop); DialogSurface's dialog header renders the visible title as a
// non-heading element so there is one heading and one visible title.
// Slots: header | title | actions | body | footer (header/body/footer scopes
// carry `close`).
import { computed } from 'vue';
import UModal from '@nuxt/ui/components/Modal.vue';
import USlideover from '@nuxt/ui/components/Slideover.vue';
import DialogSurface from './DialogSurface.vue';
import DraggableDialog from './DraggableDialog.vue';
import { MODAL_RESPONSIVE_CLASS } from './dialog-responsive';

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
  header?: (scope: { close: () => void }) => unknown;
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
    <template v-if="$slots.header" #header="scope">
      <slot name="header" v-bind="scope" />
    </template>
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
    :dismissible="dismissible"
    :fullscreen="mode === 'modal' ? fullscreen : undefined"
    :side="mode === 'slideover' ? side : undefined"
    :class="mode === 'modal' ? MODAL_RESPONSIVE_CLASS : undefined"
    @update:open="updateOpen"
  >
    <template #content>
      <DialogSurface :title="title" :closable="closable" @close="updateOpen(false)">
        <template v-if="$slots.header" #header="scope">
          <slot name="header" v-bind="scope" />
        </template>
        <template v-if="$slots.title" #title><slot name="title" /></template>
        <template v-if="$slots.actions" #actions><slot name="actions" /></template>
        <template v-if="$slots.body" #body="scope">
          <slot name="body" v-bind="scope" />
        </template>
        <template v-if="$slots.footer" #footer="scope">
          <slot name="footer" v-bind="scope" />
        </template>
      </DialogSurface>
    </template>
  </component>
</template>
