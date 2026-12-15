// The one dirty/save baseline for editor surfaces (ui-editor-shell.md 4.6,
// 4.9, 4.10; E-03/E-04/E-12/E-18).
//
// `useDraft(surfaceId, channels)` owns one `@mantine/form` instance per surface
// with the channels as top-level subpaths: `initialValues` is
// `{ <channelId>: <value> }`, a channel path is exactly `channelId`, and a field
// path is `${channelId}.${path}`. The form is the only dirty and validation
// source (E-03): `form.isDirty(channelId)` decides dirty, `form.validate()` is
// the only validator, and `form.errors` carries the messages. Nothing in this
// file or in `draft-store.ts` compares values.
//
// The module store still carries the draft for E-04: every form change mirrors
// values, baseline, token, status, and the form's dirty verdict into the
// slice keyed by surface id, so a host transfer (unmount/remount) seeds the new
// form from the stored draft and restores the stored baseline without a second
// `load()`. The same mirror is what the tab dirty predicate and the unload
// guard read without React.
//
// Save keeps the plan's rules: one save in flight (a second call joins the live
// one), only dirty channels written, per-channel sequential writes that stop at
// the first failure, opaque tokens, and a 409 mapped through `normalizeConflict`
// to an explicit Reload/Overwrite choice. Only `overwrite` writes without a
// token, always after `form.validate()`. Baseline advance follows plan 4.6: the
// server echo always becomes that channel's snapshot, and it becomes the live
// value only when the user did not edit during the write. That test is reference
// identity against the exact object handed to the writer -- v9 clones the values
// tree on any write, so an edit during the write breaks it -- and never a second
// deep comparer. Then every channel re-evaluates because v9 does not recompute
// dirty on a snapshot change: an untouched channel reports `saved` and returns
// to `clean`, a channel edited during the write keeps its own text and stays
// `dirty` against the server truth. Registration stays in effects and is
// ref-counted by the tab registry. No DOM access and no transport call lives
// here.

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useForm } from "@mantine/form";
import type { FormValidationResult, UseFormReturnType } from "@mantine/form";
import { registerDirtyPredicate, registerSaveHandler } from "../shell/tabs/dirty-guard";
import type { KeyBinding } from "../shell/key-scope";
import { normalizeConflict } from "./conflict";
import type { DraftConflict } from "./conflict";
import {
  getChannelState,
  getDraftSlice,
  opaqueToken,
  setChannelState,
  subscribeDraft,
} from "./draft-store";
import type { DraftChannelState, DraftStatus, DraftToken } from "./draft-store";

/** How long a channel reports `saved` before it returns to `clean` (plan 4.2). */
export const SAVED_HOLD_MS = 2000;

export interface DraftChannel<T = unknown> {
  /** Stable channel id inside one surface, e.g. "history" or "appearance". */
  id: string;
  load(): Promise<{ value: T; token: DraftToken }>;
  /** Conditional write unless `overwrite` is set; returns the server echo. */
  writer(
    next: T,
    token: DraftToken,
    opts: { overwrite: boolean },
  ): Promise<{ value: T; token: DraftToken }>;
  /** Non-null field errors block the write and put the channel in `invalid`. */
  validate?(next: T): Record<string, string> | null;
  /**
   * Scoped reconciliation for a 409 (plan 4.10). `current` is the 409 row value
   * and `initial` this channel's baseline. Return `{ merged }` only when the
   * channel's own domain is unchanged in that row -- `merged` is the value the
   * controller retries once with the new token. Return `null` when the same
   * domain changed: that is a real conflict.
   */
  reconcile?(current: T, initial: T): { merged: T } | null;
}

export interface DraftSaveError {
  channelId: string;
  message: string;
  requestId?: string;
}

export interface DraftLoadError {
  channelId: string;
  message: string;
}

export type DraftSaveOutcome = "saved" | "invalid" | "error" | "conflict";

/** The one form shape: channel id -> channel value, fields as subpaths. */
export type DraftForm = UseFormReturnType<Record<string, unknown>>;

export interface DraftController {
  /** Channel id -> live value, straight from `form.values`. */
  values: Record<string, unknown>;
  /** The live form, so page code can bind `getInputProps("channel.field")`. */
  form: DraftForm;
  /** Sets `channelId` (bare path) or `channelId.path` for one field. */
  setValue(channelId: string, path: string, value: unknown): void;
  isDirty: boolean;
  dirtyChannels: string[];
  status: DraftStatus;
  channelStatus(channelId: string): DraftStatus;
  saving: boolean;
  canSave: boolean;
  /** Present only while a channel is in `conflict` after a real 409. */
  conflict: DraftConflict | null;
  saveError: DraftSaveError | null;
  loadError: DraftLoadError | null;
  /** channelId -> field -> message, grouped from `form.errors`. */
  fieldErrors: Record<string, Record<string, string>>;
  save(): Promise<DraftSaveOutcome>;
  discard(channelId?: string): void;
  reload(channelId?: string): Promise<void>;
  reloadChannel(channelId: string): Promise<void>;
  overwrite(channelId: string): Promise<DraftSaveOutcome>;
}

