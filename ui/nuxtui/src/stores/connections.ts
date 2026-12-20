import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  CONNECTION_NEW_ENTITY_IDS,
} from './connections-core';
import type { ConnectionEntityKind } from './connections-core';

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

  /**
   * Select one record (or the synthetic create draft when using
   * `CONNECTION_NEW_ENTITY_IDS[kind]`, or when `creating` is passed).
   */
  function select(kind: ConnectionEntityKind, id: string, creating?: boolean): void {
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
    if (id === undefined) {
      selection.value = { kind, id: CONNECTION_NEW_ENTITY_IDS[kind], creating: true };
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
    clearSelection,
    isSelected,
    setSearch,
    setFilter,
    setCacheGrouping,
    toggleCacheGrouping,
    reset,
  };
});
