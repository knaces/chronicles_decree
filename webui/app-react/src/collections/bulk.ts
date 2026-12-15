// Sequential bulk runner (ui-collections-guided.md 5.3, 8.1). Serial by
// design: a 100-row delete opens one socket at a time, never 100. It stops only
// on an abort; one failed row does not stop the rest, and the caller prunes the
// successes while keeping the failures selected. A 404 counts as success
// because the row is already gone (C-09), so it is never reported as a failure.
//
// This module stays free of the data layer (the collection base imports no
// `../api`): a 404 is read structurally from the error's `status`, which is the
// same field an `ApiError` carries.

/** The one cap for every bulk action; above it the ActionBar refuses to run. */
export const BULK_CAP = 100;

export interface BulkFailure {
  key: string;
  message: string;
}

export interface BulkProgress {
  key: string;
  /** Completed rows so far, 1-based (`N of total`). */
  index: number;
  total: number;
  ok: boolean;
}

export interface BulkOptions {
  signal?: AbortSignal;
  onProgress?(progress: BulkProgress): void;
  /** Test seam; production always uses `BULK_CAP`. */
  cap?: number;
}

export interface BulkResult {
  ok: string[];
  failed: BulkFailure[];
  cancelled: boolean;
  /** Present only when the selection exceeded the cap and nothing ran. */
  capped?: boolean;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return "The operation failed.";
}

/** One row failed, but the entity is already gone: prune it, do not report it. */
function isAlreadyGone(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Runs `op` once per key in order. Resolves with the successes, the failures,
 * and whether an abort stopped the run; it never rejects for a row failure.
 */
export async function runBulk(
  keys: readonly string[],
  op: (key: string) => Promise<void>,
  options: BulkOptions = {},
): Promise<BulkResult> {
  const cap = options.cap ?? BULK_CAP;
  if (keys.length > cap) {
    return { ok: [], failed: [], cancelled: false, capped: true };
  }

  const ok: string[] = [];
  const failed: BulkFailure[] = [];
  let cancelled = false;
  const total = keys.length;

  for (let index = 0; index < total; index += 1) {
    if (isAborted(options.signal)) {
      cancelled = true;
      break;
    }
    const key = keys[index];
    if (key === undefined) continue;
    let rowOk = true;
    try {
      await op(key);
    } catch (error) {
      if (isAborted(options.signal)) {
        cancelled = true;
        break;
      }
      if (isAlreadyGone(error)) {
        rowOk = true;
      } else {
        rowOk = false;
        failed.push({ key, message: messageOf(error) });
      }
    }
    if (rowOk) ok.push(key);
    options.onProgress?.({ key, index: index + 1, total, ok: rowOk });
  }

  return { ok, failed, cancelled };
}
