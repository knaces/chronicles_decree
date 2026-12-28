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

  it('writes a new one with the arrow after the last page, deaf to a double click', async () => {
    const { wrapper, show } = setup({ index: 2, controls: 'sides', more: 'Write another' });
    expect(button(wrapper, 'Next version').exists()).toBe(false);
    const write = button(wrapper, 'Write another');
    expect(write.attributes('title')).toBe('Write another');
    await write.trigger('click', { detail: 2 });
    expect(wrapper.emitted('more')).toBeUndefined();
    await write.trigger('click', { detail: 1 });
    expect(wrapper.emitted('more')).toHaveLength(1);
    expect(show).not.toHaveBeenCalled();
    await wrapper.setProps({ index: 1 });
    expect(button(wrapper, 'Write another').exists()).toBe(false);
    await button(wrapper, 'Next version').trigger('click');
    expect(show).toHaveBeenLastCalledWith(2);
  });

  it('has a dot and that arrow in a row under a single page', async () => {
    const { wrapper } = setup({ index: 0, total: 1, more: 'Make another' });
    expect(wrapper.findAll('button').map((entry) => entry.attributes('aria-label'))).toEqual(['Make another']);
    await button(wrapper, 'Make another').trigger('click', { detail: 1 });
    expect(wrapper.emitted('more')).toHaveLength(1);
    await wrapper.setProps({ more: undefined });
    expect(wrapper.findAll('button')).toHaveLength(0);
  });

  it('has only that arrow and the count for a single text, and no controls without asking for them', async () => {
    const { wrapper } = setup({ index: 0, total: 1, controls: 'sides', more: 'Write another' });
    expect(wrapper.findAll('button').map((entry) => entry.attributes('aria-label'))).toEqual(['Write another']);
    expect(wrapper.get('[data-swipe-count]').text()).toBe('Version 1 of 11/1');
    await wrapper.setProps({ more: undefined });
    expect(button(wrapper, 'Next version').attributes('disabled')).toBeDefined();
    await wrapper.setProps({ controls: undefined });
    expect(wrapper.findAll('button')).toHaveLength(0);
    expect(wrapper.find('[data-swipe-count]').exists()).toBe(false);
  });

  it('counts the pages of a text under the arrow, without dots; pictures have neither', async () => {
    const { wrapper } = setup({ controls: 'sides' });
    expect(wrapper.get('[data-swipe-count]').text()).toBe('Version 2 of 32/3');
    expect(wrapper.find('[data-slot="dot"]').exists()).toBe(false);
    expect(button(wrapper, 'Previous version').classes()).not.toContain('invisible');
    await wrapper.setProps({ index: 0 });
    expect(button(wrapper, 'Previous version').classes()).toContain('invisible');
    await wrapper.setProps({ fill: true });
    expect(wrapper.find('[data-swipe-count]').exists()).toBe(false);
  });

  it('switches every control off while busy, and none while only dragging is locked', async () => {
    const { wrapper } = setup({ busy: true });
    expect(button(wrapper, 'Next version').attributes('disabled')).toBeDefined();
    await wrapper.setProps({ busy: false, locked: true });
    expect(button(wrapper, 'Next version').attributes('disabled')).toBeUndefined();
  });
});
