// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ update: vi.fn(async () => true) }));
vi.mock('@/stores', () => ({
  useChatStore: () => ({
    activeChatId: 'c1',
    settings: { values: { 'toggles.lore_entries': { 'card:fog': false }, 'toggles.lorebook': { universe: false } } },
    updateSettings: mocks.update,
  }),
}));
vi.mock('@/composables/use-outcome-toasts', () => ({ useOutcomeToasts: () => ({ failed: vi.fn() }) }));
vi.mock('@/components/library/lorebook/LorebookReader.vue', () => ({
  default: { name: 'Reader', props: ['context', 'switches', 'bookOff', 'disabled'], emits: ['update:switches'], template: '<i />' },
}));

import { getSurface } from '@/surfaces/registry';
import LorebookWindow from '../LorebookWindow.vue';

const context = { surfaceId: 'lorebook.view', entityKind: 'universe', entityId: 'u1' };

describe('LorebookWindow', () => {
  it('has the switches of the chat it was opened from, and saves them there', async () => {
    const reader = mount(LorebookWindow, { props: { context: { ...context, chatId: 'c1' } } }).findComponent({ name: 'Reader' });
    expect(reader.props()).toMatchObject({ switches: { 'card:fog': false }, bookOff: true, disabled: false });
    reader.vm.$emit('update:switches', { 'card:gate': false });
    await flushPromises();
    expect(mocks.update).toHaveBeenCalledWith({ 'toggles.lore_entries': { 'card:gate': false } });
  });

  it('is only to read without a chat', () => {
    const reader = mount(LorebookWindow, { props: { context } }).findComponent({ name: 'Reader' });
    expect(reader.props('switches')).toBeUndefined();
  });

  it('is one window per chat', () => {
    const key = getSurface('lorebook.view')!.instanceKey;
    expect(key({ ...context, chatId: 'c1' })).not.toBe(key({ ...context, chatId: 'c2' }));
    expect(key(context)).toBe('entity:universe:u1');
  });
});
