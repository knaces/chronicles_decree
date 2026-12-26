// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { expect, it } from 'vitest';
import { mountInApp } from './mount';
import PickedList from '../PickedList.vue';

it('lists the picks in order, moves, removes and reads them', async () => {
  const wrapper = mountInApp(PickedList, {
    props: {
      label: 'Added entries',
      modelValue: ['b', 'a', 'gone'],
      items: [
        { value: 'a', label: 'Alpha', text: 'First text' },
        { value: 'b', label: 'Beta', text: 'Second text' },
      ],
    },
  });
  expect(wrapper.findAll('[data-peek]').map((name) => name.text())).toEqual(['Beta', 'Alpha', 'gone']);

  const list = wrapper.findComponent(PickedList);
  await wrapper.findAll('[data-drag-grip]')[0]!.trigger('keydown', { key: 'ArrowDown' });
  expect(list.emitted('update:modelValue')!.at(-1)).toEqual([['a', 'b', 'gone']]);
  await wrapper.find('[aria-label="Remove gone"]').trigger('click');
  expect((list.emitted('update:modelValue')!.at(-1) as string[][])[0]).not.toContain('gone');

  await wrapper.findAll('[data-peek]').find((name) => name.text() === 'Beta')!.trigger('click');
  await flushPromises();
  expect(document.querySelector('[data-peek-content]')?.textContent).toContain('Second text');
});
