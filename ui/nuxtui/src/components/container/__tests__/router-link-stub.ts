import { h } from 'vue';
import type { FunctionalComponent } from 'vue';

/** RouterLink for tests that mock vue-router: an anchor, or the slot props Nuxt UI's Link needs. */
export const RouterLinkStub: FunctionalComponent<{ to: string; custom?: boolean }> = (
  { to, custom },
  { slots },
) => {
  const slotProps = { href: to, navigate: () => {}, route: { path: to }, isActive: false, isExactActive: false };
  return custom ? slots.default?.(slotProps) : h('a', { href: to }, slots.default?.(slotProps));
};
RouterLinkStub.props = { to: String, custom: Boolean } as never;
