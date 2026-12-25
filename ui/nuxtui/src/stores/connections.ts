import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  CONNECTION_NEW_ENTITY_IDS,
} from './connections-core';
import type { ConnectionEntityKind } from './connections-core';
import { draftKey } from './drafts';

// Connections view-state store: selection, per-pane search/filter tokens, and
// the view-only cache grouping toggle. Provider data stays in the settings
// store; these values live here so tab switches/popouts keep the same view
// state (app viewKey).

export interface ConnectionFiltersState {
  search: string;
  filter: string;
}

export type ConnectionsFilters = Record<ConnectionEntityKind, ConnectionFiltersState>;

export interface ConnectionSelection {
  kind: ConnectionEntityKind;
  id: string;
  creating: boolean;
}

/** A record created on the way to finishing another one's draft. */
interface Detour {
  origin: ConnectionSelection;
  target: ConnectionEntityKind;
}

/** The field of the origin draft that takes the new record. */
const DETOUR_FIELD: Partial<Record<ConnectionEntityKind, string>> = {
  api: 'api_id',
  secret: 'secret_name',
};

function initialFilters(): ConnectionsFilters {
  const make = (): ConnectionFiltersState => ({ search: '', filter: '' });
  return {
    secret: make(),
    api: make(),
    connection: make(),
  };
}

export const useConnectionsStore = defineStore('connections', () => {
  const selection = ref<ConnectionSelection | null>(null);
  const filters = ref<ConnectionsFilters>(initialFilters());
  const cacheGrouping = ref(false);
  const detours = ref<Detour[]>([]);
  /** Values waiting for the editor of one draft to take them. */
  const prefill = ref<{ key: string; patch: Record<string, string> } | null>(null);

  function dropDetours(): void {
    detours.value = [];
    prefill.value = null;
  }

  function newSelection(kind: ConnectionEntityKind): ConnectionSelection {
    return { kind, id: CONNECTION_NEW_ENTITY_IDS[kind], creating: true };
  }

  /** Open `kind`'s create draft, keeping the open draft to come back to. */
  function detour(kind: ConnectionEntityKind): void {
    const origin = selection.value;
    if (origin) detours.value = [...detours.value, { origin, target: kind }];
    prefill.value = null;
    selection.value = newSelection(kind);
  }

  /** A create draft was saved: go back to the draft that wanted it, else show it. */
  function created(kind: ConnectionEntityKind, id: string): void {
    const last = detours.value.at(-1);
    const field = DETOUR_FIELD[kind];
    if (!last || last.target !== kind || !field) {
      selectCreated(kind, id);
      return;
    }
    detours.value = detours.value.slice(0, -1);
    prefill.value = { key: draftKey(last.origin.kind, last.origin.id), patch: { [field]: id } };
    selection.value = last.origin;
  }

  /** Draft keys a detour still holds, for the leave guard. */
  function detourKeys(): string[] {
    return detours.value.map(({ origin }) => draftKey(origin.kind, origin.id));
  }

  /**
   * Select one record (or the synthetic create draft when using
   * `CONNECTION_NEW_ENTITY_IDS[kind]`, or when `creating` is passed).
   */
  function select(kind: ConnectionEntityKind, id: string, creating?: boolean): void {
    dropDetours();
    const value = typeof id === 'string' ? id.trim() : '';
    if (value.length === 0) {
      selection.value = null;
      return;
    }
    selection.value = {
      kind,
      id: value,
      creating: creating ?? value === CONNECTION_NEW_ENTITY_IDS[kind],
    };
  }

  /**
   * Select a newly created record by its returned server id (never creating),
   * or without an id select the synthetic create draft for that kind.
   */
  function selectCreated(kind: ConnectionEntityKind, id?: string): void {
    dropDetours();
    if (id === undefined) {
      selection.value = newSelection(kind);
      return;
    }
    const value = id.trim();
    if (value.length === 0) {
      selection.value = null;
      return;
    }
    selection.value = {
      kind,
      id: value,
      creating: value === CONNECTION_NEW_ENTITY_IDS[kind],
    };
  }

  function clearSelection(): void {
    dropDetours();
    selection.value = null;
  }

  function isSelected(kind: ConnectionEntityKind, id: string, creating?: boolean): boolean {
    const current = selection.value;
    if (!current) return false;
    if (current.kind !== kind || current.id !== id) return false;
    return creating === undefined ? true : current.creating === creating;
  }

  function setSearch(kind: ConnectionEntityKind, search: string): void {
    filters.value = {
      ...filters.value,
      [kind]: { ...filters.value[kind], search },
    };
  }

  function setFilter(kind: ConnectionEntityKind, filter: string): void {
    filters.value = {
      ...filters.value,
      [kind]: { ...filters.value[kind], filter },
    };
  }

  function setCacheGrouping(enabled: boolean): void {
    cacheGrouping.value = enabled;
  }

  function toggleCacheGrouping(): void {
    cacheGrouping.value = !cacheGrouping.value;
  }

  function reset(): void {
    dropDetours();
    selection.value = null;
    filters.value = initialFilters();
    cacheGrouping.value = false;
  }

  return {
    // state
    selection,
    filters,
    cacheGrouping,
    // actions
    select,
    selectCreated,
    prefill,
    detour,
    created,
    detourKeys,
    clearSelection,
    isSelected,
    setSearch,
    setFilter,
    setCacheGrouping,
    toggleCacheGrouping,
    reset,
  };
});
