// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';
import MediaUsageCard from '../account/MediaUsageCard.vue';
import { mediaHolders, mediaKinds } from '../account/media-usage';

const mocks = vi.hoisted(() => ({ account: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.account = reactive({ media: null as any, mediaLoading: false, mediaError: null as any, loadMedia: vi.fn(), deleteAudio: vi.fn() });
  return {
    useAccountStore: () => mocks.account,
    useChatsStore: () => ({ init: vi.fn(), get: (id: string) => (id === 'c1' ? { id, name: 'Harbor' } : undefined) }),
    useCollectionsStore: () => ({
      ensureLoaded: vi.fn(),
      universes: [{ id: 'u1', name: 'mill', display_name: 'The Mill' }],
      characters: [],
    }),
  };
});

enableAutoUnmount(afterEach);

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/chat/:id', name: 'chat', component: { render: () => null } },
    { path: '/library/:kind?/:id?', name: 'library', component: { render: () => null } },
  ],
});

const MB = 1024 * 1024;

async function mountCard() {
  const wrapper = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(MediaUsageCard) },
    global: { plugins: [router] },
    attachTo: document.body,
  });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  mocks.account.mediaError = null;
  mocks.account.loadMedia.mockClear();
  mocks.account.deleteAudio.mockReset().mockResolvedValue({ ok: true, value: { bytes: MB } });
  mocks.account.media = {
    bytes: 6 * MB,
    limit_bytes: 0,
    kinds: { images: 3 * MB, audio: MB, 'gallery/universe': 2 * MB },
    largest: [
      { kind: 'gallery/universe', id: 'u1', bytes: 2 * MB },
      { kind: 'images', id: 'c1', bytes: 3 * MB },
      { kind: 'audio', id: 'c1', bytes: MB },
    ],
    audio: [{ kind: 'audio', id: 'c1', bytes: MB }],
  };
});

describe('MediaUsageCard', () => {
  it('shows the total, the kinds and links to what is largest', async () => {
    const wrapper = await mountCard();
    expect(mocks.account.loadMedia).toHaveBeenCalledWith(true);
    expect(wrapper.find('[data-account-media-total]').text()).toBe('6.00 MB used');
    expect(wrapper.findAll('[data-media-kind]').map((li) => li.text())).toEqual([
      'Pictures in chats3.00 MB',
      'Spoken audio in chats1.00 MB',
      'Universe galleries2.00 MB',
    ]);
    const holders = wrapper.findAll('[data-media-holder]');
    expect(holders.map((li) => li.text())).toEqual(['Harborchat, 4.00 MB', 'The Milluniverse, 2.00 MB']);
    expect(holders.map((li) => li.find('a').attributes('href'))).toEqual(['/chat/c1', '/library/universes/u1']);
    expect(wrapper.find('[data-account-media-reached]').exists()).toBe(false);
  });

  it('says so when the limit is reached', async () => {
    mocks.account.media = { ...mocks.account.media, limit_bytes: 5 * MB };
    const wrapper = await mountCard();
    expect(wrapper.find('[data-account-media-total]').text()).toBe('6.00 MB of 5.00 MB used');
    expect(wrapper.find('[data-account-media-reached]').text()).toContain('Chats go on');
  });

  async function confirmText(button: string) {
    const wrapper = await mountCard();
    await wrapper.find(button).trigger('click');
    await flushPromises();
    return document.body.querySelector('[role="alertdialog"], [role="dialog"]')!;
  }

  function press(dialog: Element, label: string) {
    [...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click();
    return flushPromises();
  }

  it('deletes the spoken audio of one chat after saying what that frees and costs', async () => {
    const dialog = await confirmText('[data-audio-of="c1"] button');
    expect(dialog.textContent).toContain('the spoken audio of "Harbor" and frees 1.00 MB');
    expect(dialog.textContent).toContain('costs again with a paid voice');
    expect(mocks.account.deleteAudio).not.toHaveBeenCalled();
    await press(dialog, 'Delete audio');
    expect(mocks.account.deleteAudio).toHaveBeenCalledWith('c1');
    expect(document.body.textContent).not.toContain('This deletes');
  });

  it('deletes that of all chats, and keeps the question open when it fails', async () => {
    mocks.account.deleteAudio.mockResolvedValue({ ok: false, error: { message: 'offline' } });
    const dialog = await confirmText('[data-account-audio-delete-all]');
    expect(dialog.textContent).toContain('the spoken audio of all chats and frees 1.00 MB');
    await press(dialog, 'Delete audio');
    expect(mocks.account.deleteAudio).toHaveBeenCalledWith(undefined);
    expect(dialog.textContent).toContain('offline');
  });

  it('names five chats with audio until asked for all', async () => {
    mocks.account.media.audio = Array.from({ length: 7 }, (_, i) => ({ kind: 'audio', id: `a${i}`, bytes: MB }));
    const wrapper = await mountCard();
    expect(wrapper.findAll('[data-audio-of]')).toHaveLength(5);
    await wrapper.find('[data-account-audio-more]').trigger('click');
    expect(wrapper.findAll('[data-audio-of]')).toHaveLength(7);
  });

  it('shows a failure and an empty profile', async () => {
    mocks.account.media = null;
    mocks.account.mediaError = { message: 'offline' };
    const failed = await mountCard();
    expect(failed.find('[data-account-media-total]').text()).toBe('Size unavailable');
    expect(failed.find('[data-account-media-error]').text()).toContain('offline');
    failed.unmount();
    mocks.account.mediaError = null;
    mocks.account.media = { bytes: 0, limit_bytes: 0, kinds: {}, largest: [], audio: [] };
    const empty = await mountCard();
    expect(empty.find('[data-account-media-total]').text()).toBe('0 B used');
    expect(empty.find('[data-account-audio]').exists()).toBe(false);
    expect(empty.find('[data-account-media-largest]').exists()).toBe(false);
  });
});

describe('media usage', () => {
  it('counts a kind it does not know as other', () => {
    expect(mediaKinds({ audio: 1, tracks: 2 })).toEqual([
      { key: 'audio', label: 'Spoken audio in chats', bytes: 1 },
      { key: 'other', label: 'Other', bytes: 2 },
    ]);
    expect(mediaHolders([{ kind: 'tracks', id: 'x', bytes: 2 }])).toEqual([]);
  });
});
