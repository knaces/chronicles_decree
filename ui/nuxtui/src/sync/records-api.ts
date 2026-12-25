import { isRecord, sameJson } from '@/shared/json';
import { ApiError, ContractError, requestRoute } from './transport';
import type { QueryValue, RequestOptions } from './transport';
import { db } from './db';
import { getRecordDoc, putRecord, removeRecord, replaceRecords, putRecords } from './records';
import type { RecordKind } from './records';

// Generic REST mapping for entity mirror records: kind -> route table.
// Create/update/delete bodies are full generated request bodies (validated by
// transport); responses use named/singular envelopes from the server contract.

export interface RecordRouteSpec {
  listRoute?: string;
  getRoute?: string;
  createRoute?: string;
  updateRoute?: string;
  deleteRoute?: string;
  idParam?: string;
  idField?: string;
  /** Named array envelope key in list responses (e.g. `universes`). */
  listItemsKey?: string;
  /** Query keys forwarded to the route descriptor. */
  queryKeys?: readonly string[];
  /** Query keys consumed as path params for list. */
  listParamKeys?: Record<string, string>;
  /** Upsert list results without clearing other records of the kind. */
  upsertOnly?: boolean;
  /** Envelope key whose value is the entity for get/create/update responses. */
  getUnwrapKey?: string;
  createUnwrapKey?: string;
  updateUnwrapKey?: string;
}

export const RECORD_ROUTES: Readonly<Record<string, RecordRouteSpec>> = {
  universe: {
    listRoute: 'universes.list',
    getRoute: 'universes.get',
    createRoute: 'universes.create',
    updateRoute: 'universes.update',
    deleteRoute: 'universes.delete',
    listItemsKey: 'universes',
    getUnwrapKey: 'universe',
    createUnwrapKey: 'universe',
    updateUnwrapKey: 'universe',
  },
  character: {
    listRoute: 'characters.list',
    getRoute: 'characters.get',
    createRoute: 'characters.create',
    updateRoute: 'characters.update',
    deleteRoute: 'characters.delete',
    listItemsKey: 'characters',
    getUnwrapKey: 'character',
    createUnwrapKey: 'character',
    updateUnwrapKey: 'character',
  },
  lorebook: {
    listRoute: 'lorebooks.list',
    getRoute: 'lorebooks.get',
    createRoute: 'lorebooks.create',
    updateRoute: 'lorebooks.update',
    deleteRoute: 'lorebooks.delete',
    listItemsKey: 'lorebooks',
    getUnwrapKey: 'lorebook',
    createUnwrapKey: 'lorebook',
    updateUnwrapKey: 'lorebook',
  },
  promptbook: {
    listRoute: 'promptbook.list',
    getRoute: 'promptbook.get',
    createRoute: 'promptbook.create',
    updateRoute: 'promptbook.update',
    deleteRoute: 'promptbook.delete',
    listItemsKey: 'entries',
    getUnwrapKey: 'entry',
    createUnwrapKey: 'entry',
    updateUnwrapKey: 'entry',
  },
  quick_reply: {
    listRoute: 'quickReplies.list',
    getRoute: 'quickReplies.get',
    createRoute: 'quickReplies.create',
    updateRoute: 'quickReplies.update',
    deleteRoute: 'quickReplies.delete',
    listItemsKey: 'entries',
    getUnwrapKey: 'entry',
    createUnwrapKey: 'entry',
    updateUnwrapKey: 'entry',
  },
  connection: {
    listRoute: 'connections.list',
    getRoute: 'connections.get',
    createRoute: 'connections.create',
    updateRoute: 'connections.update',
    deleteRoute: 'connections.delete',
    listItemsKey: 'connections',
    getUnwrapKey: 'connection',
    createUnwrapKey: 'connection',
    updateUnwrapKey: 'connection',
  },
  api: {
    listRoute: 'apis.list',
    getRoute: 'apis.get',
    createRoute: 'apis.create',
    updateRoute: 'apis.update',
    deleteRoute: 'apis.delete',
    listItemsKey: 'apis',
    getUnwrapKey: 'api',
    createUnwrapKey: 'api',
    updateUnwrapKey: 'api',
  },
  backup: {
    listRoute: 'admin.backups.list',
    getRoute: 'admin.backups.get',
    createRoute: 'admin.backups.create',
    deleteRoute: 'admin.backups.delete',
    idParam: 'name',
    idField: 'name',
    listItemsKey: 'backups',
    getUnwrapKey: 'backup',
    createUnwrapKey: 'backup',
  },
};

