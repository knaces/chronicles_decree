// Per-stage streamed text (ui-chat-stream.md 2.2, 9 A2.1). Each stage owns its
// own text and revision, so a delta notifies only the subscribers of that stage
// and the stream root never subscribes at all. A slot reads through
// `useStageText`; the host writes with `set`/`append` on the canonical
// `meta.slot` key (`main`, `party:<n>`, `universe:<n>`). `primary`, `party`, and
// `followup` are accepted as aliases and resolve to the first canonical key of
// that stage already in the store (else the alias itself); an alias subscriber
// follows a canonical key that appears later.

import { useCallback, useSyncExternalStore } from "react";

export interface StageTextStore {
  get(stageKey: string): string;
  subscribe(stageKey: string, listener: () => void): () => void;
  set(stageKey: string, text: string): void;
  append(stageKey: string, delta: string): void;
  revision(stageKey: string): number;
  /** Fires only when a new stage key appears, never on a text delta. */
  subscribeStructure?(listener: () => void): () => void;
}

type StageFamily = "primary" | "party" | "followup";

function familyOf(stageKey: string): StageFamily | null {
  if (stageKey === "main" || stageKey === "primary") return "primary";
  if (stageKey === "party" || stageKey.startsWith("party:")) return "party";
  if (stageKey === "followup" || stageKey === "universe" || stageKey.startsWith("universe:")) {
    return "followup";
  }
  return null;
}

/** A key straight from `meta.slot`; aliases are the three stage names. */
function isCanonical(stageKey: string): boolean {
  return (
    stageKey === "main" ||
    stageKey.startsWith("party:") ||
    stageKey.startsWith("universe:")
  );
}

function resolveKey(stages: ReadonlyMap<string, unknown>, stageKey: string): string {
  if (isCanonical(stageKey)) return stageKey;
  const family = familyOf(stageKey);
  if (family === null) return stageKey;
  for (const key of stages.keys()) {
    if (isCanonical(key) && familyOf(key) === family) return key;
  }
  return stageKey;
}

interface TextState {
  text: string;
  revision: number;
}

interface Subscription {
  stageKey: string;
  listener: () => void;
  bound: string;
}

export function createStageTextStore(
  initial: Record<string, string> = {},
): StageTextStore {
  const stages = new Map<string, TextState>();
  const structureListeners = new Set<() => void>();
  const subscriptions = new Set<Subscription>();
  const bound = new Map<string, Set<Subscription>>();

  for (const [key, text] of Object.entries(initial)) {
    stages.set(key, { text, revision: 0 });
  }

  const resolve = (stageKey: string): string => resolveKey(stages, stageKey);

  const unbind = (sub: Subscription): void => {
    const set = bound.get(sub.bound);
    if (!set) return;
    set.delete(sub);
    if (set.size === 0) bound.delete(sub.bound);
  };

  const bind = (sub: Subscription): void => {
    let set = bound.get(sub.bound);
    if (!set) {
      set = new Set();
      bound.set(sub.bound, set);
    }
    set.add(sub);
  };

  const notify = (key: string, skip?: Set<Subscription>): void => {
    const set = bound.get(key);
    if (!set) return;
    for (const sub of [...set]) {
      if (skip?.has(sub)) continue;
      sub.listener();
    }
  };

  // A new key can change what an alias resolves to; move those subscribers and
  // tell them, so a slot that mounted before `party:<n>` existed keeps live.
  const created = (key: string): void => {
    const moved = new Set<Subscription>();
    for (const sub of [...subscriptions]) {
      const next = resolve(sub.stageKey);
      if (next === sub.bound) continue;
      unbind(sub);
      sub.bound = next;
      bind(sub);
      moved.add(sub);
    }
    notify(key, moved);
    for (const sub of moved) sub.listener();
    for (const listener of [...structureListeners]) listener();
  };

  const write = (stageKey: string, next: string): void => {
    const key = resolve(stageKey);
    const current = stages.get(key);
    if (current) {
      if (current.text === next) return;
      stages.set(key, { text: next, revision: current.revision + 1 });
      notify(key);
      return;
    }
    stages.set(key, { text: next, revision: 1 });
    created(key);
  };

  return {
    get(stageKey: string): string {
      return stages.get(resolve(stageKey))?.text ?? "";
    },
    subscribe(stageKey: string, listener: () => void): () => void {
      const sub: Subscription = { stageKey, listener, bound: resolve(stageKey) };
      subscriptions.add(sub);
      bind(sub);
      return () => {
        subscriptions.delete(sub);
        unbind(sub);
      };
    },
    set(stageKey: string, text: string): void {
      write(stageKey, text);
    },
    append(stageKey: string, delta: string): void {
      if (delta === "") return;
      const key = resolve(stageKey);
      write(key, (stages.get(key)?.text ?? "") + delta);
    },
    revision(stageKey: string): number {
      return stages.get(resolve(stageKey))?.revision ?? 0;
    },
    subscribeStructure(listener: () => void): () => void {
      structureListeners.add(listener);
      return () => {
        structureListeners.delete(listener);
      };
    },
  };
}

/** Subscribes to one stage only; a delta never reaches another subscriber. */
export function useStageText(store: StageTextStore, stageKey: string): string {
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(stageKey, listener),
    [store, stageKey],
  );
  const getSnapshot = useCallback(() => store.get(stageKey), [store, stageKey]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
