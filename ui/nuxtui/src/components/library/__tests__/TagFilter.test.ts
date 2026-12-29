// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import { DEFAULT_TAG_MENU } from '@/shared/tag-menu';
import type { TagMenu } from '@/shared/tag-menu';
import TagFilter from '../TagFilter.vue';

const mocks = vi.hoisted(() => ({ uiState: null as any, collections: null as any }));
vi.mock('@/stores', () => ({
  useUiStateStore: () => mocks.uiState,
  useCollectionsStore: () => mocks.collections,
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  mocks.uiState = reactive({
    prefs: { tagMenu: DEFAULT_TAG_MENU as TagMenu },
    setPref: vi.fn(async (_key: string, value: TagMenu) => {
      mocks.uiState.prefs.tagMenu = value;
      return true;
    }),
  });
  mocks.collections = reactive({
    ensureLoaded: vi.fn(async () => {}),
    loaded: { universes: true, characters: true, lorebooks: true, promptbookEntries: true, promptbook: true, quickReplies: true },
    universes: [{ id: 'u1', name: 'One', tags: ['elf', 'city'] }],
    characters: [{ id: 'c1', name: 'Two', tags: ['elf'] }],
    lorebooks: [],
    promptbookEntries: [],
    quickReplies: [],
  });
});

const TAGS = Array.from({ length: 40 }, (_, n) => `tag ${n}`);

function setup(start: string[] = [], tags: string[] = TAGS) {
  const picked = ref(start);
  const app = mount(
    { render: () => h(UApp, null, { default: () => h(TagFilter, { tags: tags.map((tag, n) => ({ tag, count: tags.length - n })), modelValue: picked.value, 'onUpdate:modelValue': (now: string[]) => (picked.value = now) }) }) },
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
    expect(options().slice(0, 3).map((el) => el.textContent?.trim())).toEqual(['gone0', 'tag 733', 'tag 040']);
  });

  it('offers only the tags chosen for it, and keeps a picked one', async () => {
    const { picked, options, open } = setup(['elf'], ['elf', 'city']);
    await open();
    document.querySelector<HTMLElement>('[data-tag-filter-choose]')!.click();
    await flushPromises();
    const dialog = document.querySelector<HTMLElement>('[data-tag-menu-dialog]')!;
    expect([...dialog.querySelectorAll('[data-tag-menu-tag]')].map((el) => el.getAttribute('data-tag-menu-tag'))).toEqual(['city', 'elf']);
    dialog.querySelector<HTMLElement>('[data-tag-menu-hide-all]')!.click();
    await flushPromises();
    expect(dialog.querySelector('[data-tag-menu-count]')!.textContent).toContain('0 of 2 shown');
    dialog.querySelector<HTMLElement>('[data-tag-menu-new]')!.click();
    await flushPromises();
    mocks.collections.universes[0].tags.push('late');
    await flushPromises();
    expect(dialog.querySelector('li')!.textContent).toMatch(/late.*new/s);
    expect(mocks.uiState.prefs.tagMenu).toMatchObject({ hidden: ['city', 'elf'], hideNew: true });
    expect(picked.value).toEqual(['elf']);
    expect(options()).toHaveLength(0);
  });

  it('groups tags under one name and brings them back', async () => {
    const { picked, open } = setup(['elf'], ['elf', 'city']);
    await open();
    document.querySelector<HTMLElement>('[data-tag-filter-choose]')!.click();
    await flushPromises();
    const dialog = document.querySelector<HTMLElement>('[data-tag-menu-dialog]')!;
    const rows = () => [...dialog.querySelectorAll('li')].map((el) => el.textContent!.replace(/\s+/g, ' ').trim());
    expect(rows()).toEqual(['city1', 'elf2']);
    dialog.querySelector<HTMLElement>('[data-tag-group-new]')!.click();
    await flushPromises();
    const save = () => dialog.querySelector<HTMLButtonElement>('[data-tag-group-save]')!;
    expect(save().disabled).toBe(true);
    dialog.querySelector<HTMLElement>('[data-tag-group-tags]')!.click();
    await flushPromises();
    for (const n of [0, 1]) {
      document.querySelectorAll<HTMLElement>('[role="option"]')[n]!.click();
      await flushPromises();
    }
    const name = dialog.querySelector<HTMLInputElement>('[data-tag-group-name]')!;
    name.value = 'Places';
    name.dispatchEvent(new Event('input'));
    await flushPromises();
    save().click();
    await flushPromises();
    expect(rows()).toEqual([expect.stringMatching(/^Places2.*elf, city.*Ungroup$/)]);
    picked.value = ['Places'];
    await flushPromises();
    dialog.querySelector<HTMLElement>('[data-tag-group-undo]')!.click();
    await flushPromises();
    expect(rows()).toEqual(['city1', 'elf2']);
    expect(picked.value).toEqual([]);
  });

  it('is not there without tags', () => {
    expect(setup([], []).app.find('[data-tag-filter]').exists()).toBe(false);
  });
});
