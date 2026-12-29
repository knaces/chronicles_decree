// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import ContainerTabs from '../ContainerTabs.vue';
import FormSection from '../FormSection.vue';
import { provideTabActions } from '../tab-actions';

enableAutoUnmount(afterEach);

const form = () =>
  h(ConfigFormShell, { tab: 'actions-test', loading: false }, () =>
    ['One', 'Two'].map((title) => h(FormSection, { title }, () => title)));

const mountPage = async (withTabs: boolean) => {
  const Page = defineComponent({
    setup() {
      if (withTabs) provideTabActions();
      return () => [
        withTabs ? h(ContainerTabs, { tabs: [{ id: 'a', label: 'A' }], activeId: 'a' }) : null,
        form(),
      ];
    },
  });
  mount(UApp, { props: { toaster: null }, slots: { default: () => h(Page) }, attachTo: document.body });
  await nextTick();
  await nextTick();
};

it('puts the buttons of the open tab into the tab row, with one for all sections', async () => {
  await mountPage(true);
  const row = document.querySelector('[data-container-tabs]')!;
  expect(row.querySelector('[data-profile-refresh]')).not.toBeNull();
  const toggle = () => row.querySelector<HTMLElement>('[data-section-toggles]')!;
  const open = () => [...document.querySelectorAll('[data-form-section]')].map((each) => each.getAttribute('data-open'));
  expect(toggle().title).toBe('Collapse all sections');
  // One closed section is enough to offer Expand all.
  document.querySelector<HTMLElement>('[data-form-section="Two"] [data-section-toggle]')!.click();
  await nextTick();
  expect(toggle().title).toBe('Expand all sections');
  toggle().click();
  await nextTick();
  expect(open()).toEqual(['true', 'true']);
  toggle().click();
  await nextTick();
  expect(open()).toEqual(['false', 'false']);
});

it('keeps them with the form where the page has no tab row', async () => {
  await mountPage(false);
  expect(document.querySelector('[data-profile-form] [data-profile-refresh]')).not.toBeNull();
});
