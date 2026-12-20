import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { CONNECTION_NEW_ENTITY_IDS } from '../connections-core';
import { useConnectionsStore } from '../connections';

beforeEach(() => {
  setActivePinia(createPinia());
});

describe('connections view-state store', () => {
  it('starts with no selection, empty per-kind filters, and cache grouping off', () => {
    const store = useConnectionsStore();
    expect(store.selection).toBeNull();
    expect(store.filters).toEqual({
      secret: { search: '', filter: '' },
      api: { search: '', filter: '' },
      connection: { search: '', filter: '' },
    });
    expect(store.cacheGrouping).toBe(false);
  });

  it('selects existing records, synthetic create drafts, and created ids', () => {
    const store = useConnectionsStore();
    store.select('api', 'api1');
    expect(store.selection).toEqual({ kind: 'api', id: 'api1', creating: false });
    expect(store.isSelected('api', 'api1')).toBe(true);
    expect(store.isSelected('api', 'api1', false)).toBe(true);
    expect(store.isSelected('connection', 'api1')).toBe(false);

    store.select('api', CONNECTION_NEW_ENTITY_IDS.api);
    expect(store.selection).toEqual({ kind: 'api', id: 'api:__new__', creating: true });
    expect(store.isSelected('api', 'api:__new__', true)).toBe(true);
    expect(store.isSelected('api', 'api:__new__', false)).toBe(false);

    store.select('connection', 'connection:__new__', false);
    expect(store.selection).toEqual({ kind: 'connection', id: 'connection:__new__', creating: false });

    store.selectCreated('api', 'created-api');
    expect(store.selection).toEqual({ kind: 'api', id: 'created-api', creating: false });
    expect(store.isSelected('api', 'created-api')).toBe(true);

    store.selectCreated('secret');
    expect(store.selection).toEqual({
      kind: 'secret',
      id: 'secret:__new__',
      creating: true,
    });

    store.select('api', '   ');
    expect(store.selection).toBeNull();
    store.selectCreated('api', 'created-api');
    store.clearSelection();
    expect(store.selection).toBeNull();
    expect(store.isSelected('api', 'created-api')).toBe(false);
  });

  it('keeps per-kind search/filter state isolated and toggles cache grouping', () => {
    const store = useConnectionsStore();
    store.setSearch('api', 'openai');
    store.setFilter('api', 'openai');
    store.setSearch('secret', 'key');
    store.setFilter('connection', 'chat');
    expect(store.filters).toEqual({
      secret: { search: 'key', filter: '' },
      api: { search: 'openai', filter: 'openai' },
      connection: { search: '', filter: 'chat' },
    });
    store.toggleCacheGrouping();
    expect(store.cacheGrouping).toBe(true);
    store.toggleCacheGrouping();
    expect(store.cacheGrouping).toBe(false);
    store.setCacheGrouping(true);
    expect(store.cacheGrouping).toBe(true);
  });

  it('reset clears selection, filters, and cache grouping', () => {
    const store = useConnectionsStore();
    store.select('connection', 'conn1');
    store.setSearch('connection', 'x');
    store.setFilter('secret', 'work');
    store.setCacheGrouping(true);
    store.reset();
    expect(store.selection).toBeNull();
    expect(store.cacheGrouping).toBe(false);
    expect(store.filters).toEqual({
      secret: { search: '', filter: '' },
      api: { search: '', filter: '' },
      connection: { search: '', filter: '' },
    });
  });
});
