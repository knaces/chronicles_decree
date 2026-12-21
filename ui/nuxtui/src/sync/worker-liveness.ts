import { ApiError } from './transport';

// Worker boot/RPC liveness bounds. Every boot phase (Dexie open, schema check,
// capabilities/auth/account/UI-state reads) runs under a deadline with an
// AbortSignal; a hung step settles into a surfaced error status instead of
// wedging the tab. `createRetryableBoot` uses the hard backstop deadline to
// clear a never-settling run latch.

export const BOOT_TIMEOUT_MS = 8_000;
export const BOOT_FETCH_TIMEOUT_MS = 6_000;
export const DB_OPEN_TIMEOUT_MS = 4_000;
export const BOOT_HARD_TIMEOUT_MS = 10_000;

export type LivenessErrorCode = 'boot_timeout' | 'worker_unavailable';

export class LivenessError extends ApiError {
  constructor(code: LivenessErrorCode, message: string) {
    super({
      status: 0,
      code,
      message,
      retryable: true,
      network: code === 'boot_timeout',
    });
  }
}

export function bootTimeoutError(message = 'Sync worker boot timed out'): LivenessError {
  return new LivenessError('boot_timeout', message);
}

export function workerUnavailableError(
  message = 'Local mirror database is blocked or unavailable',
): LivenessError {
  return new LivenessError('worker_unavailable', message);
}

export interface DeadlineOptions {
  /** Human-readable operation name used in timeout messages. */
  label: string;
  timeoutMs: number;
  code?: LivenessErrorCode;
  /** Optional parent deadline signal; aborting it cancels this task. */
  parent?: AbortSignal;
}

/**
 * Race one async task against a timeout with a linked AbortSignal. The task
 * receives its own signal (aborted on timeout/parent abort) so fetches can be
 * cancelled; the returned promise always settles (never leaves a pending race
 * when a transport ignores abort). A parent abort maps to `boot_timeout`.
 */
export async function runWithDeadline<T>(
  task: (signal: AbortSignal) => Promise<T>,
  options: DeadlineOptions,
): Promise<T> {
  const code = options.code ?? 'boot_timeout';
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let parentHandler: (() => void) | null = null;
  let rejectDeadline!: (reason: Error) => void;
  const deadline = new Promise<never>((_, reject) => {
    rejectDeadline = reject;
  });
  const expire = (error: LivenessError): void => {
    // Reject the deadline before aborting so the timeout error wins over the
    // task's abort rejection when both settle in the same microtask turn.
    rejectDeadline(error);
    if (!controller.signal.aborted) controller.abort();
  };
  if (options.parent) {
    if (options.parent.aborted) {
      throw bootTimeoutError(`${options.label} cancelled (boot deadline)`);
    }
    parentHandler = () => {
      expire(bootTimeoutError(`${options.label} cancelled (boot deadline)`));
    };
    options.parent.addEventListener('abort', parentHandler, { once: true });
  }
  if (typeof setTimeout === 'function' && options.timeoutMs > 0) {
    timer = setTimeout(() => {
      expire(new LivenessError(code, `${options.label} timed out after ${options.timeoutMs}ms`));
    }, options.timeoutMs);
  }
  let running: Promise<T>;
  try {
    running = task(controller.signal);
  } catch (err) {
    if (timer !== null) clearTimeout(timer);
    if (options.parent && parentHandler) {
      options.parent.removeEventListener('abort', parentHandler);
    }
    throw err;
  }
  // Prevent an unhandled rejection if the deadline wins and the task settles
  // later with an abort error.
  running.catch(() => undefined);
  try {
    return await Promise.race([running, deadline]);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (options.parent && parentHandler) {
      options.parent.removeEventListener('abort', parentHandler);
    }
  }
}
