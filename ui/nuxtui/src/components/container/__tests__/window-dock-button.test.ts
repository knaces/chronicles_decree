// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import WindowDockButton from '../WindowDockButton.vue';
import { mountInApp } from './mount';
import { icons } from '@/design/icons';

enableAutoUnmount(afterEach);

describe('WindowDockButton', () => {
  it('renders the standard Dock hook, label, accessible name, and min-h-11 target', async () => {
    const onClick = vi.fn();
    const wrapper = mountInApp(WindowDockButton, {
      props: {
        dock: {
          label: 'Dock',
          ariaLabel: 'Dock Image back into the app',
          onClick,
        },
      },
    });
    await wrapper.vm.$nextTick();

    const button = wrapper.find<HTMLButtonElement>('[data-window-dock]');
    expect(button.exists()).toBe(true);
    expect(button.attributes('aria-label')).toBe('Dock Image back into the app');
    expect(button.text()).toContain('Dock');
    expect(button.classes()).toContain('touch-target');

    await button.trigger('click');
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('falls back to the label for aria-label and supports an icon prop', async () => {
    const onClick = vi.fn();
    const wrapper = mountInApp(WindowDockButton, {
      props: {
        dock: { label: 'Dock', ariaLabel: '', onClick },
        icon: icons.popout,
        size: 'xs',
      },
    });
    await wrapper.vm.$nextTick();

    const button = wrapper.find<HTMLButtonElement>('[data-window-dock]');
    expect(button.attributes('aria-label')).toBe('Dock');
    expect(button.classes()).toContain('touch-target');
    await button.trigger('click');
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