interface SurfaceRuntime {
  /** Bumped by owner teardown so in-flight work cannot resurrect a slice. */
  epoch: number;
  version: number;
  listeners: Set<() => void>;
  loading: Set<string>;
  saving: boolean;
  pending: Promise<DraftSaveOutcome> | null;
  /** The live form of the current mount; null between an unmount and remount. */
  form: DraftForm | null;
  errors: Map<string, DraftSaveError>;
  conflicts: Map<string, DraftConflict>;
  loadErrors: Map<string, string>;
  savedTimers: Map<string, ReturnType<typeof setTimeout>>;
}

const runtimes = new Map<string, SurfaceRuntime>();

function createRuntime(): SurfaceRuntime {
  return {
    epoch: 0,
    version: 0,
    listeners: new Set(),
    loading: new Set(),
    saving: false,
    pending: null,
    form: null,
    errors: new Map(),
    conflicts: new Map(),
    loadErrors: new Map(),
    savedTimers: new Map(),
  };
}

function runtimeFor(surfaceId: string): SurfaceRuntime {
  let runtime = runtimes.get(surfaceId);
  if (!runtime) {
    runtime = createRuntime();
    runtimes.set(surfaceId, runtime);
  }
  return runtime;
}

function bump(runtime: SurfaceRuntime): void {
  runtime.version += 1;
  for (const listener of [...runtime.listeners]) listener();
}

function subscribeRuntime(surfaceId: string, listener: () => void): () => void {
  const runtime = runtimeFor(surfaceId);
  runtime.listeners.add(listener);
  return () => {
    runtime.listeners.delete(listener);
  };
}

/**
 * Owner-only teardown on close, next to `clearDraft(surfaceId)`. Drops the
 * in-flight latch, errors, conflict payloads, and saved timers for the surface.
 */
export function clearDraftRuntime(surfaceId: string): void {
  const runtime = runtimes.get(surfaceId);
  if (!runtime) return;
  runtime.epoch += 1;
  for (const timer of runtime.savedTimers.values()) clearTimeout(timer);
  runtime.savedTimers.clear();
  runtime.loading.clear();
  runtime.errors.clear();
  runtime.conflicts.clear();
  runtime.loadErrors.clear();
  runtime.saving = false;
  runtime.pending = null;
  runtime.form = null;
  runtimes.delete(surfaceId);
  bump(runtime);
}

function clearSavedTimer(runtime: SurfaceRuntime, channelId: string): void {
  const timer = runtime.savedTimers.get(channelId);
  if (timer === undefined) return;
  clearTimeout(timer);
  runtime.savedTimers.delete(channelId);
}

function scheduleSavedToClean(
  surfaceId: string,
  runtime: SurfaceRuntime,
  epoch: number,
  channelId: string,
): void {
  clearSavedTimer(runtime, channelId);
  const timer = setTimeout(() => {
    runtime.savedTimers.delete(channelId);
    if (runtime.epoch !== epoch) return;
    const state = getChannelState(surfaceId, channelId);
    if (!state || state.status !== "saved") return;
    setChannelState(surfaceId, channelId, { ...state, status: "clean" });
    bump(runtime);
  }, SAVED_HOLD_MS);
  runtime.savedTimers.set(channelId, timer);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return "The save failed.";
}

function requestIdOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const value = error.requestId;
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The registry predicate: the mirrored form verdict, never a value compare. */
function isSurfaceDirty(surfaceId: string): boolean {
  const slice = getDraftSlice(surfaceId);
  if (!slice) return false;
  return Object.values(slice).some((state) => state.dirty);
}

function aggregateStatus(
  states: DraftChannelState[],
  saving: boolean,
  isDirty: boolean,
): DraftStatus {
  if (saving) return "saving";
  if (states.some((state) => state.status === "conflict")) return "conflict";
  if (states.some((state) => state.status === "error")) return "error";
  if (states.some((state) => state.status === "invalid")) return "invalid";
  if (isDirty) return "dirty";
  if (states.some((state) => state.status === "saved")) return "saved";
  return "clean";
}

