// Guided host bindings (ui-collections-guided.md 5.4). The guided window and a
// library/collection surface meet here instead of through a component closure:
// the opener binds `{kind, context, apply}` under `hostSurfaceId#hostEntityKey`,
// and Finish looks the binding up by key and calls `apply`.
//
// - `apply` only inserts into the host draft; it never writes the server.
// - A missing binding is a disabled `Finish` ("Host changed; reopen from the
//   editor"), never a throw: the host surface may have unmounted while the
//   window stayed open (no clear on window close, plan 5.4).
// - Registration is ref-counted and idempotent so StrictMode's double mount
//   cannot drop a live binding or leave a duplicate after the first cleanup.
// - Session-only: no persistence, no server row. Module-level by design, like
//   `guided/store.ts`.

import type { GuidedContext, GuidedKind, GuidedResult } from "./types";

export interface GuidedHostBinding {
  /** `${hostSurfaceId}#${hostEntityKey}`; exactly two non-empty segments. */
  key: string;
  kind: GuidedKind;
  /** Read-only host draft context for the inputs pane. */
  context: GuidedContext;
  /** Inserts into the host draft; never writes the server. */
  apply(result: GuidedResult): void;
}

interface Entry {
  binding: GuidedHostBinding;
  refs: number;
}

const bindings = new Map<string, Entry>();

function assertKey(key: string): void {
  const parts = key.split("#");
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
    throw new Error(`guided hosts: key "${key}" is not "<hostSurfaceId>#<hostEntityKey>"`);
  }
}

/**
 * Binds one host draft under its key and returns the ref-counted disposer. A
 * second registration for the same key keeps one binding and the latest closure.
 */
export function registerGuidedHost(binding: GuidedHostBinding): () => void {
  assertKey(binding.key);
  const existing = bindings.get(binding.key);
  if (existing) {
    existing.refs += 1;
    existing.binding = binding;
  } else {
    bindings.set(binding.key, { binding, refs: 1 });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const entry = bindings.get(binding.key);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs <= 0) bindings.delete(binding.key);
  };
}

/** The live binding for one host key; `undefined` disables Finish, never throws. */
export function guidedHostFor(key: string): GuidedHostBinding | undefined {
  return bindings.get(key)?.binding;
}

/** Every bound host key, for the window's open-session bookkeeping. */
export function guidedHostKeys(): string[] {
  return [...bindings.keys()];
}
