// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { CHOICE_PAUSE_MS, TYPING_PAUSE_MS, useAutoSave } from '../use-auto-save';
import type { AutoSave, AutoSaveResult } from '../use-auto-save';

function setup() {
  const [value, stored] = [ref('a'), ref('a')];
  const save = vi.fn(async (): Promise<AutoSaveResult> => {
    const before = stored.value;
    stored.value = value.value;
    return { undo: () => (value.value = before) };
  });
  let auto!: AutoSave;
  const Host = defineComponent(() => {
    const root = ref<HTMLElement | null>(null);
    auto = useAutoSave({ pending: () => (value.value === stored.value ? '' : value.value), save, root: () => root.value });
    return () => h('div', { ref: root }, [h('input', { value: value.value, onInput: (e: Event) => (value.value = (e.target as HTMLInputElement).value) })]);
  });
  const wrapper = mount(Host, { attachTo: document.body });
  return { value, stored, save, auto, wrapper, input: wrapper.find('input') };
}

describe('useAutoSave', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('saves a choice at once and typing after a pause or when the field is left', async () => {
    const { value, stored, save, input, wrapper } = setup();
    value.value = 'b';
    await wait(CHOICE_PAUSE_MS);
    expect(stored.value).toBe('b');

    input.element.focus();
    await input.setValue('typed');
    await wait(TYPING_PAUSE_MS - 1);
    expect(save).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(stored.value).toBe('typed');
    await input.setValue('typed more');
    input.element.blur();
    await wait(0);
    expect(stored.value).toBe('typed more');

    await input.setValue('last');
    wrapper.unmount();
    expect(save).toHaveBeenCalledTimes(4);
  });

  it('saves what is changed in the next record while the last one is still being saved', async () => {
    const { value, stored, save, auto, wrapper } = setup();
    let finish!: () => void;
    save.mockImplementationOnce(() => new Promise((done) => (finish = () => done({}))));
    value.value = 'b';
    await wait(CHOICE_PAUSE_MS);
    auto.forget();
    value.value = 'other record';
    await wait(CHOICE_PAUSE_MS);
    finish();
    await wait(0);
    expect(stored.value).toBe('other record');
    wrapper.unmount();
  });

  it('takes back one step after the other, starting with what is not saved yet', async () => {
    const { value, stored, auto, wrapper } = setup();
    for (const next of ['b', 'c']) {
      value.value = next;
      await wait(CHOICE_PAUSE_MS);
    }
    value.value = 'd';
    const seen: string[] = [];
    while (auto.canUndo.value || value.value !== stored.value) {
      await auto.undo();
      seen.push(stored.value);
    }
    expect(seen).toEqual(['c', 'b', 'a']);
    expect(auto.state.value).toBe('saved');
    auto.forget();
    expect(auto.state.value).toBe('idle');
    wrapper.unmount();
  });

  it('waits for an edit or for the user after a failure', async () => {
    const { value, save, auto, wrapper } = setup();
    save.mockImplementationOnce(async () => ({ error: 'No connection' }));
    value.value = 'b';
    await wait(CHOICE_PAUSE_MS);
    expect([auto.state.value, auto.error.value]).toEqual(['failed', 'No connection']);
    await wait(10_000);
    expect(save).toHaveBeenCalledTimes(1);
    await auto.flush();
    expect(auto.state.value).toBe('saved');
    wrapper.unmount();
  });
});
