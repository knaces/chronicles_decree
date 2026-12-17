import { describe, expect, it } from 'vitest';
import { ref } from 'vue';
import {
  dirtySettingsDrafts,
  discardDirtySettingsDrafts,
  hasDirtySettingsDrafts,
  registerSettingsDraft,
  saveDirtySettingsDrafts,
  settingsGuardSummaries,
} from '../useSettingsDraftGuard';

function makeController(id: string, label: string, initial = true) {
  const dirty = ref(initial);
  const discarded = ref(0);
  const saved = ref(0);
  return {
    dirty,
    discarded,
    saved,
    controller: {
      id,
      label,
      dirty: () => dirty.value,
      save: async () => {
        saved.value += 1;
        dirty.value = false;
        return true;
      },
      discard: () => {
        discarded.value += 1;
        dirty.value = false;
      },
    },
  };
}

describe('settings draft guard registry', () => {
  it('tracks dirty drafts and removes them on unregister', () => {
    const a = makeController('scroll', 'Scroll settings');
    const b = makeController('regex', 'Regex rules', false);
    const offA = registerSettingsDraft(a.controller);
    const offB = registerSettingsDraft(b.controller);

    expect(hasDirtySettingsDrafts()).toBe(true);
    expect(dirtySettingsDrafts.value.map((entry) => entry.id)).toEqual(['scroll']);
    expect(settingsGuardSummaries()).toEqual([{ id: 'scroll', label: 'Scroll settings' }]);

    a.dirty.value = false;
    expect(hasDirtySettingsDrafts()).toBe(false);

    offA();
    offB();
    expect(dirtySettingsDrafts.value).toEqual([]);
  });

  it('saves all dirty drafts and reports failures without discarding', async () => {
    const a = makeController('defaults', 'Defaults');
    const b = makeController('account', 'Account password');
    const offA = registerSettingsDraft(a.controller);
    const offB = registerSettingsDraft({
      ...b.controller,
      save: async () => false,
    });
    try {
      const failures = await saveDirtySettingsDrafts();
      expect(a.saved.value).toBe(1);
      expect(failures).toEqual([{ id: 'account', label: 'Account password', message: 'Save failed' }]);
      // The failed draft stays dirty; the saved one is clean.
      expect(dirtySettingsDrafts.value.map((entry) => entry.id)).toEqual(['account']);
    } finally {
      offA();
      offB();
    }
  });

  it('reports drafts without a save handler as failures', async () => {
    const off = registerSettingsDraft({
      id: 'raw',
      label: 'Raw draft',
      dirty: () => true,
      discard: () => undefined,
    });
    try {
      const failures = await saveDirtySettingsDrafts();
      expect(failures[0]?.id).toBe('raw');
      expect(failures[0]?.message).toContain('cannot be saved');
    } finally {
      off();
    }
  });

  it('discards all dirty drafts through their discard handlers', () => {
    const a = makeController('profile', 'Profile');
    const b = makeController('system', 'System');
    const offA = registerSettingsDraft(a.controller);
    const offB = registerSettingsDraft(b.controller);
    try {
      expect(discardDirtySettingsDrafts()).toBe(2);
      expect(a.discarded.value).toBe(1);
      expect(b.discarded.value).toBe(1);
      expect(hasDirtySettingsDrafts()).toBe(false);
    } finally {
      offA();
      offB();
    }
  });
});
