// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, nextTick, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { draftKey, useDraftsStore } from '@/stores';
import type { DraftEcho } from '@/stores';
import { useDraftBinding } from '../use-draft-binding';
import type {
  DraftBinding,
  DraftBindingSource,
  DraftBindingTarget,
} from '../use-draft-binding';

interface Entity {
  name: string;
  revision: number;
}

interface Value {
  name: string;
}

function entity(name: string, revision = 1): Entity {
  return { name, revision };
}

function value(name: string): Value {
  return { name };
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

function adoptValue(current: unknown): DraftEcho<Value> | null {
  if (!current || typeof current !== 'object') return null;
  const record = current as { name?: unknown; revision?: unknown };
  if (typeof record.name !== 'string' || typeof record.revision !== 'number') return null;
  return { value: { name: record.name }, revision: record.revision };
}

function mountBinding<T, E extends { revision: number }>(source: DraftBindingSource<T, E>) {
  let binding!: DraftBinding<T>;
  const Probe = defineComponent({
    name: 'DraftBindingProbe',
    setup() {
      binding = useDraftBinding<T, E>(source);
      return () => h('div');
    },
  });
  const wrapper = mount(Probe);
  return { binding, wrapper };
}

function librarySource() {
  const state = reactive({
    entityId: 'u1' as string,
    entity: entity('One') as Entity | null,
  });
  const save = vi.fn(
    async (payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
      value: payload,
      revision: expected + 1,
    }),
  );
  const adopt = vi.fn(adoptValue);
  const source: DraftBindingSource<Value, Entity> = {
    kind: 'universe',
    target: computed<DraftBindingTarget | null>(() => ({
      draftId: state.entityId,
      entityId: state.entityId,
      creating: false,
    })),
    entity: computed(() => state.entity),
    toValue: (item) => ({ name: item.name }),
    adopt,
    save,
  };
  return { state, save, adopt, source };
}

