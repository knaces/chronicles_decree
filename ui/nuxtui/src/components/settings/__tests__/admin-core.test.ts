import { describe, expect, it } from 'vitest';
import { formatTimestamp } from '@/components/chat/helpers';
import type {
  Account,
  BackupDetailResponse,
  Manifest,
  PendingRestore,
} from '@/contracts/wire.generated';
import {
  accountDeletedFeedback,
  accountStateTags,
  accountUpdatedFeedback,
  actorPasswordHelp,
  backupMetaLabel,
  buildClearPasswordBody,
  buildCreateAccountBody,
  buildInviteUrl,
  buildResetPasswordBody,
  accountName,
  buildUpdateAccountBody,
  canClearAccountPassword,
  canDeleteAccount,
  canIssueInvitation,
  clearPasswordBlockedReason,
  clearPasswordConfirmMessage,
  clearPasswordFeedback,
  createAccountFeedback,
  deleteAccountBlockedReason,
  deleteAccountConfirmMessage,
  deleteBackupConfirmMessage,
  describeRestoreStatus,
  formatAuditDetail,
  formatBytes,
  invitationIssuedFeedback,
  inviteConfirmMessage,
  inviteDisabledReason,
  isPendingRestoreSource,
  manifestFileRows,
  manifestJsonText,
  normalizeAuditQuery,
  normalizeInviteBase,
  parseAuditLimit,
  resetPasswordFeedback,
  restoreStageState,
  restoreStagedFeedback,
  revealFromInvitation,
  stageRestoreConfirmMessage,
  timestampLabel,
  validateCreateAccount,
  validateEditAccount,
  validateResetPassword,
  type CreateAccountForm,
} from '../admin/admin-core';
import { actorPasswordFieldVisible, actorPasswordRequired } from '@/stores/auth-modes';

function account(id: string, username: string, overrides: Partial<Account> = {}): Account {
  return {
    active: true,
    created_at: 1,
    has_password: true,
    id,
    is_admin: false,
    revision: 4,
    updated_at: 1,
    username,
    ...overrides,
  };
}

function pending(overrides: Partial<PendingRestore> = {}): PendingRestore {
  return {
    created_at: 1760000000000,
    source: 'backup-1',
    staged: 'restore-backup-1',
    ...overrides,
  };
}

function createForm(overrides: Partial<CreateAccountForm> = {}): CreateAccountForm {
  return {
    username: 'bob',
    is_admin: false,
    invite: false,
    password: 'bobpass123',
    actor_password: '',
    ...overrides,
  };
}

describe('admin-core backups', () => {
  it('formats bytes with binary units and n/a for invalid input', () => {
    expect(formatBytes(null)).toBe('n/a');
    expect(formatBytes(-1)).toBe('n/a');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.00 KiB');
    expect(formatBytes(184320)).toBe('180.0 KiB');
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1.00 GiB');
  });

  it('describes pending restore state, staged matching, and fallback copy', () => {
    expect(describeRestoreStatus(null)).toBe('No restore staged.');
    expect(describeRestoreStatus(pending())).toBe(
      `Restore of backup backup-1 is staged, prepared ${formatTimestamp(1760000000000)}. Apply it now, or it is applied at the next server start.`,
    );
    expect(describeRestoreStatus(pending({ source: '', staged: '', created_at: 0 }))).toBe(
      'Restore of backup (unknown) is staged. Apply it now, or it is applied at the next server start.',
    );
    expect(restoreStageState(null)).toBe('none');
    expect(restoreStageState(pending())).toBe('staged');
    expect(isPendingRestoreSource(null, 'backup-1')).toBe(false);
    expect(isPendingRestoreSource(pending(), 'backup-1')).toBe(true);
    expect(isPendingRestoreSource(pending(), 'backup-2')).toBe(false);
    expect(isPendingRestoreSource(pending({ source: '' }), '')).toBe(false);
  });

  it('builds manifest file rows and readonly JSON from detail or manifest', () => {
    const manifest: Manifest = {
      app_version: '0.1.0',
      created_at: 1,
      files: [
        { path: 'App_Core.db', sha256: 'c'.repeat(64), size: 40960 },
        { path: 'profile.db', sha256: 'd'.repeat(64), size: 143360 },
      ],
      format: 'chronicles-decree-backup',
      version: 2,
    };
    const row = { bytes: 184320, created_at: 1, files: 2, name: 'backup-1' };
    const detail: BackupDetailResponse = { backup: row, manifest };
    expect(manifestFileRows(detail)).toEqual([
      { path: 'App_Core.db', sha256: 'c'.repeat(64), size: '40.0 KiB' },
      { path: 'profile.db', sha256: 'd'.repeat(64), size: '140.0 KiB' },
    ]);
    expect(manifestFileRows(manifest)).toEqual(manifestFileRows(detail));
    expect(manifestFileRows(null)).toEqual([]);
    expect(manifestJsonText(detail)).toBe(JSON.stringify(manifest, null, 2));
    expect(manifestJsonText(null)).toBe('{}');
    expect(backupMetaLabel({ bytes: 512, created_at: 0, files: 1 })).toBe('512 B - 1 file - n/a');
    expect(backupMetaLabel({ bytes: 2048, created_at: 1760000000000, files: 3 })).toContain(
      '3 files',
    );
  });

  it('writes exact restore/delete feedback and confirmation messages', () => {
    expect(stageRestoreConfirmMessage('backup-1')).toBe(
      'Stage restoring backup "backup-1"? This replaces the database with this backup now or at the next server start. A staged restore can be cancelled until then.',
    );
    expect(deleteBackupConfirmMessage('backup-1')).toBe(
      'Delete backup "backup-1"? This cannot be undone.',
    );
    expect(restoreStagedFeedback('backup-1', true)).toBe(
      'Restore of backup backup-1 staged. Apply it now, or it is applied at the next server start.',
    );
    expect(restoreStagedFeedback('backup-1', false)).toBe('Restore of backup backup-1 staged.');
  });
});

