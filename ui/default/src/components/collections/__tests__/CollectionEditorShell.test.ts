// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import CollectionEditorShell from '../CollectionEditorShell.vue';
import type { CollectionDraft } from '@/stores';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  confirm: null as ((options: { header: string; message: string; accept: () => void }) => void) | null,
}));

vi.mock('@/composables/useConfirmAction', () => ({
  useConfirmAction: () => (options: { header: string; message: string; accept: () => void }) => {
    h.confirm?.(options);
  },
}));

function makeDraft(overrides: Partial<CollectionDraft> = {}): CollectionDraft {
  return {
    kind: 'universes',
    entityId: 'u1',
    value: { name: 'Ember' },
    baseline: { id: 'u1', name: 'Ember' },
    dirty: false,
    saving: false,
    loading: false,
    error: null,
    conflict: null,
    ...overrides,
  } as CollectionDraft;
}

describe('CollectionEditorShell destructive confirmation', () => {
  it('routes the delete action through the shared confirm helper', async () => {
    const confirm = vi.fn();
    h.confirm = confirm;
    const wrapper = mount(CollectionEditorShell, {
      props: {
        title: 'Ember',
        draft: makeDraft(),
        destructive: {
          label: 'Delete',
          confirmTitle: 'Delete universe',
          confirmMessage: 'Delete this universe?',
          note: 'This cannot be undone.',
        },
      },
      global: { plugins: [openVueTestPlugin] },
    });

    const deleteButton = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'Delete');
    expect(deleteButton).toBeTruthy();
    await deleteButton!.trigger('click');
    expect(confirm).toHaveBeenCalledTimes(1);
    const options = confirm.mock.calls[0]![0] as {
      header: string;
      message: string;
      accept: () => void;
    };
    expect(options.header).toBe('Delete universe');
    expect(options.message).toContain('Delete this universe?');
    expect(options.message).toContain('This cannot be undone.');
    options.accept();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('delete')).toHaveLength(1);
  });
});
