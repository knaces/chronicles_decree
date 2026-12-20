// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import LoreEntrySpecEditor from '../LoreEntrySpecEditor.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const baseSpec = {
  description: 'The tavern is warm.',
  priority: 1000,
  match: { keyword: { list: [] } },
};

describe('LoreEntrySpecEditor priority and BM25 disclosure', () => {
  it('moves Priority into the first group and renders no Position field', () => {
    const wrapper = mount(LoreEntrySpecEditor, {
      props: { modelValue: baseSpec },
      global: { plugins: [openVueTestPlugin] },
    });
    expect(wrapper.findAll('legend')[0]?.text()).toContain('Prompt priority');
    expect(wrapper.find('[data-field="spec.priority"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('Entry list order is independent UI order');
    expect(wrapper.text()).not.toContain('Position');
  });

  it('renders the BM25 fallback as a collapsible Panel with a configured summary', async () => {
    const wrapper = mount(LoreEntrySpecEditor, {
      props: {
        modelValue: {
          ...baseSpec,
          match: {
            keyword: { list: [] },
            score_match: { enabled: true, BM25: { k: 1.2, b: 0.75, tk: 5 } },
          },
        },
      },
      global: { plugins: [openVueTestPlugin] },
    });
    expect(wrapper.text()).not.toContain('Not configured');
    expect(wrapper.text()).toContain('Configured - k=1.2, b=0.75, top-k=5');
    const toggle = wrapper
      .findAll('button')
      .find((button) => (button.attributes('aria-label') ?? '').includes('Score match fallback'));
    expect(toggle).toBeTruthy();
    expect(toggle?.attributes('aria-expanded')).toBe('true');
    await toggle!.trigger('click');
    await wrapper.vm.$nextTick();
    expect(toggle?.attributes('aria-expanded')).toBe('false');
  });

  it('starts collapsed with a clear summary when BM25 is not configured', () => {
    const wrapper = mount(LoreEntrySpecEditor, {
      props: { modelValue: baseSpec },
      global: { plugins: [openVueTestPlugin] },
    });
    expect(wrapper.text()).toContain('Score match fallback (BM25)');
    expect(wrapper.text()).toContain('Not configured');
    const toggle = wrapper
      .findAll('button')
      .find((button) => (button.attributes('aria-label') ?? '').includes('Score match fallback'));
    expect(toggle?.attributes('aria-expanded')).toBe('false');
  });
});
