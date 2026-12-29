// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ save: vi.fn(), store: vi.fn(), error: null as null | { message: string } }));

vi.mock('@/stores', () => ({
  chatSettingValue: (settings: Record<string, unknown>, key: string) => settings[key],
  useChatStore: () => ({
    settings: { universe_id: 'u1' },
    party: { members: [{ character_id: 'ch1', name: 'Mara' }, { character_id: '', name: 'Narrator' }] },
    extensionRecords: [
      { ext_uid: 'pc@ch1', namespace: 'state', entry: 'now', value: { mood: 'calm', portraits: ['Mara, joy-1'] }, revision: 3 },
    ],
    extensionDefinitions: [
      { ext_uid: 'pc@ch1', namespaces: [{ name: 'state', fields: [{ name: 'mood', type: 'text' }, { name: 'portraits', label: 'Portraits', type: 'images' }] }] },
    ],
    extensionOwners: [{ ext_uid: 'pc@ch1', character_id: 'ch1', name: 'Mara' }],
    setStoredValue: mocks.store,
  }),
  useCollectionsStore: () => ({ universes: [{ id: 'u1', data: { characters: [] } }], ensureLoaded: async () => {} }),
  useLibraryStore: () => ({ saveChatPicture: mocks.save, galleryFor: () => ({ error: mocks.error }) }),
}));

import SaveToGalleryButton from '../SaveToGalleryButton.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  mocks.save.mockReset();
  mocks.store.mockReset();
  mocks.error = null;
});

const q = <T extends HTMLElement>(part: string): T => document.body.querySelector<T>(`[data-save-to-gallery${part}]`)!;

async function openForm(tags: string[] = []) {
  const wrapper = mount(SaveToGalleryButton, { props: { chatId: 'c1', imageId: 'i1', tags }, attachTo: document.body });
  q('').click();
  await flushPromises();
  return wrapper;
}
type Item = { label: string; value: string };
const itemsOf = (select: { props: () => object } | undefined): Item[] => (select!.props() as { items: Item[] }).items;
async function save() {
  q<HTMLFormElement>('-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await flushPromises();
  await nextTick();
  return q('-outcome')?.textContent;
}

describe('SaveToGalleryButton', () => {
  it('copies the picture with mood, tags and place, and says under which id', async () => {
    mocks.save.mockResolvedValue({ short_id: 'joy-2' });
    mocks.store.mockResolvedValue(null);
    const wrapper = await openForm(['harbor', 'expression:calm']);
    const [target, place] = wrapper.findAllComponents(USelect);
    expect(itemsOf(target).map((item) => item.label)).toEqual(['The card', 'Mara']);
    expect(itemsOf(place).map((item) => item.label)).toEqual(['Nowhere else', 'Mara: now: Portraits']);
    target!.vm.$emit('update:modelValue', 'characters:ch1');
    place!.vm.$emit('update:modelValue', itemsOf(place)[1]!.value);
    const mood = q<HTMLInputElement>('-mood');
    expect(mood.value).toBe('calm');
    mood.value = 'Joy';
    mood.dispatchEvent(new Event('input'));
    q('-avatar').click();
    expect(await save()).toBe('Saved to Mara as joy-2.');
    expect(mocks.save).toHaveBeenCalledWith('characters', 'ch1', 'c1', 'i1', { tags: ['harbor', 'expression:joy'], avatar: true });
    expect(mocks.store).toHaveBeenCalledWith(expect.objectContaining({ revision: 3 }), { mood: 'calm', portraits: ['Mara, joy-1', 'Mara, joy-2'] }, 'c1');
  });

  it('says why it could not', async () => {
    mocks.save.mockResolvedValue(null);
    mocks.error = { message: 'gallery is full' };
    await openForm();
    await save();
    expect(q('-form').textContent).toContain('gallery is full');
    expect(mocks.save).toHaveBeenCalledWith('universes', 'u1', 'c1', 'i1', { tags: [], avatar: false });
  });

  it('says when the picture was saved but not shown', async () => {
    mocks.save.mockResolvedValue({ short_id: 'joy-2' });
    mocks.store.mockResolvedValue('It changed.');
    const wrapper = await openForm();
    const place = wrapper.findAllComponents(USelect)[1]!;
    place.vm.$emit('update:modelValue', itemsOf(place)[1]!.value);
    expect(await save()).toBe('Saved to the card as joy-2, but not shown in Mara: now: Portraits: It changed.');
  });
});
