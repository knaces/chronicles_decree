// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h, nextTick, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import TagFilter from '../TagFilter.vue';

enableAutoUnmount(afterEach);

const TAGS = Array.from({ length: 40 }, (_, n) => `tag ${n}`);

function setup(start: string[] = [], tags: string[] = TAGS) {
  const picked = ref(start);
  const app = mount(
    { render: () => h(UApp, null, { default: () => h(TagFilter, { tags, modelValue: picked.value, 'onUpdate:modelValue': (now: string[]) => (picked.value = now) }) }) },
    { attachTo: document.body },
  );
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const label = () => app.find('[data-tag-filter-label]').text();
  const open = async () => {
    await app.find('[data-tag-filter]').trigger('click');
    await flushPromises();
  };
  return { app, picked, options, label, open };
}

describe('TagFilter', () => {
  it('offers every tag in one menu and says closed what is picked', async () => {
    const { picked, options, label, open } = setup();
    expect(label()).toBe('Tags');
    await open();
    expect(options()).toHaveLength(40);
    options()[39]!.click();
    await nextTick();
    expect(picked.value).toEqual(['tag 39']);
    expect(label()).toBe('tag 39');
    options()[0]!.click();
    await nextTick();
    expect(label()).toBe('2 tags');
    document.querySelector<HTMLElement>('[data-tag-filter-clear]')!.click();
    await nextTick();
    expect(picked.value).toEqual([]);
    document.querySelector<HTMLElement>('[data-tag-filter-done]')!.click();
    await flushPromises();
    expect(options()).toHaveLength(0);
  });

  it('puts picked tags first, also one that nothing carries any more', async () => {
    const { options, open } = setup(['gone', 'tag 7']);
    await open();
    expect(options().slice(0, 3).map((el) => el.textContent?.trim())).toEqual(['gone', 'tag 7', 'tag 0']);
  });

  it('is not there without tags', () => {
    expect(setup([], []).app.find('[data-tag-filter]').exists()).toBe(false);
  });
});
