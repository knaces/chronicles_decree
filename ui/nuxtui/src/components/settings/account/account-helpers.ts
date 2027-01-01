// Pure rules and copy helpers for the Account settings tab: password
// validation/payload/feedback, session labels and revoke confirm/feedback copy,
// and profile reset confirm copy. No Vue or store runtime imports so tests can
// run in Node.

import type { ChangePasswordRequestStrict, SessionInfo } from '@/contracts/wire.generated';
import type { UiError } from '@/stores/types';
import { passwordLengthError } from '@/stores/auth-modes';
import { idleTimeText } from '@/shared/idle';
import { formatTimestamp } from '@/components/chat/helpers';

export const INITIAL_PASSWORD_FEEDBACK =
  'Initial password set. All session families were revoked; log in with the new password.';
export const UPDATED_PASSWORD_FEEDBACK =
  'Password updated. All session families were revoked; log in again with the new password.';
export const PASSWORD_REMOVED_FEEDBACK =
  'Password removed. This machine signs in automatically while this is the only account; Log out is hidden.';
export const SESSION_REVOKED_FEEDBACK = 'Session revoked.';
export const RESET_PROFILE_FEEDBACK =
  'Profile reset complete. Defaults were reapplied; this window refreshed its data.';

export const CURRENT_SESSION_REVOKE_REASON = 'Use Log out to end the current session';
export const REMOVE_PASSWORD_HINT = 'Remove all other users first';
export const REMOVE_PASSWORD_AVAILABLE_HINT =
  'This computer then signs in by itself again.';
export const SIGN_OUT_HIDDEN_NOTE =
  'No log out: the only account has no password, so this computer signs in by itself.';

export const IDLE_LOGOUT_HELP =
  'Ends the session in this browser and removes your data from it when no window of it was used for this long. You are warned a minute before. Replies being written go on. Messages waiting to be sent go out first and text in the message box is kept for your next login, but changes you did not save are lost. After the time ran out in a closed browser or a sleeping computer, unsent text is lost too.';

/** The offered times, with one set by other means among them. */
export function idleLogoutChoices(current: number): { label: string; value: number }[] {
  return [...new Set([0, 15, 30, 60, 240, current])]
    .sort((a, b) => a - b)
    .map((value) => ({ label: value === 0 ? 'Off' : idleTimeText(value), value }));
}

export const PASSWORD_HELP_PASSWORDLESS =
  'This account has no password yet. Once you set one, every device has to sign in with it.';
export const PASSWORD_HELP_PASSWORDED =
  'Changing it signs out every device, this one too.';

export const CLEAR_PASSWORD_WARNING =
  "Remove this account's password? This is only allowed while no other users exist. Your current session stays signed in; this machine then signs in automatically and Log out is hidden.";

export const RESET_PROFILE_DESCRIPTION =
  "Reset clears this profile's configuration overrides, guided overrides, seeded defaults, libraries (universes, characters, lorebooks, promptbook entries, and quick replies), compression, image, scroll, and queue settings, defaults and shipped templates, and UI-state preferences. Missing seeds and shipped templates are reapplied. Credentials (connections and secrets) are kept by default unless unchecked below; account credentials are never affected.";

export interface PasswordFormInput {
  passwordless: boolean;
  current: string;
  next: string;
  confirm: string;
}

/**
 * UX-only validation; returns the first error or null. The `new === current`
 * rejection is a UX guard only (the server allows it).
 */
export function validatePasswordForm(input: PasswordFormInput): string | null {
  if (!input.passwordless && input.current.length === 0) {
    return 'Enter your current password';
  }
  if (input.next.length === 0) return 'Enter a new password';
  const lengthError = passwordLengthError(input.next);
  if (lengthError) return lengthError;
  if (input.next !== input.confirm) {
    return 'New password and confirmation do not match';
  }
  if (!input.passwordless && input.next === input.current) {
    return 'New password must differ from the current password';
  }
  return null;
}

/**
 * Build the change-password request. The strict contract requires
 * `current_password`; the server/mock ignores it for a sole passwordless
 * initial set, so passwordless sends an empty string.
 */
export function buildPasswordChangeBody(
  passwordless: boolean,
  currentPassword: string,
  newPassword: string,
): ChangePasswordRequestStrict {
  return {
    current_password: passwordless ? '' : currentPassword,
    new_password: newPassword,
  };
}

