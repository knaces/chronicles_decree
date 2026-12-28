// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import SwipePages from '../SwipePages.vue';

function setup(props: Record<string, unknown> = {}) {
  const show = vi.fn((_index: number): unknown => true);
  const wrapper = mount(SwipePages, {
    props: { index: 1, total: 3, label: 'Versions', noun: 'version', controls: 'row', show, ...props },
    slots: { default: '<p>page {{ params.index }}</p>', extra: '<i data-extra />' },
  });
  return { wrapper, show };
}
const button = (wrapper: VueWrapper, name: string) => wrapper.find(`button[aria-label="${name}"]`);

describe('SwipePages', () => {
  it('asks the owner before an arrow turns the page', async () => {
    const { wrapper, show } = setup();
    await button(wrapper, 'Next version').trigger('click');
    expect(show).toHaveBeenLastCalledWith(2);
    // Until the owner has switched, nothing more can be picked.
    expect(button(wrapper, 'Previous version').attributes('disabled')).toBeDefined();
  });

  it('goes back when the owner says no', async () => {
    const { wrapper } = setup({ show: () => false });
    await button(wrapper, 'Previous version').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-swipe-page="shown"]').text()).toBe('page 1');
    expect(button(wrapper, 'Previous version').attributes('disabled')).toBeUndefined();
  });

  it('ends at the last page, or goes round with wrap', async () => {
    const { wrapper, show } = setup({ index: 2 });
    expect(button(wrapper, 'Next version').attributes('disabled')).toBeDefined();
    await wrapper.setProps({ wrap: true });
    await button(wrapper, 'Next version').trigger('click');
    expect(show).toHaveBeenLastCalledWith(0);
  });

  it('puts another button after the last page for a new one, deaf to a double click', async () => {
    const { wrapper, show } = setup({ index: 2, more: true });
    expect(button(wrapper, 'Next version').exists()).toBe(false);
    const write = button(wrapper, 'Write a new version');
    await write.trigger('click', { detail: 2 });
    expect(wrapper.emitted('more')).toBeUndefined();
    await write.trigger('click', { detail: 1 });
    expect(wrapper.emitted('more')).toHaveLength(1);
    expect(show).not.toHaveBeenCalled();
    await wrapper.setProps({ index: 1 });
    expect(button(wrapper, 'Write a new version').exists()).toBe(false);
  });

  it('has only that button for a single page, and no controls without asking for them', async () => {
    const { wrapper } = setup({ index: 0, total: 1, more: true });
    expect(wrapper.findAll('button').map((entry) => entry.attributes('aria-label'))).toEqual(['Write a new version']);
    expect(button(wrapper, 'Write a new version').text()).toBe('New version');
    await wrapper.setProps({ controls: undefined });
    expect(wrapper.findAll('button')).toHaveLength(0);
  });

  it('switches every control off while busy, and none while only dragging is locked', async () => {
    const { wrapper } = setup({ busy: true });
    expect(button(wrapper, 'Next version').attributes('disabled')).toBeDefined();
    await wrapper.setProps({ busy: false, locked: true });
    expect(button(wrapper, 'Next version').attributes('disabled')).toBeUndefined();
  });
});
