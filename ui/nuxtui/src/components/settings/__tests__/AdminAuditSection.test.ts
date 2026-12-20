// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';

vi.mock('@/sync', async () => (await import('./admin-test-utils')).createAdminSyncModule());

import AdminAuditSection from '../admin/AdminAuditSection.vue';
import {
  adminHarness,
  makeAuditEvent,
  mountAdminSection,
  resetAdminHarness,
  setBodyInput,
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

describe('AdminAuditSection', () => {
  it('loads audit events on mount and renders newest-first columns with compact detail', async () => {
    const events = [
      makeAuditEvent('e2', {
        account_id: '',
        created_at: 1760000002000,
        detail: { name: 'backup-2', revision: 2 },
        event: 'backup_created',
      }),
      makeAuditEvent('e1', {
        account_id: 'acc-1',
        created_at: 1760000001000,
        detail: { active: true },
        event: 'account_updated',
      }),
    ];
    adminHarness.auditList.mockResolvedValueOnce(events);

    const { wrapper } = await mountAdminSection(AdminAuditSection);
    expect(wrapper.find('[data-admin-section="audit"]').exists()).toBe(true);
    expect(adminHarness.auditList).toHaveBeenCalledTimes(1);
    expect(adminHarness.auditList).toHaveBeenCalledWith(undefined);
    expect(wrapper.find('[data-audit-empty]').exists()).toBe(false);

    const table = wrapper.find('[data-audit-table]');
    expect(table.exists()).toBe(true);
    expect(table.text()).toContain('backup_created');
    expect(table.text()).toContain('account_updated');
    expect(table.text()).toContain('{"name":"backup-2","revision":2}');
    expect(table.text()).toContain('{"active":true}');
    // Empty account ids render as `system`.
    expect(table.findAll('[data-audit-account-cell]').map((cell) => cell.text())).toEqual([
      'system',
      'acc-1',
    ]);
    // Newest event first (server order preserved).
    const rows = table.findAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('backup_created');
    expect(rows[1]!.text()).toContain('account_updated');
    // Headers present.
    expect(table.text()).toContain('Created');
    expect(table.text()).toContain('Event');
    expect(table.text()).toContain('Account');
    expect(table.text()).toContain('Detail');
  });

  it('refreshes with normalized account/limit filters and clears filters when blank', async () => {
    adminHarness.auditList.mockResolvedValue([]);
    const { wrapper } = await mountAdminSection(AdminAuditSection);
    expect(adminHarness.auditList).toHaveBeenLastCalledWith(undefined);
    expect(wrapper.find('[data-audit-empty]').text()).toBe(
      'No audit events returned for the current filters.',
    );

    setBodyInput('[data-audit-account]', '  acc-1  ');
    setBodyInput('[data-audit-limit]', ' 25 ');
    await settle();
    await wrapper.find('[data-audit-refresh]').trigger('click');
    await settle();
    expect(adminHarness.auditList).toHaveBeenLastCalledWith({ account_id: 'acc-1', limit: 25 });

    const filtered = [makeAuditEvent('e3', { account_id: 'acc-1', event: 'key_rotated' })];
    adminHarness.auditList.mockResolvedValueOnce(filtered);
    await wrapper.find('[data-audit-refresh]').trigger('click');
    await settle();
    expect(wrapper.find('[data-audit-table]').text()).toContain('key_rotated');
    expect(wrapper.find('[data-audit-empty]').exists()).toBe(false);

    setBodyInput('[data-audit-account]', '   ');
    setBodyInput('[data-audit-limit]', '');
    await settle();
    adminHarness.auditList.mockResolvedValueOnce([]);
    await wrapper.find('[data-audit-refresh]').trigger('click');
    await settle();
    expect(adminHarness.auditList).toHaveBeenLastCalledWith(undefined);
    expect(wrapper.find('[data-audit-empty]').exists()).toBe(true);
  });

  it('validates the optional limit as a non-negative whole number before calling the API', async () => {
    adminHarness.auditList.mockResolvedValue([]);
    const { wrapper } = await mountAdminSection(AdminAuditSection);
    expect(adminHarness.auditList).toHaveBeenCalledTimes(1);

    // 0 is accepted (server treats it as the default cap).
    setBodyInput('[data-audit-limit]', '0');
    adminHarness.auditList.mockResolvedValueOnce([]);
    await settle();
    await wrapper.find('[data-audit-refresh]').trigger('click');
    await settle();
    expect(wrapper.find('[data-audit-filter-error]').exists()).toBe(false);
    expect(adminHarness.auditList).toHaveBeenLastCalledWith({ limit: 0 });

    setBodyInput('[data-audit-limit]', '-3');
    await settle();
    // Editing the filter clears the stale local error.
    expect(wrapper.find('[data-audit-filter-error]').exists()).toBe(false);
    await wrapper.find('[data-audit-refresh]').trigger('click');
    await settle();
    expect(wrapper.find('[data-audit-filter-error]').text()).toContain(
      'Limit must be a non-negative whole number',
    );
    expect(adminHarness.auditList).toHaveBeenCalledTimes(2);

    setBodyInput('[data-audit-limit]', '1.5');
    await wrapper.find('[data-audit-refresh]').trigger('click');
    await settle();
    expect(wrapper.find('[data-audit-filter-error]').text()).toContain(
      'Limit must be a non-negative whole number',
    );
    expect(adminHarness.auditList).toHaveBeenCalledTimes(2);

    setBodyInput('[data-audit-limit]', '10');
    adminHarness.auditList.mockResolvedValueOnce([]);
    await wrapper.find('[data-audit-refresh]').trigger('click');
    await settle();
    expect(wrapper.find('[data-audit-filter-error]').exists()).toBe(false);
    expect(adminHarness.auditList).toHaveBeenLastCalledWith({ limit: 10 });
  });

  it('shows load error with Retry that restores the event table', async () => {
    adminHarness.auditList.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'audit offline',
    });
    const { wrapper } = await mountAdminSection(AdminAuditSection);
    expect(wrapper.find('[data-audit-error]').text()).toContain('audit offline');
    expect(wrapper.find('[data-audit-retry]').exists()).toBe(true);
    expect(wrapper.find('[data-audit-table]').exists()).toBe(false);
    expect(wrapper.find('[data-audit-empty]').exists()).toBe(false);

    adminHarness.auditList.mockResolvedValueOnce([
      makeAuditEvent('e1', { event: 'backup_restore_staged' }),
    ]);
    await wrapper.find('[data-audit-retry]').trigger('click');
    await settle();
    expect(wrapper.find('[data-audit-error]').exists()).toBe(false);
    expect(wrapper.find('[data-audit-table]').text()).toContain('backup_restore_staged');
    expect(adminHarness.auditList).toHaveBeenCalledTimes(2);
  });
});