/** Edit rule: a conflict is resolved by Reload/Overwrite, not by typing. */
function statusAfterEdit(previous: DraftStatus, dirty: boolean): DraftStatus {
  if (previous === "saving" || previous === "conflict") return previous;
  return dirty ? "dirty" : "clean";
}

function hasChannelErrors(errors: Record<string, unknown>, channelId: string): boolean {
  return Object.keys(errors).some(
    (key) => key === channelId || key.startsWith(`${channelId}.`),
  );
}

function groupFieldErrors(errors: Record<string, unknown>): Record<string, Record<string, string>> {
  const grouped: Record<string, Record<string, string>> = {};
  for (const [key, raw] of Object.entries(errors)) {
    if (raw === undefined || raw === null || raw === false || raw === "") continue;
    const index = key.indexOf(".");
    const channelId = index === -1 ? key : key.slice(0, index);
    const field = index === -1 ? "" : key.slice(index + 1);
    const fields = grouped[channelId] ?? {};
    fields[field] = typeof raw === "string" ? raw : String(raw);
    grouped[channelId] = fields;
  }
  return grouped;
}

/** The only validator: each channel's `validate` mapped onto form paths. */
function validateChannels(
  channels: DraftChannel<unknown>[],
  values: Record<string, unknown>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const channel of channels) {
    if (!channel.validate) continue;
    const result = channel.validate(values[channel.id]);
    if (!result) continue;
    for (const [field, message] of Object.entries(result)) {
      errors[field === "" ? channel.id : `${channel.id}.${field}`] = message;
    }
  }
  return errors;
}

/**
 * v9 `setInitialValues` only replaces the snapshot ref; channel dirty flags are
 * stale until a value write recomputes them against the new snapshot. Re-setting
 * each channel to its current value does exactly that (the value is
 * reference-equal, so no value change and no `onValuesChange`).
 */
function reevaluateDirty(form: DraftForm, channels: DraftChannel<unknown>[]): void {
  const values = form.getValues();
  for (const channel of channels) {
    form.setFieldValue(channel.id, values[channel.id]);
  }
}

interface SyncOverride {
  token?: DraftToken;
  status?: DraftStatus;
}

/** Mirrors one channel from the form; skips channels the load has not written. */
function syncChannel(
  surfaceId: string,
  form: DraftForm,
  channelId: string,
  override: SyncOverride = {},
): DraftChannelState | null {
  const current = getChannelState(surfaceId, channelId);
  if (!current) return null;
  const snapshot = form.getInitialValues();
  const initial = Object.prototype.hasOwnProperty.call(snapshot, channelId)
    ? snapshot[channelId]
    : current.initial;
  const next: DraftChannelState = {
    values: form.getValues()[channelId],
    initial,
    token: override.token !== undefined ? override.token : current.token,
    status: override.status !== undefined ? override.status : current.status,
    dirty: form.isDirty(channelId),
  };
  setChannelState(surfaceId, channelId, next);
  return next;
}

function mirrorChannels(
  surfaceId: string,
  form: DraftForm,
  channels: DraftChannel<unknown>[],
): void {
  for (const channel of channels) syncChannel(surfaceId, form, channel.id);
}

/**
 * `onValuesChange` mirror: the form owns the edit, the store records values and
 * the form's dirty verdict for the channels whose value reference changed.
 */
function mirrorChanges(
  surfaceId: string,
  form: DraftForm,
  channels: DraftChannel<unknown>[],
  values: Record<string, unknown>,
  previous: Record<string, unknown>,
): void {
  const runtime = runtimeFor(surfaceId);
  let changed = false;
  for (const channel of channels) {
    if (values[channel.id] === previous[channel.id]) continue;
    const current = getChannelState(surfaceId, channel.id);
    if (!current) continue;
    clearSavedTimer(runtime, channel.id);
    runtime.errors.delete(channel.id);
    runtime.loadErrors.delete(channel.id);
    const dirty = form.isDirty(channel.id);
    const next = syncChannel(surfaceId, form, channel.id, {
      status: statusAfterEdit(current.status, dirty),
    });
    if (next) changed = true;
  }
  if (changed) bump(runtime);
}

/** Writes a freshly loaded value as both live value and baseline. */
function adoptLoaded(
  surfaceId: string,
  form: DraftForm | null,
  channels: DraftChannel<unknown>[],
  channelId: string,
  value: unknown,
  token: DraftToken,
): void {
  if (!form) {
    setChannelState(surfaceId, channelId, {
      values: value,
      initial: value,
      token: opaqueToken(token),
      status: "clean",
      dirty: false,
    });
    return;
  }
  form.setInitialValues({ ...form.getInitialValues(), [channelId]: value });
  form.setFieldValue(channelId, value);
  reevaluateDirty(form, channels);
  const dirty = form.isDirty(channelId);
  setChannelState(surfaceId, channelId, {
    values: form.getValues()[channelId],
    initial: form.getInitialValues()[channelId],
    token: opaqueToken(token),
    status: dirty ? "dirty" : "clean",
    dirty,
  });
}

