// Pure derived-auth helpers shared by stores, auth/settings views, and tests.
// The server is authoritative: mode, login_required, auto_login, and
// user_count are derived from account rows, never configured. This module is
// the single owner so stores import it directly (stores never import app/).

export type AuthMode = 'single' | 'multi';

/** Default server policy minimum; UX validation only (server is authoritative). */
export const PASSWORD_MIN_LENGTH = 8;

export interface AuthStatusLike {
  mode?: string | null;
  has_accounts?: boolean | null;
  user_count?: number | null;
  login_required?: boolean | null;
  auto_login?: boolean | null;
  setup_allowed?: boolean | null;
  authenticated?: boolean | null;
}

export interface DerivedAuthSummary {
  mode?: string | null;
  userCount?: number | null;
  loginRequired?: boolean | null;
  autoLogin?: boolean | null;
}

export function normalizeAuthMode(raw: unknown): AuthMode {
  return raw === 'multi' ? 'multi' : 'single';
}

export function authModeLabel(raw: unknown): string {
  return normalizeAuthMode(raw) === 'multi' ? 'Multi-user' : 'Single-user';
}

/** Account row count from a derived status payload (clamped to non-negative int). */
export function userCountOf(status: AuthStatusLike | null | undefined): number {
  const count = status?.user_count;
  return typeof count === 'number' && Number.isFinite(count) && count > 0
    ? Math.floor(count)
    : 0;
}

/** Login is required when more than one account exists or the sole account has a password. */
export function loginRequiredOf(status: AuthStatusLike | null | undefined): boolean {
  if (typeof status?.login_required === 'boolean') return status.login_required;
  return userCountOf(status) > 1;
}

/** Auto-login applies only to a sole active passwordless admin. */
export function autoLoginOf(status: AuthStatusLike | null | undefined): boolean {
  return status?.auto_login === true;
}

/**
 * Sign-out is hidden only while the installation auto-enters a passwordless
 * single admin (no password to sign out of). Passworded or multi-user installs
 * show the normal sign-out action.
 */
export function logoutAvailable(
  status: AuthStatusLike | null | undefined,
  hasPassword?: boolean | null,
): boolean {
  if (!status) return hasPassword !== false;
  if (loginRequiredOf(status)) return true;
  if (status.auto_login === true) return false;
  if (typeof status.auto_login === 'boolean' || typeof status.login_required === 'boolean') {
    return true;
  }
  return hasPassword !== false;
}

/** Concise derived-auth label for account/profile/system/debug summaries. */
export function derivedAuthSummary(auth: DerivedAuthSummary | null | undefined): string {
  if (!auth) return 'Auth status unavailable';
  const count =
    typeof auth.userCount === 'number' && Number.isFinite(auth.userCount) && auth.userCount > 0
      ? Math.floor(auth.userCount)
      : 0;
  if (count === 0) return 'No accounts yet';
  if (count > 1) return `${count} users - login required`;
  if (auth.loginRequired === true) return 'Single user - login required';
  if (auth.autoLogin === true) return 'Single user - auto-login on this machine';
  return 'Single user';
}

/** Removing a password is allowed only while the account is the sole row. */
export function canClearPassword(userCount: number | null | undefined): boolean {
  return userCount === 1;
}

/** The actor cannot change their own role/activation or delete themselves. */
export function isSelfAccount(
  account: { id: string } | null | undefined,
  actorId: string | null | undefined,
): boolean {
  return Boolean(account && actorId && account.id === actorId);
}

/**
 * Show the actor-password field whenever the actor is not known to have a
 * password (unknown/null and false both show it). Unknown means the local
 * account row is not loaded yet; the server remains authoritative.
 */
export function actorPasswordFieldVisible(
  actorHasPassword: boolean | null | undefined,
): boolean {
  return actorHasPassword !== true;
}

/**
 * Adding an account row requires actor_password locally only while the acting
 * admin is known to have no password; unknown actor state leaves the field
 * optional so the server decides. Passworded actors must send none.
 */
export function actorPasswordRequired(actorHasPassword: boolean | null | undefined): boolean {
  return actorHasPassword === false;
}

/** Invitations target inactive passwordless accounts pending acceptance. */
export function invitationEligible(account: {
  active: boolean;
  has_password: boolean;
}): boolean {
  return !account.active && !account.has_password;
}

export function passwordLengthError(
  password: string,
  minLength: number = PASSWORD_MIN_LENGTH,
): string | null {
  if (password.length < minLength) {
    return `Password must be at least ${minLength} characters.`;
  }
  return null;
}
