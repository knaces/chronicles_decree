// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';

const mocks = vi.hoisted(() => ({ chat: null as any }));

vi.mock('@/stores', () => ({ useChatStore: () => mocks.chat }));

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

async function openDialog() {
  const open = ref(false);
  const wrapper = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(ChatScenarioDialog, {
          open: open.value,
          'onUpdate:open': (next: boolean) => (open.value = next),
          universe: universe as any,
          scenario: 'Dawn',
        }),
    },
    attachTo: document.body,
  });
  open.value = true;
  await nextTick();
  await flushPromises();
  const pick = async (index: number, value: string | number) => {
    wrapper.findAllComponents(USelect)[index]!.vm.$emit('update:modelValue', value);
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

    await pick(0, 'Dusk');
    expect(effect()).toContain('is replaced');
    await pick(1, 1);
    expect(query('[data-chat-scenario-greeting]')?.textContent).toBe('Lanterns glow.');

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

  it('says when no message changes and omits the greeting index', async () => {
    const { pick, submit } = await openDialog();
    await pick(0, 'Quiet');
    expect(effect()).toContain('no message is added or changed');
    await submit();
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith({ scenario: 'Quiet' });
  });

  it('waits for a live reply and keeps a failed switch open with its error', async () => {
    mocks.chat.isGenerating = true;
    const { open, pick, submit } = await openDialog();
    await pick(0, 'Dusk');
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
