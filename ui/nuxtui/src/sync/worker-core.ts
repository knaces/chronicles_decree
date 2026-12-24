import type { SseFrame } from './sse';

// Framework-free helpers shared by the SharedWorker host and unit tests.

export interface RetryableBootOptions {
  /**
   * Hard backstop deadline: a run that never settles releases the latch and
   * runs `onTimeout`, so a later retry/reconnect can boot again.
   */
  timeoutMs?: number;
  /** Awaited after the hard deadline fires (e.g. write error status). */
  onTimeout?: () => unknown;
}

export interface RetryableBoot {
  /** Run the boot task once; failures reset the latch so a retry is possible. */
  ensure(): Promise<boolean>;
  /** Drop the latched promise (tests / explicit restart). */
  reset(): void;
}

/**
 * Latch a boot handshake: concurrent callers share one run; a `false` result,
 * thrown error, or optional hard timeout clears the latch so the next caller
 * retries instead of observing a permanently failed or never-settling boot.
 * A hard timeout resolves `false` after awaiting `onTimeout`, so callers see a
 * settled failed boot rather than an infinite pending handshake.
 */
export function createRetryableBoot(
  run: () => Promise<boolean>,
  options: RetryableBootOptions = {},
): RetryableBoot {
  let current: Promise<boolean> | null = null;
  let generation = 0;
  const timeoutMs = options.timeoutMs ?? 0;
  return {
    ensure(): Promise<boolean> {
      if (!current) {
        const id = ++generation;
        const runPromise = (async () => {
          try {
            const ok = await run();
            if (!ok && generation === id) current = null;
            return ok;
          } catch (err) {
            if (generation === id) current = null;
            throw err;
          }
        })();
        if (timeoutMs > 0) {
          let timer: ReturnType<typeof setTimeout> | null = null;
          const timeoutPromise = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => {
              if (generation === id) current = null;
              Promise.resolve(options.onTimeout?.())
                .catch(() => undefined)
                .finally(() => resolve(false));
            }, timeoutMs);
          });
          current = Promise.race([runPromise, timeoutPromise]).finally(() => {
            if (timer !== null) clearTimeout(timer);
          });
        } else {
          current = runPromise;
        }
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
 * deletion events, and variant records have no events at all; the worker
 * reconciles the chat snapshot when one starts and again when it ends.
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

/** Thrown when a value cannot be converted into structured-clone-safe plain data. */
export class CloneUnsafeError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Value at ${path} is not structured-clone-safe: ${reason}`);
    this.name = 'CloneUnsafeError';
    this.path = path;
  }
}

function pathKey(parent: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `${parent}.${key}`
    : `${parent}[${JSON.stringify(key)}]`;
}

function nonPlainReason(value: object): string | null {
  if (value instanceof Map) return 'Map values are not plain wire data';
  if (value instanceof Set) return 'Set values are not plain wire data';
  if (typeof WeakMap !== 'undefined' && value instanceof WeakMap) return 'WeakMap is not wire data';
  if (typeof WeakSet !== 'undefined' && value instanceof WeakSet) return 'WeakSet is not wire data';
  if (typeof Promise !== 'undefined' && value instanceof Promise) return 'Promise is not wire data';
  if (value instanceof Error) return 'Error instances are not plain wire data';
  if (value instanceof RegExp) return 'RegExp values are not plain wire data';
  return null;
}

/**
 * Recursively unwrap reactive Proxies and plain containers into fresh plain
 * objects/arrays that survive MessagePort structured cloning. Primitives pass,
 * `undefined` property values are preserved (like structured clone), `Date`,
 * `ArrayBuffer`, typed-array views and `Blob` are preserved as clone-safe
 * leaves. Functions, symbols, bigint, resource objects and cycles are rejected
 * with a path-qualified CloneUnsafeError instead of failing inside postMessage.
 */
export function toCloneSafe(value: unknown, rootLabel = 'value'): unknown {
  const ancestors = new Set<object>();

  const convert = (input: unknown, path: string): unknown => {
    if (input === null) return null;
    const kind = typeof input;
    if (kind === 'string' || kind === 'number' || kind === 'boolean' || kind === 'undefined') {
      return input;
    }
    if (kind === 'function') {
      throw new CloneUnsafeError(path, 'functions cannot be sent over the worker port');
    }
    if (kind === 'symbol') {
      throw new CloneUnsafeError(path, 'symbols cannot be sent over the worker port');
    }
    if (kind === 'bigint') {
      throw new CloneUnsafeError(path, 'bigint is not JSON-wire-safe');
    }
    const obj = input as object;
    if (obj instanceof Date) return new Date(obj.getTime());
    if (obj instanceof ArrayBuffer) return obj.slice(0);
    if (ArrayBuffer.isView(obj)) return obj;
    if (typeof Blob !== 'undefined' && obj instanceof Blob) return obj;
    const nonPlain = nonPlainReason(obj);
    if (nonPlain) throw new CloneUnsafeError(path, nonPlain);
    if (ancestors.has(obj)) {
      throw new CloneUnsafeError(path, 'circular reference');
    }
    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        const out: unknown[] = [];
        for (let index = 0; index < obj.length; index++) {
          const item: unknown = obj[index];
          out.push(item === undefined ? undefined : convert(item, `${path}[${index}]`));
        }
        return out;
      }
      const source = obj as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(source)) {
        const prop: unknown = source[key];
        out[key] =
          prop === undefined ? undefined : convert(prop, pathKey(path, key));
      }
      return out;
    } finally {
      ancestors.delete(obj);
    }
  };

  return convert(value, rootLabel);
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
