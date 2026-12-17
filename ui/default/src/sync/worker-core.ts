import type { SseFrame } from './sse';

// Framework-free helpers shared by the SharedWorker host and unit tests.

export interface RetryableBoot {
  /** Run the boot task once; failures reset the latch so a retry is possible. */
  ensure(): Promise<void>;
  /** Drop the latched promise (tests / explicit restart). */
  reset(): void;
}

/**
 * Latch a boot handshake: concurrent callers share one run; a `false` result
 * or thrown error clears the latch so the next caller retries instead of
 * observing a permanently failed boot.
 */
export function createRetryableBoot(run: () => Promise<boolean>): RetryableBoot {
  let current: Promise<void> | null = null;
  let generation = 0;
  return {
    ensure(): Promise<void> {
      if (!current) {
        const id = ++generation;
        current = (async () => {
          try {
            const ok = await run();
            if (!ok && generation === id) current = null;
          } catch (err) {
            if (generation === id) current = null;
            throw err;
          }
        })();
      }
      return current;
    },
    reset(): void {
      generation++;
      current = null;
    },
  };
}

export interface JobReconcileInfo {
  kind?: string | null;
  operation?: string | null;
  actionType?: string | null;
}

/**
 * Destructive regenerate/party jobs remove canonical rows server-side without
 * deletion events; the worker reconciles the chat snapshot when one starts.
 */
export function shouldReconcileChatOnJob(info: JobReconcileInfo): boolean {
  const kind = info.kind ?? '';
  const operation = info.operation ?? '';
  const actionType = info.actionType ?? '';
  return (
    kind === 'regenerate' ||
    kind === 'party' ||
    operation === 'regenerate' ||
    operation === 'party' ||
    actionType === 'regenerate' ||
    actionType === 'party'
  );
}

/** Numeric SSE/feed sequence carried by a frame id or JSON payload `seq`. */
export function uiStateFrameSeq(frame: SseFrame): number | null {
  if (frame.id !== undefined && frame.id !== '') {
    const numeric = Number(frame.id);
    if (Number.isInteger(numeric) && numeric > 0) return numeric;
  }
  try {
    const parsed: unknown = JSON.parse(frame.data);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const seq = (parsed as { seq?: unknown }).seq;
      if (typeof seq === 'number' && Number.isInteger(seq) && seq > 0) return seq;
    }
  } catch {
    // Malformed JSON: fall back to the frame id (or no sequence).
  }
  return null;
}
