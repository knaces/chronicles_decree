import { isConflictError, toUiError } from './helpers';
import { withStepUp } from './step-up';
import type { StoreResult, UiError } from './types';

/** Conflict fields derived from a conflict-shaped UiError. */
export interface UiConflictFields {
  message: string;
  code: string;
  current: unknown;
}

export interface StoreMutationOptions<T> {
  /** Settlement generation guard; when false, state callbacks are skipped. */
  isCurrent?: () => boolean;
  onSuccess?: (value: T) => void;
  onError?: (error: UiError) => void;
  onConflict?: (error: UiError, conflict: UiConflictFields) => void;
  /** Called instead of `onConflict` when a conflict settles for a stale generation. */
  onStaleConflict?: (error: UiError, conflict: UiConflictFields) => void;
}

/**
 * Map a conflict-shaped UiError into its conflict record (`current` preserved);
 * returns null for non-conflict errors.
 */
export function conflictFromUi(ui: UiError): UiConflictFields | null {
  const normalized = toUiError(ui);
  if (!isConflictError(normalized)) return null;
  return { message: normalized.message, code: normalized.code, current: normalized.current };
}

/**
 * Shared store mutation wrapper: runs through the session store's single-flight
 * step-up prompt (a 403 step_up_required retries once after verified step-up)
 * and normalizes thrown errors into a StoreResult with UiError (preserving
 * conflict `current`, details, request id and status). State callbacks run
 * only for the current generation (conflicts for stale generations route to
 * `onStaleConflict`).
 */
export async function runStoreMutation<T>(
  run: () => Promise<T>,
  options: StoreMutationOptions<T> = {},
): Promise<StoreResult<T>> {
  const current = (): boolean => !options.isCurrent || options.isCurrent();
  try {
    const value = await withStepUp(run);
    if (current()) options.onSuccess?.(value);
    return { ok: true, value };
  } catch (err) {
    const error = toUiError(err);
    const conflict = conflictFromUi(error);
    if (conflict) {
      if (current()) options.onConflict?.(error, conflict);
      else options.onStaleConflict?.(error, conflict);
      return { ok: false, error };
    }
    if (current()) options.onError?.(error);
    return { ok: false, error };
  }
}
