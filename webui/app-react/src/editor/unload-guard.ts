// P4A unload guard (ui-editor-shell.md 4.8, E-09, spec 1.8).
//
// One `beforeunload` listener, installed on the false -> true transition of the
// dirty predicate and removed on the way back (or on dispose). The handler does
// `preventDefault()` + `returnValue = ""` and nothing else: browsers ignore
// custom copy, so there is none to write.
//
// The dirty flag is not observable through a subscription (`form.isDirty` has no
// change feed), so the shell (or the tab registry after a notify) calls
// `refreshUnloadGuard()` whenever dirty may have changed. `installUnloadGuard`
// also syncs on install, and every guard is suppressed while `isLeaving()`.
//
// The default binding is `hasDirtySurface()` from the P2 registry, memoized so
// repeated mounts share the one listener. Composer drafts, filters, scroll, and
// selection never arm this: only editor surfaces register a dirty predicate.

import { hasDirtySurface } from "../shell/tabs/dirty-guard";
import { isLeaving } from "./leave-guard";

type UnloadTarget = Pick<Window, "addEventListener" | "removeEventListener">;

interface UnloadEvent {
  preventDefault(): void;
  returnValue?: string;
}

interface GuardState {
  isDirty: () => boolean;
  target: UnloadTarget | null;
  armed: boolean;
  handler: (event: UnloadEvent) => void;
}

const installed = new Set<GuardState>();

function defaultTarget(): UnloadTarget | null {
  if (typeof window !== "undefined") return window;
  const candidate = globalThis as Partial<UnloadTarget>;
  return typeof candidate.addEventListener === "function" &&
    typeof candidate.removeEventListener === "function"
    ? (candidate as UnloadTarget)
    : null;
}

/** A throwing predicate counts as dirty: losing edits is the worse failure. */
function isDirtyNow(state: GuardState): boolean {
  if (isLeaving()) return false;
  try {
    return state.isDirty() === true;
  } catch {
    return true;
  }
}

function sync(state: GuardState): void {
  const target = state.target;
  if (!target) return;
  const dirty = isDirtyNow(state);
  if (dirty && !state.armed) {
    target.addEventListener("beforeunload", state.handler);
    state.armed = true;
    return;
  }
  if (!dirty && state.armed) {
    target.removeEventListener("beforeunload", state.handler);
    state.armed = false;
  }
}

/** Detaches the listener and forgets the state; a second call is a no-op. */
function detach(state: GuardState): void {
  if (!installed.delete(state)) return;
  if (state.armed && state.target) {
    state.target.removeEventListener("beforeunload", state.handler);
    state.armed = false;
  }
}

function attach(isDirty: () => boolean, target?: UnloadTarget): GuardState {
  const state: GuardState = {
    isDirty,
    target: target ?? defaultTarget(),
    armed: false,
    handler: (event) => {
      event.preventDefault();
      event.returnValue = "";
    },
  };
  installed.add(state);
  sync(state);
  return state;
}

/** Re-evaluates every live guard (0 -> 1 arms, 1 -> 0 disarms). */
export function refreshUnloadGuard(): void {
  for (const state of installed) sync(state);
}

/**
 * The generic wrapper (P1's popout side uses it too). The listener exists only
 * while the predicate is true; the disposer removes it immediately.
 */
export function installUnloadGuard(isDirty: () => boolean, target?: UnloadTarget): () => void {
  const state = attach(isDirty, target);
  return () => detach(state);
}

let shared: { state: GuardState; dispose: () => void } | null = null;

/**
 * The shell's binding to `hasDirtySurface()`. Memoized: a second mount gets the
 * same disposer (and therefore one shared listener), so StrictMode double
 * mounting cannot duplicate or drop it.
 */
export function installDirtyCountUnloadGuard(): () => void {
  if (shared) return shared.dispose;
  const state = attach(() => hasDirtySurface());
  const handle: { state: GuardState; dispose: () => void } = {
    state,
    dispose: () => {
      if (shared !== handle) return;
      shared = null;
      detach(state);
    },
  };
  shared = handle;
  return handle.dispose;
}

/** Introspection for tests: the number of live `beforeunload` listeners. */
export function unloadListenerCount(): number {
  let count = 0;
  for (const state of installed) if (state.armed) count += 1;
  return count;
}

/** Tears every guard down (window close, test teardown). */
export function disposeUnloadGuard(): void {
  shared = null;
  for (const state of [...installed]) detach(state);
}
