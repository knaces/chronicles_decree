// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, nextTick, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { useDraftsStore } from '@/stores';
import type { DraftEcho } from '@/stores';
import { useMultiDraftBinding } from '../use-multi-draft-binding';
import type {
  MultiDraftBinding,
  MultiDraftBindingEntry,
  MultiDraftBindingSource,
} from '../use-multi-draft-binding';

interface Entity {
  name: string;
  revision: number;
}

interface Value {
  name: string;
}

interface TestEntry extends MultiDraftBindingEntry<Entity> {
  tag: string;
}

function entity(name: string, revision = 1): Entity {
  return { name, revision };
}

function entry(
  id: string,
  draftId: string,
  channel: string,
  name: string,
  revision = 1,
): TestEntry {
  return {
    id,
    draftId,
    entityId: 'e1',
    creating: false,
    channel,
    entity: entity(name, revision),
    tag: id,
  };
}

function adoptValue(current: unknown): DraftEcho<Value> | null {
  if (!current || typeof current !== 'object') return null;
  const record = current as { name?: unknown; revision?: unknown };
  if (typeof record.name !== 'string' || typeof record.revision !== 'number') return null;
  return { value: { name: record.name }, revision: record.revision };
}

function mountMulti<
  T,
  E extends { revision: number },
  Entry extends MultiDraftBindingEntry<E> = MultiDraftBindingEntry<E>,
>(source: MultiDraftBindingSource<T, E, Entry>) {
  let multi!: MultiDraftBinding<T>;
  const Probe = defineComponent({
    name: 'MultiDraftBindingProbe',
    setup() {
      multi = useMultiDraftBinding<T, E, Entry>(source);
      return () => h('div');
    },
  });
  const wrapper = mount(Probe);
  return { multi, wrapper };
}

