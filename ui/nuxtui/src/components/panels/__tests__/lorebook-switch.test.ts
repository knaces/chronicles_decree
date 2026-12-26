// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const m = vi.hoisted(() => ({ chat: null as any, calls: [] as any[], resolve: [] as Array<() => void> }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  m.chat = reactive({
    activeChatId: 'c1', error: null, settings: { values: {}, revision: 1, updated_at: 1 },
    // As chat.updateSettings and the server do: the revision read at call time is checked on arrival.
    updateSettings: (patch: any) => {
      const expected = m.chat.settings.revision;
      return new Promise((r) => m.resolve.push(() => {
        if (expected !== m.chat.settings.revision) { m.chat.error = { message: 'conflict' }; return r(null); }
        m.chat.settings = { values: { ...m.chat.settings.values, ...patch }, revision: expected + 1, updated_at: 2 };
        r(m.chat.settings);
      }));
    },
  });
  return { useChatStore: () => m.chat, useChatLoreStore: () => ({ activeChatId: 'c1' }) };
});
const toast = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('@nuxt/ui/composables/useToast', () => ({ useToast: () => toast }));
import LorebookSwitch from '../LorebookSwitch.vue';

it('saves one switch at a time, so both stay as set', async () => {
  const a = mount(LorebookSwitch, { props: { id: 'a', name: 'A' } });
  const b = mount(LorebookSwitch, { props: { id: 'b', name: 'B' } });
  await a.get('button').trigger('click');
  expect(b.get('button').attributes('disabled')).toBeDefined();
  m.resolve.shift()!();
  await flushPromises();
  await b.get('button').trigger('click');
  m.resolve.shift()!();
  await flushPromises();
  expect(m.chat.settings.values['toggles.lorebook']).toEqual({ a: false, b: false });
});

it('says so when a switch could not be saved', async () => {
  const a = mount(LorebookSwitch, { props: { id: 'a', name: 'A' } });
  await a.get('button').trigger('click');
  m.chat.settings = { ...m.chat.settings, revision: 99 };
  m.resolve.shift()!();
  await flushPromises();
  expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ title: 'conflict', color: 'error' }));
});
