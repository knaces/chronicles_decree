// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import { SERVER_TABS } from '@/app/guards';

const mocks = vi.hoisted(() => ({ route: null as any, push: null as any }));

vi.mock('vue-router', async (original) => {
  const { reactive } = await import('vue');
  mocks.route = reactive({ name: 'server', path: '/server', params: {} as Record<string, unknown>, query: {} });
  mocks.push = vi.fn(async () => undefined);
  return {
    ...(await original<typeof import('vue-router')>()),
    useRoute: () => mocks.route,
    useRouter: () => ({ currentRoute: { value: mocks.route }, push: mocks.push }),
  };
});
vi.mock('@/sync', async () =>
  (await import('@/components/settings/__tests__/admin-test-utils')).createAdminSyncModule(),
);

import { sync } from '@/sync';
import {
  adminHarness,
  makeBackup,
  makePendingRestore,
  mountAdminSection,
  resetAdminHarness,
  settle,
} from '@/components/settings/__tests__/admin-test-utils';
import ServerView from '../ServerView.vue';

enableAutoUnmount(afterEach);

beforeEach(() => {
  document.body.innerHTML = '';
  resetAdminHarness();
  vi.mocked(sync.admin.systemConfig.get).mockResolvedValue({ values: {}, revision: 1 } as never);
  vi.mocked(sync.admin.status.get).mockResolvedValue({
    started_at: 1_760_000_000_000,
    listen: '127.0.0.1:8080',
    restart_reasons: [],
    restart_required: false,
    version: '1.2.3',
  } as never);
  mocks.route.params = {};
  mocks.push.mockClear();
});

async function open(wrapper: Awaited<ReturnType<typeof mountAdminSection>>['wrapper'], tab: string) {
  mocks.route.params = { tab };
  await vi.waitFor(async () => {
    await settle();
    expect(wrapper.find(`[data-admin-section="${tab}"]`).exists(), tab).toBe(true);
  }, 10_000);
}

describe('ServerView', () => {
  it('starts on System and has every tab of the former Admin', async () => {
    const { wrapper } = await mountAdminSection(ServerView);
    await open(wrapper, 'system');
    expect(wrapper.findAll('h1').map((heading) => heading.text())).toEqual(['Server']);
    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text().trim())).toEqual([
      'System',
      'Other devices',
      'Companion',
      'Compression server',
      'Backup',
      'Users',
      'Audit',
    ]);
    mocks.route.params = {};
    await settle();
    expect(wrapper.find('[data-server-active-tab="system"]').exists()).toBe(true);
  });

  it('shows one section at a time with one scroll region around it', async () => {
    const { wrapper } = await mountAdminSection(ServerView);
    for (const tab of SERVER_TABS) {
      await open(wrapper, tab);
      expect(wrapper.findAll('[data-admin-section]'), tab).toHaveLength(1);
      expect(wrapper.findAll('[data-server-tab] .overflow-y-auto').length, tab).toBeGreaterThan(0);
    }
    await open(wrapper, 'system');
    expect(wrapper.find('.overflow-y-auto [data-footer-save]').exists()).toBe(false);
    expect(wrapper.findAll('[data-footer-save]')).toHaveLength(1);
  });

  it('gives every tab an address of its own', async () => {
    const { wrapper } = await mountAdminSection(ServerView);
    const tabs = wrapper.findComponent(UTabs) as unknown as {
      vm: { $emit: (event: string, value: string) => void };
    };
    tabs.vm.$emit('update:modelValue', 'users');
    expect(mocks.push).toHaveBeenCalledWith({ name: 'server', params: { tab: 'users' } });
    tabs.vm.$emit('update:modelValue', 'unknown');
    tabs.vm.$emit('update:modelValue', 'system');
    expect(mocks.push).toHaveBeenCalledTimes(1);
  });

  it('keeps the pending restore while other tabs are open, without asking again', async () => {
    adminHarness.backups.pending.mockResolvedValue({
      pending: true,
      restore: makePendingRestore({ source: 'backup-9' }),
    });
    adminHarness.backups.list.mockResolvedValue([makeBackup('backup-9')]);
    const { wrapper } = await mountAdminSection(ServerView);
    await open(wrapper, 'backup');
    await open(wrapper, 'users');
    await open(wrapper, 'backup');
    expect(wrapper.find('[data-backup-pending]').text()).toContain('Restore of backup backup-9 is staged');
    expect(adminHarness.backups.pending).toHaveBeenCalledTimes(1);
    expect(adminHarness.backups.list).toHaveBeenCalledTimes(1);
  });
});