export function passwordSuccessFeedback(passwordless: boolean): string {
  return passwordless ? INITIAL_PASSWORD_FEEDBACK : UPDATED_PASSWORD_FEEDBACK;
}

/** UX-only validation for clearing the password (current password is required). */
export function validateClearPassword(currentPassword: string): string | null {
  return currentPassword.length === 0 ? 'Enter your current password' : null;
}

export function validationError(message: string): UiError {
  return { message, code: 'validation' };
}

/** True when the row is the current session family (server flag or id fallback). */
export function isCurrentSession(
  entry: Pick<SessionInfo, 'id' | 'current'>,
  currentFamilyId: string | null | undefined,
): boolean {
  if (entry.current === true) return true;
  return (
    typeof currentFamilyId === 'string' &&
    currentFamilyId.length > 0 &&
    entry.id === currentFamilyId
  );
}

/** A session has no name of its own, so it is told apart by when it signed in. */
export function sessionLabel(entry: Pick<SessionInfo, 'created_at'>): string {
  const at = formatTimestamp(entry.created_at);
  return at ? `Signed in ${at}` : 'Signed-in device';
}

/** Count of other session families (everything except the current session). */
export function otherSessionsCount(
  sessions: readonly Pick<SessionInfo, 'id' | 'current'>[],
  currentFamilyId: string | null | undefined,
): number {
  return sessions.filter((entry) => !isCurrentSession(entry, currentFamilyId)).length;
}

export function buildRevokeSessionMessage(
  entry: Pick<SessionInfo, 'created_at'>,
): string {
  return `Revoke session "${sessionLabel(entry)}"? That device is signed out immediately and must authenticate again.`;
}

export function buildRevokeOthersMessage(count: number): string {
  return `Revoke ${count} other session${count === 1 ? '' : 's'}? Every other device is signed out immediately; this session stays active.`;
}

export function revokeOthersFeedback(count: number): string {
  return `Revoked ${count} other session${count === 1 ? '' : 's'}.`;
}

/**
 * Confirm dialog copy for profile reset: always names the deleted content,
 * adds connections/secrets to the deleted list only when their keep flag is
 * off, states what is kept/cleared, and notes account credentials are
 * unaffected.
 */
export function buildResetProfileMessage(
  keepConnections: boolean,
  keepSecrets: boolean,
): string {
  const items = [
    'profile config overrides, guided overrides, and seeded defaults (missing seeds are reapplied)',
    'libraries: universes, characters, lorebooks, promptbook entries, and quick replies, with their pictures and music (shipped templates are reapplied)',
    'your own music',
    'compression, image, scroll, and queue settings, defaults and shipped templates, and UI-state preferences for this profile',
  ];
  if (!keepConnections) items.push('all API connections and connection role assignments');
  if (!keepSecrets) items.push('all API secrets and their API references');
  const list = items.map((item) => `- ${item}`).join('\n');
  const kept = [
    keepConnections ? 'API connections and connection roles are kept' : null,
    keepSecrets ? 'API secrets are kept' : null,
  ]
    .filter((entry): entry is string => entry !== null)
    .join('; ');
  const keptLine = kept || 'Connections and secrets are cleared.';
  return (
    `Reset this profile? The following are deleted and cannot be recovered:\n${list}\n\n` +
    `${keptLine}\n` +
    'Account credentials are unaffected (username, password, and account sessions).'
  );
}

/** Readable name of one shipped default: a setting, prompt book entry, or template. */
export function seedLabel(
  path: string,
  field: { label: string; section: string } | undefined,
  ruleName = '',
): string {
  if (field) return `${field.section}: ${field.label}`;
  const words = (part: string): string => part.replace(/[_-]+/g, ' ');
  const [unit = '', ...rest] = path.split('.');
  if (unit === 'promptbook') return `Promptbook: ${words(rest.join(' '))}`;
  if (unit === 'quick_replies') return `Quick reply: ${words(rest.join(' '))}`;
  if (path.startsWith('prompting.regex.')) return `Regex rule: ${ruleName || words(rest.slice(2).join(' '))}`;
  if (unit === 'templates') return `Template: ${rest.map(words).join(', ')}`;
  return [unit, ...rest].map(words).join(', ');
}
