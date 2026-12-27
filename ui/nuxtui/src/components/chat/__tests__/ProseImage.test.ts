// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

const stores = vi.hoisted(() => ({ chat: null as any, settings: null as any }));
vi.mock('@/stores', () => ({ useChatStore: () => stores.chat, useSettingsStore: () => stores.settings }));

import MarkdownProse from '../MarkdownProse.vue';
import { provideInternetPictures } from '@/composables/view-internet-pictures';

enableAutoUnmount(afterEach);

const Chat = defineComponent({
  props: { text: { type: String, required: true } },
  setup(props) {
    provideInternetPictures();
    return () => h(MarkdownProse, { text: props.text });
  },
});

async function render(component: typeof Chat | typeof MarkdownProse, text: string) {
  const wrapper = mount(component as typeof Chat, { props: { text } });
  await flushPromises();
  return wrapper;
}

describe('pictures in message text', () => {
  beforeEach(() => {
    stores.settings = reactive({ effectiveValues: { chat: { internet_pictures: 'ask' } } });
    stores.chat = reactive({
      settings: { values: {} as Record<string, unknown> },
      error: null,
      updateSettings: vi.fn(async (patch: Record<string, unknown>) => {
        Object.assign(stores.chat.settings.values, patch);
        return true;
      }),
    });
  });

  it('asks first: the address stands in place of the picture, and no element requests it', async () => {
    const wrapper = await render(Chat, 'Look ![A map](https://pictures.example/a.png)');
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.find('[data-internet-picture]').text()).toContain('A map');
    expect(wrapper.find('[data-internet-picture-address]').text()).toBe('https://pictures.example/a.png');

    await wrapper.find('[data-internet-picture-show]').trigger('click');
    const image = wrapper.find('img');
    expect(image.attributes()).toMatchObject({
      src: 'https://pictures.example/a.png',
      alt: 'A map',
      referrerpolicy: 'no-referrer',
    });
  });

  it('allows one address, not its neighbour', async () => {
    const wrapper = await render(Chat, '![](https://pictures.example/one.png) ![](//pictures.example/two.png)');
    await wrapper.find('[data-internet-picture-show]').trigger('click');
    expect(wrapper.findAll('img')).toHaveLength(1);
    expect(wrapper.findAll('[data-internet-picture]')).toHaveLength(1);
  });

  it('can be allowed for the whole chat', async () => {
    const wrapper = await render(Chat, '![](https://pictures.example/b.png) ![](https://other.example/c.png)');
    await wrapper.find('[data-internet-picture-always]').trigger('click');
    await flushPromises();
    expect(stores.chat.updateSettings).toHaveBeenCalledWith({ 'chat.internet_pictures': 'always' });
    expect(wrapper.findAll('img')).toHaveLength(2);
  });

  it('never: shows the address and offers nothing', async () => {
    stores.settings.effectiveValues.chat.internet_pictures = 'always';
    stores.chat.settings.values['chat.internet_pictures'] = 'never';
    const wrapper = await render(Chat, '![](https://pictures.example/d.png)');
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.find('[data-internet-picture]').findAll('button')).toHaveLength(0);
  });

  it("asks while the chat's own choice is not known", async () => {
    stores.settings.effectiveValues.chat.internet_pictures = 'always';
    const own = stores.chat.settings;
    stores.chat.settings = null;
    const wrapper = await render(Chat, '![](https://pictures.example/e.png)');
    expect(wrapper.find('img').exists()).toBe(false);
    stores.chat.settings = own; // without a choice of its own: the profile's
    await nextTick();
    expect(wrapper.find('img').exists()).toBe(true);
  });

  it("shows the app's own pictures at once, and outside a chat goes by the profile", async () => {
    const own = await render(MarkdownProse, '![](/api/v1/media/m1)');
    expect(own.find('img').attributes('src')).toBe('/api/v1/media/m1');
    const preview = await render(MarkdownProse, '![](https://pictures.example/f.png)');
    expect(preview.find('img').exists()).toBe(false);
    expect(preview.find('[data-internet-picture-always]').exists()).toBe(false);
  });
});
