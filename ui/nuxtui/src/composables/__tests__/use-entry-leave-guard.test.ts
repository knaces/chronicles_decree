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

  it("waits for the editor's own running save instead of saving twice", async () => {
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const spec = { ...variantDefaults('starred'), description: 'Before' };
    const scope = effectScope();
    const guard = scope.run(() => useEntryLeaveGuard('starred', () => {}))!;
    const drafts = useDraftsStore();
    guard.track('e1', { key: 'Entry', spec }, save);

    void guard.save({ key: 'Entry', spec: { ...spec, description: 'After' } });
    const leave = drafts.requestLeave();
    expect(drafts.pendingGuard?.waiting).toBe(true);
    finish();
    await expect(leave).resolves.toBe(true);
    expect(save).toHaveBeenCalledOnce();
    scope.stop();
  });
});