export function getRecordRouteSpec(kind: RecordKind): RecordRouteSpec {
  const spec = RECORD_ROUTES[kind];
  if (!spec) {
    throw new ContractError('route', `No record route mapping for kind "${kind}"`);
  }
  return spec;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function recordIdOf(item: unknown, spec: RecordRouteSpec, fallback?: string): string {
  const obj = asRecord(item);
  const idField = spec.idField ?? 'id';
  if (obj) {
    const value = obj[idField];
    if (typeof value === 'string' && value.length > 0) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  if (fallback !== undefined) return fallback;
  throw new ContractError(
    'response',
    `Record item is missing string/number id field "${idField}"`,
  );
}

function unwrapEntity(response: unknown, key: string | undefined, kind: string): unknown {
  if (!key) return response;
  const obj = asRecord(response);
  const inner = obj?.[key];
  if (inner === undefined) {
    throw new ContractError(
      'response',
      `Record response for "${kind}" is missing envelope field "${key}"`,
    );
  }
  return inner;
}

function extractItems(response: unknown, spec: RecordRouteSpec, kind: string): unknown[] {
  const key = spec.listItemsKey;
  if (!key) {
    throw new ContractError('route', `Record kind "${kind}" list route has no items envelope`);
  }
  const obj = asRecord(response);
  const items = obj?.[key];
  if (!Array.isArray(items)) {
    throw new ContractError('response', `Record list response is missing array "${key}"`);
  }
  return items;
}

function filterQuery(
  spec: RecordRouteSpec,
  query?: Record<string, QueryValue | QueryValue[]>,
): Record<string, QueryValue | QueryValue[]> | undefined {
  if (!query) return undefined;
  if (!spec.queryKeys) return query;
  const allowed = new Set(spec.queryKeys);
  const out: Record<string, QueryValue | QueryValue[]> = {};
  for (const [key, value] of Object.entries(query)) {
    if (allowed.has(key)) out[key] = value;
  }
  return out;
}

/** Mirror kind holding the favorite ids of one entity kind (record id). */
export const FAVORITES_KIND = 'favorites';

/** Entity kinds with a favorite mark and the route that sets it. */
const FAVORITE_ROUTES: Readonly<Record<string, string>> = {
  universe: 'universes.favorite',
  character: 'characters.favorite',
  lorebook: 'lorebooks.favorite',
  promptbook: 'promptbook.favorite',
};

/** Set or clear a favorite and update the mirrored ids. */
export async function setFavorite(kind: string, id: string, favorite: boolean): Promise<void> {
  const route = FAVORITE_ROUTES[kind];
  if (!route) throw new ContractError('route', `Record kind "${kind}" has no favorites`);
  await requestRoute<unknown>(route, { params: { id }, body: { favorite } });
  await db.transaction('rw', db.records, async () => {
    const doc = await getRecordDoc<{ ids: string[] }>(FAVORITES_KIND, kind);
    const ids = (doc?.data.ids ?? []).filter((entry) => entry !== id);
    if (favorite) ids.push(id);
    await putRecord(FAVORITES_KIND, kind, { ids });
  });
}

/** Fetch, validate, mirror and return a record list. */
export async function fetchRecordList<T = unknown>(
  kind: RecordKind,
  query?: Record<string, QueryValue | QueryValue[]>,
): Promise<T[]> {
  const spec = getRecordRouteSpec(kind);
  if (!spec.listRoute) {
    throw new ContractError('route', `Record kind "${kind}" has no list route`);
  }
  const params: Record<string, string | number> = {};
  let restQuery: Record<string, QueryValue | QueryValue[]> | undefined = query
    ? { ...query }
    : undefined;
  if (spec.listParamKeys && restQuery) {
    for (const [queryKey, paramName] of Object.entries(spec.listParamKeys)) {
      const raw = restQuery[queryKey];
      if (typeof raw === 'string' || typeof raw === 'number') {
        params[paramName] = raw;
      }
      delete restQuery[queryKey];
    }
    if (Object.keys(restQuery).length === 0) restQuery = undefined;
  }
  const response = await requestRoute<unknown>(spec.listRoute, {
    params,
    query: filterQuery(spec, restQuery),
  });
  if (FAVORITE_ROUTES[kind] && restQuery === undefined) {
    const ids = asRecord(response)?.favorite_ids;
    await putRecord(FAVORITES_KIND, kind, { ids: Array.isArray(ids) ? ids.map(String) : [] });
  }
  const items = extractItems(response, spec, kind).map((item) => {
    const obj = asRecord(item);
    if (!obj) {
      throw new ContractError('response', `Record list item for "${kind}" is not an object`);
    }
    const id = recordIdOf(item, spec);
    return { id, data: item };
  });
  const unfiltered = restQuery === undefined || Object.keys(restQuery).length === 0;
  if (unfiltered && !spec.upsertOnly) {
    await replaceRecords(kind, items);
  } else {
    await putRecords(kind, items);
  }
  return items.map((item) => item.data as T);
}

/** Fetch, validate, mirror and return one record response. */
export async function fetchRecord<T = unknown>(
  kind: RecordKind,
  id: string,
  params: Record<string, string | number> = {},
): Promise<T> {
  const spec = getRecordRouteSpec(kind);
  if (!spec.getRoute) {
    throw new ContractError('route', `Record kind "${kind}" has no get route`);
  }
  const idParam = spec.idParam ?? 'id';
  const data = await requestRoute<unknown>(spec.getRoute, {
    params: { ...params, [idParam]: id },
  });
  const entity = unwrapEntity(data, spec.getUnwrapKey, kind);
  const recordId = recordIdOf(entity, spec, id);
  await putRecord(kind, recordId, entity);
  return data as T;
}

export async function createRecord<T = unknown>(
  kind: RecordKind,
  body: unknown,
  params: Record<string, string | number> = {},
): Promise<T> {
  const spec = getRecordRouteSpec(kind);
  if (!spec.createRoute) {
    throw new ContractError('route', `Record kind "${kind}" has no create route`);
  }
  const data = await requestRoute<unknown>(spec.createRoute, { params, body });
  const entity = unwrapEntity(data, spec.createUnwrapKey, kind);
  const recordId = recordIdOf(entity, spec);
  await putRecord(kind, recordId, entity);
  return data as T;
}

/** Server-side copy (`POST /{plural}/{id}/duplicate`); returns the new entity. */
export async function duplicateRecord<T = unknown>(kind: RecordKind, id: string): Promise<T> {
  const spec = getRecordRouteSpec(kind);
  const route = spec.listRoute?.replace(/\.list$/, '.duplicate');
  if (!route) throw new ContractError('route', `Record kind "${kind}" has no duplicate route`);
  const data = await requestRoute<unknown>(route, { params: { id }, body: {} });
  const entity = unwrapEntity(data, spec.createUnwrapKey, kind);
  await putRecord(kind, recordIdOf(entity, spec), entity);
  return entity as T;
}

export async function updateRecord<T = unknown>(
  kind: RecordKind,
  id: string,
  body: unknown,
  params: Record<string, string | number> = {},
): Promise<T> {
  const spec = getRecordRouteSpec(kind);
  if (!spec.updateRoute) {
    throw new ContractError('route', `Record kind "${kind}" has no update route`);
  }
  const idParam = spec.idParam ?? 'id';
  const data = await requestSave<unknown>(
    spec.updateRoute,
    { params: { ...params, [idParam]: id }, body },
    (current) => (holdsUpdate(current, body) ? { [spec.updateUnwrapKey ?? kind]: current } : null),
  );
  const entity = unwrapEntity(data, spec.updateUnwrapKey, kind);
  const recordId = recordIdOf(entity, spec, id);
  await putRecord(kind, recordId, entity);
  return data as T;
}

/**
 * Save with `expected_revision`. A save sent again because its answer was lost
 * (the page closed or reloaded) meets its own result as a 409: `stored` returns
 * the answer when the server already holds what was asked, otherwise null.
 */
export async function requestSave<T>(
  route: string,
  options: RequestOptions,
  stored: (current: unknown) => T | null | Promise<T | null>,
): Promise<T> {
  try {
    return await requestRoute<T>(route, options);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 409) throw err;
    const answer = await stored(err.current);
    if (answer === null) throw err;
    return answer;
  }
}

/** Whether `current` holds every field a full update sent (a plain name comes back coded). */
export function holdsUpdate(current: unknown, body: unknown): boolean {
  if (!isRecord(current) || !isRecord(body)) return false;
  return Object.entries(body).every(
    ([key, value]) =>
      key === 'expected_revision' ||
      sameJson(current[key], value) ||
      (key === 'name' && current.display_name === value),
  );
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.code === 'not_found');
}

/** Delete on the server; something already gone counts as deleted. */
export async function requestDelete(
  route: string,
  params: Record<string, string | number>,
  body: unknown,
): Promise<unknown> {
  try {
    return await requestRoute<unknown>(route, { params, body });
  } catch (err) {
    if (isNotFoundError(err)) return {};
    throw err;
  }
}

export async function deleteRecord<T = unknown>(
  kind: RecordKind,
  id: string,
  body?: unknown,
  params: Record<string, string | number> = {},
): Promise<T> {
  const spec = getRecordRouteSpec(kind);
  if (!spec.deleteRoute) {
    throw new ContractError('route', `Record kind "${kind}" has no delete route`);
  }
  const idParam = spec.idParam ?? 'id';
  const data = await requestDelete(spec.deleteRoute, { ...params, [idParam]: id }, body);
  await removeRecord(kind, id);
  return data as T;
}
