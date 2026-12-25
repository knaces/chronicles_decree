// Shared delete/remove confirmation controller over ConfirmDialog. Owns the
// request payload/open state, busy flag, inline error, preconditions, CAS
// revision resolution, success hook, and canonical failure policy:
// - busy is true while the async action and success hook run;
// - failure (throw, `false`, or `{ ok: false, error | reason }`) keeps the
//   dialog open with an inline error and does not run the success hook;
// - success clears the request, runs the success hook, and closes;
// - cancel/dismiss/request are blocked while busy so a double-confirm or
//   close cannot race an in-flight delete.

import { computed, shallowRef } from 'vue';
import type { ComputedRef } from 'vue';
import { toUiError } from '@/stores/helpers';
import { useOutcomeToasts } from './use-outcome-toasts';

export interface ConfirmDeleteErrorInfo {
  message: string;
  code: string | null;
  requestId: string | null;
}

export interface ConfirmDeleteFailureOutcome {
  ok: false;
  error?: unknown;
  reason?: string;
}

export type ConfirmDeleteOutcome = void | boolean | ConfirmDeleteFailureOutcome;

export interface ConfirmDeleteOptions<P> {
  /** Async delete/remove action; receives the pending payload and resolved revision. */
  run: (payload: P, revision: number) => ConfirmDeleteOutcome | Promise<ConfirmDeleteOutcome>;
  /** Runs after the action succeeds and the confirm closes. */
  onSuccess?: (payload: P, revision: number) => void | Promise<void>;
  /** Resolve the current CAS revision at confirm time (defaults to 0). */
  revision?: (payload: P) => number;
  /** Non-empty reason disables confirm and explains why. */
  precondition?: (payload: P) => string;
  /** Toast after success; left out where a job or another notice reports it. */
  doneMessage?: string;
  /** Fallback inline error when a failure carries no message/reason. */
  fallbackMessage: string;
}

export interface ConfirmDelete<P = void> {
  open: ComputedRef<boolean>;
  payload: ComputedRef<P | null>;
  busy: ComputedRef<boolean>;
  error: ComputedRef<string | null>;
  errorInfo: ComputedRef<ConfirmDeleteErrorInfo | null>;
  disabledReason: ComputedRef<string>;
  confirmDisabled: ComputedRef<boolean>;
  request(payload?: P): boolean;
  cancel(): void;
  onOpen(open: boolean): void;
  confirm(): Promise<boolean>;
  clearError(): void;
  reset(): void;
}

/** Normalize an error/reason into display metadata (message, code, request id). */
export function normalizeConfirmDeleteError(
  error: unknown,
  fallback: string,
): ConfirmDeleteErrorInfo {
  if (error === null || error === undefined) {
    return { message: fallback, code: null, requestId: null };
  }
  const ui = toUiError(error);
  const message = ui.message.trim().length > 0 ? ui.message : fallback;
  const code = ui.code && ui.code !== 'error' ? ui.code : null;
  return { message, code, requestId: ui.requestId ?? null };
}

/** Neutral single-string inline error: message plus optional code/request id. */
export function formatConfirmDeleteError(info: ConfirmDeleteErrorInfo): string {
  const meta: string[] = [];
  if (info.code) meta.push(`Code: ${info.code}`);
  if (info.requestId) meta.push(`Request ID: ${info.requestId}`);
  return meta.length > 0 ? `${info.message} (${meta.join(' - ')})` : info.message;
}

function failureOf(outcome: ConfirmDeleteOutcome): ConfirmDeleteFailureOutcome | null {
  if (outcome === false) return { ok: false };
  if (outcome && typeof outcome === 'object' && outcome.ok === false) return outcome;
  return null;
}

export function useConfirmDelete<P = void>(
  options: ConfirmDeleteOptions<P>,
): ConfirmDelete<P> {
  const pending = shallowRef<{ payload: P } | null>(null);
  const busyState = shallowRef(false);
  const errorState = shallowRef<ConfirmDeleteErrorInfo | null>(null);

  const toasts = useOutcomeToasts();

  const open = computed<boolean>(() => pending.value !== null);
  const payload = computed<P | null>(() =>
    pending.value ? pending.value.payload : null,
  );
  const busy = computed<boolean>(() => busyState.value);
  const errorInfo = computed<ConfirmDeleteErrorInfo | null>(() => errorState.value);
  const error = computed<string | null>(() =>
    errorInfo.value ? formatConfirmDeleteError(errorInfo.value) : null,
  );
  const disabledReason = computed<string>(() => {
    const current = pending.value;
    if (!current || !options.precondition) return '';
    return options.precondition(current.payload);
  });
  const confirmDisabled = computed<boolean>(
    () => busyState.value || disabledReason.value.length > 0,
  );

  function request(next?: P): boolean {
    if (busyState.value) return false;
    pending.value = { payload: next as P };
    errorState.value = null;
    return true;
  }

  function clearError(): void {
    errorState.value = null;
  }

  function cancel(): void {
    if (busyState.value || pending.value === null) return;
    pending.value = null;
    errorState.value = null;
  }

  function onOpen(openValue: boolean): void {
    if (!openValue) cancel();
  }

  function reset(): void {
    pending.value = null;
    errorState.value = null;
  }

  function setFailure(errorValue: unknown, fallback: string): void {
    errorState.value = normalizeConfirmDeleteError(errorValue, fallback);
    toasts.failed(errorState.value.message);
  }

  async function confirm(): Promise<boolean> {
    if (busyState.value || pending.value === null) return false;
    if (disabledReason.value.length > 0) return false;
    const current = pending.value;
    const revision = options.revision ? options.revision(current.payload) : 0;
    busyState.value = true;
    errorState.value = null;
    let outcome: ConfirmDeleteOutcome;
    try {
      outcome = await options.run(current.payload, revision);
    } catch (err) {
      setFailure(err, options.fallbackMessage);
      busyState.value = false;
      return false;
    }
    const failure = failureOf(outcome);
    if (failure) {
      const reason = failure.reason && failure.reason.trim().length > 0 ? failure.reason : '';
      setFailure(failure.error, reason || options.fallbackMessage);
      busyState.value = false;
      return false;
    }
    pending.value = null;
    errorState.value = null;
    if (options.doneMessage) toasts.done(options.doneMessage);
    try {
      await options.onSuccess?.(current.payload, revision);
    } finally {
      busyState.value = false;
    }
    return true;
  }

  return {
    open,
    payload,
    busy,
    error,
    errorInfo,
    disabledReason,
    confirmDisabled,
    request,
    cancel,
    onOpen,
    confirm,
    clearError,
    reset,
  };
}