describe('admin-core invitations and account state', () => {
  it('normalizes base paths and builds encoded one-time invite URLs', () => {
    expect(normalizeInviteBase('/nuxtui/')).toBe('/nuxtui/');
    expect(normalizeInviteBase('/nuxtui')).toBe('/nuxtui/');
    expect(normalizeInviteBase('nuxtui')).toBe('/nuxtui/');
    expect(normalizeInviteBase('')).toBe('/');
    expect(normalizeInviteBase('/')).toBe('/');
    expect(buildInviteUrl('tok 1', '/nuxtui/')).toBe('/nuxtui/invite/tok%201');
    expect(buildInviteUrl('tok-1', '/nuxtui')).toBe('/nuxtui/invite/tok-1');
    expect(buildInviteUrl('tok-1', '/')).toBe('/invite/tok-1');
    expect(buildInviteUrl('tok-1', '')).toBe('/invite/tok-1');
  });

  it('reveals an invitation once and rejects missing tokens inline', () => {
    const missing = revealFromInvitation('One-time invitation link', { expires_at: 1, token: '' }, 'bob');
    expect(missing).toEqual({
      ok: false,
      error: 'One-time invitation link: the server did not return an invitation token.',
    });
    expect(revealFromInvitation('Link', null, 'bob')).toEqual({
      ok: false,
      error: 'Link: the server did not return an invitation token.',
    });
    const ok = revealFromInvitation(
      'One-time invitation link',
      { expires_at: 12345, token: 'tok-1' },
      '',
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.reveal).toEqual({
        title: 'One-time invitation link',
        url: buildInviteUrl('tok-1'),
        username: 'invited user',
        expiresAt: 12345,
      });
    }
  });

  it('derives account state tags from active/password flags', () => {
    expect(accountStateTags({ active: false, has_password: false })).toEqual([
      { key: 'pending-invite', label: 'invitation pending', color: 'warning' },
    ]);
    expect(accountStateTags({ active: false, has_password: true })).toEqual([
      { key: 'inactive', label: 'inactive', color: 'neutral' },
    ]);
    expect(accountStateTags({ active: true, has_password: true })).toEqual([
      { key: 'active', label: 'active', color: 'success' },
    ]);
  });

  it('wraps invitation eligibility with actor-password and account-state reasons', () => {
    const eligible = { active: false, has_password: false };
    expect(canIssueInvitation(eligible, true)).toBe(true);
    expect(canIssueInvitation(eligible, false)).toBe(false);
    // Invites have no actor_password path: unknown actor state stays gated.
    expect(canIssueInvitation(eligible, null)).toBe(false);
    expect(canIssueInvitation(eligible, undefined)).toBe(false);
    expect(inviteDisabledReason(eligible, true)).toBeNull();
    expect(inviteDisabledReason(eligible, false)).toBe(
      'Set your admin password before issuing invitations',
    );
    expect(inviteDisabledReason(eligible, null)).toBe(
      'Set your admin password before issuing invitations',
    );
    expect(inviteDisabledReason({ active: true, has_password: false }, false)).toBe(
      'Account must be inactive until invitation acceptance',
    );
    expect(inviteDisabledReason({ active: false, has_password: true }, true)).toBe(
      'Account already has a password',
    );
    expect(inviteDisabledReason({ active: true, has_password: true }, true)).toBe(
      'Account already has a password',
    );
    expect(inviteConfirmMessage('bob')).toBe(
      'Issue an invitation link for bob? Any previous unused invitation for this account stops working; the new link is shown once. Accepting activates the account with the new password.',
    );
  });

  it('derives actor-password field visibility and requirement for known and unknown actors', () => {
    // Known passworded actor: no field, never required.
    expect(actorPasswordFieldVisible(true)).toBe(false);
    expect(actorPasswordRequired(true)).toBe(false);
    // Known passwordless actor: field shown and locally required.
    expect(actorPasswordFieldVisible(false)).toBe(true);
    expect(actorPasswordRequired(false)).toBe(true);
    // Unknown actor: field shown but optional (server authoritative).
    expect(actorPasswordFieldVisible(null)).toBe(true);
    expect(actorPasswordFieldVisible(undefined)).toBe(true);
    expect(actorPasswordRequired(null)).toBe(false);
    expect(actorPasswordRequired(undefined)).toBe(false);
    expect(actorPasswordHelp(true)).toContain('Set your admin password to add a user');
    expect(actorPasswordHelp(false)).toContain('Required if your account has no password');
  });
});

