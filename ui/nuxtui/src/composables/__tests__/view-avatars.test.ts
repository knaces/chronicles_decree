// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { injectViewAvatars, provideViewAvatars } from '../view-avatars';

const mocks = vi.hoisted(() => ({ prefs: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.prefs = reactive({ appearance: { chatAvatars: true } });
  return {
    useChatStore: () => ({
      settings: { values: { universe_id: 'u1' } },
      party: { user: { character_id: 'me' }, members: [{ id: 'm1', character_id: 'bob' }, { id: 'm2', character_id: '' }] },
    }),
    useAvatarsStore: () => ({ urlFor: (kind: string, id: string) => (id === 'none' ? '' : `${kind}/${id}`) }),
    useUiStateStore: () => ({ prefs: mocks.prefs }),
  };
});

describe('view avatars', () => {
  let shown: ReturnType<typeof injectViewAvatars>;
  beforeEach(() => {
    mocks.prefs.appearance = { chatAvatars: true };
    const Row = defineComponent({
      setup() {
        shown = injectViewAvatars();
        return () => null;
      },
    });
    mount(defineComponent({ setup: () => (provideViewAvatars(), () => h(Row)) }));
  });

  it('finds the picture of whoever wrote a message', () => {
    const src = (role: string, origin = '', member_id = '') => shown.value?.row({ role, origin, member_id });
    expect(src('user')).toBe('character/me');
    expect(src('assistant', 'party', 'm1')).toBe('character/bob');
    expect(src('assistant', 'greeting')).toBe('universe/u1');
    expect(src('assistant', 'party', 'm2')).toBe('');
    expect(src('system')).toBeNull();
    expect(shown.value?.member('world')).toBe('universe/u1');
  });

  it('shows nobody while pictures are switched off', async () => {
    mocks.prefs.appearance = { chatAvatars: false };
    await nextTick();
    expect(shown.value).toBeUndefined();
  });
});
