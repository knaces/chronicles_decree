// One zustand/vanilla store per state row (ui-state-store.md 12, 13.2-13.4).
// The store is the revision and conflict unit: a merged store would rewrite
// every row on a partial re-read and lose the per-row retry.
//
// persist is configured with skipHydration so theme and layout values are in
// memory before first paint via an explicit synchronous rehydrate(); the
// mirror holds only {value, revision, schemaVersion, pending}.

import { createStore } from "zustand/vanilla";
import { persist } from "zustand/middleware";
import type { PersistStorage } from "zustand/middleware";
import {
  createRowMirror,
  mirrorKey,
} from "./ui-state-mirror";
import type { MirrorStorage, RowPersisted } from "./ui-state-mirror";
import { mergePatch } from "./ui-state-client";
import type { Row, RowAddress, UIStateClient, WriteSink } from "./ui-state-client";

export type RowStatus = "idle" | "dirty" | "saving" | "stale" | "conflict";

export interface RowState<T = unknown> {
  value: T | undefined;
  revision: number;
  schemaVersion: number;
  pending: boolean;
  status: RowStatus;
}

export interface RowStore<T = unknown> {
  readonly address: RowAddress;
  getState(): RowState<T>;
  subscribe(listener: (state: RowState<T>) => void): () => void;
  rehydrate(): void;
  applyRemote(row: Row | undefined): void;
  set(next: T): void;
  patch(patch: Record<string, unknown>): void;
  flush(): Promise<void>;
  destroy(): void;
}

function defaults<T>(): RowState<T> {
  return { value: undefined, revision: 0, schemaVersion: 1, pending: false, status: "idle" };
}

export function createRowStore<T = unknown>(opts: {
  uiId: string;
  namespace: string;
  key: string;
  scope?: string;
  client: UIStateClient;
  profileName?: string;
  storage?: MirrorStorage | null;
}): RowStore<T> {
  const scope = opts.scope ?? "ui";
  const address: RowAddress = { namespace: opts.namespace, key: opts.key, scope };
  const mirror = createRowMirror({
    uiId: opts.uiId,
    namespace: address.namespace,
    key: address.key,
    scope,
    storage: opts.storage,
    profileName: opts.profileName,
  });

  const persistStorage: PersistStorage<RowPersisted> = {
    getItem: () => {
      const snapshot = mirror.read();
      return snapshot ? { state: snapshot } : null;
    },
    setItem: (_name, value) => {
      mirror.write(value.state);
    },
    removeItem: () => {
      mirror.remove();
    },
  };

  const store = createStore<RowState<T>>()(
    persist(
      () => defaults<T>(),
      {
        name: mirrorKey(opts.uiId, address.namespace, address.key, scope),
        storage: persistStorage,
        skipHydration: true,
        partialize: (state): RowPersisted => ({
          value: state.value,
          revision: state.revision,
          schemaVersion: state.schemaVersion,
          pending: state.pending,
        }),
      },
    ),
  );

  let destroyed = false;

  const sink: WriteSink = {
    saved(row) {
      store.setState({
        value: row.value as T,
        revision: row.revision,
        schemaVersion: row.schemaVersion,
        pending: false,
        status: "idle",
      });
    },
    conflict() {
      store.setState({ status: "conflict", pending: false });
    },
    limit() {
      store.setState({ status: "stale", pending: false });
    },
    tooLarge() {
      store.setState({ status: "stale", pending: false });
    },
    stale() {
      // Retry-exhausted: the local value stays, the row is flagged.
      store.setState({ status: "stale", pending: true });
    },
  };

  function rehydrate(): void {
    // The mirror adapter is synchronous (localStorage), so zustand's persist
    // hydration chain completes before this call returns.
    void store.persist.rehydrate();
    const state = store.getState();
    if (!state.pending || state.value === undefined) return;
    // An interrupted write retries once at its stored revision.
    store.setState({ status: "dirty" });
    opts.client.queue(
      address,
      {
        mode: "value",
        value: state.value,
        revision: state.revision,
        schemaVersion: state.schemaVersion,
      },
      sink,
    );
  }

  function applyRemote(row: Row | undefined): void {
    if (row) {
      store.setState({
        value: row.value as T,
        revision: row.revision,
        schemaVersion: row.schemaVersion,
        pending: false,
        status: "idle",
      });
      return;
    }
    // Server 404 / reset: the mirror must not resurrect a deleted row.
    store.setState(defaults<T>());
    mirror.remove();
  }

  function set(next: T): void {
    if (destroyed) return;
    const state = store.getState();
    store.setState({ value: next, status: "dirty", pending: true });
    opts.client.queue(
      address,
      {
        mode: "value",
        value: next,
        revision: state.revision,
        schemaVersion: state.schemaVersion,
      },
      sink,
    );
  }

  function patch(patchValue: Record<string, unknown>): void {
    if (destroyed) return;
    const state = store.getState();
    const merged = mergePatch(state.value ?? {}, patchValue) as T;
    store.setState({ value: merged, status: "dirty", pending: true });
    opts.client.queue(
      address,
      {
        mode: "patch",
        patch: patchValue,
        value: merged,
        revision: state.revision,
        schemaVersion: state.schemaVersion,
      },
      sink,
    );
  }

  return {
    address,
    getState: () => store.getState(),
    subscribe(listener) {
      return store.subscribe((state) => listener(state));
    },
    rehydrate,
    applyRemote,
    set,
    patch,
    flush: () => opts.client.flush(address),
    destroy() {
      // The persisted store is per-document and the client owns timers. The
      // mirror key is kept: removal is an explicit applyRemote(undefined).
      destroyed = true;
    },
  };
}
