// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ save: vi.fn(), error: null as null | { message: string } }));

vi.mock('@/stores', () => ({
  chatSettingValue: (settings: Record<string, unknown>, key: string) => settings[key],
  useChatStore: () => ({
    settings: { universe_id: 'u1' },
    party: { members: [{ character_id: 'ch1', name: 'Mara' }, { character_id: '', name: 'Narrator' }] },
  }),
  useCollectionsStore: () => ({ universes: [{ id: 'u1', data: { characters: [] } }], ensureLoaded: async () => {} }),
  useLibraryStore: () => ({ saveChatPicture: mocks.save, galleryFor: () => ({ error: mocks.error }) }),
}));

import SaveToGalleryButton from '../SaveToGalleryButton.vue';

enableAutoUnmount(afterEach);
beforeEach(() => {
  mocks.save.mockReset();
  mocks.error = null;
});

async function choose(label: string) {
  const wrapper = mount(SaveToGalleryButton, { props: { chatId: 'c1', imageId: 'i1' }, attachTo: document.body });
  const menu = wrapper.findComponent(UDropdownMenu);
  const items = (menu.props() as Record<string, unknown>).items as { label: string; onSelect: () => void }[];
  expect(items.map((item) => item.label)).toEqual(['The card', 'Mara']);
  items.find((item) => item.label === label)!.onSelect();
  await flushPromises();
  await nextTick();
  return document.body.querySelector('[data-save-to-gallery-outcome]')?.textContent;
}

describe('SaveToGalleryButton', () => {
  it('copies the picture to the chosen gallery and says under which id', async () => {
    mocks.save.mockResolvedValue({ short_id: 'joy-2' });
    expect(await choose('Mara')).toBe('Saved to Mara as joy-2.');
    expect(mocks.save).toHaveBeenCalledWith('characters', 'ch1', 'c1', 'i1');
  });

  it('says why it could not', async () => {
    mocks.save.mockResolvedValue(null);
    mocks.error = { message: 'gallery is full' };
    expect(await choose('The card')).toBe('gallery is full');
    expect(mocks.save).toHaveBeenCalledWith('universes', 'u1', 'c1', 'i1');
  });
});
