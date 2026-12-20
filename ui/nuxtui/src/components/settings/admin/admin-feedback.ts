import type { SyscontrolStatus } from '@/contracts/wire.generated';
import type { SystemSection } from './admin-system-catalog';

// Feedback/restart-banner copy for the Admin System, Compression server, and
// control actions. Pure helpers only so unit tests run in Node.

export const RESTART_BANNER_TEXT =
  'Restart required: saved system changes are not active until the server restarts.';

export function systemSavedFeedback(section: SystemSection, restartRequired: boolean): string {
  const base =
    section === 'system' ? 'System configuration saved.' : 'Compression server policy saved.';
  return restartRequired ? `${base} Restart the server to apply.` : base;
}

export function kickAllFeedback(revoked: number): string {
  return `Revoked ${revoked} session${revoked === 1 ? '' : 's'}.`;
}

export function relistenFeedback(accepted: boolean): string {
  return accepted ? 'Re-listen accepted.' : 'Re-listen failed.';
}

export function restartFeedback(accepted: boolean): string {
  return accepted ? 'Restart accepted.' : 'Restart failed.';
}

export function rotateKeyFeedback(keyId: string): string {
  return `Signing key ${keyId} created.`;
}

export const RESTART_REASON_LABELS: Readonly<Record<string, string>> = {
  listen: 'Listen address',
  auth: 'Auth policy',
  http: 'Trusted proxies',
  companion: 'Companion',
  config: 'Configuration',
  relisten: 'Re-listen',
  requested: 'Restart requested',
};

export function restartReasonLabel(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length === 0) return '';
  const known = RESTART_REASON_LABELS[trimmed];
  if (known) return known;
  return trimmed.replace(/[_-]+/g, ' ').replace(/^\w/, (letter) => letter.toUpperCase());
}

export function restartReasonLabels(reasons: readonly string[]): string[] {
  const out: string[] = [];
  for (const reason of reasons) {
    const label = restartReasonLabel(reason);
    if (label.length > 0 && !out.includes(label)) out.push(label);
  }
  return out;
}

export interface RestartBannerState {
  visible: boolean;
  text: string;
  reasons: string[];
}

export function restartBannerText(): string {
  return RESTART_BANNER_TEXT;
}

/** Restart banner driven by the last save response flag and/or status reasons. */
export function buildRestartBanner(
  lastSavedRestartRequired: boolean,
  status: Pick<SyscontrolStatus, 'restart_required' | 'restart_reasons'> | null | undefined,
): RestartBannerState {
  return {
    visible: lastSavedRestartRequired || status?.restart_required === true,
    text: RESTART_BANNER_TEXT,
    reasons: restartReasonLabels(status?.restart_reasons ?? []),
  };
}