describe('useDraftBinding', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('opens an existing target from the entity, refreshes on revision >= baseline, and ignores older mirrors', async () => {
    const { state, save, source } = librarySource();
    const { binding, wrapper } = mountBinding(source);

    expect(binding.key.value).toBe('universe:u1');
    expect(binding.target.value).toEqual({ draftId: 'u1', entityId: 'u1', creating: false });
    expect(binding.creating.value).toBe(false);
    expect(binding.entityId.value).toBe('u1');
    expect(binding.state.value?.key).toBe('universe:u1');
    expect(binding.value.value).toEqual(value('One'));
    expect(binding.baseline.value).toEqual(value('One'));
    expect(binding.revision.value).toBe(1);
    expect(binding.expectedRevision.value).toBe(1);
    expect(binding.dirty.value).toBe(false);
    expect(binding.saving.value).toBe(false);
    expect(binding.error.value).toBeNull();
    expect(binding.conflict.value).toBeNull();
    expect(binding.stale.value).toBe(false);

    // Clean draft refreshes when the mirror revision reaches or exceeds the baseline.
    state.entity = entity('Two', 2);
    await nextTick();
    expect(binding.value.value).toEqual(value('Two'));
    expect(binding.baseline.value).toEqual(value('Two'));
    expect(binding.revision.value).toBe(2);

    // An older mirror snapshot is ignored without reopening or marking stale.
    state.entity = entity('Stale Mirror', 1);
    await nextTick();
    expect(binding.value.value).toEqual(value('Two'));
    expect(binding.baseline.value).toEqual(value('Two'));
    expect(binding.revision.value).toBe(2);
    expect(binding.stale.value).toBe(false);

    // Local edits save through the save hook with the expected revision.
    binding.setValue({ name: 'Two Edited' });
    expect(binding.dirty.value).toBe(true);
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(save).toHaveBeenCalledWith({ name: 'Two Edited' }, 2);
    expect(binding.dirty.value).toBe(false);
    expect(binding.revision.value).toBe(3);

    // A dirty draft holds local edits and marks stale on a newer mirror.
    binding.update((prev) => ({ name: `${prev.name}!` }));
    expect(binding.value.value).toEqual(value('Two Edited!'));
    state.entity = entity('External', 4);
    await nextTick();
    expect(binding.value.value).toEqual(value('Two Edited!'));
    expect(binding.baseline.value).toEqual(value('Two Edited'));
    expect(binding.revision.value).toBe(3);
    expect(binding.dirty.value).toBe(true);
    expect(binding.stale.value).toBe(true);

    // Older mirrors stay ignored while dirty too.
    state.entity = entity('Older External', 2);
    await nextTick();
    expect(binding.value.value).toEqual(value('Two Edited!'));
    expect(binding.revision.value).toBe(3);

    binding.discard();
    expect(binding.value.value).toEqual(value('Two Edited'));
    expect(binding.dirty.value).toBe(false);
    wrapper.unmount();
  });

  it('closes clean old drafts on target switch, keeps dirty old drafts, and closes only clean current drafts on unmount', async () => {
    const { state, source } = librarySource();
    const { binding, wrapper } = mountBinding(source);
    const drafts = useDraftsStore();

    binding.setValue({ name: 'U1 Local' });
    state.entityId = 'u2';
    state.entity = entity('Two');
    await nextTick();
    expect(binding.key.value).toBe('universe:u2');
    expect(binding.value.value).toEqual(value('Two'));
    expect(drafts.drafts['universe:u1']).toBeDefined();
    expect(drafts.isDirty('universe:u1')).toBe(true);

    // Clean u2 closes when switching away; dirty u1 remains open.
    state.entityId = 'u3';
    state.entity = entity('Three');
    await nextTick();
    expect(drafts.drafts['universe:u2']).toBeUndefined();
    expect(drafts.drafts['universe:u1']).toBeDefined();
    expect(binding.key.value).toBe('universe:u3');

    // Unmount closes the clean current draft and leaves other dirty drafts.
    expect(drafts.isDirty('universe:u3')).toBe(false);
    wrapper.unmount();
    expect(drafts.drafts['universe:u3']).toBeUndefined();
    expect(drafts.drafts['universe:u1']).toBeDefined();

    // Unmount keeps a dirty current draft for the shared leave guard.
    const dirty = librarySource();
    dirty.state.entityId = 'u4';
    dirty.state.entity = entity('Four');
    const mounted = mountBinding(dirty.source);
    mounted.binding.setValue({ name: 'Keep Dirty' });
    mounted.wrapper.unmount();
    expect(drafts.drafts['universe:u4']).toBeDefined();
    expect(drafts.isDirty('universe:u4')).toBe(true);
  });

  it('recreates clean drafts via ensureOpen and ensureCleanSnapshot only when missing', async () => {
    const { state, source } = librarySource();
    const { binding, wrapper } = mountBinding(source);
    const drafts = useDraftsStore();

    drafts.close('universe:u1', { discard: true });
    expect(binding.state.value).toBeUndefined();
    binding.ensureOpen();
    expect(drafts.drafts['universe:u1']).toMatchObject({
      baseline: value('One'),
      value: value('One'),
      revision: 1,
    });
    expect(drafts.isDirty('universe:u1')).toBe(false);

    binding.setValue({ name: 'Local' });
    binding.ensureOpen();
    binding.ensureCleanSnapshot(value('Ignored Snapshot'), 9);
    expect(binding.value.value).toEqual(value('Local'));
    expect(binding.revision.value).toBe(1);
    expect(binding.dirty.value).toBe(true);

    drafts.close('universe:u1', { discard: true });
    binding.ensureCleanSnapshot(value('Snapshot'), 7);
    expect(binding.value.value).toEqual(value('Snapshot'));
    expect(binding.baseline.value).toEqual(value('Snapshot'));
    expect(binding.revision.value).toBe(7);
    expect(binding.expectedRevision.value).toBe(7);
    expect(binding.dirty.value).toBe(false);
    binding.ensureCleanSnapshot(value('Other'), 8);
    expect(binding.revision.value).toBe(7);

    // An empty target id never opens an empty-id draft.
    drafts.close('universe:u1', { discard: true });
    state.entityId = '';
    state.entity = null;
    await nextTick();
    binding.ensureOpen();
    binding.ensureCleanSnapshot(value('No Target'), 1);
    expect(drafts.drafts).toEqual({});
    wrapper.unmount();
  });

  it('cancel requests leave, honors Stay/Discard/Save, recreates the clean baseline, and skips while saving', async () => {
    const { save, source } = librarySource();
    const { binding, wrapper } = mountBinding(source);
    const drafts = useDraftsStore();

    binding.setValue({ name: 'Local' });
    let decision = binding.cancel();
    expect(drafts.pendingGuard?.keys).toEqual(['universe:u1']);
    drafts.guardStay();
    await decision;
    expect(binding.value.value).toEqual(value('Local'));
    expect(binding.dirty.value).toBe(true);
    expect(drafts.pendingGuard).toBeNull();

    // Guard discard closes the draft and cancel recreates the clean baseline snapshot.
    decision = binding.cancel();
    drafts.guardDiscard();
    await decision;
    expect(drafts.pendingGuard).toBeNull();
    expect(drafts.drafts['universe:u1']).toMatchObject({
      baseline: value('One'),
      value: value('One'),
      revision: 1,
    });
    expect(drafts.isDirty('universe:u1')).toBe(false);

    // Clean cancel resolves without opening a guard.
    await binding.cancel();
    expect(drafts.pendingGuard).toBeNull();
    expect(drafts.isDirty('universe:u1')).toBe(false);

    // Guard save keeps the saved clean draft.
    binding.setValue({ name: 'Guard Saved' });
    decision = binding.cancel();
    await expect(drafts.guardSave()).resolves.toBe(true);
    await decision;
    expect(save).toHaveBeenCalledWith({ name: 'Guard Saved' }, 1);
    expect(binding.value.value).toEqual(value('Guard Saved'));
    expect(binding.dirty.value).toBe(false);
    expect(binding.revision.value).toBe(2);

    // In-flight save blocks cancel before opening a guard.
    const pending = deferred<DraftEcho<Value>>();
    save.mockImplementationOnce(() => pending.promise);
    binding.setValue({ name: 'Saving' });
    const saving = binding.save();
    await nextTick();
    expect(binding.saving.value).toBe(true);
    await binding.cancel();
    expect(drafts.pendingGuard).toBeNull();
    pending.resolve({ value: value('Saving'), revision: 3 });
    await saving;
    expect(binding.saving.value).toBe(false);
    expect(binding.value.value).toEqual(value('Saving'));
    wrapper.unmount();
  });

  it('handles create targets with close/onCreated and existing targets with update/load/adopt hooks', async () => {
    interface Target extends DraftBindingTarget {
      kind: string;
    }
    const state = reactive({
      target: {
        kind: 'connection',
        entityId: '',
        creating: true,
        draftId: 'connection:__new__',
      } as Target | null,
      entity: null as Entity | null,
    });
    const create = vi.fn(
      async (payload: Value): Promise<{ id: string; echo: DraftEcho<Value> }> => ({
        id: 'conn-new',
        echo: { value: { name: `Created ${payload.name}` }, revision: 1 },
      }),
    );
    const update = vi.fn(
      async (_id: string, payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
        value: payload,
        revision: expected + 1,
      }),
    );
    const load = vi.fn(async (): Promise<DraftEcho<Value>> => ({
      value: value('Loaded'),
      revision: 6,
    }));
    const adopt = vi.fn(
      (current: unknown): DraftEcho<Value> | null => {
        const base = adoptValue(current);
        return base ? { value: { name: `Adopted ${base.value.name}` }, revision: base.revision } : null;
      },
    );
    const onCreated = vi.fn();
    const emptyValue = vi.fn(() => ({ name: '' }));
    const source: DraftBindingSource<Value, Entity> = {
      kind: 'connection',
      target: computed<DraftBindingTarget | null>(() => state.target),
      entity: computed(() => state.entity),
      toValue: (item) => ({ name: item.name }),
      emptyValue,
      adopt,
      load,
      create,
      update,
      onCreated,
      missingTargetMessage: 'No connection record is selected.',
    };
    const { binding, wrapper } = mountBinding(source);
    const drafts = useDraftsStore();

    expect(binding.key.value).toBe('connection:connection:__new__');
    expect(binding.creating.value).toBe(true);
    expect(binding.entityId.value).toBe('');
    expect(emptyValue).toHaveBeenCalledTimes(1);
    expect(binding.state.value).toMatchObject({
      baseline: value(''),
      value: value(''),
      revision: 0,
      expectedRevision: 0,
    });
    expect(binding.dirty.value).toBe(false);

    binding.setValue({ name: 'New Conn' });
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(create).toHaveBeenCalledWith({ name: 'New Conn' });
    expect(update).not.toHaveBeenCalled();
    expect(drafts.drafts['connection:connection:__new__']).toBeUndefined();
    expect(onCreated).toHaveBeenCalledWith('conn-new');

    // Existing target routes saves through the update hook.
    state.target = { kind: 'connection', entityId: 'c1', creating: false, draftId: 'c1' };
    state.entity = entity('Existing', 4);
    await nextTick();
    expect(binding.key.value).toBe('connection:c1');
    expect(binding.creating.value).toBe(false);
    expect(binding.entityId.value).toBe('c1');
    expect(binding.value.value).toEqual(value('Existing'));
    expect(binding.revision.value).toBe(4);

    binding.setValue({ name: 'Updated' });
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(update).toHaveBeenCalledWith('c1', { name: 'Updated' }, 4);
    expect(binding.revision.value).toBe(5);
    expect(binding.dirty.value).toBe(false);
    expect(onCreated).toHaveBeenCalledTimes(1);

    // Reload without conflict uses the bound load hook.
    await expect(binding.reload()).resolves.toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(binding.value.value).toEqual(value('Loaded'));
    expect(binding.revision.value).toBe(6);

    // Reload after conflict adopts conflict.current through the adopt hook.
    update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection revision conflict',
      current: { name: 'Server', revision: 9 },
    });
    binding.setValue({ name: 'Conflict Local' });
    const failed = await binding.save();
    expect(failed.ok).toBe(false);
    expect(binding.conflict.value?.revision).toBe(9);
    await expect(binding.reload()).resolves.toEqual({ ok: true });
    expect(adopt).toHaveBeenCalledWith({ name: 'Server', revision: 9 });
    expect(load).toHaveBeenCalledTimes(1);
    expect(binding.value.value).toEqual(value('Adopted Server'));
    expect(binding.revision.value).toBe(9);
    expect(binding.conflict.value).toBeNull();

    // Null target exposes no key and no-op lifecycle actions.
    state.target = null;
    state.entity = null;
    await nextTick();
    expect(binding.key.value).toBe('');
    expect(drafts.drafts[draftKey('connection', 'c1')]).toBeUndefined();
    expect(binding.state.value).toBeUndefined();
    expect(binding.creating.value).toBe(false);
    expect(binding.entityId.value).toBe('');
    await expect(binding.save()).resolves.toEqual({ ok: false, reason: 'missing' });
    await binding.cancel();
    binding.ensureCleanSnapshot(value('No Target'), 1);
    binding.ensureOpen();
    expect(drafts.drafts).toEqual({});
    wrapper.unmount();
  });

  it('scopes draft keys by target channel and closes the previous clean channel draft on switch', async () => {
    const state = reactive({
      target: {
        draftId: 'a1',
        entityId: 'a1',
        creating: false,
        channel: 'characters:e1',
      } as DraftBindingTarget | null,
      entity: entity('Character') as Entity | null,
    });
    const save = vi.fn(
      async (payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
        value: payload,
        revision: expected + 1,
      }),
    );
    const source: DraftBindingSource<Value, Entity> = {
      kind: 'entity_media',
      target: computed(() => state.target),
      entity: computed(() => state.entity),
      toValue: (item) => ({ name: item.name }),
      save,
    };
    const { binding, wrapper } = mountBinding(source);
    const drafts = useDraftsStore();

    expect(binding.key.value).toBe('entity_media:a1:characters:e1');
    expect(drafts.drafts['entity_media:a1:characters:e1']).toMatchObject({
      channel: 'characters:e1',
      value: value('Character'),
    });

    // Channel changes while the draft id stays the same: the previous clean
    // channel draft closes and the new channel draft opens independently.
    state.target = { draftId: 'a1', entityId: 'a1', creating: false, channel: 'universes:e1' };
    state.entity = entity('Universe');
    await nextTick();
    expect(binding.key.value).toBe('entity_media:a1:universes:e1');
    expect(drafts.drafts['entity_media:a1:characters:e1']).toBeUndefined();
    expect(drafts.drafts['entity_media:a1:universes:e1']).toMatchObject({
      channel: 'universes:e1',
      revision: 1,
    });
    expect(binding.value.value).toEqual(value('Universe'));

    // Dirty drafts survive switching away from their channel.
    binding.setValue({ name: 'Universe Local' });
    state.target = { draftId: 'a1', entityId: 'a1', creating: false, channel: 'characters:e1' };
    state.entity = entity('Character');
    await nextTick();
    expect(binding.key.value).toBe('entity_media:a1:characters:e1');
    expect(drafts.drafts['entity_media:a1:universes:e1']).toBeDefined();
    expect(drafts.isDirty('entity_media:a1:universes:e1')).toBe(true);
    expect(drafts.drafts['entity_media:a1:characters:e1']).toMatchObject({
      channel: 'characters:e1',
      value: value('Character'),
    });
    expect(binding.value.value).toEqual(value('Character'));

    // Saves still route to the channel-scoped key through the bound handler.
    binding.setValue({ name: 'Character Local' });
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(save).toHaveBeenCalledWith({ name: 'Character Local' }, 1);
    expect(binding.revision.value).toBe(2);
    expect(binding.dirty.value).toBe(false);

    // Unmount closes the clean current channel draft and leaves the dirty one.
    wrapper.unmount();
    expect(drafts.drafts['entity_media:a1:characters:e1']).toBeUndefined();
    expect(drafts.drafts['entity_media:a1:universes:e1']).toBeDefined();
    expect(drafts.isDirty('entity_media:a1:universes:e1')).toBe(true);
  });
});
