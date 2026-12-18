// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import SlashMenu from '../SlashMenu.vue';
import type { SlashMenuItem } from '../commands';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const items: SlashMenuItem[] = [
  { id: 'cmd:image', kind: 'command', label: '/image', detail: 'Generate an image', target: 'image' },
  { id: 'cmd:roll', kind: 'command', label: '/roll', detail: 'Roll dice', target: 'roll' },
  { id: 'qr:1', kind: 'quickReply', label: '/hello', detail: 'Hello there', target: '1' },
];

function mountMenu(activeIndex = 0) {
  return mount(SlashMenu, {
    props: { items, activeIndex, listId: 'slash-menu-test' },
    global: { plugins: [openVueTestPlugin] },
  });
}

describe('SlashMenu vendor Listbox integration', () => {
  it('renders vendor listbox options and reflects the active index', async () => {
    const wrapper = mountMenu(0);
    expect(wrapper.find('#slash-menu-test').exists()).toBe(true);
    expect(wrapper.find('[role="listbox"]').exists()).toBe(true);
    const options = wrapper.findAll('[role="option"]');
    expect(options).toHaveLength(3);
    expect(options[0]?.attributes('aria-selected')).toBe('true');
    expect(options[1]?.attributes('aria-selected')).toBe('false');

    await wrapper.setProps({ activeIndex: 1 });
    await nextTick();
    expect(wrapper.findAll('[role="option"]')[1]?.attributes('aria-selected')).toBe('true');
  });

  it('emits select on option click and hover on mouseenter', async () => {
    const wrapper = mountMenu(0);
    const options = wrapper.findAll('.slash-menu__item');
    await options[1]!.trigger('mouseenter');
    await options[2]!.trigger('click');
    expect(wrapper.emitted('hover')).toEqual([[1]]);
    expect(wrapper.emitted('select')).toEqual([[items[2]]]);
  });
});
