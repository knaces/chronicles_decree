import type { Account } from '@/contracts/wire.generated';

// Pure auth-mode rules shared by auth/settings views and tests. The server is
// authoritative; these helpers only drive labels, gating, and UX validation.

export type AuthMode = 'single' | 'multi';

export function normalizeAuthMode(raw: unknown): AuthMode {
  return raw === 'multi' ? 'multi' : 'single';
}

export function authModeLabel(raw: unknown): string {
  return normalizeAuthMode(raw) === 'multi' ? 'Multi-user mode' : 'Single-user mode';
}

/** Single mode setup is username-only; multi setup requires a password. */
export function setupRequiresPassword(raw: unknown): boolean {
  return normalizeAuthMode(raw) === 'multi';
}

/**
 * Passwordless single-mode admin sessions re-enter automatically on loopback,
 * so sign-out is hidden while no password is set. Passworded single admins and
 * multi mode use the normal sign-out action.
 */
export function logoutAvailable(rawMode: unknown, hasPassword: boolean | null | undefined): boolean {
  if (normalizeAuthMode(rawMode) !== 'single') return true;
  return hasPassword !== false;
}

export function isDesignatedSingleAccount(
  rawMode: unknown,
  accountId: string | null | undefined,
  singleAccountId: string | null | undefined,
): boolean {
  if (normalizeAuthMode(rawMode) !== 'single') return false;
  return typeof accountId === 'string' && accountId.length > 0 && accountId === singleAccountId;
}

/** In single mode only the designated admin may be invited; multi allows all. */
export function inviteAllowed(
  rawMode: unknown,
  accountId: string | null | undefined,
  singleAccountId: string | null | undefined,
): boolean {
  return normalizeAuthMode(rawMode) === 'multi' || isDesignatedSingleAccount(rawMode, accountId, singleAccountId);
}

export interface SingleToMultiRemediation {
  passwordless: Account[];
  requiresPasswords: boolean;
}

/** Remediation list for a rejected single -> multi switch. */
export function singleToMultiRemediation(accounts: readonly Account[]): SingleToMultiRemediation {
  const passwordless = accounts.filter((account) => account.active && !account.has_password);
  return { passwordless, requiresPasswords: passwordless.length > 0 };
}

export type SystemModeTransition = 'none' | 'to-multi' | 'to-single';

export function systemModeTransition(fromRaw: unknown, toRaw: unknown): SystemModeTransition {
  const from = normalizeAuthMode(fromRaw);
  const to = normalizeAuthMode(toRaw);
  if (from === to) return 'none';
  return to === 'single' ? 'to-single' : 'to-multi';
}
