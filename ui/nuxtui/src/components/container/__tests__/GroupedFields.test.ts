// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import GroupedFields from '../GroupedFields.vue';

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
