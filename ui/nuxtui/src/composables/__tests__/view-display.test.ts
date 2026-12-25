// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive } from 'vue';

const chat = reactive({
  activeChatId: 'c1' as string | null,
  settings: { values: {} as Record<string, unknown> },
  party: { revision: 1 },
});
const settings = reactive({
  profileRegex: null as { rules: { display: unknown[] } } | null,
  ensureRegexLoaded: async () => {},
});
const display = vi.fn(async (_chatId: string, body: { items: { text: string }[] }) => ({
  texts: body.items.map((item) => item.text.replace('secret ', '')),
}));

vi.mock('@/stores', () => ({
  useChatStore: () => chat,
  useSettingsStore: () => settings,
  useCollectionsStore: () => ({ universes: [], ensureLoaded: async () => {} }),
}));
vi.mock('@/sync', () => ({
  sync: { prompting: { display: (chatId: string, body: never) => display(chatId, body) } },
}));

import { provideViewDisplay, useDisplayText } from '@/composables/view-display';

const props = reactive({ text: 'a secret door', streaming: false });
const Row = defineComponent({
  setup() {
    const shown = useDisplayText(() => ({ target: 'shown_reply', ...props }));
    return () => h('p', shown.value);
  },
});
const Workspace = defineComponent({
  setup() {
    provideViewDisplay();
    return () => h(Row);
  },
});

async function settle(): Promise<void> {
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await flushPromises();
}

describe('display rules view', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    display.mockClear();
    settings.profileRegex = null;
    props.text = 'a secret door';
    props.streaming = false;
    chat.settings.values = {};
  });

  it('passes text through without asking while there is no display rule', async () => {
    const wrapper = mount(Workspace);
    await settle();
    expect(wrapper.text()).toBe('a secret door');
    expect(display).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('shows ruled text, keeps the last answer while text grows, and drops disabled rules', async () => {
    settings.profileRegex = { rules: { display: [{ id: 'r1', find: 'secret ' }] } };
    const wrapper = mount(Workspace);
    // Nothing of the raw text shows while the first answer is on its way.
    expect(wrapper.text()).toBe('');
    await settle();
    expect(wrapper.text()).toBe('a door');
    expect(display).toHaveBeenCalledWith('c1', {
      items: [{ target: 'shown_reply', text: 'a secret door' }],
    });

    // Hold the next answer, so what shows meanwhile does not depend on timing.
    let release = (): void => {};
    display.mockImplementationOnce(async (_chatId, body) => {
      await new Promise<void>((resolve) => (release = resolve));
      return { texts: body.items.map((item) => item.text.replace('secret ', '')) };
    });
    props.streaming = true;
    props.text = 'a secret door, open';
    await settle();
    expect(wrapper.text()).toBe('a door');
    release();
    await settle();
    expect(wrapper.text()).toBe('a door, open');

    chat.settings.values = { 'regex.disabled': ['r1'] };
    await settle();
    expect(wrapper.text()).toBe('a secret door, open');
    wrapper.unmount();
  });

  it('falls back to the text as written when the call fails', async () => {
    settings.profileRegex = { rules: { display: [{ id: 'r2', find: 'secret ' }] } };
    display.mockRejectedValueOnce(new Error('offline'));
    const wrapper = mount(Workspace);
    await settle();
    expect(wrapper.text()).toBe('a secret door');
    wrapper.unmount();
  });
});
