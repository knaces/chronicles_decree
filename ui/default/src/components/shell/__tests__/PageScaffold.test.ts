// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import PageScaffold from '@/components/shell/PageScaffold.vue';
import { registerSettingsDraft } from '@/composables/useSettingsDraftGuard';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  push: null as ReturnType<typeof vi.fn> | null,
  leaveGuard: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'profile',
    path: '/profile',
    fullPath: '/profile',
    params: {} as Record<string, unknown>,
    query: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  h.push = push;
  return {
    useRoute: () => route,
    useRouter: () => ({ push, replace: vi.fn(async () => undefined) }),
    onBeforeRouteLeave: (guard: unknown) => {
      h.leaveGuard = guard;
    },
  };
});

vi.mock('@/components/settings/SettingsGuardDialog.vue', () => ({
  default: {
    name: 'SettingsGuardDialog',
    props: {
      visible: { type: Boolean, default: false },
      summaries: { type: Array, default: () => [] },
      actionLabel: { type: String, default: '' },
      busy: { type: Boolean, default: false },
      error: { type: String, default: null },
    },
    emits: ['save', 'discard', 'stay'],
    template:
      '<div v-if="visible" data-testid="page-guard" :data-action="actionLabel">{{ summaries.map((entry) => entry.label).join(", ") }}<button data-testid="guard-stay" @click="$emit(\'stay\')">stay</button><button data-testid="guard-discard" @click="$emit(\'discard\')">discard</button></div>',
  },
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.leaveGuard = null;
});

function mountScaffold() {
  return mount(PageScaffold, {
    props: { title: 'Profile', description: 'Profile behavior and UI preferences.' },
    slots: { default: '<p data-testid="page-body">Page body</p>' },
    global: { plugins: [openVueTestPlugin] },
  });
}

describe('PageScaffold topbar and leave guard', () => {
  it('renders the title, description, scroll body, and standard Back close button', async () => {
    const wrapper = mountScaffold();
    expect(wrapper.find('h1').text()).toBe('Profile');
    expect(wrapper.text()).toContain('Profile behavior and UI preferences.');
    expect(wrapper.find('[data-testid="page-body"]').text()).toBe('Page body');
    const close = wrapper.find('button[aria-label="Back"]');
    expect(close.exists()).toBe(true);
    expect(close.text()).toContain('Back');
    await close.trigger('click');
    expect(h.push).toHaveBeenCalledWith('/');
    expect(wrapper.find('[data-testid="page-guard"]').exists()).toBe(false);
  });

  it('holds close behind the draft guard and discards before backing out', async () => {
    const dirty = ref(true);
    let discarded = 0;
    const unregister = registerSettingsDraft({
      id: 'page-scaffold-test',
      label: 'Profile draft',
      dirty: () => dirty.value,
      discard: () => {
        discarded += 1;
        dirty.value = false;
      },
    });
    try {
      const wrapper = mountScaffold();
      await wrapper.find('button[aria-label="Back"]').trigger('click');
      expect(h.push).not.toHaveBeenCalled();
      const guard = wrapper.find('[data-testid="page-guard"]');
      expect(guard.exists()).toBe(true);
      expect(guard.text()).toContain('Profile draft');
      expect(guard.attributes('data-action')).toBe('Closing profile');
      await wrapper.find('[data-testid="guard-discard"]').trigger('click');
      await nextTick();
      expect(discarded).toBe(1);
      expect(h.push).toHaveBeenCalledWith('/');
      expect(wrapper.find('[data-testid="page-guard"]').exists()).toBe(false);
    } finally {
      unregister();
    }
  });

  it('intercepts route leave while dirty, allows stay, then discards and continues', async () => {
    const dirty = ref(true);
    const unregister = registerSettingsDraft({
      id: 'page-scaffold-route-test',
      label: 'Route draft',
      dirty: () => dirty.value,
      discard: () => {
        dirty.value = false;
      },
    });
    try {
      const wrapper = mountScaffold();
      expect(typeof h.leaveGuard).toBe('function');
      expect(h.leaveGuard({ fullPath: '/chat/c1' })).toBe(false);
      await nextTick();
      const guard = wrapper.find('[data-testid="page-guard"]');
      expect(guard.exists()).toBe(true);
      expect(guard.attributes('data-action')).toBe('Leaving profile');
      await wrapper.find('[data-testid="guard-stay"]').trigger('click');
      expect(wrapper.find('[data-testid="page-guard"]').exists()).toBe(false);
      expect(h.push).not.toHaveBeenCalled();

      expect(h.leaveGuard({ fullPath: '/chat/c1' })).toBe(false);
      await nextTick();
      await wrapper.find('[data-testid="guard-discard"]').trigger('click');
      await flushPromises();
      expect(h.push).toHaveBeenCalledWith('/chat/c1');
    } finally {
      unregister();
    }
  });
});
