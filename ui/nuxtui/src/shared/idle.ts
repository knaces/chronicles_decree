// Logging out after inactivity: the figures windows and the sync worker share.

/** How long before the time is up every window warns. */
export const IDLE_WARNING_MS = 60_000;

/**
 * Time without activity after which the profile is logged out, 0 for never. An
 * account without a password would be signed in again at once.
 */
export function idleLimitMs(
  account: { idle_logout_minutes?: number; has_password?: boolean } | null | undefined,
): number {
  return account?.has_password ? (account.idle_logout_minutes ?? 0) * 60_000 : 0;
}

/** "15 minutes", "1 hour", "90 minutes". */
export function idleTimeText(minutes: number): string {
  const [n, unit] = minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}