describe('admin-core create/edit/reset/delete rules', () => {
  it('validates create account active vs invite flows and actor password policy', () => {
    expect(validateCreateAccount(createForm({ username: '   ' }), false)).toBe(
      'Username is required',
    );
    expect(validateCreateAccount(createForm({ password: '' }), false)).toBe(
      'Password is required for an active account',
    );
    expect(validateCreateAccount(createForm({ password: 'short' }), false)).toBe(
      'Password must be at least 8 characters.',
    );
    expect(validateCreateAccount(createForm({ invite: true, password: '' }), false)).toBeNull();
    // Invited accounts ignore a leftover password field value.
    expect(validateCreateAccount(createForm({ invite: true, password: 'ignored' }), false)).toBeNull();
    // Known passwordless actor requires actor_password with the minimum length.
    expect(validateCreateAccount(createForm({ actor_password: '' }), true)).toBe(
      'Set your admin password to add a user',
    );
    expect(validateCreateAccount(createForm({ actor_password: 'short' }), true)).toBe(
      'Admin password must be at least 8 characters.',
    );
    expect(validateCreateAccount(createForm({ actor_password: 'localpass1' }), true)).toBeNull();
    expect(validateCreateAccount(createForm(), true)).toBe('Set your admin password to add a user');
    // Unknown actor: empty is allowed (server authoritative), non-empty still validates length.
    expect(validateCreateAccount(createForm({ actor_password: '' }), false)).toBeNull();
    expect(validateCreateAccount(createForm({ actor_password: 'short' }), false)).toBe(
      'Admin password must be at least 8 characters.',
    );
    expect(validateCreateAccount(createForm({ actor_password: 'localpass1' }), false)).toBeNull();
  });

  it('builds create payloads: active password, invite flag, actor_password only when non-empty', () => {
    expect(buildCreateAccountBody(createForm({ username: ' bob ' }))).toEqual({
      username: 'bob',
      is_admin: false,
      password: 'bobpass123',
    });
    expect(
      buildCreateAccountBody(
        createForm({ username: 'bob', password: 'bobpass123', actor_password: 'localpass1' }),
      ),
    ).toEqual({
      username: 'bob',
      is_admin: false,
      password: 'bobpass123',
      actor_password: 'localpass1',
    });
    expect(
      buildCreateAccountBody(
        createForm({ username: 'carol', invite: true, password: 'ignored', actor_password: '' }),
      ),
    ).toEqual({ username: 'carol', is_admin: false, invite: true });
    expect(
      buildCreateAccountBody(
        createForm({ username: 'carol', invite: true, is_admin: true, password: '', actor_password: 'localpass9' }),
      ),
    ).toEqual({
      username: 'carol',
      is_admin: true,
      invite: true,
      actor_password: 'localpass9',
    });
  });

  it('validates edit and omits self role/active while including changed fields', () => {
    const target = account('acc-2', 'bob', { active: false, is_admin: false, has_password: false });
    expect(validateEditAccount({ display_name: '', note: '', active: true, is_admin: false, username: '  ' })).toBe(
      'Username is required',
    );

    // Self: role/active always omitted, username included only when changed.
    expect(
      buildUpdateAccountBody(
        { ...target, id: 'acc-1', username: 'admin', active: true, is_admin: true, revision: 7 },
        { display_name: '', note: '', active: false, is_admin: false, username: 'root' },
        true,
      ),
    ).toEqual({ expected_revision: 7, username: 'root' });
    expect(
      buildUpdateAccountBody(
        { ...target, id: 'acc-1', username: 'admin', active: true, is_admin: true, revision: 7 },
        { display_name: '', note: '', active: false, is_admin: false, username: 'admin' },
        true,
      ),
    ).toEqual({ expected_revision: 7 });

    // Non-self: only changed fields.
    expect(
      buildUpdateAccountBody(target, { display_name: '', note: '', active: true, is_admin: true, username: 'bobby' }, false),
    ).toEqual({
      expected_revision: 4,
      username: 'bobby',
      is_admin: true,
      active: true,
    });
    expect(
      buildUpdateAccountBody(target, { display_name: '', note: '', active: false, is_admin: false, username: 'bob' }, false),
    ).toEqual({ expected_revision: 4 });
  });

  it('validates reset password and builds the CAS payload', () => {
    expect(validateResetPassword('')).toBe('Password must not be empty');
    expect(validateResetPassword('short')).toBe('Password must be at least 8 characters.');
    expect(validateResetPassword('longenough')).toBeNull();
    expect(buildResetPasswordBody({ revision: 9 }, 'newpass123')).toEqual({
      expected_revision: 9,
      password: 'newpass123',
    });
    expect(resetPasswordFeedback('bob')).toBe(
      'Password reset for bob; all sessions for that account were revoked.',
    );
  });

  it('guards and builds clear password payloads with sole-account and password checks', () => {
    const sole = account('acc-admin', 'admin', { has_password: true, is_admin: true });
    const other = account('acc-bob', 'bob');
    // Sole account with a password is clearable.
    expect(clearPasswordBlockedReason(sole, [sole])).toBeNull();
    expect(canClearAccountPassword(sole, [sole])).toBe(true);
    expect(buildClearPasswordBody(sole)).toEqual({
      expected_revision: sole.revision,
      clear_password: true,
    });
    // Multiple accounts block first (server guard order).
    expect(clearPasswordBlockedReason(sole, [sole, other])).toBe(
      'Remove all other users before clearing the password',
    );
    expect(canClearAccountPassword(sole, [sole, other])).toBe(false);
    expect(clearPasswordBlockedReason({ has_password: false }, [sole, other])).toBe(
      'Remove all other users before clearing the password',
    );
    // Sole passwordless account cannot clear again.
    expect(clearPasswordBlockedReason({ has_password: false }, [sole])).toBe(
      'Account has no password',
    );
    expect(clearPasswordConfirmMessage(sole)).toBe(
      'Clear the password for "admin"? Allowed only while it is the only account; the current session stays signed in and this machine then signs in automatically with sign out hidden.',
    );
    expect(clearPasswordFeedback('admin')).toBe(
      'Password cleared for admin; this machine signs in automatically while it is the sole account and sign out is hidden.',
    );
  });

  it('blocks self and last-active-admin deletes with server-equivalent reasons', () => {
    const self = account('acc-1', 'admin', { is_admin: true });
    const other = account('acc-2', 'carol', { is_admin: true });
    const users = [self, other];
    expect(deleteAccountBlockedReason(self, 'acc-1', users)).toBe(
      'cannot delete your own account; another admin must delete it',
    );
    expect(canDeleteAccount(self, 'acc-1', users)).toBe(false);
    expect(deleteAccountBlockedReason(other, 'acc-1', users)).toBeNull();
    expect(canDeleteAccount(other, 'acc-1', users)).toBe(true);

    const lastAdmin = account('acc-3', 'last', { is_admin: true });
    expect(
      deleteAccountBlockedReason(lastAdmin, 'acc-1', [self, lastAdmin]),
    ).toBeNull();
    expect(
      deleteAccountBlockedReason(lastAdmin, 'acc-99', [other, lastAdmin]),
    ).toBeNull();
    // No other active admin in the list: guard fires.
    expect(
      deleteAccountBlockedReason(
        lastAdmin,
        'acc-99',
        [account('acc-4', 'inactive', { active: false, is_admin: true }), lastAdmin],
      ),
    ).toBe('cannot delete the last active admin');
    // Non-admin/ inactive targets are never last-active-admin guarded.
    expect(
      deleteAccountBlockedReason(account('acc-5', 'bob'), 'acc-1', [account('acc-5', 'bob')]),
    ).toBeNull();
    expect(deleteAccountConfirmMessage({ id: 'acc-2', username: 'bob' })).toBe(
      'Delete account "bob" (acc-2)? Its sessions and pending invitations are removed; this cannot be undone. You cannot delete your own account or the last active administrator.',
    );
    expect(accountDeletedFeedback('bob')).toBe('Account bob deleted.');
    expect(accountUpdatedFeedback('bob')).toBe('Account bob updated.');
    expect(createAccountFeedback('bob', true)).toBe(
      'Account bob created as pending invitation (inactive until it sets a password).',
    );
    expect(createAccountFeedback('bob', false)).toBe('Account bob created with a password.');
    expect(invitationIssuedFeedback('bob')).toBe('Invitation issued for bob.');
  });
});

