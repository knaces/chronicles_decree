import { describe, expect, it } from 'vitest';
import { nextTick, reactive } from 'vue';
import { useSaveAnnouncement } from '../use-save-announcement';

async function settleAnnouncement(): Promise<void> {
  await nextTick();
  await nextTick();
}

function setup(initial: { saving?: boolean; error?: string; conflict?: boolean } = {}) {
  const state = reactive({
    saving: initial.saving ?? false,
    error: initial.error ?? '',
    conflict: initial.conflict ?? false,
  });
  const controller = useSaveAnnouncement({
    saving: () => state.saving,
    error: () => state.error,
    conflict: () => state.conflict,
  });
  return { state, ...controller };
}

describe('useSaveAnnouncement', () => {
  it('announces once when a save settles cleanly and clears at the next save start', async () => {
    const { state, savedMessage } = setup();
    expect(savedMessage.value).toBe('');

    state.saving = true;
    await nextTick();
    expect(savedMessage.value).toBe('');
    state.saving = false;
    await settleAnnouncement();
    expect(savedMessage.value).toBe('Saved');

    state.saving = true;
    await nextTick();
    expect(savedMessage.value).toBe('');
    state.saving = false;
    await settleAnnouncement();
    expect(savedMessage.value).toBe('Saved');
  });

  it('clear-ticks identical consecutive Saved announcements', async () => {
    const { state, savedMessage } = setup();
    state.saving = true;
    await nextTick();
    state.saving = false;
    await settleAnnouncement();
    expect(savedMessage.value).toBe('Saved');

    state.saving = true;
    await nextTick();
    expect(savedMessage.value).toBe('');
    state.saving = false;
    // Watcher tick clears the previous text for the live announcer...
    await nextTick();
    expect(savedMessage.value).toBe('');
    // ...then the next tick sets the identical message again.
    await nextTick();
    await nextTick();
    expect(savedMessage.value).toBe('Saved');
  });

  it('does not announce when the save settles with an error or conflict', async () => {
    const { state, savedMessage } = setup();
    state.saving = true;
    await nextTick();
    state.saving = false;
    state.error = 'Could not save';
    await settleAnnouncement();
    expect(savedMessage.value).toBe('');

    state.error = '';
    state.saving = true;
    await nextTick();
    state.saving = false;
    state.conflict = true;
    await settleAnnouncement();
    expect(savedMessage.value).toBe('');
  });

  it('ignores dirty/reset transitions when saving never toggled and supports a custom message', async () => {
    const state = reactive({ saving: false, error: '', conflict: false });
    const { savedMessage } = useSaveAnnouncement({
      saving: () => state.saving,
      error: () => state.error,
      conflict: () => state.conflict,
      message: () => 'Universe saved',
    });
    state.error = '';
    await nextTick();
    expect(savedMessage.value).toBe('');

    state.saving = true;
    await nextTick();
    state.saving = false;
    await settleAnnouncement();
    expect(savedMessage.value).toBe('Universe saved');
  });
});
