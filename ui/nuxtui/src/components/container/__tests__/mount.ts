import { h } from 'vue';
import type { Component } from 'vue';
import { mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

/**
 * Mount a presentational container inside UApp (provides locale, tooltip
 * provider, portal target) so vendor components behave like the real app.
 * Returns the tested component's wrapper so emitted()/find() target it.
 */
export function mountInApp(
  component: Component,
  options: {
    props?: Record<string, unknown>;
    slots?: Record<string, unknown>;
    plugins?: unknown[];
  } = {},
) {
  const { props = {}, slots = {}, plugins } = options;
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(component, props as never, slots as never),
    },
    attachTo: document.body,
    ...(plugins?.length ? { global: { plugins: plugins as never } } : {}),
  });
  return app.findComponent(component);
}
