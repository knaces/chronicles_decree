// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';

vi.mock('@/sync', async () => (await import('./admin-test-utils')).createAdminSyncModule());

import UTabs from '@nuxt/ui/components/Tabs.vue';
import { sync } from '@/sync';
import SettingsAdminTab from '../SettingsAdminTab.vue';
import {
  adminHarness,
  makeBackup,
  makePendingRestore,
  mountAdminSection,
  resetAdminHarness,
  settle,
} from './admin-test-utils';

enableAutoUnmount(afterEach);

const SECTION_IDS = [
  'system',
  'devices',
  'companion',
  'compression-server',
  'backup',
  'users',
  'audit',
] as const;

const SECTION_LABELS: Record<(typeof SECTION_IDS)[number], string> = {
  system: 'System',
  devices: 'Other devices',
  companion: 'Companion',
  'compression-server': 'Compression server',
  backup: 'Backup',
  users: 'Users',
  audit: 'Audit',
};

function resetAdminSyncDefaults(): void {
  const systemGet = sync.admin.systemConfig.get as unknown as ReturnType<typeof vi.fn>;
  systemGet.mockReset();
  systemGet.mockResolvedValue({ values: {}, revision: 1 });
  const statusGet = sync.admin.status.get as unknown as ReturnType<typeof vi.fn>;
  statusGet.mockReset();
  statusGet.mockResolvedValue({
    started_at: 1_760_000_000_000,
    listen: '127.0.0.1:8080',
    restart_reasons: [],
    restart_required: false,
    version: '1.2.3',
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetAdminHarness();
  resetAdminSyncDefaults();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function sectionMarker(
  wrapper: Awaited<ReturnType<typeof mountAdminSection>>['wrapper'],
  id: string,
) {
  return wrapper.find(`[data-admin-section-tab="${id}"]`);
}

function sectionTab(
  wrapper: Awaited<ReturnType<typeof mountAdminSection>>['wrapper'],
  id: string,
) {
  return wrapper
    .findAll('[role="tab"]')
    .find((tab) => tab.find(`[data-admin-section-tab="${id}"]`).exists());
}

describe('SettingsAdminTab', () => {
  it('renders the six vendor UTabs section tabs with the System section active by default and active-state hooks', async () => {
    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    expect(wrapper.find('[data-settings-admin]').exists()).toBe(true);
    const tabs = wrapper.findAll('[data-admin-section-tab]');
    expect(tabs.map((tab) => tab.attributes('data-admin-section-tab'))).toEqual([
      ...SECTION_IDS,
    ]);
    expect(tabs.map((tab) => tab.text().trim())).toEqual(
      SECTION_IDS.map((id) => SECTION_LABELS[id]),
    );
    expect(wrapper.findAll('[role="tablist"]')).toHaveLength(1);
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(SECTION_IDS.length);

    expect(sectionMarker(wrapper, 'system').attributes('data-active')).toBe('true');
    expect(sectionTab(wrapper, 'system')?.attributes('aria-selected')).toBe('true');
    for (const id of SECTION_IDS.filter((entry) => entry !== 'system')) {
      expect(sectionMarker(wrapper, id).attributes('data-active'), id).toBe('false');
      expect(sectionTab(wrapper, id)?.attributes('aria-selected'), id).toBe('false');
    }
    expect(wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section')).toBe(
      'system',
    );
    expect(wrapper.findAll('[data-admin-section]')).toHaveLength(1);
    expect(wrapper.find('[data-admin-section="system"]').exists()).toBe(true);
  });

  it('switches sections, updating active tab state and mounting only the active section', async () => {
    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    for (const id of SECTION_IDS) {
      await sectionTab(wrapper, id)!.trigger('mousedown', { button: 0, ctrlKey: false });
      await settle();

      expect(sectionMarker(wrapper, id).attributes('data-active'), id).toBe('true');
      expect(sectionTab(wrapper, id)?.attributes('aria-selected'), id).toBe('true');
      for (const other of SECTION_IDS.filter((entry) => entry !== id)) {
        expect(sectionMarker(wrapper, other).attributes('data-active'), other).toBe('false');
      }
      expect(
        wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section'),
      ).toBe(id);
      expect(wrapper.findAll('[data-admin-section]')).toHaveLength(1);
      expect(wrapper.find(`[data-admin-section="${id}"]`).exists()).toBe(true);
    }
  });

  it('uses vendor roving tabindex and Arrow/Home/End keyboard navigation', async () => {
    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    const system = sectionTab(wrapper, 'system')!;
    expect(system.attributes('role')).toBe('tab');
    expect(system.attributes('tabindex')).toBe('-1');
    const tablist = wrapper.find('[role="tablist"]');
    expect(tablist.exists()).toBe(true);
    expect(tablist.attributes('tabindex')).toBe('0');

    // Focusing the tablist roving item promotes exactly one visual tab stop.
    await system.trigger('focus');
    await settle();
    expect(sectionTab(wrapper, 'system')?.attributes('tabindex')).toBe('0');
    expect(sectionTab(wrapper, 'devices')?.attributes('tabindex')).toBe('-1');

    await system.trigger('keydown', { key: 'ArrowRight' });
    await settle();
    expect(wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section')).toBe(
      'devices',
    );
    expect(sectionTab(wrapper, 'devices')?.attributes('aria-selected')).toBe('true');
    expect(sectionTab(wrapper, 'devices')?.attributes('tabindex')).toBe('0');

    await sectionTab(wrapper, 'devices')!.trigger('keydown', { key: 'End' });
    await settle();
    expect(wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section')).toBe(
      'audit',
    );

    await sectionTab(wrapper, 'audit')!.trigger('keydown', { key: 'ArrowLeft' });
    await settle();
    expect(wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section')).toBe(
      'users',
    );

    await sectionTab(wrapper, 'users')!.trigger('keydown', { key: 'Home' });
    await settle();
    expect(wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section')).toBe(
      'system',
    );
    expect(wrapper.findAll('[role="tab"]').filter((tab) => tab.attributes('tabindex') === '0')).toHaveLength(1);
  });

  it('links every trigger to its vendor tabpanel and mounts only the active section content', async () => {
    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    const tabs = wrapper.findAll('[role="tab"]');
    const panels = wrapper.findAll('[role="tabpanel"]');
    expect(tabs).toHaveLength(SECTION_IDS.length);
    expect(panels).toHaveLength(SECTION_IDS.length);
    expect(wrapper.find('[data-admin-section-tabs]').exists()).toBe(true);

    for (const id of SECTION_IDS) {
      const tab = sectionTab(wrapper, id)!;
      const triggerId = tab.attributes('id');
      const controls = tab.attributes('aria-controls');
      expect(triggerId, id).toBeTruthy();
      expect(controls, id).toBeTruthy();
      const panel = wrapper.find(`[id="${controls}"]`);
      expect(panel.exists(), id).toBe(true);
      expect(panel.attributes('role'), id).toBe('tabpanel');
      expect(panel.attributes('aria-labelledby'), id).toBe(triggerId);
      expect(panel.attributes('tabindex'), id).toBe('0');
      const active = id === 'system';
      expect(panel.attributes('hidden') === undefined, id).toBe(active);
      expect(panel.find(`[data-admin-active-section="${id}"]`).exists(), id).toBe(active);
      expect(panel.find(`[data-admin-section="${id}"]`).exists(), id).toBe(active);
    }
    expect(wrapper.findAll('[data-admin-active-section]')).toHaveLength(1);
  });

  it('switches vendor content panels, unmounting hidden section content and updating active panel state', async () => {
    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    const systemTab = sectionTab(wrapper, 'system')!;
    const systemPanel = wrapper.find(`[id="${systemTab.attributes('aria-controls')}"]`);
    const backupTab = sectionTab(wrapper, 'backup')!;
    const backupPanel = wrapper.find(`[id="${backupTab.attributes('aria-controls')}"]`);

    expect(systemPanel.attributes('hidden')).toBeUndefined();
    expect(backupPanel.attributes('hidden')).toBeDefined();
    expect(backupPanel.find('[data-admin-section="backup"]').exists()).toBe(false);

    await backupTab.trigger('mousedown', { button: 0, ctrlKey: false });
    await settle();

    expect(wrapper.find(`[id="${systemTab.attributes('aria-controls')}"]`).attributes('hidden')).toBeDefined();
    expect(wrapper.find(`[id="${backupTab.attributes('aria-controls')}"]`).attributes('hidden')).toBeUndefined();
    expect(wrapper.find('[data-admin-section="system"]').exists()).toBe(false);
    expect(wrapper.find('[data-admin-section="backup"]').exists()).toBe(true);
    expect(wrapper.find('[data-admin-active-section="backup"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-admin-active-section]')).toHaveLength(1);
  });

  it('preserves data-admin hooks with form-owned scrolling and wrapper-owned non-form scrolling', async () => {
    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    expect(wrapper.find('[data-settings-admin]').exists()).toBe(true);
    const systemActive = wrapper.find('[data-admin-active-section="system"]');
    expect(systemActive.exists()).toBe(true);
    expect(systemActive.classes()).toContain('h-full');
    expect(systemActive.findAll('.overflow-y-auto')).toHaveLength(1);
    expect(systemActive.findAll('[data-footer-save]')).toHaveLength(1);
    expect(systemActive.find('.overflow-y-auto [data-footer-save]').exists()).toBe(false);
    expect(wrapper.findAll('[data-admin-active-section]')).toHaveLength(1);

    await sectionTab(wrapper, 'backup')!.trigger('mousedown', { button: 0, ctrlKey: false });
    await settle();
    const backupActive = wrapper.find('[data-admin-active-section="backup"]');
    expect(backupActive.exists()).toBe(true);
    expect(backupActive.classes()).toContain('overflow-y-auto');
    expect(backupActive.classes()).toContain('p-3');
    expect(backupActive.classes()).toContain('sm:p-4');
    expect(wrapper.findAll('[data-admin-active-section]')).toHaveLength(1);
    expect(wrapper.findAll('[data-admin-section-tab]').map((tab) => tab.attributes('data-active'))).toEqual(
      SECTION_IDS.map((id) => (id === 'backup' ? 'true' : 'false')),
    );
  });

  it('uses vendor UTabs content with unmount-on-hide and ignores unknown section ids', async () => {
    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    const tabs = wrapper.findComponent(UTabs) as unknown as {
      props: (name: string) => unknown;
      vm: { $emit: (event: string, value: string) => void };
    };
    expect(tabs.props('content')).toBe(true);
    expect(tabs.props('unmountOnHide')).toBe(true);

    tabs.vm.$emit('update:modelValue', 'unknown');
    await settle();
    expect(wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section')).toBe(
      'system',
    );
    expect(wrapper.find('[data-admin-section="system"]').exists()).toBe(true);

    tabs.vm.$emit('update:modelValue', 'backup');
    await settle();
    expect(wrapper.find('[data-admin-active-section]').attributes('data-admin-active-section')).toBe(
      'backup',
    );
  });

  it('keeps the Backup pending-restore banner across section switches via the store', async () => {
    const pending = makePendingRestore({ source: 'backup-9' });
    adminHarness.backups.pending.mockResolvedValue({ pending: true, restore: pending });
    adminHarness.backups.list.mockResolvedValue([makeBackup('backup-9')]);

    const { wrapper } = await mountAdminSection(SettingsAdminTab);
    await settle();

    await sectionTab(wrapper, 'backup')!.trigger('mousedown', { button: 0, ctrlKey: false });
    await settle();
    expect(adminHarness.backups.pending).toHaveBeenCalledTimes(1);
    expect(adminHarness.backups.list).toHaveBeenCalledTimes(1);
    let banner = wrapper.find('[data-backup-pending]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('Restore of backup backup-9 is staged');
    expect(wrapper.findAll('[data-backup-row]')).toHaveLength(1);

    await sectionTab(wrapper, 'users')!.trigger('mousedown', { button: 0, ctrlKey: false });
    await settle();
    expect(wrapper.find('[data-backup-pending]').exists()).toBe(false);

    await sectionTab(wrapper, 'audit')!.trigger('mousedown', { button: 0, ctrlKey: false });
    await settle();
    await sectionTab(wrapper, 'backup')!.trigger('mousedown', { button: 0, ctrlKey: false });
    await settle();

    banner = wrapper.find('[data-backup-pending]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('Restore of backup backup-9 is staged');
    expect(wrapper.find('[data-backup-pending-state]').text()).toBe('staged');
    expect(wrapper.findAll('[data-backup-row]')).toHaveLength(1);
    // Store-backed pending/list state survives remount; no duplicate RPCs.
    expect(adminHarness.backups.pending).toHaveBeenCalledTimes(1);
    expect(adminHarness.backups.list).toHaveBeenCalledTimes(1);
  });
});
