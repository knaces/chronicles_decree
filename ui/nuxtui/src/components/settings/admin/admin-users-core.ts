// Pure texts and figures of the admin user overview: how busy the server is,
// what an account holds and uses, and what signing out or deleting it means.
import type {
  Account,
  AccountLoad,
  AccountStats,
  AdminLoadResponse,
  UsageTotals,
} from '@/contracts/wire.generated';
import { formatUsd } from '@/components/context/usage-helpers';
import { formatBytes } from '@/shared/units';

const MINUTE = 60_000;
const UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 60 * MINUTE],
  ['month', 30 * 24 * 60 * MINUTE],
  ['day', 24 * 60 * MINUTE],
  ['hour', 60 * MINUTE],
  ['minute', MINUTE],
];
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'always' });

export function lastActiveLabel(at: number, online: boolean, now: number): string {
  if (online) return 'Online now';
  if (at <= 0) return 'Never';
  const passed = now - at;
  const unit = UNITS.find(([, ms]) => passed >= ms);
  return unit ? relative.format(-Math.floor(passed / unit[1]), unit[0]) : 'Just now';
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

function counted(value: number, one: string, many = `${one}s`): string {
  return `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
}

/** Tokens and cost of the calls on record; a ~ marks a figure that is partly estimated. */
export function usageLabel(totals: UsageTotals): string {
  if (totals.calls === 0) return 'None';
  const reported = totals.prompt_tokens + totals.completion_tokens;
  const tokens = reported || totals.est_prompt_tokens + totals.est_completion_tokens;
  const parts = [`${reported ? '' : '~'}${compact.format(tokens)} tokens`];
  if (totals.images > 0) parts.push(counted(totals.images, 'picture'));
  if (totals.cost_calls > 0) parts.push(formatUsd(totals.cost_usd));
  else if (totals.priced_calls > 0) parts.push(`~${formatUsd(totals.est_cost_usd)}`);
  return parts.join(', ');
}

/** Work under way, or '' for none. */
export function workLabel(load: Pick<AccountLoad, 'running' | 'waiting'> | undefined): string {
  if (!load) return '';
  return [
    ...(load.running > 0 ? [`${load.running} running`] : []),
    ...(load.waiting > 0 ? [`${load.waiting} waiting`] : []),
  ].join(', ');
}

/** Share of all processors the server used between two readings, in percent. */
export function processorShare(before: AdminLoadResponse, after: AdminLoadResponse): number | null {
  const time = (after.at - before.at) * after.server.cpus;
  const used = after.server.cpu_ms - before.server.cpu_ms;
  return time > 0 && used >= 0 ? Math.min(100, (used / time) * 100) : null;
}

export interface LoadFigure {
  key: string;
  label: string;
  value: string;
}

export function loadFigures(before: AdminLoadResponse | null, now: AdminLoadResponse): LoadFigure[] {
  const share = before ? processorShare(before, now) : null;
  const sum = (key: 'running' | 'waiting') => now.accounts.reduce((total, entry) => total + entry[key], 0);
  return [
    { key: 'online', label: 'Online', value: String(now.accounts.filter((entry) => entry.online).length) },
    { key: 'work', label: 'Work', value: workLabel({ running: sum('running'), waiting: sum('waiting') }) || 'none' },
    {
      key: 'processor',
      label: 'Processor',
      value: share === null ? '...' : `${share < 1 && share > 0 ? '<1' : Math.round(share)}%`,
    },
    { key: 'memory', label: 'Memory', value: formatBytes(now.server.memory_bytes) },
    {
      key: 'disk',
      label: 'Disk free',
      value: now.server.disk_free_bytes > 0 ? formatBytes(now.server.disk_free_bytes) : 'unknown',
    },
  ];
}

/** Space the pictures and audio take, of the limit where there is one. */
export function mediaLabel(bytes: number, limit: number): string {
  return limit > 0 ? `${formatBytes(bytes)} of ${formatBytes(limit)}` : formatBytes(bytes);
}

export function signOutConfirmMessage(username: string, self: boolean): string {
  return self
    ? 'Sign out all your other devices? Their open windows go to the sign-in page. This window stays signed in.'
    : `Sign ${username} out on every device? Open windows go to the sign-in page, and nothing that was saved is lost. ${username} can sign in again with the same password. Replies being written still finish.\n\nTo keep someone out, turn off Active under Edit.`;
}

export function signOutFeedback(username: string, revoked: number): string {
  return `${username} was signed out on ${counted(revoked, 'device')}.`;
}

/** What a delete takes away, before anyone agrees to it. */
export function deleteAccountConfirmMessage(
  account: Pick<Account, 'username'>,
  stats: Pick<AccountStats, 'chats' | 'media_bytes'> | undefined,
): string {
  const chats = stats ? counted(stats.chats, 'chat') : 'all chats';
  const size = stats ? ` (${formatBytes(stats.media_bytes)})` : '';
  return [
    `Everything of ${account.username} is deleted for good: ${chats}, the library with its universes, characters and lorebooks, all pictures and audio${size}, the settings and the saved API keys.`,
    'This cannot be undone. Running work is stopped and open windows are signed out. Server backups made before still contain the account.',
    'To keep everything and only stop the person from signing in, turn off Active under Edit instead.',
  ].join('\n\n');
}
