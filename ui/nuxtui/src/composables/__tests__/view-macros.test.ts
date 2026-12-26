// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ chat: {} as Record<string, unknown> }));
vi.mock('@/stores', () => ({
  useChatStore: () => mocks.chat,
  useCollectionsStore: () => ({
    universes: [{ id: 'u1', name: 'Road' }],
    characters: [{ id: 'c1', name: 'Rowan' }, { id: 'c2', name: 'Mira' }],
    ensureLoaded: async () => {},
  }),
}));

import { injectViewMacros, provideViewMacros } from '../view-macros';

function names(party: unknown): unknown {
  mocks.chat = { settings: { values: { universe_id: 'u1' } }, party };
  let seen: unknown;
  const Row = defineComponent({
    setup() {
      const macros = injectViewMacros();
      return () => {
        seen = macros.value;
        return null;
      };
    },
  });
  mount(defineComponent({ setup: () => (provideViewMacros(), () => h(Row)) })).unmount();
  return seen;
}

describe('view macros', () => {
  it('names the persona, who is not one of the members', () => {
    expect(names(null)).toEqual({ universe: 'Road' });
    expect(names({ user: { name: '', character_id: '' }, members: [] })).toMatchObject({ user: 'User', allnotuser: 'a companion' });
    expect(names({ user: { name: '', character_id: 'c1' }, members: [{ name: '', character_id: 'c2' }] })).toEqual({
      universe: 'Road', user: 'Rowan', allparty: 'Rowan, Mira', allnotuser: 'Mira', firstnotuser: 'Mira',
    });
  });
});
