// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { h, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import EntryEditor from '../EntryEditor.vue';
import { variantDefaults } from '@/composables/entry-form';

import { createPinia, setActivePinia } from 'pinia';
it('an emptied priority is not left blank while the old number is kept', async () => {
  setActivePinia(createPinia());
  const value = { key: 'E', spec: { ...variantDefaults('lorebook'), description: 'd', priority: 1200 } };
  const app = mount(UApp, { props: { toaster: null }, attachTo: document.body,
    slots: { default: () => h(EntryEditor, { value, variant: 'lorebook' }) } });
  const field = app.find('[data-entry-priority]');
  const input = (field.element.tagName === 'INPUT' ? field : field.find('input'));
  await input.setValue('');
  await input.trigger('change');
  await input.trigger('blur');
  await nextTick();
  const shown = (input.element as HTMLInputElement).value;
  const last = app.findComponent(EntryEditor).emitted('change')?.at(-1)?.[0] as any;
  expect({ shown, stored: last?.spec.priority ?? 1200 }).toEqual({ shown: '1200', stored: 1200 });
});
