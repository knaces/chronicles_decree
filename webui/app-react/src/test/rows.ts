// Test-only fixtures for the row selector layer. Every write path is a `vi.fn`
// so a test can assert that a read helper never reaches `set`/`patch`/`flush`;
// the mirror and network seams are absent by construction.

import { vi } from "vitest";
import type { RowState, RowStatus, RowStore } from "../host/ui-state-row";

/** Map-backed `Storage` shape, matching the local fixture in ui-state-row.test.ts. */
export function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    key(index: number): string | null {
      return [...data.keys()][index] ?? null;
    },
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
    removeItem(key: string): void {
      data.delete(key);
    },
  };
}

/** A `RowStore` double that returns `value` and records every write call. */
export function fakeRowStore<T = unknown>(
  address: { namespace: string; key: string; scope?: string },
  value: T | undefined,
  opts: { revision?: number; status?: RowStatus } = {},
): RowStore<T> {
  const state: RowState<T> = {
    value,
    revision: opts.revision ?? 0,
    schemaVersion: 1,
    pending: false,
    status: opts.status ?? "idle",
  };

  const store = {
    address: { namespace: address.namespace, key: address.key, scope: address.scope ?? "ui" },
    getState: () => state,
    subscribe: () => () => {},
    rehydrate: () => {},
    applyRemote: () => {},
    set: vi.fn(),
    patch: vi.fn(),
    flush: vi.fn(async () => {}),
    destroy: () => {},
  };

  return store as unknown as RowStore<T>;
}

/** Builds `HostContext.rows` keyed with the boot grammar `<ns>/<key>@<scope>`. */
export function fakeRows(...stores: RowStore[]): Map<string, RowStore> {
  const rows = new Map<string, RowStore>();
  for (const store of stores) {
    const { namespace, key, scope } = store.address;
    rows.set(`${namespace}/${key}@${scope}`, store);
  }
  return rows;
}

/** The `{ rows }` slice of `HostContext` the selectors accept. */
export function fakeContext(...stores: RowStore[]): { rows: Map<string, RowStore> } {
  return { rows: fakeRows(...stores) };
}
