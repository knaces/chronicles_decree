<script setup lang="ts">
// Shared dialog surface layout (ContainerHeader -> ContainerBody -> footer slot)
// rendered inside the UModal/USlideover `content` slot. The vendor hidden
// DialogTitle owns the accessible name/heading; ContainerHeader's decorative
// dialog title (aria-hidden, non-heading span) shows the visible title once
// without duplicating the accessible name. `#title` is text-only; controls go
// in `#actions`; a `#header` slot replaces ContainerHeader entirely (must not
// add nested headings/landmarks or a duplicate accessible title). `floating`
// makes this element the viewport-positioned dialog surface itself
// (DraggableDialog neutralizes the vendor DialogContent shell and positions
// this surface); below md floating modals fill the viewport with no floating
// margins.
import { ref } from 'vue';
import ContainerBody from './ContainerBody.vue';
import ContainerHeader from './ContainerHeader.vue';
import { FLOATING_DIALOG_RESPONSIVE_CLASS } from './dialog-responsive';

withDefaults(
  defineProps<{
    title?: string;
    floating?: boolean;
    closable?: boolean;
    draggable?: boolean;
  }>(),
  {
    title: '',
    floating: false,
    closable: true,
    draggable: false,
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

const emit = defineEmits<{ close: [] }>();

const rootEl = ref<HTMLElement | null>(null);
const handleEl = ref<HTMLElement | null>(null);

function close() {
  emit('close');
}

defineExpose({ rootEl, handleEl });
</script>

<template>
  <div
    ref="rootEl"
    data-dialog-surface
    :data-floating="floating ? 'true' : 'false'"
    class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    :class="
      floating
        ? `fixed max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg rounded-lg border border-default bg-default shadow-lg ${FLOATING_DIALOG_RESPONSIVE_CLASS}`
        : ''
    "
  >
    <div ref="handleEl" data-dialog-drag-handle>
      <slot name="header" :close="close">
        <ContainerHeader
          variant="dialog"
          :title="title"
          :closable="closable"
          :draggable="draggable"
          :title-decorative="true"
          @close="close"
        >
          <template v-if="$slots.title" #title><slot name="title" /></template>
          <template v-if="$slots.actions" #actions><slot name="actions" /></template>
        </ContainerHeader>
      </slot>
    </div>

    <ContainerBody>
      <slot name="body" :close="close" />
    </ContainerBody>

    <slot name="footer" :close="close" />
  </div>
</template>
