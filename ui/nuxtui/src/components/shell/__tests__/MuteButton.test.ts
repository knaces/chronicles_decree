// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const sound = reactive({ muted: false });
vi.mock('@/stores', () => ({ useSoundStore: () => sound }));

import MuteButton from '../MuteButton.vue';

enableAutoUnmount(afterEach);

it('shows whether sound is muted and switches it', async () => {
  const app = mount(UApp, { props: { toaster: null }, slots: { default: () => h(MuteButton) } });
  const button = app.find('[data-mute]');
  expect(button.attributes('aria-pressed')).toBe('false');
  const before = button.html();
  await button.trigger('click');
  await nextTick();
  expect(sound.muted).toBe(true);
  expect(button.attributes('aria-pressed')).toBe('true');
  expect(button.html()).not.toBe(before);
  await button.trigger('click');
  expect(sound.muted).toBe(false);
});
