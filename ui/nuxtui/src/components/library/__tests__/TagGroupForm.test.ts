// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { h, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import { DEFAULT_TAG_MENU } from '@/shared/tag-menu';
import type { TagMenu } from '@/shared/tag-menu';
import TagGroupForm from '../TagGroupForm.vue';

it('does not save a tag that another window put into a group of its own', async () => {
  const group = { name: 'People', tags: ['elf'] };
  const props = reactive({ menu: { ...DEFAULT_TAG_MENU, groups: [group] } as TagMenu, tags: [{ tag: 'elf', count: 1 }], group });
  const saved: unknown[] = [];
  const app = mount({ render: () => h(UApp, null, { default: () => h(TagGroupForm, { ...props, onSave: (menu: TagMenu) => saved.push(menu) }) }) }, { attachTo: document.body });
  props.menu = { ...props.menu, groups: [{ name: 'People', tags: [] }, { name: 'Folk', tags: ['elf'] }] };
  await app.vm.$nextTick();
  await app.find('form').trigger('submit');
  expect(saved).toEqual([]);
  expect(app.text()).toContain('"elf" is in the group "Folk" now.');
  props.menu = { ...props.menu, groups: [group] };
  await app.vm.$nextTick();
  await app.find('form').trigger('submit');
  expect(saved).toHaveLength(1);
  app.unmount();
});
