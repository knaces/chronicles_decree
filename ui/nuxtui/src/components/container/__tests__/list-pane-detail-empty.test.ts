// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import ListPane from '../ListPane.vue';
import DetailEmpty from '../DetailEmpty.vue';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

describe('ListPane', () => {
  it('renders title and actions/search/filters/rows slots in region order', async () => {
    const wrapper = mountInApp(ListPane, {
      props: { title: 'Chats' },
      slots: {
        actions: () => h('button', { 'data-test-actions': '' }, 'New'),
        search: () => h('div', { 'data-test-search': '' }, 'Search'),
        filters: () => h('div', { 'data-test-filters': '' }, 'Filters'),
        rows: () => h('div', { 'data-test-rows': '' }, 'Rows'),
      },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-list-pane-header] h2').text()).toBe('Chats');
    expect(wrapper.find('[data-test-actions]').text()).toBe('New');
    expect(wrapper.find('[data-list-pane-search] [data-test-search]').text()).toBe('Search');
    expect(wrapper.find('[data-list-pane-filters] [data-test-filters]').text()).toBe('Filters');
    expect(wrapper.find('[data-list-pane-rows] [data-test-rows]').text()).toBe('Rows');

    const lm = wrapper.find('[data-list-pane]').element;
    const regions = ['data-list-pane-header', 'data-list-pane-search', 'data-list-pane-filters', 'data-list-pane-rows'];
    const positions = regions.map((attr) => Array.from(lm.querySelectorAll(`[${attr}]`)).length);
    expect(positions).toEqual([1, 1, 1, 1]);
    const header = wrapper.find('[data-list-pane-header]').element;
    const rows = wrapper.find('[data-list-pane-rows]').element;
    expect(header.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('DetailEmpty', () => {
  it('renders text-only content with no actions', async () => {
    const wrapper = mountInApp(DetailEmpty, { props: { text: 'Pick a record' } });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-detail-empty]').text()).toBe('Pick a record');
    expect(wrapper.findAll('button, a').length).toBe(0);
  });
});
