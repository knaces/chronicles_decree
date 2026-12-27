import { beforeEach, describe, expect, it } from 'vitest';
import { nextTick, reactive } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { resetErrorNotice } from '../error-notice';
import { useSaveToast } from '../use-save-toast';

function setup() {
  const state = reactive({ saving: false, error: '', conflict: '' });
  useSaveToast({
    saving: () => state.saving,
    error: () => state.error,
    conflict: () => state.conflict,
  });
  return state;
}

async function shown(): Promise<Array<[unknown, unknown]>> {
  for (let i = 0; i < 6; i += 1) await nextTick();
  return useToast().toasts.value.map((toast) => [toast.color, toast.title]);
}

describe('useSaveToast', () => {
  beforeEach(() => useToast().clear());

  it('says Saved once for each save that settles cleanly', async () => {
    const state = setup();
    for (const total of [1, 2]) {
      state.saving = true;
      await nextTick();
      state.saving = false;
      expect(await shown()).toHaveLength(total);
    }
    expect((await shown())[0]).toEqual(['success', 'Saved']);
  });

  it('gives the reason of a failed or conflicting save', async () => {
    const state = setup();
    state.saving = true;
    await nextTick();
    Object.assign(state, { saving: false, error: 'Name is taken' });
    expect(await shown()).toEqual([['error', 'Name is taken']]);

    resetErrorNotice();
    Object.assign(state, { saving: true, error: '' });
    await nextTick();
    Object.assign(state, { saving: false, conflict: 'Changed elsewhere' });
    expect((await shown())[1]).toEqual(['error', 'Changed elsewhere']);
  });

  it('stays silent when an error comes or goes without a save', async () => {
    const state = setup();
    state.error = 'Name is required';
    await nextTick();
    state.error = '';
    expect(await shown()).toEqual([]);
  });
});
