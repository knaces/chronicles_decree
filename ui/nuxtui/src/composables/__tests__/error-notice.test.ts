// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, type VNode } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { resetErrorNotice } from '../error-notice';
import { useOutcomeToasts } from '../use-outcome-toasts';

async function shown() {
  for (let i = 0; i < 6; i += 1) await nextTick();
  return useToast().toasts.value;
}
const lines = (toast: { description?: unknown }): number =>
  mount(toast.description as () => VNode).findAll('li').length;

describe('the error notice', () => {
  beforeEach(() => {
    useToast().clear();
    resetErrorNotice();
  });

  it('stays until it is closed', async () => {
    useOutcomeToasts().failed('Name is taken', 'Request ID: r1');
    expect(await shown()).toMatchObject([{ title: 'Name is taken', description: 'Request ID: r1', duration: 0, color: 'error' }]);
  });

  it('counts the same error again', async () => {
    const { failed } = useOutcomeToasts();
    for (let i = 0; i < 3; i += 1) failed('No connection');
    expect((await shown()).map((toast) => toast.title)).toEqual(['No connection (3 times)']);
  });

  it('joins errors in a row, shows each on request and closes them all at once', async () => {
    useOutcomeToasts().failed('First');
    useOutcomeToasts().failed('Second');
    const { failed } = useOutcomeToasts();
    failed('Second');
    let [notice, ...more] = await shown();
    expect(more).toEqual([]);
    expect(notice!.title).toBe('3 errors');
    expect(lines(notice!)).toBe(1);
    (notice!.actions![0]!.onClick as () => void)();
    [notice] = await shown();
    expect(lines(notice!)).toBe(2);

    notice!['onUpdate:open']!(false);
    useToast().remove(notice!.id);
    failed('Third'); // before the closed one is gone
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect((await shown()).map((toast) => toast.title)).toEqual(['Third']);
  });

  it('takes one error out and leaves the others', async () => {
    const { failed } = useOutcomeToasts();
    failed('Stays');
    const drop = failed('Settled');
    await shown();
    drop();
    expect((await shown()).filter((toast) => toast.open).map((toast) => toast.title)).toEqual(['Stays']);
    drop();
    expect(await shown()).toHaveLength(1);
  });

  it('offers what can be done about an error while it is the only one', async () => {
    const { failed } = useOutcomeToasts();
    let ran = 0;
    failed('Test failed', undefined, { label: 'Report', run: () => (ran += 1) });
    const [action] = (await shown())[0]!.actions!;
    expect(action!.label).toBe('Report');
    (action!.onClick as () => void)();
    expect(ran).toBe(1);
    failed('Other');
    expect((await shown())[0]!.actions!.map((entry) => entry.label)).toEqual(['Show all']);
  });

  it('leaves successes and warnings alone', async () => {
    const { done, notice } = useOutcomeToasts();
    done('Saved');
    notice({ title: 'Popup blocked', color: 'warning' });
    notice({ title: 'Window unavailable', color: 'error' });
    expect((await shown()).map((toast) => toast.color)).toEqual(['success', 'warning', 'error']);
  });
});
