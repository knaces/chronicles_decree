// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';

vi.mock('@/sync', async () => (await import('../../__tests__/sync-harness')).createSyncModule());
vi.mock('@/components/tokens/TokenCount.vue', () => ({ default: { template: '<i />' } }));

import NestedList from '../NestedList.vue';

enableAutoUnmount(afterEach);

const items = Array.from({ length: 60 }, (_, index) => `Entry ${index}`);

function longList(landed: { open: number[]; scrollTo: number } | null = null) {
  return mount(NestedList as never, {
    props: { items, title: 'Entries', name: 'lore', noun: 'entry', titleOf: (item: string) => item, landed },
    slots: { default: ({ item }: { item: string }) => h('textarea', { 'data-text': item }) },
  } as never);
}
const rows = (list: ReturnType<typeof mount>) => list.findAll('[data-lore-row]');
const openRows = (list: ReturnType<typeof mount>) =>
  rows(list).filter((row) => row.attributes('data-open') === 'true').map((row) => row.attributes('data-lore-row'));

describe('NestedList with a long list', () => {
  beforeEach(() => void vi.useFakeTimers());
  // The queue behind InTurn is shared: leave none of its timers undone.
  afterEach(async () => {
    await vi.runAllTimersAsync();
    vi.useRealTimers();
  });

  it('shows the first rows at once and the others, with their fields, soon after', async () => {
    const list = longList();
    expect(rows(list)).toHaveLength(24);
    expect(list.findAll('textarea')).toHaveLength(0);
    await vi.runAllTimersAsync();
    expect(rows(list).map((row) => row.attributes('data-lore-row'))).toEqual(items.map((_, index) => `${index}`));
    expect(list.findAll('textarea')).toHaveLength(60);
  });

  it('has a row that something just landed in there at once, open', async () => {
    const list = longList({ open: [50], scrollTo: 50 });
    await nextTick();
    expect(openRows(list)).toEqual(['50']);
    expect(list.findAll('textarea')).toHaveLength(1);
  });

  it('opens the rows still to come after Expand all', async () => {
    const list = longList();
    await nextTick();
    await list.get('[data-section-toggles="expand"]').trigger('click');
    await vi.runAllTimersAsync();
    expect(openRows(list)).toHaveLength(60);
  });
});
