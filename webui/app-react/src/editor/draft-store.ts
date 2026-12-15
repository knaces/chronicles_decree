// Draft baseline registry (ui-editor-shell.md 4.6, E-03/E-04).
//
// One module-level vanilla store keyed by surface id, then channel id:
// `drafts[surfaceId][channelId] = { values, initial, token, status, dirty }`.
// It is deliberately not keyed by a component instance or a host, so a host
// transfer (unmount/remount of the same surface id) re-renders the draft with
// its baseline and token intact (E-04). Only the surface owner tears a slice
// down, on close (`clearDraft`), never on unmount.
//
// Invariants:
// - Dirty is NOT computed here. `@mantine/form` owns values, validation, and
//   the dirty verdict (`form.isDirty(channelId)`, E-03); the controller mirrors
//   that boolean into `state.dirty` so the module-level tab predicate and
//   `hasDirtySurface()` can read it without React. The store carries the form's
//   verdict and never compares values itself.
// - The token is opaque. `opaqueToken` only normalizes the server value to a
//   string (`""` = unknown); nothing here parses or compares it.
// - Values and initial are replaced, never mutated, so a selector can hold a
//   reference and React re-renders only when a slice actually changed.
// - The store is the one mutation funnel, so it is also the unload-guard
//   driver: every `setChannelState`/`clearDraft` re-evaluates the one
//   `beforeunload` listener (`refreshUnloadGuard`) instead of every call site
//   remembering. The call is idempotent and a no-op while nothing is dirty.

import { createStore } from "zustand/vanilla";
import { refreshUnloadGuard } from "./unload-guard";

/** Opaque conditional-write token. `""` means "no token / unknown". */
export type DraftToken = string;

/** One channel status. `dirty` mirrors the form's verdict, never a touch flag;
 * `saved` is the short hold before the channel returns to `clean`. */
export type DraftStatus =
  | "clean"
  | "dirty"
  | "saving"
  | "saved"
  | "error"
  | "invalid"
  | "conflict";

export interface DraftChannelState<T = unknown> {
  values: T;
  initial: T;
  token: DraftToken;
  status: DraftStatus;
  /** `form.isDirty(channelId)` at the last mirror; never computed in this file. */
  dirty: boolean;
}

export type DraftSurface = Record<string, DraftChannelState>;
type DraftsState = Record<string, DraftSurface>;

const drafts = createStore<DraftsState>()(() => ({}));

/**
 * Normalizes a server token to the opaque string the controller carries.
 * `null`/`undefined` (and any non string/number value) mean "unknown"; a
 * number is stringified as-is, never reformatted or rounded.
 */
export function opaqueToken(value: unknown): DraftToken {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/** The live slice for one surface, or `undefined` before its first load. */
export function getDraftSlice(surfaceId: string): DraftSurface | undefined {
  return drafts.getState()[surfaceId];
}

export function getChannelState(
  surfaceId: string,
  channelId: string,
): DraftChannelState | undefined {
  return drafts.getState()[surfaceId]?.[channelId];
}

/**
 * Writes one channel state. A no-op when every field is reference-equal, so a
 * subscriber never sees a phantom change (React 19 `useSyncExternalStore`).
 */
export function setChannelState(
  surfaceId: string,
  channelId: string,
  next: DraftChannelState,
): void {
  const current = drafts.getState()[surfaceId]?.[channelId];
  if (
    current &&
    current.values === next.values &&
    current.initial === next.initial &&
    current.token === next.token &&
    current.status === next.status &&
    current.dirty === next.dirty
  ) {
    return;
  }
  drafts.setState((state) => {
    const slice = state[surfaceId] ?? {};
    return { ...state, [surfaceId]: { ...slice, [channelId]: next } };
  });
  // Single driver: dirty may have started or ended on this write (value edit,
  // save start/echo, error, conflict, discard, load, reload).
  refreshUnloadGuard();
}

/** Owner-only teardown on close. Removes only that surface. */
export function clearDraft(surfaceId: string): void {
  const state = drafts.getState();
  if (!(surfaceId in state)) return;
  const next = { ...state };
  delete next[surfaceId];
  // Replace, not merge: a merged write would keep the removed surface key.
  drafts.setState(next, true);
  refreshUnloadGuard();
}

/** Read-only snapshot for tests and owner teardown diagnostics. */
export function draftSnapshot(surfaceId: string): DraftSurface | undefined {
  return getDraftSlice(surfaceId);
}

/** Per-surface subscription; fires only when that surface's slice changes. */
export function subscribeDraft(surfaceId: string, listener: () => void): () => void {
  let current = drafts.getState()[surfaceId];
  return drafts.subscribe((state) => {
    const next = state[surfaceId];
    if (next === current) return;
    current = next;
    listener();
  });
}
