// Pure helpers for the admin Backup, Users, and Audit sections. No Vue or
// store runtime imports (only pure auth helpers and type-only contracts) so
// the rules run in Node unit tests.
import type {
  Account,
  Backup,
  BackupDetailResponse,
  CreateAccountRequestStrict,
  InvitationResponse,
  Manifest,
  PendingRestore,
  UpdateAccountRequestStrict,
} from '@/contracts/wire.generated';
import {
  PASSWORD_MIN_LENGTH,
  invitationEligible,
  isSelfAccount,
  passwordLengthError,
} from '@/stores/auth-modes';
import { formatTimestamp } from '@/components/chat/helpers';

// --- Shared labels -----------------------------------------------------------

/** Display timestamp or `n/a` when the server timestamp is absent/invalid. */
export function timestampLabel(ms: number | null | undefined): string {
  return formatTimestamp(ms) || 'n/a';
}

// --- Backups -----------------------------------------------------------------

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'n/a';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`;
}

/** Restore banner copy for the store-backed pending restore (null = none). */
export function describeRestoreStatus(pending: PendingRestore | null | undefined): string {
  if (!pending) return 'No restore staged.';
  const parts = [`Restore of backup ${pending.source || '(unknown)'} is staged`];
  if (
    typeof pending.created_at === 'number' &&
    Number.isFinite(pending.created_at) &&
    pending.created_at > 0
  ) {
    parts.push(`prepared ${timestampLabel(pending.created_at)}`);
  }
  return `${parts.join(', ')}. Apply it now, or it is applied at the next server start.`;
}

export function restoreStageState(
  pending: PendingRestore | null | undefined,
): 'none' | 'staged' {
  return pending ? 'staged' : 'none';
}

/** True when the pending restore was staged from this backup name. */
export function isPendingRestoreSource(
  pending: PendingRestore | null | undefined,
  backupName: string,
): boolean {
  return Boolean(pending && pending.source && pending.source === backupName);
}

export interface ManifestFileRow {
  path: string;
  size: string;
  sha256: string;
}

function extractManifest(
  detailOrManifest: BackupDetailResponse | Manifest | null | undefined,
): Manifest | null | undefined {
  if (!detailOrManifest) return null;
  const candidate = detailOrManifest as BackupDetailResponse;
  if ('manifest' in detailOrManifest && candidate.manifest) return candidate.manifest;
  return detailOrManifest as Manifest;
}

export function manifestFileRows(
  detailOrManifest: BackupDetailResponse | Manifest | null | undefined,
): ManifestFileRow[] {
  const manifest = extractManifest(detailOrManifest);
  const files = manifest && Array.isArray(manifest.files) ? manifest.files : [];
  return files.map((file) => ({
    path: file.path,
    size: formatBytes(file.size),
    sha256: file.sha256,
  }));
}

export function manifestJsonText(
  detailOrManifest: BackupDetailResponse | Manifest | null | undefined,
): string {
  const manifest = extractManifest(detailOrManifest);
  try {
    return JSON.stringify(manifest ?? {}, null, 2);
  } catch {
    return '{}';
  }
}

export function stageRestoreConfirmMessage(name: string): string {
  return `Stage restoring backup "${name}"? This replaces the database with this backup now or at the next server start. A staged restore can be cancelled until then.`;
}

export function deleteBackupConfirmMessage(name: string): string {
  return `Delete backup "${name}"? This cannot be undone.`;
}

export function restoreStagedFeedback(name: string, restartRequired: boolean): string {
  return restartRequired
    ? `Restore of backup ${name} staged. Apply it now, or it is applied at the next server start.`
    : `Restore of backup ${name} staged.`;
}

export function backupMetaLabel(backup: Pick<Backup, 'bytes' | 'files' | 'created_at'>): string {
  const files = `${backup.files} ${backup.files === 1 ? 'file' : 'files'}`;
  return `${formatBytes(backup.bytes)} - ${files} - ${timestampLabel(backup.created_at)}`;
}

// --- Invitations -------------------------------------------------------------

export const CREATE_INVITE_NOTE = 'Invited accounts set their password when accepting the invitation';
export const EDIT_SELF_HINT =
  'Sign in as another admin to change your role or active status. You can still update your own username here.';
export const EDIT_PENDING_INVITE_HINT =
  'Pending invitation accounts need a password before they can be activated; use Reset password or have them accept the invitation.';
export const EDIT_GUARD_HINT =
  'At least one active administrator must always exist; only another active admin can promote, demote, deactivate, or delete an account. The server rejects violating edits.';
export const INVITATION_COPY_ONCE_WARNING =
  'Copy this invitation link now. It is shown only once and cannot be retrieved later; issue a new invite to generate a new link.';

export function actorPasswordHelp(
  actorNeedsPassword: boolean,
  minLength: number = PASSWORD_MIN_LENGTH,
): string {
  if (actorNeedsPassword) {
    return `Set your admin password to add a user. Your admin account has no password. Adding a user requires setting your admin password now; you stay signed in and other sessions for your account are signed out. At least ${minLength} characters.`;
  }
  return `Required if your account has no password. Adding a user while your account has no password sets your admin password now; you stay signed in and other sessions for your account are signed out. Leave empty if your account already has a password. At least ${minLength} characters.`;
}

export function normalizeInviteBase(base: string | null | undefined): string {
  const raw = String(base ?? '').trim();
  if (raw.length === 0 || raw === '/') return '/';
  let normalized = raw.startsWith('/') ? raw : `/${raw}`;
  if (!normalized.endsWith('/')) normalized = `${normalized}/`;
  return normalized;
}

/** Build the one-time invitation URL under the served base path. */
export function buildInviteUrl(
  token: string,
  base: string = import.meta.env.BASE_URL,
): string {
  return `${normalizeInviteBase(base)}invite/${encodeURIComponent(token)}`;
}

export interface InvitationReveal {
  title: string;
  url: string;
  username: string;
  expiresAt: number | null;
}

export type InvitationRevealOutcome =
  | { ok: true; reveal: InvitationReveal }
  | { ok: false; error: string };

export function revealFromInvitation(
  title: string,
  invitation: InvitationResponse | null | undefined,
  username: string,
): InvitationRevealOutcome {
  if (!invitation || !invitation.token || invitation.token.length === 0) {
    return {
      ok: false,
      error: `${title}: the server did not return an invitation token.`,
    };
  }
  return {
    ok: true,
    reveal: {
      title,
      url: buildInviteUrl(invitation.token),
      username: username || 'invited user',
      expiresAt: typeof invitation.expires_at === 'number' ? invitation.expires_at : null,
    },
  };
}

export interface AccountStateTag {
  key: 'pending-invite' | 'inactive' | 'active';
  label: string;
  color: 'warning' | 'neutral' | 'success';
}

export function accountStateTags(
  account: Pick<Account, 'active' | 'has_password'>,
): AccountStateTag[] {
  if (invitationEligible(account)) {
    return [{ key: 'pending-invite', label: 'invitation pending', color: 'warning' }];
  }
  if (!account.active) {
    return [{ key: 'inactive', label: 'inactive', color: 'neutral' }];
  }
  return [{ key: 'active', label: 'active', color: 'success' }];
}

/**
 * Invitation actions require an inactive passwordless row and an actor known
 * to have a password; invites carry no actor_password, so unknown actor state
 * stays gated (server authoritative conflict for passwordless actors).
 */
export function canIssueInvitation(
  account: Pick<Account, 'active' | 'has_password'>,
  actorHasPassword: boolean | null | undefined,
): boolean {
  return invitationEligible(account) && actorHasPassword === true;
}

export function inviteDisabledReason(
  account: Pick<Account, 'active' | 'has_password'>,
  actorHasPassword: boolean | null | undefined,
): string | null {
  if (canIssueInvitation(account, actorHasPassword)) return null;
  if (account.has_password) return 'Account already has a password';
  if (account.active) return 'Account must be inactive until invitation acceptance';
  return 'Set your admin password before issuing invitations';
}

export function inviteConfirmMessage(username: string): string {
  return `Issue an invitation link for ${username}? Any previous unused invitation for this account stops working; the new link is shown once. Accepting activates the account with the new password.`;
}

export function invitationIssuedFeedback(username: string): string {
  return `Invitation issued for ${username}.`;
}

export function createAccountFeedback(username: string, invite: boolean): string {
  return invite
    ? `Account ${username} created as pending invitation (inactive until it sets a password).`
    : `Account ${username} created with a password.`;
}

// --- Create account validation + payload ------------------------------------

export interface CreateAccountForm {
  username: string;
  is_admin: boolean;
  invite: boolean;
  password: string;
  actor_password: string;
}

/**
 * UX validation matching server policy: active accounts need a password of
 * the minimum length; invited accounts ignore the password. actor_password is
 * locally required only when the actor is known to be passwordless; unknown
 * actor state may leave it empty (server authoritative) and a non-empty value
 * still needs the minimum length. The field is omitted when empty.
 */
export function validateCreateAccount(
  form: CreateAccountForm,
  actorNeedsPassword: boolean,
  minLength: number = PASSWORD_MIN_LENGTH,
): string | null {
  if (form.username.trim().length === 0) return 'Username is required';
  if (!form.invite) {
    if (form.password.length === 0) return 'Password is required for an active account';
    const lengthError = passwordLengthError(form.password, minLength);
    if (lengthError) return lengthError;
  }
  if (actorNeedsPassword) {
    if (form.actor_password.length === 0) return 'Set your admin password to add a user';
    if (form.actor_password.length < minLength) {
      return `Admin password must be at least ${minLength} characters.`;
    }
  } else if (form.actor_password.length > 0 && form.actor_password.length < minLength) {
    return `Admin password must be at least ${minLength} characters.`;
  }
  return null;
}

export function buildCreateAccountBody(
  form: CreateAccountForm,
): CreateAccountRequestStrict {
  const body: CreateAccountRequestStrict = {
    username: form.username.trim(),
    is_admin: form.is_admin,
  };
  if (form.invite) body.invite = true;
  else body.password = form.password;
  if (form.actor_password.length > 0) body.actor_password = form.actor_password;
  return body;
}

// --- Edit account validation + payload --------------------------------------

export interface EditAccountForm {
  username: string;
  display_name: string;
  note: string;
  is_admin: boolean;
  active: boolean;
}

/** A person's name for lists: the account behind an id, else the id itself. */
export function accountName(
  accounts: readonly Pick<Account, 'id' | 'username'>[] | null | undefined,
  id: string,
): string {
  return accounts?.find((account) => account.id === id)?.username ?? id;
}

export function validateEditAccount(form: EditAccountForm): string | null {
  if (form.username.trim().length === 0) return 'Username is required';
  return null;
}

/**
 * CAS PATCH payload: changed names and note only; non-self also carries changed
 * role/active flags; self always omits is_admin/active.
 */
export function buildUpdateAccountBody(
  target: Account,
  form: EditAccountForm,
  self: boolean,
): UpdateAccountRequestStrict {
  const body: UpdateAccountRequestStrict = { expected_revision: target.revision };
  const username = form.username.trim();
  if (username !== target.username) body.username = username;
  const displayName = form.display_name.trim();
  if (displayName !== (target.display_name ?? '')) body.display_name = displayName;
  const note = form.note.trim();
  if (note !== (target.note ?? '')) body.note = note;
  if (!self) {
    if (form.is_admin !== target.is_admin) body.is_admin = form.is_admin;
    if (form.active !== target.active) body.active = form.active;
  }
  return body;
}

export function accountUpdatedFeedback(username: string): string {
  return `Account ${username} updated.`;
}

// --- Reset password validation + payload ------------------------------------

export function validateResetPassword(
  password: string,
  minLength: number = PASSWORD_MIN_LENGTH,
): string | null {
  if (password.length === 0) return 'Password must not be empty';
  return passwordLengthError(password, minLength);
}

export function buildResetPasswordBody(
  target: Pick<Account, 'revision'>,
  password: string,
): UpdateAccountRequestStrict {
  return { expected_revision: target.revision, password };
}

export function resetPasswordFeedback(username: string): string {
  return `Password reset for ${username}; all sessions for that account were revoked.`;
}

// --- Clear password guards + payload ----------------------------------------

/**
 * Client-side mirror of the server clear_password guards (sole account row
 * and password present). With one row the target is necessarily the acting
 * admin, so sole-row covers the self/last-admin cases.
 */
export function clearPasswordBlockedReason(
  account: Pick<Account, 'has_password'>,
  accounts: readonly Pick<Account, 'id'>[],
): string | null {
  if (accounts.length !== 1) return 'Remove all other users before clearing the password';
  if (!account.has_password) return 'Account has no password';
  return null;
}

export function canClearAccountPassword(
  account: Pick<Account, 'has_password'>,
  accounts: readonly Pick<Account, 'id'>[],
): boolean {
  return clearPasswordBlockedReason(account, accounts) === null;
}

export function buildClearPasswordBody(
  target: Pick<Account, 'revision'>,
): UpdateAccountRequestStrict {
  return { expected_revision: target.revision, clear_password: true };
}

export function clearPasswordConfirmMessage(
  account: Pick<Account, 'username'>,
): string {
  return `Clear the password for "${account.username}"? Allowed only while it is the only account; the current session stays signed in and this machine then signs in automatically with sign out hidden.`;
}

export function clearPasswordFeedback(username: string): string {
  return `Password cleared for ${username}; this machine signs in automatically while it is the sole account and sign out is hidden.`;
}

// --- Delete account guards + copy -------------------------------------------

export function isLastActiveAdmin(
  account: Pick<Account, 'id' | 'active' | 'is_admin'>,
  accounts: readonly Pick<Account, 'id' | 'active' | 'is_admin'>[],
): boolean {
  if (!account.active || !account.is_admin) return false;
  return !accounts.some(
    (entry) => entry.id !== account.id && entry.active && entry.is_admin,
  );
}

/**
 * Client-side mirror of the server delete guards: self-delete is always
 * blocked and the last active administrator cannot be deleted. Reasons match
 * the server conflict messages surfaced inline on rejection.
 */
export function deleteAccountBlockedReason(
  account: Pick<Account, 'id' | 'active' | 'is_admin'>,
  actorId: string | null | undefined,
  accounts: readonly Pick<Account, 'id' | 'active' | 'is_admin'>[] = [],
): string | null {
  if (isSelfAccount(account, actorId)) {
    return 'cannot delete your own account; another admin must delete it';
  }
  if (accounts.length > 0 && isLastActiveAdmin(account, accounts)) {
    return 'cannot delete the last active admin';
  }
  return null;
}

export function canDeleteAccount(
  account: Pick<Account, 'id' | 'active' | 'is_admin'>,
  actorId: string | null | undefined,
  accounts: readonly Pick<Account, 'id' | 'active' | 'is_admin'>[] = [],
): boolean {
  return deleteAccountBlockedReason(account, actorId, accounts) === null;
}

export function deleteAccountConfirmMessage(account: Pick<Account, 'id' | 'username'>): string {
  return `Delete account "${account.username}" (${account.id})? Its sessions and pending invitations are removed; this cannot be undone. You cannot delete your own account or the last active administrator.`;
}

export function accountDeletedFeedback(username: string): string {
  return `Account ${username} deleted.`;
}

// --- Audit query normalization + formatting ---------------------------------

export interface AuditFilterInput {
  account_id?: string | null;
  limit?: string | number | null;
}

export type AuditLimitOutcome =
  | { ok: true; value: number | undefined }
  | { ok: false; error: string };

export function parseAuditLimit(limit: string | number | null | undefined): AuditLimitOutcome {
  const trimmed = String(limit ?? '').trim();
  if (trimmed.length === 0) return { ok: true, value: undefined };
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0) {
    return { ok: false, error: 'Limit must be a non-negative whole number' };
  }
  return { ok: true, value };
}

export interface NormalizedAuditParams {
  account_id?: string;
  limit?: number;
}

export type AuditQueryOutcome =
  | { ok: true; params: NormalizedAuditParams | undefined }
  | { ok: false; error: string };

export function normalizeAuditQuery(input: AuditFilterInput): AuditQueryOutcome {
  const accountId = String(input.account_id ?? '').trim();
  const limit = parseAuditLimit(input.limit);
  if (!limit.ok) return limit;
  const params: NormalizedAuditParams = {};
  if (accountId.length > 0) params.account_id = accountId;
  if (limit.value !== undefined) params.limit = limit.value;
  return { ok: true, params: Object.keys(params).length > 0 ? params : undefined };
}

export function formatAuditDetail(detail: unknown): string {
  if (detail === null || detail === undefined) return '{}';
  try {
    return JSON.stringify(detail) ?? '{}';
  } catch {
    return '{}';
  }
}
