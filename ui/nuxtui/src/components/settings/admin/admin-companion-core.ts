import type { CompanionStatus } from '@/contracts/wire.generated';
import type { CompanionControlAction } from '@/stores';

// Companion status/control helpers for the Admin Companion section: action
// catalogs, feedback/state labels, and control guards. Pure helpers only so
// unit tests run in Node.

export const COMPANION_ACTIONS: readonly CompanionControlAction[] = ['start', 'stop', 'restart'];

export const COMPANION_ACTION_LABELS: Record<CompanionControlAction, string> = {
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
};

export function companionControlFeedback(
  action: CompanionControlAction,
  state: string,
): string {
  return `${COMPANION_ACTION_LABELS[action]} completed: state is now ${state}.`;
}

export function companionStateLabel(state: string): string {
  if (state === 'not_set_up') return 'not installed';
  if (state === 'off') return 'switched off';
  return state || 'unknown';
}

export type CompanionStateColor = 'success' | 'info' | 'warning' | 'error' | 'neutral';

export function companionStateColor(state: string | null | undefined): CompanionStateColor {
  switch (state) {
    case 'running':
    case 'external':
      return 'success';
    case 'starting':
    case 'loading':
      return 'info';
    case 'unready':
    case 'backoff':
      return 'warning';
    case 'error':
      return 'error';
    default:
      return 'neutral';
  }
}

export function formatYesNo(value: boolean | null | undefined): string {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return 'unknown';
}

export interface CompanionControlGuardOptions {
  busy?: boolean;
  loading?: boolean;
}

export interface CompanionControlGuard {
  disabled: boolean;
  reason: string;
}

export const COMPANION_BUSY_REASON = 'A companion control action is already running';

export function companionControlGuard(
  status: Pick<CompanionStatus, 'running'> | null | undefined,
  action: CompanionControlAction,
  options: CompanionControlGuardOptions = {},
): CompanionControlGuard {
  if (options.busy) return { disabled: true, reason: COMPANION_BUSY_REASON };
  if (!status) {
    return {
      disabled: true,
      reason: options.loading
        ? 'Companion status is loading'
        : 'Companion status is not loaded',
    };
  }
  if (action === 'start' && status.running) {
    return { disabled: true, reason: 'Companion is already running' };
  }
  if (action === 'stop' && !status.running) {
    return { disabled: true, reason: 'Companion is already stopped' };
  }
  if (action === 'restart' && !status.running) {
    return { disabled: true, reason: 'Start the companion first' };
  }
  return { disabled: false, reason: '' };
}

export function companionDisabledReason(
  status: Pick<CompanionStatus, 'running'> | null | undefined,
  action: CompanionControlAction,
  options: CompanionControlGuardOptions = {},
): string {
  return companionControlGuard(status, action, options).reason;
}
