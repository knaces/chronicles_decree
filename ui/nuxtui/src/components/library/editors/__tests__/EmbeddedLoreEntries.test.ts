// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import { mountInApp } from '@/components/container/__tests__/mount';

vi.mock('@/components/panels/EntryEditor.vue', () => ({
  default: { name: 'EntryStub', props: ['value'], emits: ['change'], template: '<div data-entry />' },
}));
// Every item is open.
vi.mock('../NestedList.vue', () => ({
  default: {
    name: 'ListStub',
    props: ['items'],
    emits: ['add', 'duplicate'],
    template: '<div data-list><div v-for="(item, index) in items" :key="index"><slot :item="item" :index="index" /></div></div>',
  },
}));

import EmbeddedLoreEntries from '../EmbeddedLoreEntries.vue';

enableAutoUnmount(afterEach);

const entry = (key: string, more = {}) => ({ key, position: 0, spec: { description: key }, ...more });

function mountEntries(ids: boolean, modelValue = [entry('Reef'), entry('Fog', { id: 'Mist' })]) {
  const update = vi.fn<(entries: { id?: string; key: string }[]) => void>();
  const view = mountInApp(EmbeddedLoreEntries, {
    props: { modelValue, variant: 'lorebook', listKey: 'x', ids, 'onUpdate:modelValue': update },
  });
  const last = () => update.mock.lastCall![0].map(({ id, key }) => [id, key]);
  const rename = (index: number, key: string) =>
    view.findAllComponents({ name: 'EntryStub' })[index]!.vm.$emit('change', { key, spec: {} });
  const act = (event: string, ...args: unknown[]) => view.getComponent({ name: 'ListStub' }).vm.$emit(event, ...args);
  return { last, rename, act };
}

describe('the id of an entry of a card', () => {
  it('is its first name once it is renamed, and stays after that', () => {
    const { last, rename } = mountEntries(true);
    rename(0, 'Great reef');
    expect(last()).toEqual([['Reef', 'Great reef'], ['Mist', 'Fog']]);
    rename(1, 'Haze');
    expect(last()).toEqual([[undefined, 'Reef'], ['Mist', 'Haze']]);
  });

  it('is open for an entry that is new or a copy, whatever it is called meanwhile', () => {
    const { last, act } = mountEntries(true);
    act('add');
    expect(last().at(-1)).toEqual(['', 'Entry']);
    act('duplicate', 1);
    expect(last()).toEqual([[undefined, 'Reef'], ['Mist', 'Fog'], ['', 'Fog copy']]);
    const fresh = mountEntries(true, [entry('Entry', { id: '' })]);
    fresh.rename(0, 'Reef');
    expect(fresh.last()).toEqual([['', 'Reef']]);
  });

  it('does not exist for a character', () => {
    const { last, rename } = mountEntries(false, [entry('Reef')]);
    rename(0, 'Great reef');
    expect(last()).toEqual([[undefined, 'Great reef']]);
  });
});
