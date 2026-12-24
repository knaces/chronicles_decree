import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useDraftsStore } from '@/stores/drafts';
import { variantDefaults } from '@/composables/entry-form';
import { useEntryLeaveGuard } from '@/composables/use-entry-leave-guard';

beforeEach(() => setActivePinia(createPinia()));

describe('useEntryLeaveGuard', () => {
  it('marks typed text dirty, saves through the guard, and clears on release', async () => {
    const save = vi.fn(async () => {});
    const spec = { ...variantDefaults('lorebook'), description: 'Before' };
    const scope = effectScope();
    const guard = scope.run(() => useEntryLeaveGuard('lorebook', () => {}))!;
    const drafts = useDraftsStore();

    guard.track('e1', { key: 'Entry', spec }, save);
    guard.change({ key: 'Entry', spec });
    expect(drafts.hasDirty).toBe(false);
    guard.change({ key: 'Entry', spec: { ...spec, description: 'After' } });
    expect(drafts.hasDirty).toBe(true);

    const leave = drafts.requestLeave();
    await drafts.guardSave();
    await expect(leave).resolves.toBe(true);
    expect(save).toHaveBeenCalledOnce();

    guard.release();
    expect(drafts.hasDirty).toBe(false);
    scope.stop();
  });
});
