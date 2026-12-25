// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import type { RestoreStagedResponse } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./admin-test-utils')).createAdminSyncModule());

import AdminBackupSection from '../admin/AdminBackupSection.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useAdminStore } from '@/stores';
import {
  adminHarness,
  bodyQuery,
  deferred,
  makeBackup,
  makeBackupDetail,
  makePendingRestore,
  mountAdminSection,
  resetAdminHarness,
  settle,
} from './admin-test-utils';

enableAutoUnmount(afterEach);

beforeEach(() => {
  document.body.innerHTML = '';
  resetAdminHarness();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function row(wrapper: { find: (selector: string) => any }, name: string) {
  return wrapper.find(`[data-backup-row][data-backup-name="${name}"]`);
}

describe('AdminBackupSection loading and pending banner', () => {
  it('applies a staged restore only after a confirmation', async () => {
    adminHarness.backups.pending.mockResolvedValue({
      pending: true,
      restore: makePendingRestore({ source: 'backup-1' }),
    });
    const { wrapper } = await mountAdminSection(AdminBackupSection);
    await wrapper.find('[data-backup-pending-apply]').trigger('click');
    await flushPromises();
    expect(adminHarness.backups.applyRestore).not.toHaveBeenCalled();
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flushPromises();
    expect(adminHarness.backups.applyRestore).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-backup-feedback]').text()).toContain('sign in again');
  });

  it('cancels a staged restore and checks the databases on request', async () => {
    adminHarness.backups.pending.mockResolvedValue({
      pending: true,
      restore: makePendingRestore({ source: 'backup-1' }),
    });
    const { wrapper } = await mountAdminSection(AdminBackupSection);
    expect(wrapper.find('[data-backup-database]').text()).toContain('App_Core.db');
    expect(adminHarness.backups.databases).toHaveBeenLastCalledWith(false);

    await wrapper.find('[data-backup-check]').trigger('click');
    expect(adminHarness.backups.databases).toHaveBeenLastCalledWith(true);

    await wrapper.find('[data-backup-pending-cancel]').trigger('click');
    await flushPromises();
    expect(adminHarness.backups.cancelRestore).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-backup-pending]').text()).toContain('No restore staged.');
    expect(wrapper.find('[data-backup-pending-cancel]').exists()).toBe(false);
  });

  it('loads pending restore + backups, always renders the pending banner, and tags staged sources', async () => {
    const pending = makePendingRestore({ source: 'backup-1' });
    adminHarness.backups.pending.mockResolvedValue({ pending: true, restore: pending });
    adminHarness.backups.list.mockResolvedValue([makeBackup('backup-1'), makeBackup('backup-2')]);

    const { wrapper } = await mountAdminSection(AdminBackupSection);
    expect(wrapper.find('[data-admin-section="backup"]').exists()).toBe(true);
    expect(adminHarness.backups.pending).toHaveBeenCalledTimes(1);
    expect(adminHarness.backups.list).toHaveBeenCalledTimes(1);

    const banner = wrapper.find('[data-backup-pending]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('Pending restore');
    expect(banner.text()).toContain('Restore of backup backup-1 is staged');
    expect(banner.text()).toContain('Apply it now, or it is applied at the next server start.');
    expect(banner.find('[data-backup-pending-cancel]').exists()).toBe(true);
    expect(banner.find('[data-backup-pending-state]').text()).toBe('staged');

    expect(wrapper.findAll('[data-backup-row]')).toHaveLength(2);
    expect(row(wrapper, 'backup-1').find('[data-backup-staged-tag]').exists()).toBe(true);
    expect(row(wrapper, 'backup-1').find('[data-backup-staged-tag]').text()).toBe(
      'staged for restore',
    );
    expect(row(wrapper, 'backup-2').find('[data-backup-staged-tag]').exists()).toBe(false);
    expect(row(wrapper, 'backup-1').text()).toContain('backup-1');
    expect(row(wrapper, 'backup-1').text()).toContain('180.0 KiB');
    expect(row(wrapper, 'backup-1').text()).toContain('2 files');
    // No download control is offered (server has no download route).
    expect(wrapper.text()).not.toContain('Download');
    expect(document.body.querySelector('a[download]')).toBeNull();
  });

  it('shows loading, then error with Retry restoring the list and pending banner', async () => {
    const pendingDeferred = deferred<{ pending: boolean; restore?: ReturnType<typeof makePendingRestore> }>();
    const listDeferred = deferred<ReturnType<typeof makeBackup>[]>();
    adminHarness.backups.pending.mockReturnValueOnce(pendingDeferred.promise);
    adminHarness.backups.list.mockReturnValueOnce(listDeferred.promise);

    const { wrapper } = await mountAdminSection(AdminBackupSection, { flush: false });
    await settle();
    expect(wrapper.find('[data-backup-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-backup-loading]').attributes('aria-busy')).toBe('true');
    // Banner renders even before pending resolves.
    expect(wrapper.find('[data-backup-pending]').text()).toContain('No restore staged.');

    pendingDeferred.resolve({ pending: false });
    listDeferred.resolve([]);
    await settle();
    expect(wrapper.find('[data-backup-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-backup-empty]').text()).toBe(
      'No backups yet. Create one before risky changes.',
    );

    // Error path: both list and pending errors render with retry.
    adminHarness.backups.list.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'backups offline',
    });
    adminHarness.backups.pending.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'restore status offline',
    });
    const store = useAdminStore();
    await store.loadBackups(true);
    await store.loadPendingRestore(true);
    await settle();
    expect(wrapper.find('[data-backup-error]').text()).toContain('backups offline');
    expect(wrapper.find('[data-backup-pending-error]').text()).toContain('restore status offline');

    adminHarness.backups.list.mockResolvedValueOnce([makeBackup('backup-1')]);
    adminHarness.backups.pending.mockResolvedValueOnce({
      pending: true,
      restore: makePendingRestore(),
    });
    await wrapper.find('[data-backup-retry]').trigger('click');
    await settle();
    expect(wrapper.find('[data-backup-error]').exists()).toBe(false);
    expect(wrapper.find('[data-backup-pending-error]').exists()).toBe(false);
    expect(wrapper.findAll('[data-backup-row]')).toHaveLength(1);
    expect(wrapper.find('[data-backup-pending-status]').text()).toContain(
      'Restore of backup backup-1 is staged',
    );
  });

  it('keeps pending restore in the store across remounts and refreshes status on demand', async () => {
    adminHarness.backups.pending.mockResolvedValue({
      pending: true,
      restore: makePendingRestore({ source: 'backup-1' }),
    });
    adminHarness.backups.list.mockResolvedValue([makeBackup('backup-1')]);

    const first = await mountAdminSection(AdminBackupSection);
    expect(first.wrapper.find('[data-backup-pending-status]').text()).toContain(
      'Restore of backup backup-1 is staged',
    );
    expect(adminHarness.backups.pending).toHaveBeenCalledTimes(1);
    first.app.unmount();
    await settle();
    document.body.innerHTML = '';

    // Remount with a fresh component instance over the same store (simulates
    // tab switch/navigation): pending state is rebuilt from the store, not refetched.
    adminHarness.backups.pending.mockResolvedValue({ pending: false });
    const second = await mountAdminSection(AdminBackupSection, { pinia: first.pinia });
    expect(second.wrapper.find('[data-backup-pending-status]').text()).toContain(
      'Restore of backup backup-1 is staged',
    );
    expect(second.wrapper.find('[data-backup-pending-state]').text()).toBe('staged');
    expect(row(second.wrapper, 'backup-1').find('[data-backup-staged-tag]').exists()).toBe(true);
    expect(adminHarness.backups.pending).toHaveBeenCalledTimes(1);

    // Explicit refresh reloads the pending status from the server.
    await second.wrapper.find('[data-backup-pending-refresh]').trigger('click');
    await settle();
    expect(adminHarness.backups.pending).toHaveBeenCalledTimes(2);
    expect(second.wrapper.find('[data-backup-pending-status]').text()).toBe('No restore staged.');
    expect(second.wrapper.find('[data-backup-pending-state]').text()).toBe('none');
    expect(row(second.wrapper, 'backup-1').find('[data-backup-staged-tag]').exists()).toBe(false);
  });
});

