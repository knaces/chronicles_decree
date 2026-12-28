// The tabs of the Settings and Server pages load when opened, with this
// placeholder in their place meanwhile.
import { defineAsyncComponent, defineComponent, h } from 'vue';
import type { Component } from 'vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';

const SettingsTabLoading = defineComponent({
  name: 'SettingsTabLoading',
  setup() {
    return () =>
      h(
        'div',
        {
          role: 'status',
          'aria-busy': 'true',
          'aria-label': 'Loading settings',
          'data-settings-tab-loading': '',
          class: 'flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-4',
        },
        [
          h('span', { class: 'sr-only' }, 'Loading settings...'),
          h(USkeleton, { class: 'h-5 w-40 max-w-full' }),
          h(USkeleton, { class: 'h-10 w-full' }),
          h(USkeleton, { class: 'h-4 w-1/2 max-w-full' }),
          h(USkeleton, { class: 'h-10 w-full' }),
        ],
      );
  },
});

export function lazyTab(loader: () => Promise<{ default: Component }>): Component {
  return defineAsyncComponent({
    loader,
    loadingComponent: SettingsTabLoading,
    delay: 0,
  });
}
