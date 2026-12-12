// Typed row selectors over the stores `bootstrapHost` already created and
// rehydrated (ui-foundation.md P2). Selectors only: no transport, no mirror, no
// persistence, no store creation, no defaults, never writes. A missing row
// resolves to `undefined` and issues no request, so a UI with no rows boots
// against its own defaults.

import { useSyncExternalStore } from "react";
import type { RowStore } from "../host/ui-state-row";

type RowContext = { rows: Map<string, RowStore> };

function noopSubscribe(): () => void {
  return () => {};
}

/** Looks a row store up by its address; the row key grammar stays in P1. */
export function findRowStore(
  context: RowContext,
  namespace: string,
  key: string,
  scope = "ui",
): RowStore | undefined {
  for (const store of context.rows.values()) {
    const address = store.address;
    if (address.namespace === namespace && address.key === key && address.scope === scope) {
      return store;
    }
  }
  return undefined;
}

/** Re-renders on every store transition; an absent store never subscribes. */
export function useRowValue<T = unknown>(store: RowStore<T> | undefined): T | undefined {
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    () => store?.getState().value,
  );
}

/** Non-reactive read for event handlers, boot-time wiring, and tests. */
export function getRow<T = unknown>(
  context: RowContext,
  namespace: string,
  key: string,
  scope = "ui",
): T | undefined {
  const store = findRowStore(context, namespace, key, scope) as RowStore<T> | undefined;
  return store?.getState().value;
}

/** Reactive read; equivalent to `useRowValue(findRowStore(...))`. */
export function useRow<T = unknown>(
  context: RowContext,
  namespace: string,
  key: string,
  scope = "ui",
): T | undefined {
  return useRowValue(findRowStore(context, namespace, key, scope) as RowStore<T> | undefined);
}
