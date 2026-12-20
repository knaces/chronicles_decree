import { describe, expect, it } from 'vitest';
import {
  buildPasswordChangeBody,
  buildResetProfileMessage,
  buildRevokeOthersMessage,
  buildRevokeSessionMessage,
  INITIAL_PASSWORD_FEEDBACK,
  isCurrentSession,
  otherSessionsCount,
  passwordSuccessFeedback,
  revokeOthersFeedback,
  sessionLabel,
  UPDATED_PASSWORD_FEEDBACK,
  validateClearPassword,
  validatePasswordForm,
} from '../account/account-helpers';

describe('account password helpers', () => {
  it('validates passworded forms: current required, min length, match, and differs from current', () => {
    expect(
      validatePasswordForm({ passwordless: false, current: '', next: 'newpass1', confirm: 'newpass1' }),
    ).toBe('Enter your current password');
    expect(
      validatePasswordForm({ passwordless: false, current: 'oldpass1', next: '', confirm: '' }),
    ).toBe('Enter a new password');
    expect(
      validatePasswordForm({ passwordless: false, current: 'oldpass1', next: 'short', confirm: 'short' }),
    ).toBe('Password must be at least 8 characters.');
    expect(
      validatePasswordForm({ passwordless: false, current: 'oldpass1', next: 'newpass1', confirm: 'newpass2' }),
    ).toBe('New password and confirmation do not match');
    expect(
      validatePasswordForm({ passwordless: false, current: 'oldpass1', next: 'oldpass1', confirm: 'oldpass1' }),
    ).toBe('New password must differ from the current password');
    expect(
      validatePasswordForm({ passwordless: false, current: 'oldpass1', next: 'newpass1', confirm: 'newpass1' }),
    ).toBeNull();
  });

  it('validates passwordless initial set without a current password or current-difference rule', () => {
    expect(
      validatePasswordForm({ passwordless: true, current: '', next: '', confirm: '' }),
    ).toBe('Enter a new password');
    expect(
      validatePasswordForm({ passwordless: true, current: '', next: 'short', confirm: 'short' }),
    ).toBe('Password must be at least 8 characters.');
    expect(
      validatePasswordForm({ passwordless: true, current: '', next: 'newpass1', confirm: 'newpass2' }),
    ).toBe('New password and confirmation do not match');
    expect(
      validatePasswordForm({ passwordless: true, current: '', next: 'newpass1', confirm: 'newpass1' }),
    ).toBeNull();
  });

  it('builds the strict change-password body with an empty current password for initial set', () => {
    expect(buildPasswordChangeBody(true, 'ignored', 'newpass1')).toEqual({
      current_password: '',
      new_password: 'newpass1',
    });
    expect(buildPasswordChangeBody(false, 'oldpass1', 'newpass1')).toEqual({
      current_password: 'oldpass1',
      new_password: 'newpass1',
    });
    expect(passwordSuccessFeedback(true)).toBe(INITIAL_PASSWORD_FEEDBACK);
    expect(passwordSuccessFeedback(false)).toBe(UPDATED_PASSWORD_FEEDBACK);
    expect(INITIAL_PASSWORD_FEEDBACK).toContain('All session families were revoked');
    expect(UPDATED_PASSWORD_FEEDBACK).toContain('sign in again with the new password');
  });

  it('requires the current password before clearing it', () => {
    expect(validateClearPassword('')).toBe('Enter your current password');
    expect(validateClearPassword('oldpass1')).toBeNull();
  });
});

describe('account session helpers', () => {
  it('detects the current session by the current flag or the current family id fallback', () => {
    expect(isCurrentSession({ id: 's1', current: true }, null)).toBe(true);
    expect(isCurrentSession({ id: 's1', current: false }, 's1')).toBe(true);
    expect(isCurrentSession({ id: 's1', current: false }, 's2')).toBe(false);
    expect(isCurrentSession({ id: 's1', current: false }, null)).toBe(false);
    expect(isCurrentSession({ id: 's1', current: false }, '')).toBe(false);
  });

  it('labels sessions by device id and falls back to the family id', () => {
    expect(sessionLabel({ id: 's1', device_id: 'dev-abc' })).toBe('Device dev-abc');
    expect(sessionLabel({ id: 's1', device_id: '' })).toBe('s1');
    expect(buildRevokeSessionMessage({ id: 's1', device_id: 'dev-abc' })).toBe(
      'Revoke session "Device dev-abc"? That device is signed out immediately and must authenticate again.',
    );
    expect(buildRevokeSessionMessage({ id: 's1', device_id: '' })).toContain('Revoke session "s1"?');
  });

  it('counts other sessions and pluralizes revoke-others copy', () => {
    const sessions = [
      { id: 's1', current: true },
      { id: 's2', current: false },
      { id: 's3', current: false },
    ];
    expect(otherSessionsCount(sessions, 's1')).toBe(2);
    expect(otherSessionsCount([{ id: 's1', current: false }], 's1')).toBe(0);
    expect(otherSessionsCount([{ id: 's1', current: true }], null)).toBe(0);
    expect(buildRevokeOthersMessage(1)).toBe(
      'Revoke 1 other session? Every other device is signed out immediately; this session stays active.',
    );
    expect(buildRevokeOthersMessage(2)).toBe(
      'Revoke 2 other sessions? Every other device is signed out immediately; this session stays active.',
    );
    expect(revokeOthersFeedback(1)).toBe('Revoked 1 other session.');
    expect(revokeOthersFeedback(3)).toBe('Revoked 3 other sessions.');
  });
});

describe('account profile reset confirm copy', () => {
  const basePhrases = [
    'profile config overrides, guided overrides, and seeded defaults',
    'libraries: universes, characters, lorebooks, promptbook entries, and quick replies',
    'compression, image, scroll, and queue settings',
    'UI-state preferences',
    'Account credentials are unaffected',
  ];

  it('keeps connections and secrets by default and omits them from deleted content', () => {
    const message = buildResetProfileMessage(true, true);
    for (const phrase of basePhrases) expect(message).toContain(phrase);
    expect(message).toContain('API connections and connection roles are kept');
    expect(message).toContain('API secrets are kept');
    expect(message).not.toContain('all API connections and connection role assignments');
    expect(message).not.toContain('all API secrets and their API references');
    expect(message).not.toContain('Connections and secrets are cleared.');
  });

  it('adds each credential group to the deleted list when its keep flag is off', () => {
    const keepSecretsOnly = buildResetProfileMessage(false, true);
    expect(keepSecretsOnly).toContain('- all API connections and connection role assignments');
    expect(keepSecretsOnly).not.toContain('all API secrets and their API references');
    expect(keepSecretsOnly).not.toContain('API connections and connection roles are kept');
    expect(keepSecretsOnly).toContain('API secrets are kept');
    expect(keepSecretsOnly).toContain('Account credentials are unaffected');

    const keepConnectionsOnly = buildResetProfileMessage(true, false);
    expect(keepConnectionsOnly).not.toContain('all API connections and connection role assignments');
    expect(keepConnectionsOnly).toContain('- all API secrets and their API references');
    expect(keepConnectionsOnly).toContain('API connections and connection roles are kept');
    expect(keepConnectionsOnly).not.toContain('API secrets are kept');
    expect(keepConnectionsOnly).toContain('Account credentials are unaffected');

    const dropBoth = buildResetProfileMessage(false, false);
    expect(dropBoth).toContain('- all API connections and connection role assignments');
    expect(dropBoth).toContain('- all API secrets and their API references');
    expect(dropBoth).toContain('Connections and secrets are cleared.');
    expect(dropBoth).toContain('Account credentials are unaffected');
  });
});
