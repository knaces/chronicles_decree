// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { draftKey, useDraftsStore } from '@/stores';
import type { DraftEcho, FieldIssue, UiError } from '@/stores';
import { formatUiErrorText, useConfigForm } from '../config-form';
import type {
  ConfigFormController,
  ConfigFormSaveInput,
  ConfigFormSource,
} from '../config-form';

type Value = Record<string, unknown>;

interface ServerEntity {
  name: string;
  revision: number;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeHarness(overrides: Partial<ConfigFormSource<Value>> = {}) {
  const state = reactive({
    ready: true,
    loadError: null as UiError | null,
    entity: { name: 'One', revision: 1 } as ServerEntity | null,
    issues: [] as FieldIssue[],
  });
  const save = vi.fn(
    async (input: ConfigFormSaveInput<Value>): Promise<DraftEcho<Value>> => ({
      value: { ...input.value },
      revision: input.expectedRevision + 1,
    }),
  );
  const load = vi.fn(
    async (): Promise<DraftEcho<Value>> => {
      if (!state.entity) {
        throw { message: 'Snapshot missing', code: 'not_found' };
      }
      return {
        value: { name: state.entity.name },
        revision: state.entity.revision,
      };
    },
  );
  const refresh = vi.fn(async (): Promise<void> => {});
  const adopt = vi.fn((current: unknown): DraftEcho<Value> | null => {
    if (!current || typeof current !== 'object') return null;
    const record = current as { name?: unknown; revision?: unknown };
    if (typeof record.name !== 'string' || typeof record.revision !== 'number') {
      return null;
    }
    return { value: { name: record.name }, revision: record.revision };
  });
  const source: ConfigFormSource<Value> = {
    kind: 'config_test',
    id: 'main',
    ready: () => state.ready,
    loadError: () => state.loadError,
    snapshot: () =>
      state.entity ? { value: { name: state.entity.name }, revision: state.entity.revision } : null,
    save,
    load,
    refresh,
    adopt,
    validate: () => [...state.issues],
    ...overrides,
  };
  return { state, save, load, refresh, adopt, source };
}

function mountForm(source: ConfigFormSource<Value>) {
  let form!: ConfigFormController<Value>;
  const Probe = defineComponent({
    name: 'ConfigFormProbe',
    setup() {
      form = useConfigForm<Value>(source);
      return () => h('div');
    },
  });
  const wrapper = mount(Probe);
  return { form, wrapper };
}

describe('useConfigForm', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('opens and refreshes the snapshot draft, tracks ready/loading/loadError, and mutates fields', async () => {
    const harness = makeHarness();
    harness.state.ready = false;
    harness.state.loadError = null;
    const { form, wrapper } = mountForm(harness.source);
    const drafts = useDraftsStore();
    const key = draftKey('config_test', 'main');

    expect(form.key).toBe(key);
    expect(form.ready.value).toBe(false);
    expect(form.loading.value).toBe(true);
    expect(form.loadError.value).toBe('');
    expect(drafts.drafts[key]).toBeUndefined();

    harness.state.loadError = {
      message: 'Config offline',
      code: 'internal',
      requestId: 'req-load',
    };
    await nextTick();
    expect(form.loading.value).toBe(false);
    expect(form.loadError.value).toBe('Config offline (Request ID: req-load)');

    harness.state.loadError = null;
    harness.state.ready = true;
    await nextTick();
    expect(form.ready.value).toBe(true);
    expect(form.loading.value).toBe(false);
    expect(form.loadError.value).toBe('');
    expect(form.value.value).toEqual({ name: 'One' });
    expect(form.baseline.value).toEqual({ name: 'One' });
    expect(form.dirty.value).toBe(false);
    expect(form.saving.value).toBe(false);
    expect(form.error.value).toBeNull();
    expect(form.conflict.value).toBeNull();
    expect(form.stale.value).toBe(false);
    expect(form.state.value?.revision).toBe(1);

    form.setField('extra', 7);
    expect(form.value.value).toEqual({ name: 'One', extra: 7 });
    expect(form.dirty.value).toBe(true);
    form.clearFields(['extra']);
    expect(form.value.value).toEqual({ name: 'One' });
    expect(form.dirty.value).toBe(false);

    form.setField('name', 'Two');
    expect(form.value.value).toEqual({ name: 'Two' });
    expect(form.baseline.value).toEqual({ name: 'One' });
    expect(form.dirty.value).toBe(true);

    form.replaceDraft({ name: 'Replaced' });
    expect(form.value.value).toEqual({ name: 'Replaced' });
    form.updateDraft((prev) => ({ ...prev, name: 'Updated' }));
    expect(form.value.value).toEqual({ name: 'Updated' });
    wrapper.unmount();
  });

  it('saves in place, keeps in-flight edits dirty against the echo, and blocks overlapping saves', async () => {
    const beforeSave = vi.fn();
    const afterSave = vi.fn();
    const harness = makeHarness({ beforeSave, afterSave });
    const { form, wrapper } = mountForm(harness.source);
    const drafts = useDraftsStore();
    const key = form.key;

    form.setField('name', 'Saved');
    const pending = deferred<DraftEcho<Value>>();
    let captured: ConfigFormSaveInput<Value> | null = null;
    harness.save.mockImplementationOnce((input) => {
      captured = input;
      return pending.promise;
    });
    const saving = form.save();
    await nextTick();
    expect(form.saving.value).toBe(true);
    expect(form.saveDisabled.value).toBe(true);
    expect(captured).toEqual({
      value: { name: 'Saved' },
      baseline: { name: 'One' },
      expectedRevision: 1,
    });
    expect(beforeSave).toHaveBeenCalledTimes(1);

    // A second save while in flight is blocked before reaching the save hook.
    await form.save();
    expect(harness.save).toHaveBeenCalledTimes(1);

    // Edits during save stay local and dirty; cancel is ignored while saving.
    form.setField('name', 'During Save');
    form.cancel();
    expect(form.value.value).toEqual({ name: 'During Save' });
    expect(form.dirty.value).toBe(true);

    pending.resolve({ value: { name: 'Saved' }, revision: 2 });
    await saving;
    expect(form.saving.value).toBe(false);
    expect(form.baseline.value).toEqual({ name: 'Saved' });
    expect(form.value.value).toEqual({ name: 'During Save' });
    expect(form.dirty.value).toBe(true);
    expect(form.state.value?.revision).toBe(2);
    expect(afterSave).toHaveBeenCalledWith({ ok: true });
    expect(drafts.isDirty(key)).toBe(true);
    wrapper.unmount();
  });

  it('captures conflicts and supports Reload (adopt/load) and Overwrite with the conflict revision', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);

    form.setField('name', 'Conflict Local');
    harness.save.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'Revision conflict',
      current: { name: 'Server', revision: 9 },
    });
    await form.save();
    expect(form.conflict.value).toEqual({
      message: 'Revision conflict',
      current: { name: 'Server', revision: 9 },
    });
    expect(form.error.value).toBeNull();
    expect(form.saving.value).toBe(false);
    expect(form.dirty.value).toBe(true);

    await form.reload();
    expect(harness.adopt).toHaveBeenCalledWith({ name: 'Server', revision: 9 });
    expect(harness.load).not.toHaveBeenCalled();
    expect(form.conflict.value).toBeNull();
    expect(form.value.value).toEqual({ name: 'Server' });
    expect(form.baseline.value).toEqual({ name: 'Server' });
    expect(form.state.value?.revision).toBe(9);
    expect(form.dirty.value).toBe(false);

    // Overwrite a second conflict with the server-reported revision.
    form.setField('name', 'Overwrite Local');
    harness.save.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'Revision conflict again',
      current: { name: 'Server2', revision: 12 },
    });
    await form.save();
    expect(form.conflict.value?.message).toBe('Revision conflict again');
    harness.save.mockResolvedValueOnce({ value: { name: 'Overwrite Local' }, revision: 13 });
    await form.overwrite();
    expect(harness.save).toHaveBeenLastCalledWith({
      value: { name: 'Overwrite Local' },
      baseline: { name: 'Server' },
      expectedRevision: 12,
    });
    expect(form.conflict.value).toBeNull();
    expect(form.value.value).toEqual({ name: 'Overwrite Local' });
    expect(form.baseline.value).toEqual({ name: 'Overwrite Local' });
    expect(form.state.value?.revision).toBe(13);
    expect(form.dirty.value).toBe(false);

    // Non-conflict Reload uses the load hook.
    harness.state.entity = { name: 'Loaded', revision: 14 };
    harness.load.mockResolvedValueOnce({ value: { name: 'Loaded' }, revision: 14 });
    await form.reload();
    expect(harness.load).toHaveBeenCalledTimes(1);
    expect(form.value.value).toEqual({ name: 'Loaded' });
    expect(form.baseline.value).toEqual({ name: 'Loaded' });
    expect(form.state.value?.revision).toBe(14);
    expect(form.dirty.value).toBe(false);
    wrapper.unmount();
  });

  it('adopts clean external snapshots, holds dirty drafts as stale, and skips external adopt while saving', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);

    harness.state.entity = { name: 'External', revision: 2 };
    await nextTick();
    expect(form.value.value).toEqual({ name: 'External' });
    expect(form.baseline.value).toEqual({ name: 'External' });
    expect(form.state.value?.revision).toBe(2);
    expect(form.dirty.value).toBe(false);

    form.setField('name', 'Local');
    harness.state.entity = { name: 'External2', revision: 3 };
    await nextTick();
    expect(form.value.value).toEqual({ name: 'Local' });
    expect(form.baseline.value).toEqual({ name: 'External' });
    expect(form.state.value?.revision).toBe(2);
    expect(form.dirty.value).toBe(true);
    expect(form.stale.value).toBe(true);

    const pending = deferred<DraftEcho<Value>>();
    harness.save.mockImplementationOnce(() => pending.promise);
    const saving = form.save();
    await nextTick();
    expect(form.saving.value).toBe(true);
    harness.state.entity = { name: 'During Save', revision: 4 };
    await nextTick();
    expect(form.value.value).toEqual({ name: 'Local' });
    expect(form.baseline.value).toEqual({ name: 'External' });
    expect(form.state.value?.revision).toBe(2);
    expect(form.stale.value).toBe(true);

    pending.resolve({ value: { name: 'Local' }, revision: 5 });
    await saving;
    expect(form.baseline.value).toEqual({ name: 'Local' });
    expect(form.value.value).toEqual({ name: 'Local' });
    expect(form.state.value?.revision).toBe(5);
    expect(form.dirty.value).toBe(false);
    expect(form.stale.value).toBe(false);
    wrapper.unmount();
  });

  it('derives field errors, footer error, saveDisabled, and applies the request-id formatter', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);

    form.setField('name', 'Dirty');
    harness.state.issues = [
      { path: 'name', message: 'Name required' },
      { path: 'name', message: 'Name short' },
    ];
    form.setLocalErrors('other', [' Local boom ']);
    await nextTick();
    expect(form.fieldErrors.value).toEqual({ name: 'Name required Name short' });
    expect(form.fieldError('name')).toBe('Name required Name short');
    expect(form.fieldError('other')).toBe('Local boom');
    expect(form.fieldError('missing')).toBe('');
    expect(form.hasLocalErrors.value).toBe(true);
    expect(form.saveDisabled.value).toBe(true);
    expect(form.footerError.value).toBe('Name required Name short Local boom');

    harness.state.issues = [];
    form.setLocalErrors('other', ['', '   ']);
    await nextTick();
    expect(form.hasLocalErrors.value).toBe(false);
    expect(form.saveDisabled.value).toBe(false);
    expect(form.footerError.value).toBe('');

    harness.save.mockRejectedValueOnce({
      message: 'Server rejected',
      code: 'validation',
      requestId: 'req-42',
    });
    await form.save();
    expect(form.error.value?.requestId).toBe('req-42');
    expect(form.footerError.value).toBe('Server rejected (Request ID: req-42)');
    expect(form.saveDisabled.value).toBe(false);

    // A retry clears the captured error and saves through.
    await form.save();
    expect(form.error.value).toBeNull();
    expect(form.dirty.value).toBe(false);
    expect(form.footerError.value).toBe('');

    expect(formatUiErrorText(null)).toBe('');
    expect(formatUiErrorText({ message: '', code: 'internal' } as UiError)).toBe(
      'Request failed',
    );
    expect(formatUiErrorText({ message: 'Boom', code: 'internal' } as UiError)).toBe('Boom');
    expect(
      formatUiErrorText({ message: 'Boom', code: 'internal', requestId: 'req-1' } as UiError),
    ).toBe('Boom (Request ID: req-1)');
    wrapper.unmount();
  });

  it('cancels local edits/errors and requests the shared leave guard for its draft key', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);
    const drafts = useDraftsStore();
    const key = form.key;

    form.setField('name', 'Local');
    form.setLocalErrors('name', ['Local bad']);
    const tokenBefore = form.syncToken.value;
    expect(form.hasLocalErrors.value).toBe(true);

    form.cancel();
    expect(form.value.value).toEqual({ name: 'One' });
    expect(form.dirty.value).toBe(false);
    expect(form.hasLocalErrors.value).toBe(false);
    expect(form.fieldError('name')).toBe('');
    expect(form.syncToken.value).toBe(tokenBefore + 1);

    // Clean draft resolves without a guard.
    await expect(form.requestLeave()).resolves.toBe(true);
    expect(drafts.pendingGuard).toBeNull();

    // Dirty draft opens the shared guard scoped to this draft key.
    form.setField('name', 'Guard Dirty');
    const stay = form.requestLeave();
    expect(drafts.pendingGuard?.keys).toEqual([key]);
    drafts.guardStay();
    await expect(stay).resolves.toBe(false);
    expect(drafts.drafts[key]).toBeDefined();
    expect(form.dirty.value).toBe(true);

    const discard = form.requestLeave();
    expect(drafts.pendingGuard?.keys).toEqual([key]);
    drafts.guardDiscard();
    await expect(discard).resolves.toBe(true);
    expect(drafts.drafts[key]).toBeUndefined();
    expect(form.dirty.value).toBe(false);

    // Reopen via external snapshot and confirm Save-all through the guard.
    harness.state.entity = { name: 'Reopened', revision: 7 };
    await nextTick();
    form.setField('name', 'Guard Saved');
    const saved = form.requestLeave();
    expect(drafts.pendingGuard?.keys).toEqual([key]);
    await expect(drafts.guardSave()).resolves.toBe(true);
    await expect(saved).resolves.toBe(true);
    expect(form.value.value).toEqual({ name: 'Guard Saved' });
    expect(form.baseline.value).toEqual({ name: 'Guard Saved' });
    expect(form.state.value?.revision).toBe(8);
    expect(form.dirty.value).toBe(false);
    wrapper.unmount();
  });

  it('closes only a clean draft on unmount and keeps dirty drafts for the leave guard', async () => {
    const drafts = useDraftsStore();
    const cleanHarness = makeHarness();
    const first = mountForm(cleanHarness.source);
    const key = first.form.key;
    expect(drafts.drafts[key]).toBeDefined();
    expect(first.form.dirty.value).toBe(false);
    first.wrapper.unmount();
    expect(drafts.drafts[key]).toBeUndefined();

    const dirtyHarness = makeHarness();
    const second = mountForm(dirtyHarness.source);
    second.form.setField('name', 'Keep Dirty');
    second.wrapper.unmount();
    expect(drafts.drafts[key]).toBeDefined();
    expect(drafts.isDirty(key)).toBe(true);
  });

  it('revalidates on refresh with single-flight refreshing lifecycle and clean external adopt', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);
    expect(form.refreshing.value).toBe(false);
    expect(form.refreshError.value).toBe('');

    const pending = deferred<void>();
    harness.refresh.mockImplementationOnce(() => pending.promise);
    const first = form.refresh();
    const second = form.refresh();
    expect(harness.refresh).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(form.refreshing.value).toBe(true);

    harness.state.entity = { name: 'Refreshed', revision: 2 };
    pending.resolve();
    await first;
    expect(form.refreshing.value).toBe(false);
    expect(form.refreshError.value).toBe('');
    expect(form.value.value).toEqual({ name: 'Refreshed' });
    expect(form.baseline.value).toEqual({ name: 'Refreshed' });
    expect(form.state.value?.revision).toBe(2);
    expect(form.dirty.value).toBe(false);
    expect(form.stale.value).toBe(false);
    wrapper.unmount();
  });

  it('refresh holds dirty values and local invalid text while stale tracks server divergence truthfully', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);
    form.setField('name', 'Local');
    form.setLocalErrors('name', ['Local bad']);
    const token = form.syncToken.value;
    const local = form.localErrors.value;

    harness.refresh.mockImplementationOnce(async () => {
      harness.state.entity = { name: 'External', revision: 3 };
    });
    await form.refresh();
    expect(form.value.value).toEqual({ name: 'Local' });
    expect(form.baseline.value).toEqual({ name: 'One' });
    expect(form.state.value?.revision).toBe(1);
    expect(form.dirty.value).toBe(true);
    expect(form.stale.value).toBe(true);
    expect(form.syncToken.value).toBe(token);
    expect(form.localErrors.value).toEqual(local);
    expect(form.fieldError('name')).toBe('Local bad');

    harness.refresh.mockImplementationOnce(async () => {
      harness.state.entity = { name: 'One', revision: 1 };
    });
    await form.refresh();
    expect(form.value.value).toEqual({ name: 'Local' });
    expect(form.stale.value).toBe(false);
    expect(form.syncToken.value).toBe(token);
    expect(form.localErrors.value).toEqual(local);
    expect(form.fieldError('name')).toBe('Local bad');
    wrapper.unmount();
  });

  it('asks before a field with unfinished text is left, and its Save stays', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);
    const drafts = useDraftsStore();
    form.setLocalErrors('name', ['Invalid JSON: end of text']);
    expect(drafts.dirtyKeys).toEqual([form.key]);

    form.setField('extra', 7);
    const leave = drafts.requestLeave();
    expect(await drafts.guardSave()).toBe(false);
    expect(drafts.pendingGuard?.error?.message).toContain('Invalid JSON: end of text');
    expect(harness.save).not.toHaveBeenCalled();
    drafts.guardStay();
    expect(await leave).toBe(false);

    form.setLocalErrors('name', []);
    void drafts.requestLeave();
    expect(await drafts.guardSave()).toBe(true);
    expect(harness.save).toHaveBeenCalledTimes(1);

    form.setLocalErrors('name', ['Bad']);
    wrapper.unmount();
    expect(drafts.dirtyKeys).toEqual([]);
  });

  it('is not saved by the leave window with a value it would refuse, also after it closed', async () => {
    const harness = makeHarness({
      validate: (value) => (value.name === '' ? [{ path: 'name', message: 'Name required' }] : []),
    });
    const { form, wrapper } = mountForm(harness.source);
    const drafts = useDraftsStore();
    form.setField('name', '');

    const leave = drafts.requestLeave();
    expect(await drafts.guardSave()).toBe(false);
    expect(drafts.pendingGuard?.error?.message).toContain('Name required');
    wrapper.unmount();
    expect(await drafts.guardSave()).toBe(false);
    expect(harness.save).not.toHaveBeenCalled();

    drafts.setValue(form.key, { name: 'Two' });
    expect(await drafts.guardSave()).toBe(true);
    expect(await leave).toBe(true);
    expect(harness.save).toHaveBeenCalledTimes(1);
  });

  it('does not ask about a stored value it would refuse while nothing was changed', async () => {
    const harness = makeHarness({ validate: () => [{ path: 'name', message: 'Name required' }] });
    const { wrapper } = mountForm(harness.source);
    expect(await useDraftsStore().requestLeave()).toBe(true);
    wrapper.unmount();
  });

  it('surfaces refresh failures inline without hiding content or discarding local edits', async () => {
    const harness = makeHarness();
    const { form, wrapper } = mountForm(harness.source);
    form.setField('name', 'Local');

    harness.refresh.mockRejectedValueOnce({
      message: 'Refresh offline',
      code: 'internal',
      requestId: 'req-refresh',
    });
    await form.refresh();
    expect(form.refreshing.value).toBe(false);
    expect(form.refreshError.value).toBe('Refresh offline (Request ID: req-refresh)');
    expect(form.value.value).toEqual({ name: 'Local' });
    expect(form.baseline.value).toEqual({ name: 'One' });
    expect(form.dirty.value).toBe(true);
    expect(form.state.value).toBeDefined();

    harness.refresh.mockResolvedValueOnce(undefined);
    await form.refresh();
    expect(form.refreshError.value).toBe('');
    expect(form.value.value).toEqual({ name: 'Local' });
    expect(form.dirty.value).toBe(true);

    const { refresh: _omit, ...withoutRefresh } = harness.source;
    const plain = mountForm(withoutRefresh);
    await plain.form.refresh();
    expect(plain.form.refreshing.value).toBe(false);
    expect(plain.form.refreshError.value).toBe('');
    plain.wrapper.unmount();
    wrapper.unmount();
  });
});

describe('useConfigForm after a conflict', () => {
  const conflict = { status: 409, code: 'conflict', message: 'Changed elsewhere', current: { name: 'Server', revision: 4 } };

  async function conflicted() {
    setActivePinia(createPinia());
    const harness = makeHarness();
    const { form } = mountForm(harness.source);
    form.setField('name', 'Mine');
    harness.save.mockRejectedValueOnce(conflict);
    await form.save();
    expect(form.conflict.value).not.toBeNull();
    harness.save.mockClear();
    return { harness, form };
  }

  it('does not overwrite with a value it would not save', async () => {
    const { harness, form } = await conflicted();
    harness.state.issues = [{ path: 'name', message: 'Too short' }];
    await form.overwrite();
    expect(harness.save).not.toHaveBeenCalled();
    harness.state.issues = [];
    form.setLocalErrors('name', ['Not a number']);
    await form.overwrite();
    expect(harness.save).not.toHaveBeenCalled();
    expect(form.value.value).toEqual({ name: 'Mine' });
  });
});
