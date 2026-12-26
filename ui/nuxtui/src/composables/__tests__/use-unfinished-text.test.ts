// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import ObjectJsonField from '@/components/library/editors/ObjectJsonField.vue';
import { provideDraftKey } from '@/composables/use-unfinished-text';
import { useDraftsStore } from '@/stores';

enableAutoUnmount(afterEach);
beforeEach(() => setActivePinia(createPinia()));

function openDraft(id: string) {
  const drafts = useDraftsStore();
  const saves: unknown[] = [];
  const key = drafts.open({
    kind: 'universe',
    id,
    value: { text: 'a' },
    revision: 1,
    save: async (value) => {
      saves.push(value);
      return { value, revision: 2 };
    },
  });
  return { drafts, key, saves };
}

function mountField(key: string, field: () => ReturnType<typeof h>) {
  const Host = defineComponent({
    setup() {
      provideDraftKey(ref(key));
      return field;
    },
  });
  return mount(UApp, { slots: { default: () => h(Host) }, attachTo: document.body });
}

describe('unfinished text', () => {
  it('asks before invalid JSON is lost, and Save neither drops it nor saves around it', async () => {
    const { drafts, key, saves } = openDraft('u1');
    const app = mountField(key, () => h(ObjectJsonField, { ariaLabel: 'Options JSON' }));
    await app.find('textarea').setValue('{"a": ');
    expect(drafts.dirtyKeys).toEqual([key]);

    drafts.setValue(key, { text: 'b' });
    const leave = drafts.requestLeave([key]);
    expect(await drafts.guardSave()).toBe(false);
    expect(drafts.pendingGuard?.error?.message).toContain('Options JSON');
    expect(saves).toEqual([]);
    drafts.guardStay();
    expect(await leave).toBe(false);
    expect((app.find('textarea').element as HTMLTextAreaElement).value).toBe('{"a": ');

    await app.find('textarea').setValue('{"a": 1}');
    void drafts.requestLeave([key]);
    expect(await drafts.guardSave()).toBe(true);
    expect(saves).toHaveLength(1);
  });

  it('covers the JSON view of an entry and ends with the field', async () => {
    const { drafts, key } = openDraft('u2');
    const app = mountField(key, () =>
      h(EntryEditor, { value: { key: 'Entry', spec: {} }, variant: 'lorebook', embedded: true }),
    );
    const tab = app.findAll('[role="tab"]').find((item) => item.text() === 'JSON')!;
    await tab.trigger('mousedown', { button: 0 });
    await tab.trigger('click');
    await app.find('[data-entry-json]').setValue('{"broken');
    expect(drafts.dirtyKeys).toEqual([key]);

    app.unmount();
    expect(drafts.dirtyKeys).toEqual([]);
  });
});
