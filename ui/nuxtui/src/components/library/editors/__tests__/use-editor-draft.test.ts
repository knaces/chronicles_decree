// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, nextTick, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { useDraftsStore } from '@/stores';
import type { DraftEcho } from '@/stores';
import { useEditorDraft } from '../use-editor-draft';
import type { EditorDraftBinding, EditorDraftSource } from '../use-editor-draft';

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

function adoptValue(current: unknown): DraftEcho<Value> | null {
  if (!current || typeof current !== 'object') return null;
  const record = current as { name?: unknown; revision?: unknown };
  if (typeof record.name !== 'string' || typeof record.revision !== 'number') return null;
  return { value: { name: record.name }, revision: record.revision };
}

describe('useEditorDraft adapter', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('maps entity targets onto the shared draft binding and forwards save, load, and adopt hooks', async () => {
    const state = reactive({
      entityId: 'u1',
      entity: entity('One') as Entity | null,
    });
    const save = vi.fn(
      async (payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
        value: payload,
        revision: expected + 1,
      }),
    );
    const adopt = vi.fn(adoptValue);
    const load = vi.fn(async (): Promise<DraftEcho<Value>> => ({
      value: value('Loaded'),
      revision: 5,
    }));
    const source: EditorDraftSource<Value, Entity> = {
      kind: 'universe',
      entityId: computed(() => state.entityId),
      entity: computed(() => state.entity),
      toValue: (item) => ({ name: item.name }),
      adopt,
      save,
      load,
    };
    let binding!: EditorDraftBinding<Value>;
    const Probe = defineComponent({
      name: 'EditorDraftProbe',
      setup() {
        binding = useEditorDraft(source);
        return () => h('div');
      },
    });
    const wrapper = mount(Probe);
    const drafts = useDraftsStore();

    expect(binding.key.value).toBe('universe:u1');
    expect(binding.value.value).toEqual(value('One'));
    expect(binding.revision.value).toBe(1);
    expect(binding.dirty.value).toBe(false);
    expect(binding.state.value?.key).toBe('universe:u1');

    binding.setValue({ name: 'Local' });
    await expect(binding.save()).resolves.toEqual({ ok: true });
    expect(save).toHaveBeenCalledWith({ name: 'Local' }, 1);
    expect(binding.revision.value).toBe(2);
    expect(binding.dirty.value).toBe(false);

    // Reload without conflict uses the optional load hook.
    await expect(binding.reload()).resolves.toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(binding.value.value).toEqual(value('Loaded'));
    expect(binding.revision.value).toBe(5);

    // Reload after a conflict adopts conflict.current through the adopt hook.
    save.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'universe revision conflict',
      current: { name: 'Server', revision: 8 },
    });
    binding.setValue({ name: 'Conflict Local' });
    const failed = await binding.save();
    expect(failed.ok).toBe(false);
    expect(binding.conflict.value?.revision).toBe(8);
    await expect(binding.reload()).resolves.toEqual({ ok: true });
    expect(adopt).toHaveBeenCalledWith({ name: 'Server', revision: 8 });
    expect(load).toHaveBeenCalledTimes(1);
    expect(binding.value.value).toEqual(value('Server'));
    expect(binding.revision.value).toBe(8);
    expect(binding.conflict.value).toBeNull();

    // Empty entity ids never open an empty-id draft.
    drafts.close('universe:u1', { discard: true });
    state.entityId = '';
    state.entity = null;
    await nextTick();
    expect(binding.key.value).toBe('universe:');
    expect(binding.state.value).toBeUndefined();
    binding.ensureOpen();
    binding.ensureCleanSnapshot(value('No Target'), 1);
    expect(drafts.drafts).toEqual({});
    wrapper.unmount();
  });
});
