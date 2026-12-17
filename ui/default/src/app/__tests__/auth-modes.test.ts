import { describe, expect, it } from 'vitest';
import type { Account } from '@/contracts/wire.generated';
import {
  authModeLabel,
  inviteAllowed,
  isDesignatedSingleAccount,
  logoutAvailable,
  normalizeAuthMode,
  setupRequiresPassword,
  singleToMultiRemediation,
  systemModeTransition,
} from '../auth-modes';

function account(overrides: Partial<Account>): Account {
  return {
    id: 'acc:1',
    username: 'admin',
    is_admin: true,
    active: true,
    has_password: true,
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
  };
}

describe('auth modes helpers', () => {
  it('normalizes mode and labels single/multi', () => {
    expect(normalizeAuthMode('multi')).toBe('multi');
    expect(normalizeAuthMode('single')).toBe('single');
    expect(normalizeAuthMode(undefined)).toBe('single');
    expect(authModeLabel('single')).toBe('Single-user mode');
    expect(authModeLabel('multi')).toBe('Multi-user mode');
  });

  it('shows password fields only for multi setup (single setup is username-only)', () => {
    expect(setupRequiresPassword('single')).toBe(false);
    expect(setupRequiresPassword('multi')).toBe(true);
    expect(setupRequiresPassword(undefined)).toBe(false);
  });

  it('hides logout only for a passwordless single-mode account (auto re-enter)', () => {
    expect(logoutAvailable('single', false)).toBe(false);
    expect(logoutAvailable('single', true)).toBe(true);
    expect(logoutAvailable('single', undefined)).toBe(true);
    expect(logoutAvailable('multi', false)).toBe(true);
  });

  it('recognizes the designated single-mode account and gates invitations', () => {
    expect(isDesignatedSingleAccount('single', 'acc:1', 'acc:1')).toBe(true);
    expect(isDesignatedSingleAccount('single', 'acc:2', 'acc:1')).toBe(false);
    expect(isDesignatedSingleAccount('multi', 'acc:1', 'acc:1')).toBe(false);
    expect(inviteAllowed('multi', 'acc:2', '')).toBe(true);
    expect(inviteAllowed('single', 'acc:1', 'acc:1')).toBe(true);
    expect(inviteAllowed('single', 'acc:2', 'acc:1')).toBe(false);
  });

  it('lists active passwordless accounts as multi-switch remediation', () => {
    const accounts = [
      account({ id: 'acc:1', username: 'admin', has_password: false }),
      account({ id: 'acc:2', username: 'bob', has_password: true }),
      account({ id: 'acc:3', username: 'inactive', active: false, has_password: false }),
      account({ id: 'acc:4', username: 'pending', has_password: false }),
    ];
    const remediation = singleToMultiRemediation(accounts);
    expect(remediation.requiresPasswords).toBe(true);
    expect(remediation.passwordless.map((entry) => entry.username)).toEqual(['admin', 'pending']);
    expect(singleToMultiRemediation([account({ has_password: true })]).requiresPasswords).toBe(false);
  });

  it('classifies only actual mode changes', () => {
    expect(systemModeTransition('single', 'single')).toBe('none');
    expect(systemModeTransition('multi', 'multi')).toBe('none');
    expect(systemModeTransition('multi', 'single')).toBe('to-single');
    expect(systemModeTransition('single', 'multi')).toBe('to-multi');
  });
});