/** First load per channel per surface. A failed load is `error` + `reload`. */
function startLoad(
  surfaceId: string,
  channel: DraftChannel<unknown>,
  channels: DraftChannel<unknown>[],
): void {
  const runtime = runtimeFor(surfaceId);
  if (runtime.loading.has(channel.id)) return;
  if (getChannelState(surfaceId, channel.id)) return;
  runtime.loading.add(channel.id);
  const epoch = runtime.epoch;
  void (async () => {
    try {
      const loaded = await channel.load();
      if (runtime.epoch !== epoch) return;
      adoptLoaded(surfaceId, runtime.form, channels, channel.id, loaded.value, loaded.token);
      runtime.errors.delete(channel.id);
      runtime.conflicts.delete(channel.id);
      runtime.loadErrors.delete(channel.id);
    } catch (error) {
      if (runtime.epoch !== epoch) return;
      const state = getChannelState(surfaceId, channel.id);
      if (state) {
        setChannelState(surfaceId, channel.id, { ...state, status: "error" });
      } else {
        setChannelState(surfaceId, channel.id, {
          values: undefined,
          initial: undefined,
          token: "",
          status: "error",
          dirty: false,
        });
      }
      runtime.loadErrors.set(channel.id, messageOf(error));
    } finally {
      runtime.loading.delete(channel.id);
      bump(runtime);
    }
  })();
}

function ensureLoaded(surfaceId: string, channels: DraftChannel<unknown>[]): void {
  for (const channel of channels) startLoad(surfaceId, channel, channels);
}

/**
 * Mount-time reconciliation for E-04 and for a load that resolved while no form
 * was attached (a StrictMode cleanup gap): seed missing values from the stored
 * draft, restore the stored baseline, then re-evaluate and mirror.
 */
function reconcileFormWithStore(
  surfaceId: string,
  form: DraftForm,
  channels: DraftChannel<unknown>[],
): void {
  const slice = getDraftSlice(surfaceId);
  if (slice) {
    const snapshot = { ...form.getInitialValues() };
    let changed = false;
    for (const channel of channels) {
      const state = slice[channel.id];
      if (!state) continue;
      if (form.getValues()[channel.id] === undefined && state.values !== undefined) {
        form.setFieldValue(channel.id, state.values);
      }
      snapshot[channel.id] = state.initial;
      changed = true;
    }
    if (changed) form.setInitialValues(snapshot);
  }
  reevaluateDirty(form, channels);
  mirrorChannels(surfaceId, form, channels);
}

