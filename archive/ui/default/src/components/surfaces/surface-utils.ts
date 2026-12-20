// Small UI-local helpers shared by the surfaces/media/guided/extensions/jobs
// components: clipboard copy, display formatting, JSON pretty printing.

export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard permission or insecure context; caller surfaces failure.
  }
  return false;
}

export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Timestamp label for numeric unix-ms server timestamps (and legacy strings). */
export function formatTimestamp(value: number | string | null | undefined): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return 'n/a';
    try {
      return new Date(value).toLocaleString();
    } catch {
      return String(value);
    }
  }
  if (typeof value !== 'string' || value.length === 0) return 'n/a';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  try {
    return new Date(parsed).toLocaleString();
  } catch {
    return value;
  }
}

export function truncateText(text: string, max = 180): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}...`;
}

export function errorMessage(err: unknown, fallback = 'Something went wrong'): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
  }
  if (typeof err === 'string' && err.length > 0) return err;
  return fallback;
}

/** Queue detail from real JobResponse fields: phase and non-zero priority. */
export function jobQueueDetail(job: { phase?: string; priority?: number }): string | null {
  const parts: string[] = [];
  if (typeof job.phase === 'string' && job.phase.trim().length > 0) {
    parts.push(job.phase.trim());
  }
  if (typeof job.priority === 'number' && Number.isFinite(job.priority) && job.priority !== 0) {
    parts.push(`priority ${job.priority}`);
  }
  return parts.length > 0 ? parts.join(' - ') : null;
}
