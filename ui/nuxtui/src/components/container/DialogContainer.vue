<script setup lang="ts">
// Dialog skeleton wrapping UModal or USlideover. Mounted through useOverlay at
// usage sites (this component never imports the overlay stack): `open` is
// controlled by the parent and closed via `update:open`. A dialog is for working
// in unless marked `informational`: a click beside it does not close it, and
// with `unsaved` input its close button, Escape and the slots' `close` ask
// before anything typed is lost. `draggable` delegates
// to DraggableDialog (modal only; slideovers are edge-anchored); `fullscreen`
// passes through to UModal (modal only). Below md, modal content fills the
// viewport (full width/height, no floating margin) through responsive classes
// while UModal/USlideover keep overlay/focus-trap/Esc/scroll-lock ownership.
// Native vendor slots own ordinary title, actions, body, footer, and close
// button. The draggable exception retains DialogSurface for coordinate
// placement. Slots: title | actions | body | footer (body/footer scopes
// carry `close`).
import { computed, ref } from 'vue';
import type { ButtonProps } from '@nuxt/ui/components/Button.vue';
import UModal from '@nuxt/ui/components/Modal.vue';
import USlideover from '@nuxt/ui/components/Slideover.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import DraggableDialog from './DraggableDialog.vue';
import { useScrollFade } from '@/composables/use-scroll-fade';
import { MODAL_PAGE_CLASS, MODAL_RESPONSIVE_CLASS } from './dialog-responsive';

// Consumer bodies and form/action footers already own their internal spacing.
// Keep the vendor regions compact, with one scrolling body and fixed chrome.
const dialogUi = {
  content: 'min-h-0 min-w-0 overflow-hidden divide-y-0',
  header: 'min-h-11 min-w-0 shrink-0 border-b border-default px-3 py-1 sm:px-3',
  wrapper: 'min-w-0 flex-1',
  title: 'line-clamp-2 wrap-anywhere text-sm font-semibold',
  body: 'flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-0 sm:p-0',
  footer: 'block min-w-0 shrink-0 p-0 sm:px-0',
  close: 'static touch-target touch-square shrink-0 justify-center',
};

const props = withDefaults(
  defineProps<{
    mode?: 'modal' | 'slideover';
    open?: boolean;
    title?: string;
    draggable?: boolean;
    fullscreen?: boolean;
    /** Room for things side by side (modal only). */
    wide?: boolean;
    /** Holds a whole page: nearly the whole window, at a fixed height (modal only). */
    page?: boolean;
    /** Closable now; false while a request runs. */
    dismissible?: boolean;
    /** Only shows something: a click beside it closes it too. */
    informational?: boolean;
    /** Holds input that closing would throw away. */
    unsaved?: boolean;
    closable?: boolean;
    side?: 'left' | 'right';
  }>(),
  {
    mode: 'modal',
    open: false,
    title: '',
    draggable: false,
    fullscreen: false,
    wide: false,
    page: false,
    dismissible: true,
    informational: false,
    unsaved: false,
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

const asking = ref(false);

// The scrolling body belongs to the vendor; this finds it from inside.
const inBody = ref<HTMLElement | null>(null);
useScrollFade(computed(() => inBody.value?.parentElement ?? null));

function updateOpen(open: boolean) {
  if (!open && props.unsaved) asking.value = true;
  else emit('update:open', open);
}

function requestClose() {
  if (props.dismissible) updateOpen(false);
}

defineExpose({ requestClose });

function discard() {
  asking.value = false;
  emit('update:open', false);
}

const CLOSE_BUTTON = { title: 'Close' } as ButtonProps;

// Escape and the close button still go through `update:open`.
const content = computed(() =>
  props.informational ? undefined : { onInteractOutside: (event: Event) => event.preventDefault() },
);
</script>

<template>
  <DraggableDialog
    v-if="useDraggableModal"
    v-bind="$attrs"
    :open="open"
    :title="title"
    :closable="closable"
    :dismissible="dismissible"
    :content="content"
    @update:open="updateOpen"
  >
    <template v-if="$slots.title" #title><slot name="title" /></template>
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template v-if="$slots.body" #body>
      <slot name="body" :close="requestClose" />
    </template>
    <template v-if="$slots.footer" #footer>
      <slot name="footer" :close="requestClose" />
    </template>
  </DraggableDialog>

  <component
    :is="frameComponent"
    v-else
    v-bind="$attrs"
    :open="open"
    :title="title"
    :close="closable && CLOSE_BUTTON"
    :ui="dialogUi"
    :dismissible="dismissible"
    :content="content"
    :fullscreen="mode === 'modal' ? fullscreen : undefined"
    :side="mode === 'slideover' ? side : undefined"
    :class="mode === 'modal' ? [MODAL_RESPONSIVE_CLASS, page ? MODAL_PAGE_CLASS : wide && 'max-w-4xl'] : undefined"
    @update:open="updateOpen"
  >
    <template v-if="$slots.title" #title><slot name="title" /></template>
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template v-if="$slots.body" #body>
      <span ref="inBody" class="hidden" />
      <slot name="body" :close="requestClose" />
    </template>
    <template v-if="$slots.footer" #footer>
      <slot name="footer" :close="requestClose" />
    </template>
  </component>

  <ConfirmDialog
    v-if="asking"
    open
    title="Close without saving?"
    message="What you entered here is lost."
    confirm-label="Discard"
    cancel-label="Keep editing"
    destructive
    @confirm="discard"
    @cancel="asking = false"
  />
</template>
