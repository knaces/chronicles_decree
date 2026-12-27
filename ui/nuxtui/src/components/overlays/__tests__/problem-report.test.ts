// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, h } from 'vue';

const { problemReport, copied } = vi.hoisted(() => ({ problemReport: vi.fn(), copied: [] as string[] }));
vi.mock('@/sync', () => ({ sync: { problemReport } }));
vi.mock('@/components/context/context-helpers', () => ({
  copyToClipboard: async (text: string) => Boolean(copied.push(text)),
}));
vi.mock('@/composables/use-outcome-toasts', () => ({ useOutcomeToasts: () => ({ done: vi.fn(), failed: vi.fn() }) }));

import ProblemReportDialog from '../ProblemReportDialog.vue';
import { useProblemReportStore } from '@/stores/problemReport';

const Shell = defineComponent({
  props: { unsaved: Boolean },
  setup: (props, { slots }) => () => h('div', { 'data-unsaved': String(props.unsaved) }, [slots.body?.({}), slots.footer?.({})]),
});

async function opened() {
  const store = useProblemReportStore();
  store.open({ chat_id: 'c1', job_id: 'j1', problem: 'Bad key' });
  const wrapper = mount(ProblemReportDialog, { global: { stubs: { DialogContainer: Shell } } });
  await flushPromises();
  return { store, wrapper };
}

describe('the problem report', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    copied.length = 0;
    problemReport.mockReset();
    problemReport.mockImplementation(async (body) => ({ text: body.include_texts ? 'with texts' : 'without texts' }));
  });

  it('asks without texts first, and never sends the note', async () => {
    const { wrapper } = await opened();
    await wrapper.find('textarea[data-report-note]').setValue('It broke');
    await wrapper.find('[data-report-copy]').trigger('click');
    await flushPromises();
    expect(problemReport.mock.calls).toEqual([[{ chat_id: 'c1', job_id: 'j1', problem: 'Bad key', include_texts: false }]]);
    expect(copied).toEqual(['## What happened\n\nIt broke\n\nwithout texts']);
    expect(wrapper.attributes('data-unsaved')).toBe('false');
  });

  it('does not replace an edited report', async () => {
    const { wrapper } = await opened();
    const texts = () => wrapper.find('button[data-report-texts]');
    await wrapper.find('textarea[data-report-text]').setValue('my own');
    expect(texts().attributes('disabled')).toBeDefined();
    expect(wrapper.attributes('data-unsaved')).toBe('true');
    await wrapper.find('[data-report-undo]').trigger('click');
    await texts().trigger('click');
    await flushPromises();
    expect(problemReport).toHaveBeenLastCalledWith(expect.objectContaining({ include_texts: true }));
    expect((wrapper.find('textarea[data-report-text]').element as HTMLTextAreaElement).value).toBe('with texts');
  });

  it('keeps the switch where the text on screen is when writing fails', async () => {
    const { wrapper } = await opened();
    problemReport.mockRejectedValueOnce(new Error('offline'));
    await wrapper.find('button[data-report-texts]').trigger('click');
    await flushPromises();
    expect(wrapper.find('button[data-report-texts]').attributes('aria-checked')).toBe('false');
    expect(wrapper.text()).toContain('could not be written');
  });

  it('drops an answer that comes after closing', async () => {
    let answer: (value: { text: string }) => void = () => undefined;
    problemReport.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const store = useProblemReportStore();
    store.open({ call_id: 'x' });
    store.close();
    answer({ text: 'late' });
    await flushPromises();
    expect(store.text).toBe('');
  });
});
