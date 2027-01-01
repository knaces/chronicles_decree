// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';

const mocks = vi.hoisted(() => ({ chat: null as any }));

vi.mock('@/stores', () => ({
  useChatStore: () => mocks.chat,
  useAvatarsStore: () => ({ urlFor: () => '', coverFor: () => '' }),
  useCollectionsStore: () => ({ characters: [] }),
  useSettingsStore: () => ({ effectiveValues: {} }),
}));

import ChatScenarioDialog from '../ChatScenarioDialog.vue';

enableAutoUnmount(afterEach);

const greetingRow = { id: 'g', position: 1, origin: 'greeting' };
const storyRow = { id: 's', position: 2, origin: 'model' };
const universe = {
  id: 'u1',
  data: {
    scenarios: [
      { name: 'Dawn', greetings: ['Morning.'] },
      { name: 'Dusk', note: 'Darker', greetings: ['Evening.', 'Lanterns glow.'] },
      { name: 'Quiet', greetings: [] },
    ],
  },
};

beforeEach(() => {
  mocks.chat = reactive({
    rows: [greetingRow],
    isGenerating: false,
    error: null,
    updateSettings: vi.fn(async () => ({ revision: 2 })),
    clearError: vi.fn(),
  });
});

const query = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const effect = () => query('[data-chat-scenario-effect]')?.textContent ?? '';

async function openDialog(scenario = 'Dawn') {
  const open = ref(false);
  const wrapper = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(ChatScenarioDialog, {
          open: open.value,
          'onUpdate:open': (next: boolean) => (open.value = next),
          universe: universe as any,
          scenario,
        }),
    },
    attachTo: document.body,
  });
  open.value = true;
  await nextTick();
  await flushPromises();
  const pick = async (value: string) => {
    (wrapper.findAllComponents(USelectMenu)[0] as any).vm.$emit('update:modelValue', value);
    await flushPromises();
  };
  const submit = async () => {
    query('[data-chat-scenario]')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await flushPromises();
  };
  return { open, pick, submit };
}

describe('ChatScenarioDialog', () => {
  it('previews the selected greeting and its effect, then applies one patch', async () => {
    const { open, pick, submit } = await openDialog();
    await submit();
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();
    expect(effect()).toBe('');

    await pick('Dusk');
    expect(effect()).toContain('is replaced');
    query('[data-greeting-line="1"]')!.click();
    await flushPromises();
    expect(query('[data-greeting-text] [data-markdown-prose]')?.textContent).toBe('Lanterns glow.');

    mocks.chat.rows = [greetingRow, storyRow];
    await nextTick();
    expect(effect()).toContain('added at the end of the chat as a new turn');
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();

    await submit();
    expect(mocks.chat.updateSettings).toHaveBeenCalledExactlyOnceWith({
      scenario: 'Dusk',
      greeting_index: 1,
    });
    expect(open.value).toBe(false);
  });

  it('says when the card no longer has the scenario of the chat', async () => {
    const { pick } = await openDialog('Night');
    expect(query('[data-chat-scenario-gone]')?.textContent).toContain('no scenario named "Night"');
    await pick('Dusk');
    expect(query('[data-chat-scenario-gone]')).toBeNull();
  });

  it('says when no message changes and omits the greeting index', async () => {
    const { pick, submit } = await openDialog();
    await pick('Quiet');
    expect(effect()).toContain('no message is added or changed');
    await submit();
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith({ scenario: 'Quiet' });
  });

  it('waits for a live reply and keeps a failed switch open with its error', async () => {
    mocks.chat.isGenerating = true;
    const { open, pick, submit } = await openDialog();
    await pick('Dusk');
    await submit();
    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();

    mocks.chat.isGenerating = false;
    mocks.chat.updateSettings.mockImplementation(async () => {
      mocks.chat.error = { message: 'Settings changed elsewhere' };
      return null;
    });
    await submit();
    expect(open.value).toBe(true);
    expect(query('[role="alert"]')?.textContent).toContain('Settings changed elsewhere');
    expect(mocks.chat.clearError).toHaveBeenCalled();
  });
});