describe('AdminBackupSection actions and dialogs', () => {
  it('creates a backup with feedback and surfaces action errors inline', async () => {
    adminHarness.backups.list.mockResolvedValue([makeBackup('backup-1')]);
    const created = makeBackup('backup-new');
    adminHarness.backups.create.mockResolvedValueOnce(created);

    const { wrapper } = await mountAdminSection(AdminBackupSection);
    adminHarness.backups.list.mockResolvedValueOnce([created, makeBackup('backup-1')]);
    await wrapper.find('[data-backup-create]').trigger('click');
    await settle();
    expect(adminHarness.backups.create).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-backup-feedback]').text()).toBe('Backup backup-new created.');
    expect(wrapper.findAll('[data-backup-row]')).toHaveLength(2);

    adminHarness.backups.create.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'disk full',
    });
    await wrapper.find('[data-backup-create]').trigger('click');
    await settle();
    expect(wrapper.find('[data-backup-action-error]').text()).toContain('disk full');
  });

  it('opens the details dialog with manifest rows and readonly JSON and handles errors', async () => {
    adminHarness.backups.list.mockResolvedValue([makeBackup('backup-1')]);
    const detail = makeBackupDetail('backup-1');
    adminHarness.backups.get.mockResolvedValueOnce(detail);

    const { wrapper } = await mountAdminSection(AdminBackupSection);
    await row(wrapper, 'backup-1').find('[data-backup-details]').trigger('click');
    await settle();

    expect(adminHarness.backups.get).toHaveBeenCalledWith('backup-1');
    const dialog = bodyQuery('[data-backup-details-dialog]');
    expect(bodyQuery('[role="dialog"]').textContent).toContain('Backup details: backup-1');
    const content = bodyQuery('[data-backup-details-content]');
    expect(content.textContent).toContain('backup-1');
    expect(content.textContent).toContain('180.0 KiB');
    expect(content.textContent).toContain('chronicles-decree-backup v2');
    expect(content.textContent).toContain('0.1.0-mock');
    expect(content.textContent).toContain('Manifest files');
    expect(content.textContent).toContain('App_Core.db');
    expect(content.textContent).toContain('c'.repeat(64));
    const manifestJson = bodyQuery<HTMLTextAreaElement>('[data-backup-manifest-json]');
    expect(manifestJson.value).toContain('"format": "chronicles-decree-backup"');
    expect(manifestJson.readOnly).toBe(true);

    bodyQuery('[data-backup-details-close]').click();
    await settle();
    expect(wrapper.findComponent(DialogContainer).props('open')).toBe(false);

    // Detail load failure renders inline with Retry.
    adminHarness.backups.get.mockRejectedValueOnce({
      status: 404,
      code: 'not_found',
      message: 'backup not found',
    });
    await row(wrapper, 'backup-1').find('[data-backup-details]').trigger('click');
    await settle();
    expect(bodyQuery('[data-backup-details-error]').textContent).toContain('backup not found');
    adminHarness.backups.get.mockResolvedValueOnce(detail);
    bodyQuery('[data-backup-details-retry]').click();
    await settle();
    expect(document.body.querySelector('[data-backup-details-error]')).toBeNull();
    expect(bodyQuery('[data-backup-details-content]').textContent).toContain('App_Core.db');
    expect(adminHarness.backups.get).toHaveBeenCalledTimes(3);
  });

  it('stages restore through the confirm dialog with restart feedback and updates pending state', async () => {
    adminHarness.backups.list.mockResolvedValue([makeBackup('backup-1')]);
    const pending = makePendingRestore({ source: 'backup-1' });
    adminHarness.backups.restore.mockResolvedValueOnce({
      pending,
      restart_required: true,
    } satisfies RestoreStagedResponse);

    const { wrapper } = await mountAdminSection(AdminBackupSection);
    await row(wrapper, 'backup-1').find('[data-backup-restore]').trigger('click');
    await settle();
    expect(bodyQuery('[role="dialog"]').textContent).toContain('Stage restore');
    expect(bodyQuery('[role="dialog"]').textContent).toContain(
      'Stage restoring backup "backup-1"? This replaces the database with this backup now or at the next server start. A staged restore can be cancelled until then.',
    );

    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(adminHarness.backups.restore).toHaveBeenCalledWith('backup-1');
    expect(wrapper.find('[data-backup-feedback]').text()).toBe(
      'Restore of backup backup-1 staged. Apply it now, or it is applied at the next server start.',
    );
    expect(wrapper.findAllComponents(ConfirmDialog)[0]!.props('open')).toBe(false);
    expect(wrapper.find('[data-backup-pending-status]').text()).toContain(
      'Restore of backup backup-1 is staged',
    );
    expect(row(wrapper, 'backup-1').find('[data-backup-staged-tag]').exists()).toBe(true);

    // Non-restart-required response keeps feedback without the restart note.
    adminHarness.backups.restore.mockResolvedValueOnce({
      pending,
      restart_required: false,
    } satisfies RestoreStagedResponse);
    await row(wrapper, 'backup-1').find('[data-backup-restore]').trigger('click');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(wrapper.find('[data-backup-feedback]').text()).toBe(
      'Restore of backup backup-1 staged.',
    );

    // Server guard error stays inline in the confirm dialog.
    adminHarness.backups.restore.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'cannot stage restore while pending',
    });
    await row(wrapper, 'backup-1').find('[data-backup-restore]').trigger('click');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(bodyQuery('[role="alert"]').textContent).toContain('cannot stage restore while pending');
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('deletes a backup through the confirm dialog with exact copy and reload', async () => {
    adminHarness.backups.list.mockResolvedValueOnce([makeBackup('backup-1')]);
    adminHarness.backups.list.mockResolvedValueOnce([]);
    const { wrapper } = await mountAdminSection(AdminBackupSection);

    await row(wrapper, 'backup-1').find('[data-backup-delete]').trigger('click');
    await settle();
    expect(bodyQuery('[role="dialog"]').textContent).toContain('Delete backup');
    expect(bodyQuery('[role="dialog"]').textContent).toContain(
      'Delete backup "backup-1"? This cannot be undone.',
    );
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(adminHarness.backups.delete).toHaveBeenCalledWith('backup-1');
    expect(wrapper.find('[data-backup-feedback]').text()).toBe('Backup backup-1 deleted.');
    expect(wrapper.findAll('[data-backup-row]')).toHaveLength(0);
    expect(wrapper.find('[data-backup-empty]').exists()).toBe(true);
  });
});
