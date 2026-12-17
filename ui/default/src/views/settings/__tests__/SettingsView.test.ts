// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import SettingsView from '../SettingsView.vue';
import { registerSettingsDraft } from '@/composables/useSettingsDraftGuard';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  replace: null as any,
  leaveGuard: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'settings',
    path: '/settings/unknown',
    params: { tab: 'unknown' } as Record<string, string>,
    query: {} as Record<string, unknown>,
    meta: {} as Record<string, unknown>,
  });
  const push = vi.fn(async () => undefined);
  const replace = vi.fn(async () => undefined);
  h.route = route;
  h.push = push;
  h.replace = replace;
  return {
    useRoute: () => route,
    useRouter: () => ({ push, replace }),
    onBeforeRouteLeave: (guard: unknown) => {
      h.leaveGuard = guard;
    },
    RouterLink: {
      name: 'RouterLink',
      props: { to: { type: [String, Object], default: '' } },
      template: '<a><slot /></a>',
    },
  };
});

vi.mock('@/stores', () => ({
  useSessionStore: () => ({ isAdmin: false }),
}));

vi.mock('@/composables/useMediaQuery', async () => {
  const { ref: vueRef } = await import('vue');
  const narrow = vueRef(false);
  return { useMediaQuery: () => narrow };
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
      '<div v-if="visible" data-testid="settings-guard">{{ summaries.map((entry) => entry.label).join(", ") }}<button data-testid="guard-discard" @click="$emit(\'discard\')">discard</button></div>',
  },
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.route.name = 'settings';
  h.route.path = '/settings/unknown';
  h.route.params = { tab: 'unknown' };
  h.leaveGuard = null;
});

function mountSettings() {
  return mount(SettingsView, {
    global: { plugins: [openVueTestPlugin] },
  });
}

describe('SettingsView close affordance and dirty guard', () => {
  it('closes cleanly to the app from the persistent close button', async () => {
    const wrapper = mountSettings();
    await flushPromises();
    const close = wrapper.find('button[aria-label="Close settings"]');
    expect(close.exists()).toBe(true);
    expect(wrapper.find('main').exists()).toBe(true);
    await close.trigger('click');
    expect(h.push).toHaveBeenCalledWith('/');
    expect(wrapper.find('[data-testid="settings-guard"]').exists()).toBe(false);
  });

  it('holds close and route leave behind the guard, then discards and continues', async () => {
    const dirty = ref(true);
    let discarded = 0;
    const unregister = registerSettingsDraft({
      id: 'settings-view-test',
      label: 'Test draft',
      dirty: () => dirty.value,
      discard: () => {
        discarded += 1;
        dirty.value = false;
      },
    });
    try {
      const wrapper = mountSettings();
      await flushPromises();

      await wrapper.find('button[aria-label="Close settings"]').trigger('click');
      expect(h.push).not.toHaveBeenCalled();
      const guard = wrapper.find('[data-testid="settings-guard"]');
      expect(guard.exists()).toBe(true);
      expect(guard.text()).toContain('Test draft');

      await wrapper.find('[data-testid="guard-discard"]').trigger('click');
      await nextTick();
      expect(discarded).toBe(1);
      expect(h.push).toHaveBeenCalledWith('/');
      expect(wrapper.find('[data-testid="settings-guard"]').exists()).toBe(false);

      // Route leave path also consults the shared dirty registry.
      expect(typeof h.leaveGuard).toBe('function');
      dirty.value = true;
      const result = h.leaveGuard({ fullPath: '/chat/c1' });
      expect(result).toBe(false);
      await nextTick();
      expect(wrapper.find('[data-testid="settings-guard"]').exists()).toBe(true);
      await wrapper.find('[data-testid="guard-discard"]').trigger('click');
      await flushPromises();
      expect(h.push).toHaveBeenCalledWith('/chat/c1');
    } finally {
      unregister();
    }
  });
});
