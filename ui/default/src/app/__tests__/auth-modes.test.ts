import { describe, expect, it } from 'vitest';
import {
  PASSWORD_MIN_LENGTH,
  actorPasswordRequired,
  authModeLabel,
  autoLoginOf,
  canClearPassword,
  derivedAuthSummary,
  invitationEligible,
  isSelfAccount,
  loginRequiredOf,
  logoutAvailable,
  normalizeAuthMode,
  passwordLengthError,
  userCountOf,
} from '../auth-modes';

describe('derived auth helpers', () => {
  it('normalizes mode and labels single/multi without a configured mode', () => {
    expect(normalizeAuthMode('multi')).toBe('multi');
    expect(normalizeAuthMode('single')).toBe('single');
    expect(normalizeAuthMode(undefined)).toBe('single');
    expect(authModeLabel('single')).toBe('Single-user');
    expect(authModeLabel('multi')).toBe('Multi-user');
  });

  it('derives user count, loginRequired, and autoLogin from AuthStatusResponse fields', () => {
    const empty = {
      mode: 'single',
      has_accounts: false,
      user_count: 0,
      login_required: false,
      auto_login: false,
      setup_allowed: true,
      authenticated: false,
    };
    expect(userCountOf(empty)).toBe(0);
    expect(loginRequiredOf(empty)).toBe(false);
    expect(autoLoginOf(empty)).toBe(false);

    const passwordlessSole = {
      ...empty,
      has_accounts: true,
      user_count: 1,
      login_required: false,
      auto_login: true,
      authenticated: true,
    };
    expect(userCountOf(passwordlessSole)).toBe(1);
    expect(loginRequiredOf(passwordlessSole)).toBe(false);
    expect(autoLoginOf(passwordlessSole)).toBe(true);

    const passwordedSole = {
      ...empty,
      has_accounts: true,
      user_count: 1,
      login_required: true,
      auto_login: false,
    };
    expect(loginRequiredOf(passwordedSole)).toBe(true);
    expect(autoLoginOf(passwordedSole)).toBe(false);

    const multi = {
      ...empty,
      mode: 'multi',
      has_accounts: true,
      user_count: 3,
      login_required: true,
      auto_login: false,
    };
    expect(userCountOf(multi)).toBe(3);
    expect(loginRequiredOf(multi)).toBe(true);
    expect(autoLoginOf(multi)).toBe(false);

    // Missing status falls back to zero/false.
    expect(userCountOf(null)).toBe(0);
    expect(loginRequiredOf(undefined)).toBe(false);
    expect(autoLoginOf(null)).toBe(false);
  });

  it('hides logout only for a passwordless single-user auto-login status', () => {
    expect(logoutAvailable({ login_required: false, auto_login: true }, false)).toBe(false);
    expect(logoutAvailable({ login_required: true, auto_login: false }, true)).toBe(true);
    expect(logoutAvailable({ login_required: false, auto_login: false }, true)).toBe(true);
    expect(logoutAvailable({ login_required: true, auto_login: false }, false)).toBe(true);
    expect(logoutAvailable(null, true)).toBe(true);
    expect(logoutAvailable(null, false)).toBe(false);
  });

  it('summarizes derived auth state for status readouts', () => {
    expect(
      derivedAuthSummary({ mode: 'single', userCount: 0, loginRequired: false, autoLogin: false }),
    ).toBe('No accounts yet');
    expect(
      derivedAuthSummary({ mode: 'single', userCount: 1, loginRequired: false, autoLogin: true }),
    ).toBe('Single user - auto-login on this machine');
    expect(
      derivedAuthSummary({ mode: 'single', userCount: 1, loginRequired: true, autoLogin: false }),
    ).toBe('Single user - login required');
    expect(
      derivedAuthSummary({ mode: 'multi', userCount: 4, loginRequired: true, autoLogin: false }),
    ).toBe('4 users - login required');
    expect(derivedAuthSummary(null)).toBe('Auth status unavailable');
  });

  it('allows password removal only for the sole account and guards self-managed rows', () => {
    expect(canClearPassword(1)).toBe(true);
    expect(canClearPassword(2)).toBe(false);
    expect(canClearPassword(0)).toBe(false);
    expect(canClearPassword(undefined)).toBe(false);

    expect(isSelfAccount({ id: 'acc:1' }, 'acc:1')).toBe(true);
    expect(isSelfAccount({ id: 'acc:2' }, 'acc:1')).toBe(false);
    expect(isSelfAccount(null, 'acc:1')).toBe(false);

    expect(actorPasswordRequired(false)).toBe(true);
    expect(actorPasswordRequired(true)).toBe(false);
    expect(actorPasswordRequired(undefined)).toBe(false);
  });

  it('gates invitations to inactive passwordless accounts and validates new passwords', () => {
    expect(invitationEligible({ active: false, has_password: false })).toBe(true);
    expect(invitationEligible({ active: false, has_password: true })).toBe(false);
    expect(invitationEligible({ active: true, has_password: false })).toBe(false);
    expect(invitationEligible({ active: true, has_password: true })).toBe(false);

    expect(passwordLengthError('short')).toContain(String(PASSWORD_MIN_LENGTH));
    expect(passwordLengthError('longenough')).toBeNull();
    expect(passwordLengthError('short', 5)).toBeNull();
  });
});
