<script setup lang="ts">
// Container skeleton: header -> optional tabs -> body -> footer, presentational
// only. Variants: page | panel | dialog | window. ContainerHeader maps page and
// window top-level headers to h1, panel/nested detail headers to h2, and the
// dialog title decorative (aria-hidden) for the vendor hidden DialogTitle.
import type { PropType } from 'vue';
import ContainerBody from './ContainerBody.vue';
import ContainerHeader from './ContainerHeader.vue';
import ContainerTabs from './ContainerTabs.vue';
import type { ContainerVariant, SurfaceTab } from './types';

defineProps({
  variant: { type: String as PropType<ContainerVariant>, default: 'page' },
  title: { type: String, default: '' },
  back: { type: Boolean, default: undefined },
  closable: { type: Boolean, default: undefined },
  allowPopout: { type: Boolean, default: undefined },
  draggable: { type: Boolean, default: false },
  tabs: { type: Array as PropType<SurfaceTab[]>, default: () => [] },
  activeTab: { type: String, default: undefined },
  split: { type: Boolean, default: false },
});

defineSlots<{
  /** Text-only visible title (no headings/landmarks; controls go in `actions`). */
  title?: () => string | number | null | undefined;
  context?: () => unknown;
  actions?: () => unknown;
  tabs?: () => unknown;
  body?: () => unknown;
  footer?: () => unknown;
}>();

const emit = defineEmits<{ close: []; back: []; popout: []; 'update:activeTab': [id: string] }>();
</script>

<template>
  <section
    data-app-container
    :data-variant="variant"
    class="flex min-h-0 min-w-0 flex-1 flex-col bg-default text-default"
  >
    <ContainerHeader
      :variant="variant"
      :title="title"
      :back="back"
      :closable="closable"
      :allow-popout="allowPopout"
      :draggable="draggable"
      @close="emit('close')"
      @back="emit('back')"
      @popout="emit('popout')"
    >
      <template v-if="$slots.title" #title><slot name="title" /></template>
      <template v-if="$slots.context" #context><slot name="context" /></template>
      <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    </ContainerHeader>

    <ContainerTabs
      v-if="tabs.length"
      :tabs="tabs"
      :active-id="activeTab"
      @update:active-id="emit('update:activeTab', $event)"
    />
    <slot v-else name="tabs" />

    <ContainerBody :split="split">
      <slot name="body" />
    </ContainerBody>

    <slot name="footer" />
  </section>
</template>
