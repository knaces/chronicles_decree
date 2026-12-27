// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_APPEARANCE } from '@/shared/appearance';

const mocks = vi.hoisted(() => ({ chat: null as any, prefs: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({
    background: null,
    images: [],
    expressionUrl: (kind: string, id: string, media: string) => `/${kind}/${id}/${media}`,
  });
  mocks.prefs = reactive({ appearance: {} });
  return { useChatStore: () => mocks.chat, useUiStateStore: () => ({ prefs: mocks.prefs }) };
});

import ChatBackground from '../ChatBackground.vue';

const loads: { src: string; onload: (() => void) | null }[] = [];
const picture = (media_id: string, more = {}) => ({ row_id: 'r', name: media_id, entity_kind: 'universe', entity_id: 'u', media_id, ...more });

beforeEach(() => {
  loads.length = 0;
  mocks.chat.background = null;
  mocks.prefs.appearance = { ...DEFAULT_APPEARANCE, backgrounds: true };
  vi.stubGlobal('Image', class {
    src = '';
    onload: (() => void) | null = null;
    constructor() {
      loads.push(this);
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps the picture before until the new one is loaded', async () => {
  const wrapper = mount(ChatBackground, { global: { stubs: { Transition: false } } });
  const shown = () => wrapper.findAll('img').at(-1)?.attributes('src');
  mocks.chat.background = picture('inn', { opacity: 30, fit: 'fit' });
  await nextTick();
  expect(shown()).toBeUndefined();
  loads[0]!.onload!();
  await nextTick();
  expect(shown()).toBe('/universe/u/inn');
  expect(wrapper.find('img').attributes('style')).toContain('0.3');
  expect(wrapper.find('img').classes()).toContain('object-contain');
  expect(wrapper.emitted('veil')!.at(-1)).toEqual([67]);

  mocks.chat.background = picture('road');
  await nextTick();
  expect(shown()).toBe('/universe/u/inn');
  mocks.chat.background = null;
  await nextTick();
  expect(loads[1]!.onload).toBeNull();
  expect(wrapper.emitted('veil')!.at(-1)).toEqual([0]);
});

it('loads nothing while the user has backgrounds off', async () => {
  mocks.prefs.appearance = { ...DEFAULT_APPEARANCE };
  mocks.chat.background = picture('inn');
  mount(ChatBackground);
  await nextTick();
  expect(loads).toHaveLength(0);
});