describe('admin-core audit normalization', () => {
  it('trims account ids and validates the limit as a non-negative whole number', () => {
    expect(normalizeAuditQuery({ account_id: '  acc-1  ', limit: ' 25 ' })).toEqual({
      ok: true,
      params: { account_id: 'acc-1', limit: 25 },
    });
    expect(normalizeAuditQuery({ account_id: '   ', limit: '' })).toEqual({
      ok: true,
      params: undefined,
    });
    expect(normalizeAuditQuery({ account_id: '', limit: '  ' })).toEqual({
      ok: true,
      params: undefined,
    });
    expect(normalizeAuditQuery({ account_id: 'acc-1' })).toEqual({
      ok: true,
      params: { account_id: 'acc-1' },
    });
    expect(normalizeAuditQuery({ limit: '10' })).toEqual({
      ok: true,
      params: { limit: 10 },
    });
    // Server accepts 0 (treated as the default cap); UI forwards it.
    expect(parseAuditLimit('0')).toEqual({ ok: true, value: 0 });
    expect(parseAuditLimit(0)).toEqual({ ok: true, value: 0 });
    expect(normalizeAuditQuery({ account_id: ' acc-1 ', limit: '0' })).toEqual({
      ok: true,
      params: { account_id: 'acc-1', limit: 0 },
    });
    for (const bad of ['-1', '-3', '1.5', 'abc', 'NaN']) {
      expect(parseAuditLimit(bad), bad).toEqual({
        ok: false,
        error: 'Limit must be a non-negative whole number',
      });
      expect(normalizeAuditQuery({ account_id: ' acc-1 ', limit: bad }), bad).toEqual({
        ok: false,
        error: 'Limit must be a non-negative whole number',
      });
    }
    expect(parseAuditLimit(null)).toEqual({ ok: true, value: undefined });
    expect(parseAuditLimit(12)).toEqual({ ok: true, value: 12 });
  });

  it('formats audit detail compactly and timestamps with n/a fallback', () => {
    expect(formatAuditDetail({ a: 1, name: 'backup-1' })).toBe('{"a":1,"name":"backup-1"}');
    expect(formatAuditDetail(null)).toBe('{}');
    expect(formatAuditDetail(undefined)).toBe('{}');
    expect(timestampLabel(0)).toBe('n/a');
    expect(timestampLabel(1760000000000)).not.toBe('n/a');
  });
});

describe('admin-core other accounts', () => {
  it('sends a changed display name and note, and names accounts by username', () => {
    const target = account('acc-2', 'bob', { display_name: 'Bob', note: '' });
    const form = { username: 'bob', display_name: ' Robert ', note: ' night shift ', is_admin: false, active: true };
    expect(buildUpdateAccountBody(target, form, false)).toMatchObject({
      display_name: 'Robert',
      note: 'night shift',
    });
    expect(accountName([target], 'acc-2')).toBe('bob');
    expect(accountName(null, 'acc-9')).toBe('acc-9');
  });
});