describe('useMultiDraftBinding', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('syncs channel-scoped entries, refreshes on revision, ignores stale mirrors, closes clean removed/unmounted drafts, and keeps dirty drafts', async () => {
    const state = reactive<{ entries: TestEntry[] }>({
      entries: [
        entry('a', 'draft-1', 'characters:e1', 'A1'),
        entry('b', 'draft-1', 'universes:e1', 'B1'),
        entry('c', 'draft-2', 'characters:e1', 'C1'),
      ],
    });
    const save = vi.fn(
      async (
        payload: Value,
        expectedRevision: number,
        item: TestEntry,
      ): Promise<DraftEcho<Value>> => ({
        value: { name: `${payload.name}:${item.tag}` },
        revision: expectedRevision + 1,
      }),
    );
    const source: MultiDraftBindingSource<Value, Entity, TestEntry> = {
      kind: 'asset',
      entries: computed<readonly TestEntry[]>(() => state.entries),
      toValue: (item) => ({ name: item.name }),
      adopt: (current, item) => {
        const adopted = adoptValue(current);
        return adopted ? { value: { name: `${adopted.value.name}:${item.tag}` }, revision: adopted.revision } : null;
      },
      save,
    };
    const { multi, wrapper } = mountMulti(source);
    const drafts = useDraftsStore();

    // Same draft id on two channels yields independent channel-scoped drafts.
    expect(multi.get('a')?.key.value).toBe('asset:draft-1:characters:e1');
    expect(multi.get('b')?.key.value).toBe('asset:draft-1:universes:e1');
    expect(multi.get('c')?.key.value).toBe('asset:draft-2:characters:e1');
    expect(drafts.drafts['asset:draft-1:characters:e1']).toMatchObject({
      channel: 'characters:e1',
      value: { name: 'A1' },
      revision: 1,
    });
    expect(drafts.drafts['asset:draft-1:universes:e1']).toMatchObject({
      channel: 'universes:e1',
      value: { name: 'B1' },
      revision: 1,
    });
    expect(drafts.drafts['asset:draft-2:characters:e1']).toMatchObject({
      channel: 'characters:e1',
      value: { name: 'C1' },
      revision: 1,
    });
    expect(multi.bindings.value.size).toBe(3);

    // Newer mirrors refresh; an older mirror for b is ignored without stale.
    state.entries = [
      entry('a', 'draft-1', 'characters:e1', 'A2', 2),
      entry('b', 'draft-1', 'universes:e1', 'B0', 0),
      entry('c', 'draft-2', 'characters:e1', 'C2', 2),
    ];
    await nextTick();
    expect(multi.get('a')?.value.value).toEqual({ name: 'A2' });
    expect(multi.get('a')?.revision.value).toBe(2);
    expect(multi.get('b')?.value.value).toEqual({ name: 'B1' });
    expect(multi.get('b')?.revision.value).toBe(1);
    expect(multi.get('c')?.value.value).toEqual({ name: 'C2' });
    expect(multi.get('c')?.revision.value).toBe(2);

    // Dirty drafts ignore older mirrors while a clean entry refreshes.
    const a = multi.get('a')!;
    const c = multi.get('c')!;
    a.setValue({ name: 'A local' });
    c.setValue({ name: 'C local' });
    state.entries = [
      entry('a', 'draft-1', 'characters:e1', 'A stale', 1),
      entry('b', 'draft-1', 'universes:e1', 'B2', 2),
      entry('c', 'draft-2', 'characters:e1', 'C local mirror', 3),
    ];
    await nextTick();
    expect(a.value.value).toEqual({ name: 'A local' });
    expect(a.revision.value).toBe(2);
    expect(a.stale.value).toBe(false);
    expect(multi.get('b')?.value.value).toEqual({ name: 'B2' });
    expect(c.value.value).toEqual({ name: 'C local' });
    expect(c.revision.value).toBe(2);
    expect(c.stale.value).toBe(true);

    // Saves route through the hook with the entry context; adoption uses entry context too.
    await expect(a.save()).resolves.toEqual({ ok: true });
    expect(save).toHaveBeenCalledWith({ name: 'A local' }, 2, state.entries[0]);
    expect(a.value.value).toEqual({ name: 'A local:a' });
    expect(a.revision.value).toBe(3);
    expect(a.dirty.value).toBe(false);

    // Removing a clean entry closes its draft; removing a dirty entry keeps it
    // in the store for the shared leave guard.
    state.entries = [entry('a', 'draft-1', 'characters:e1', 'A stale', 1)];
    await nextTick();
    expect(multi.get('b')).toBeUndefined();
    expect(multi.get('c')).toBeUndefined();
    expect(multi.bindings.value.size).toBe(1);
    expect(drafts.drafts['asset:draft-1:universes:e1']).toBeUndefined();
    expect(drafts.drafts['asset:draft-2:characters:e1']).toBeDefined();
    expect(drafts.isDirty('asset:draft-2:characters:e1')).toBe(true);

    // Unmount closes the clean current draft and leaves dirty drafts alone.
    wrapper.unmount();
    expect(drafts.drafts['asset:draft-1:characters:e1']).toBeUndefined();
    expect(drafts.drafts['asset:draft-2:characters:e1']).toBeDefined();
  });

  it('creates drafts from emptyValue and forwards entry context to create/onCreated hooks', async () => {
    interface CreateEntry extends MultiDraftBindingEntry<Entity> {
      tag: string;
    }
    const state = reactive<{ entries: CreateEntry[] }>({
      entries: [
        {
          id: 'new',
          draftId: 'new:draft',
          entityId: '',
          creating: true,
          channel: 'uploads',
          entity: null,
          tag: 'create',
        },
      ],
    });
    const emptyValue = vi.fn(() => ({ name: '' }));
    const create = vi.fn(
      async (payload: Value, item: CreateEntry): Promise<{ id: string; echo: DraftEcho<Value> }> => ({
        id: 'created-1',
        echo: { value: { name: `Created ${payload.name}:${item.tag}` }, revision: 1 },
      }),
    );
    const onCreated = vi.fn();
    const source: MultiDraftBindingSource<Value, Entity, CreateEntry> = {
      kind: 'asset',
      entries: computed<readonly CreateEntry[]>(() => state.entries),
      toValue: (item) => ({ name: item.name }),
      emptyValue: (item) => {
        emptyValue();
        return { name: item.tag };
      },
      create,
      onCreated,
    };
    const { multi, wrapper } = mountMulti(source);
    const drafts = useDraftsStore();
    const binding = multi.get('new')!;

    expect(binding.key.value).toBe('asset:new:draft:uploads');
    expect(binding.creating.value).toBe(true);
    expect(binding.value.value).toEqual({ name: 'create' });
    expect(emptyValue).toHaveBeenCalledTimes(1);

    binding.setValue({ name: 'Upload' });
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(create).toHaveBeenCalledWith({ name: 'Upload' }, state.entries[0]);
    expect(onCreated).toHaveBeenCalledWith('created-1', state.entries[0]);
    expect(drafts.drafts['asset:new:draft:uploads']).toBeUndefined();
    wrapper.unmount();
  });
});
