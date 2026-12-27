// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { h } from 'vue';
import { mount } from '@vue/test-utils';
import UInput from '@nuxt/ui/components/Input.vue';
import GroupedFields from '../GroupedFields.vue';
import FormField from '../FormField.vue';
import { PROFILE_FIELD_DEFS } from '@/stores/profile-config-core';
import { SYSTEM_LEAF_DEFS } from '@/components/settings/admin/admin-system-catalog';

it('shows fields without a group first, then each group once under its title', () => {
  const app = mount(GroupedFields, {
    props: {
      fields: [
        { path: 'a', subgroup: 'All lore' },
        { path: 'b' },
        { path: 'c', subgroup: 'Mid-chat' },
        { path: 'd', subgroup: 'All lore' },
      ],
    },
    slots: { default: '<template #default="{ field }"><i>{{ field.path }}</i></template>' },
  });
  expect(app.findAll('i').map((el) => el.text())).toEqual(['b', 'a', 'd', 'c']);
  expect(app.findAll('fieldset').map((el) => el.get('legend').text())).toEqual(['All lore', 'Mid-chat']);
});

it('shows the short label under a title and keeps the full one for screen readers', () => {
  const app = mount(FormField, {
    props: { label: 'Image width', groupLabel: 'Width' },
    slots: { default: '<input>' },
  });
  const label = app.get('label');
  expect(label.get('[aria-hidden]').text()).toBe('Width');
  expect(label.get('.sr-only').text()).toBe('Image width');
});

it('no group title says again what its fields are called', () => {
  const plain = (text: string) => text.toLowerCase().replace(/\(.*?\)/g, '').trim();
  for (const def of [...PROFILE_FIELD_DEFS, ...SYSTEM_LEAF_DEFS]) {
    if (!def.subgroup) continue;
    expect(plain(def.groupLabel ?? def.label), def.path).not.toContain(plain(def.subgroup));
  }
});

it('a field with an error points its control at text that is there', async () => {
  const app = mount(FormField, {
    props: { label: 'Width', name: 'width', help: 'In pixels.', error: 'Too wide' },
    slots: { default: () => h(UInput) },
    attachTo: document.body,
  });
  const ids = () => app.get('input').attributes('aria-describedby')?.split(' ') ?? [];
  expect(ids().map((id) => document.getElementById(id)?.textContent?.trim())).toEqual(['Too wide']);
  await app.setProps({ error: undefined });
  expect(ids().map((id) => document.getElementById(id)?.textContent?.trim())).toEqual(['In pixels.']);
  app.unmount();
});
