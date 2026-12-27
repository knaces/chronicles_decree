// Normalize thrown values to a display message and format surfaced UiError
// fields with a request id suffix when present.

/** Structural subset of UiError used by pure display formatters. */
export interface ErrorDisplayFields {
  message?: unknown;
  requestId?: unknown;
}

/**
 * Format an error-shape object for inline alerts: trimmed message with
 * `Request failed` fallback plus `(Request ID: ...)` when a request id exists.
 */
export function formatUiErrorText(
  error: ErrorDisplayFields | null | undefined,
  fallback = 'Request failed',
): string {
  if (!error) return '';
  const message = typeof error.message === 'string' ? error.message.trim() : '';
  const base = message.length > 0 ? message : fallback;
  const requestId =
    typeof error.requestId === 'string' && error.requestId.length > 0
      ? error.requestId
      : '';
  return requestId.length > 0 ? `${base} (Request ID: ${requestId})` : base;
}

/** The reason the server gave in words (`details.detail`), or ''. */
export function errorReason(error: { details?: unknown } | null | undefined): string {
  const details = error?.details as { detail?: unknown } | null | undefined;
  return typeof details?.detail === 'string' ? details.detail.trim() : '';
}

/** The message, and behind it the reason the server gave in words. */
export function errorWithReasons(error: { message: string; details?: unknown }): string {
  const reasons = errorReason(error);
  return reasons ? `${error.message}: ${reasons}` : error.message;
}

/**
 * Extract a display message from a thrown value. Errors use their `message`
 * (falling back when blank and a fallback is supplied); non-Error values use
 * the explicit fallback when present, otherwise `String(error)`.
 */
export function errorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) {
    if (error.message.length > 0) return error.message;
    return fallback ?? error.message;
  }
  if (fallback !== undefined) return fallback;
  return String(error);
}
