<script setup lang="ts">
// The one bar above an open record inside the app: its name, its tabs, then the
// record's actions, pop out and Close at the end. Pop out and Close come from
// the host (editor-host.ts), so neither is drawn where it would do nothing.
import { computed, inject } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import ContainerTabs from './ContainerTabs.vue';
import { EDITOR_CLOSE_KEY, EDITOR_POPOUT_KEY } from './editor-host';
import type { SurfaceTab } from './types';

const props = withDefaults(
  defineProps<{ title: string; tabs?: SurfaceTab[]; activeTab?: string; dirty?: boolean }>(),
  { tabs: () => [], activeTab: undefined, dirty: false },
);
const emit = defineEmits<{ 'update:activeTab': [id: string] }>();
defineSlots<{ actions?: () => unknown }>();

const popOut = inject(EDITOR_POPOUT_KEY, null);
const close = inject(EDITOR_CLOSE_KEY, null);
const popOutText = computed(() =>
  props.dirty ? 'Save or cancel your changes to open this in its own window' : 'Open in its own window',
);
</script>

<template>
  <div
    data-editor-bar
    class="@container/editor-bar min-w-0 shrink-0 border-b border-default px-3 py-1"
  >
    <div class="flex min-w-0 flex-wrap items-center gap-x-3">
    <h2
      data-container-title
      class="m-0 min-w-0 max-w-full line-clamp-2 wrap-anywhere text-sm font-semibold text-highlighted sm:max-w-80"
      :title="title"
    >
      {{ title }}
    </h2>
    <ContainerTabs
      bare
      class="max-lg:order-last max-lg:basis-full"
      :tabs="tabs"
      :active-id="activeTab"
      @update:active-id="emit('update:activeTab', $event)"
    />
    <div class="ms-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1.5">
      <slot name="actions" />
      <UTooltip v-if="popOut" :text="popOutText">
        <UButton
          data-editor-popout
          :icon="icons.popout"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          class="hit-target"
          :aria-label="`Pop out ${title}`"
          :disabled="dirty"
          @click="popOut?.()"
        />
      </UTooltip>
      <UButton
        v-if="close"
        data-editor-close
        :icon="icons.close"
        label="Close"
        color="neutral"
        variant="outline"
        size="sm"
        class="touch-target"
        @click="close?.()"
      />
    </div>
    </div>
  </div>
</template>
