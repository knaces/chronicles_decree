// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import InTurn from '../InTurn.vue';
import { provideShown } from '../shown';

function list(count: number, open = ref<number | null>(null), shown = ref(true)) {
  const built: number[] = [];
  const Item = defineComponent({
    props: { index: { type: Number, required: true } },
    setup(props) {
      built.push(props.index);
      return () => h('input', { 'data-item': props.index });
    },
  });
  const wrapper = mount(
    defineComponent(() => {
      provideShown(() => shown.value);
      return () =>
        Array.from({ length: count }, (_, index) =>
          h(InTurn, { key: index, now: index === open.value }, {
            default: () => h(Item, { index }),
            placeholder: () => h('i'),
          }),
        );
    }),
  );
  return { wrapper, built, open };
}

describe('InTurn', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('shows placeholders first and then builds every item without anyone asking', async () => {
    const { wrapper, built } = list(30);
    expect(built).toEqual([]);
    expect(wrapper.findAll('i')).toHaveLength(30);
    await vi.runAllTimersAsync();
    expect(built).toHaveLength(30);
    expect(wrapper.findAll('i')).toHaveLength(0);
    wrapper.unmount();
  });

  it('builds an item asked for at once, and keeps it and what was typed when it closes', async () => {
    const { wrapper, built, open } = list(5);
    open.value = 3;
    await wrapper.vm.$nextTick();
    expect(built).toEqual([3]);
    const input = wrapper.get<HTMLInputElement>('[data-item="3"]');
    input.element.value = 'half typed';
    open.value = null;
    await vi.runAllTimersAsync();
    expect(wrapper.get<HTMLInputElement>('[data-item="3"]').element.value).toBe('half typed');
    expect(built).toEqual([3, 0, 1, 2, 4]);
    wrapper.unmount();
  });

  it('leaves out a list that is gone, and still builds the next one', async () => {
    const first = list(5);
    first.wrapper.unmount();
    const second = list(3);
    await vi.runAllTimersAsync();
    expect(first.built).toEqual([]);
    expect(second.built).toEqual([0, 1, 2]);
    second.wrapper.unmount();
  });

  it('lets a hidden tab wait, so the tab on show is not held up, and goes on when it is back', async () => {
    const shown = ref(true);
    const lore = list(5, ref(null), shown);
    shown.value = false;
    const pictures = list(3);
    await vi.runAllTimersAsync();
    expect(lore.built).toEqual([]);
    expect(pictures.built).toEqual([0, 1, 2]);
    shown.value = true;
    await vi.runAllTimersAsync();
    expect(lore.built).toEqual([0, 1, 2, 3, 4]);
    lore.wrapper.unmount();
    pictures.wrapper.unmount();
  });
});