function markInvalid(
  surfaceId: string,
  runtime: SurfaceRuntime,
  epoch: number,
  errors: Record<string, unknown>,
  channels: DraftChannel<unknown>[],
): void {
  if (runtime.epoch !== epoch) return;
  for (const channel of channels) {
    if (!hasChannelErrors(errors, channel.id)) continue;
    const state = getChannelState(surfaceId, channel.id);
    if (state) setChannelState(surfaceId, channel.id, { ...state, status: "invalid" });
  }
  bump(runtime);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

type ValidationReturn = FormValidationResult | PromiseLike<FormValidationResult>;

function isThenable(value: ValidationReturn): value is PromiseLike<FormValidationResult> {
  return isPromiseLike(value);
}

/**
 * `form.validate()` is synchronous for sync rules; awaiting it unconditionally
 * would still yield a microtask, which would let a keystroke land between the
 * save start and its first write. The sync path never suspends.
 */
function validate(form: DraftForm): ValidationReturn {
  return form.validate() as ValidationReturn;
}

function applyError(
  surfaceId: string,
  runtime: SurfaceRuntime,
  epoch: number,
  channelId: string,
  error: unknown,
): void {
  if (runtime.epoch !== epoch) return;
  const state = getChannelState(surfaceId, channelId);
  if (!state) return;
  setChannelState(surfaceId, channelId, { ...state, status: "error" });
  const requestId = requestIdOf(error);
  const failure: DraftSaveError = { channelId, message: messageOf(error) };
  if (requestId !== undefined) failure.requestId = requestId;
  runtime.errors.set(channelId, failure);
  bump(runtime);
}

function applyConflict(
  surfaceId: string,
  runtime: SurfaceRuntime,
  epoch: number,
  conflict: DraftConflict,
): void {
  if (runtime.epoch !== epoch) return;
  const state = getChannelState(surfaceId, conflict.channelId);
  if (!state) return;
  // Local edits are kept: Reload or Overwrite is the user's choice, never a
  // silent last-write-wins and never silent data loss (plan 4.10).
  setChannelState(surfaceId, conflict.channelId, { ...state, status: "conflict" });
  runtime.conflicts.set(conflict.channelId, conflict);
  bump(runtime);
}

/**
 * Plan 4.6 baseline advance: the echo becomes the snapshot for that channel and
 * nothing else moves. It also becomes the live value, but only when the live
 * value is still the exact object the writer was handed (`sent`): v9 clones the
 * values tree on any form write, so an edit during the write breaks that
 * identity and the draft keeps the user's text, dirty against the server truth,
 * instead of being clobbered.
 */
function applyEcho(
  surfaceId: string,
  runtime: SurfaceRuntime,
  epoch: number,
  form: DraftForm,
  channels: DraftChannel<unknown>[],
  channelId: string,
  echo: { value: unknown; token: DraftToken },
  sent: unknown,
): void {
  if (runtime.epoch !== epoch) return;
  if (!getChannelState(surfaceId, channelId)) return;
  const liveForm = runtime.form ?? form;
  const untouched = liveForm.getValues()[channelId] === sent;
  liveForm.setInitialValues({ ...liveForm.getInitialValues(), [channelId]: echo.value });
  if (untouched) liveForm.setFieldValue(channelId, echo.value);
  reevaluateDirty(liveForm, channels);
  const dirty = liveForm.isDirty(channelId);
  syncChannel(surfaceId, liveForm, channelId, {
    token: echo.token,
    status: dirty ? "dirty" : "saved",
  });
  mirrorChannels(surfaceId, liveForm, channels);
  runtime.errors.delete(channelId);
  runtime.conflicts.delete(channelId);
  runtime.loadErrors.delete(channelId);
  clearSavedTimer(runtime, channelId);
  if (!dirty) scheduleSavedToClean(surfaceId, runtime, epoch, channelId);
  bump(runtime);
}

/**
 * One channel write plus the one allowed scoped-reconciliation retry. Returns
 * only `saved`, `conflict`, or `error`; the caller stops on the first failure.
 */
async function writeChannel(
  surfaceId: string,
  runtime: SurfaceRuntime,
  epoch: number,
  form: DraftForm,
  channels: DraftChannel<unknown>[],
  channel: DraftChannel<unknown>,
  requested: unknown,
  token: DraftToken,
  overwrite: boolean,
): Promise<DraftSaveOutcome> {
  let request = requested;
  let requestToken = token;
  let retried = false;
  // The exact object handed to the writer, captured once: `applyEcho` compares
  // against it by reference identity, because v9 clones the values tree on any
  // write (the same identity rule the dirty/mirror code uses).
  const sent = (runtime.form ?? form).getValues()[channel.id];
  for (;;) {
    try {
      const echo = await channel.writer(request, requestToken, { overwrite });
      applyEcho(surfaceId, runtime, epoch, form, channels, channel.id, echo, sent);
      return "saved";
    } catch (error) {
      if (runtime.epoch !== epoch) return "saved";
      const conflict = normalizeConflict(channel.id, error);
      if (!conflict) {
        applyError(surfaceId, runtime, epoch, channel.id, error);
        return "error";
      }
      const liveForm = runtime.form ?? form;
      if (!retried && !overwrite && channel.reconcile && conflict.current !== undefined) {
        const snapshot = liveForm.getInitialValues();
        const initial = Object.prototype.hasOwnProperty.call(snapshot, channel.id)
          ? snapshot[channel.id]
          : undefined;
        const merged = channel.reconcile(conflict.current, initial);
        if (merged) {
          retried = true;
          request = merged.merged;
          requestToken = conflict.currentToken ?? "";
          continue;
        }
      }
      applyConflict(surfaceId, runtime, epoch, conflict);
      return "conflict";
    }
  }
}

async function runSave(
  surfaceId: string,
  runtime: SurfaceRuntime,
  epoch: number,
  channels: DraftChannel<unknown>[],
): Promise<DraftSaveOutcome> {
  const form = runtime.form;
  if (!form) return "error";
  const dirty = channels.filter(
    (channel) =>
      form.isDirty(channel.id) && getChannelState(surfaceId, channel.id) !== undefined,
  );
  if (dirty.length === 0) return "saved";
  const rawValidation = validate(form);
  const validation = isThenable(rawValidation) ? await rawValidation : rawValidation;
  if (validation.hasErrors) {
    markInvalid(surfaceId, runtime, epoch, validation.errors, channels);
    return "invalid";
  }
  for (const channel of dirty) {
    if (runtime.epoch !== epoch) return "saved";
    const state = getChannelState(surfaceId, channel.id);
    if (!state) continue;
    const liveForm = runtime.form ?? form;
    setChannelState(surfaceId, channel.id, { ...state, status: "saving" });
    const outcome = await writeChannel(
      surfaceId,
      runtime,
      epoch,
      liveForm,
      channels,
      channel,
      liveForm.getValues()[channel.id],
      state.token,
      false,
    );
    if (outcome !== "saved") return outcome;
  }
  return "saved";
}

function firstDirtyChannel(surfaceId: string, form: DraftForm | null): string | undefined {
  if (!form) return undefined;
  const slice = getDraftSlice(surfaceId);
  if (!slice) return undefined;
  return Object.keys(slice).find((channelId) => form.isDirty(channelId));
}

/** One save (or overwrite) per surface; a second call joins the live one. */
function startSave(
  surfaceId: string,
  run: (runtime: SurfaceRuntime, epoch: number) => Promise<DraftSaveOutcome>,
): Promise<DraftSaveOutcome> {
  const runtime = runtimeFor(surfaceId);
  if (runtime.pending) return runtime.pending;
  const epoch = runtime.epoch;
  runtime.saving = true;
  bump(runtime);
  const promise = run(runtime, epoch)
    .catch((error: unknown) => {
      // A throw outside a writer (a broken validate/reconcile) is still a save
      // failure, never an unhandled rejection.
      const channelId = firstDirtyChannel(surfaceId, runtime.form);
      if (channelId !== undefined) {
        applyError(surfaceId, runtime, epoch, channelId, error);
      }
      return "error" as DraftSaveOutcome;
    })
    .finally(() => {
      if (runtime.epoch === epoch) runtime.saving = false;
      if (runtime.pending === promise) runtime.pending = null;
      bump(runtime);
    });
  runtime.pending = promise;
  return promise;
}

function saveSurface(
  surfaceId: string,
  channels: DraftChannel<unknown>[],
): Promise<DraftSaveOutcome> {
  return startSave(surfaceId, (runtime, epoch) =>
    runSave(surfaceId, runtime, epoch, channels),
  );
}

/**
 * The only unconditional path: `form.validate()` first, then write without a
 * token. Other channels' errors never block this deliberate overwrite, but an
 * error inside the overwritten channel does.
 */
function overwriteSurface(
  surfaceId: string,
  channels: DraftChannel<unknown>[],
  channelId: string,
): Promise<DraftSaveOutcome> {
  return startSave(surfaceId, async (runtime, epoch) => {
    const form = runtime.form;
    const channel = channels.find((entry) => entry.id === channelId);
    if (!form || !channel || !getChannelState(surfaceId, channelId)) return "error";
    const rawValidation = validate(form);
    const validation = isThenable(rawValidation) ? await rawValidation : rawValidation;
    if (validation.hasErrors) {
      markInvalid(surfaceId, runtime, epoch, validation.errors, channels);
      if (hasChannelErrors(validation.errors, channelId)) return "invalid";
    }
    const liveForm = runtime.form ?? form;
    const state = getChannelState(surfaceId, channelId);
    if (!state) return "error";
    setChannelState(surfaceId, channelId, { ...state, status: "saving" });
    return writeChannel(
      surfaceId,
      runtime,
      epoch,
      liveForm,
      channels,
      channel,
      liveForm.getValues()[channelId],
      "",
      true,
    );
  });
}

function discardChannels(surfaceId: string, channelId?: string): void {
  const slice = getDraftSlice(surfaceId);
  if (!slice) return;
  const runtime = runtimeFor(surfaceId);
  const form = runtime.form;
  for (const id of Object.keys(slice)) {
    if (channelId !== undefined && id !== channelId) continue;
    const state = getChannelState(surfaceId, id);
    if (!state) continue;
    clearSavedTimer(runtime, id);
    runtime.errors.delete(id);
    runtime.conflicts.delete(id);
    runtime.loadErrors.delete(id);
    if (!form) {
      setChannelState(surfaceId, id, {
        ...state,
        values: state.initial,
        status: "clean",
        dirty: false,
      });
      continue;
    }
    form.setFieldValue(id, form.getInitialValues()[id]);
    syncChannel(surfaceId, form, id, {
      status: form.isDirty(id) ? "dirty" : "clean",
    });
  }
  if (form) form.clearErrors();
  bump(runtime);
}

async function reloadChannels(
  surfaceId: string,
  channels: DraftChannel<unknown>[],
  channelId?: string,
): Promise<void> {
  const runtime = runtimeFor(surfaceId);
  const epoch = runtime.epoch;
  for (const channel of channels) {
    if (channelId !== undefined && channel.id !== channelId) continue;
    if (runtime.epoch !== epoch) return;
    clearSavedTimer(runtime, channel.id);
    runtime.errors.delete(channel.id);
    runtime.conflicts.delete(channel.id);
    runtime.loadErrors.delete(channel.id);
    try {
      const loaded = await channel.load();
      if (runtime.epoch !== epoch) return;
      adoptLoaded(surfaceId, runtime.form, channels, channel.id, loaded.value, loaded.token);
      runtime.errors.delete(channel.id);
      runtime.conflicts.delete(channel.id);
      runtime.loadErrors.delete(channel.id);
    } catch (error) {
      if (runtime.epoch !== epoch) return;
      const state = getChannelState(surfaceId, channel.id);
      if (state) {
        setChannelState(surfaceId, channel.id, { ...state, status: "error" });
      } else {
        setChannelState(surfaceId, channel.id, {
          values: undefined,
          initial: undefined,
          token: "",
          status: "error",
          dirty: false,
        });
      }
      runtime.loadErrors.set(channel.id, messageOf(error));
    }
    bump(runtime);
  }
}

/** Conflict resolution: adopt the 409 row, drop local edits, clean + new token. */
async function reloadFromConflict(
  surfaceId: string,
  channels: DraftChannel<unknown>[],
  channelId: string,
): Promise<void> {
  const runtime = runtimeFor(surfaceId);
  const conflict = runtime.conflicts.get(channelId);
  if (!conflict || conflict.current === undefined) {
    await reloadChannels(surfaceId, channels, channelId);
    return;
  }
  const state = getChannelState(surfaceId, channelId);
  if (!state) return;
  clearSavedTimer(runtime, channelId);
  runtime.conflicts.delete(channelId);
  runtime.errors.delete(channelId);
  runtime.loadErrors.delete(channelId);
  const form = runtime.form;
  if (!form) {
    setChannelState(surfaceId, channelId, {
      values: conflict.current,
      initial: conflict.current,
      token: conflict.currentToken ?? "",
      status: "clean",
      dirty: false,
    });
    return;
  }
  form.clearErrors();
  form.setInitialValues({ ...form.getInitialValues(), [channelId]: conflict.current });
  form.setFieldValue(channelId, conflict.current);
  reevaluateDirty(form, channels);
  const dirty = form.isDirty(channelId);
  setChannelState(surfaceId, channelId, {
    values: form.getValues()[channelId],
    initial: form.getInitialValues()[channelId],
    token: conflict.currentToken ?? "",
    status: dirty ? "dirty" : "clean",
    dirty,
  });
  bump(runtime);
}

interface Seed {
  values: Record<string, unknown>;
}

/** A remount seeds its form from the stored draft (E-04): the text is intact. */
function buildSeed(surfaceId: string, channels: DraftChannel<unknown>[]): Seed {
  const slice = getDraftSlice(surfaceId);
  const values: Record<string, unknown> = {};
  for (const channel of channels) {
    const state = slice?.[channel.id];
    if (state) values[channel.id] = state.values;
  }
  return { values };
}

/**
 * Binds one surface to its draft. One form per mount with channels as subpaths;
 * channel identity and save closure are refs so the registered predicate and
 * save handler never close over a stale list.
 */
export function useDraft(
  surfaceId: string,
  channels: DraftChannel<unknown>[],
  opts: { title?: string } = {},
): DraftController {
  const channelsRef = useRef(channels);
  channelsRef.current = channels;

  const seedRef = useRef<Seed | null>(null);
  if (seedRef.current === null) seedRef.current = buildSeed(surfaceId, channels);
  const seed = seedRef.current;

  const formRef = useRef<DraftForm | null>(null);
  const changeRef = useRef<
    (values: Record<string, unknown>, previous: Record<string, unknown>) => void
  >(() => {});

  const form = useForm<Record<string, unknown>>({
    initialValues: seed.values,
    validate: (values) => validateChannels(channelsRef.current, values),
    onValuesChange: (values, previous) => changeRef.current(values, previous),
  });
  formRef.current = form;
  changeRef.current = (values, previous) => {
    const active = formRef.current;
    if (active) mirrorChanges(surfaceId, active, channelsRef.current, values, previous);
  };

  const subscribe = useCallback(
    (listener: () => void) => subscribeDraft(surfaceId, listener),
    [surfaceId],
  );
  const slice = useSyncExternalStore(subscribe, () => getDraftSlice(surfaceId));

  const subscribeMeta = useCallback(
    (listener: () => void) => subscribeRuntime(surfaceId, listener),
    [surfaceId],
  );
  useSyncExternalStore(subscribeMeta, () => runtimeFor(surfaceId).version);

  const runtime = runtimeFor(surfaceId);
  const channelKey = channels.map((channel) => channel.id).join("\u0000");

  useEffect(() => {
    const current = runtimeFor(surfaceId);
    const active = formRef.current;
    if (active) {
      current.form = active;
      reconcileFormWithStore(surfaceId, active, channelsRef.current);
    }
    ensureLoaded(surfaceId, channelsRef.current);
    return () => {
      if (active && current.form === active) current.form = null;
    };
  }, [surfaceId, channelKey]);

  useEffect(() => {
    const options = opts.title !== undefined ? { title: opts.title } : undefined;
    const unregisterDirty = registerDirtyPredicate(
      surfaceId,
      () => isSurfaceDirty(surfaceId),
      options,
    );
    const unregisterSave = registerSaveHandler(surfaceId, async () => {
      const outcome = await saveSurface(surfaceId, channelsRef.current);
      // The leave guard treats a resolved save as "leave" (plan 4.7): a failed
      // save must reject so a dirty surface is never discarded by its guard.
      if (outcome !== "saved") throw new Error(`draft not saved: ${outcome}`);
    });
    return () => {
      unregisterSave();
      unregisterDirty();
    };
  }, [surfaceId, opts.title]);

  const setValue = useCallback(
    (channelId: string, path: string, value: unknown) => {
      const active = formRef.current;
      if (!active) return;
      // The bare channel id replaces the whole channel; any other path is a
      // field inside it (`channel.field`).
      active.setFieldValue(path === "" ? channelId : `${channelId}.${path}`, value);
    },
    [surfaceId],
  );

  const save = useCallback(
    () => saveSurface(surfaceId, channelsRef.current),
    [surfaceId],
  );

  const discard = useCallback(
    (channelId?: string) => {
      discardChannels(surfaceId, channelId);
    },
    [surfaceId],
  );

  const reload = useCallback(
    (channelId?: string) => reloadChannels(surfaceId, channelsRef.current, channelId),
    [surfaceId],
  );

  const reloadChannel = useCallback(
    (channelId: string) => reloadFromConflict(surfaceId, channelsRef.current, channelId),
    [surfaceId],
  );

  const overwrite = useCallback(
    (channelId: string) => overwriteSurface(surfaceId, channelsRef.current, channelId),
    [surfaceId],
  );

  const entries = slice ? Object.entries(slice) : [];
  const states = entries.map(([, state]) => state);
  const dirtyChannels = channels.filter((channel) => form.isDirty(channel.id)).map((channel) => channel.id);
  const isDirty = dirtyChannels.length > 0;

  let conflict: DraftConflict | null = null;
  let saveError: DraftSaveError | null = null;
  for (const [channelId, state] of entries) {
    if (conflict === null && state.status === "conflict") {
      conflict = runtime.conflicts.get(channelId) ?? null;
    }
    if (saveError === null && state.status === "error") {
      saveError = runtime.errors.get(channelId) ?? null;
    }
  }

  let loadError: DraftLoadError | null = null;
  for (const [channelId, message] of runtime.loadErrors) {
    loadError = { channelId, message };
    break;
  }

  return {
    values: form.values,
    form,
    setValue,
    isDirty,
    dirtyChannels,
    status: aggregateStatus(states, runtime.saving, isDirty),
    channelStatus: (channelId) => getChannelState(surfaceId, channelId)?.status ?? "clean",
    saving: runtime.saving,
    canSave: isDirty && !runtime.saving,
    conflict,
    saveError,
    loadError,
    fieldErrors: groupFieldErrors(form.errors),
    save,
    discard,
    reload,
    reloadChannel,
    overwrite,
  };
}

/**
 * The one editor shortcut: `Ctrl/Cmd+S` while dirty and not already saving.
 * No binding exists for a clean surface, and the live `when` check means a
 * saved-then-dirty surface cannot fire a stale registration.
 */
export function useDraftKeyBinding(draft: DraftController): KeyBinding[] {
  const latest = useRef(draft);
  latest.current = draft;
  const enabled = draft.isDirty;
  return useMemo(() => {
    if (!enabled) return [];
    return [
      {
        id: "editor.save",
        label: "Save draft",
        group: "Editor",
        chord: { key: "s", ctrl: true },
        allowInEditable: true,
        when: () => latest.current.isDirty && !latest.current.saving,
        run: () => {
          void latest.current.save();
        },
      },
    ];
  }, [enabled]);
}
