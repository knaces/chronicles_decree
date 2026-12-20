import { z } from 'zod';
import routeTableJson from './route-table.json';
// Header conventions (transport-owned, not in the route table):
// - `Idempotency-Key` on every queued action submission and mutating outbox intent.
// - `Accept: text/event-stream` on stream routes; `Last-Event-ID: <seq>` to resume.
// - Cookie session (same-origin); unsafe methods send same-origin Origin/Referer.
import * as common from './common';
import * as wire from './wire.generated';

// Single route registry for transport, the dev mock, and the contract check.
// Route data lives in route-table.json (machine-readable, no duplicates);
// this module resolves schema names to the actual Zod schemas and exposes
// typed descriptors. Paths are origin-root absolute and do not include the
// UI base. Placeholders use `{name}` and are substituted by `routePath`.
//
// `stream: true` routes accept `Accept: text/event-stream`: the body is SSE
// frames whose JSON shapes are declared by the server contract
// (UIStateEventResponse for the ui-state feed, JobEventResponse for job
// streams). Without SSE, `response` is the JSON response schema, and stream
// routes that declare one keep it as the JSON fallback (e.g. ActionResponse).
// Binary routes (media/archive/shared-file bytes) have no response schema.

export interface RouteTableEntry {
  id: string;
  method: string;
  path: string;
  query?: string[];
  request?: string;
  response?: string;
  stream?: boolean;
}

const modules = [common, wire] as const;

const schemaRegistry: Record<string, z.ZodType> = {};
for (const mod of modules) {
  for (const [name, value] of Object.entries(mod)) {
    if (name.endsWith('Schema') && value instanceof z.ZodType) {
      schemaRegistry[name] = value;
    }
  }
}

export const SCHEMA_NAMES: readonly string[] = Object.freeze(Object.keys(schemaRegistry));

export function getSchema(name: string): z.ZodType | undefined {
  return schemaRegistry[name];
}

export interface RouteDescriptor {
  id: string;
  method: z.infer<typeof common.HttpMethodSchema>;
  path: string;
  /** Placeholder names (`{name}`) in path order. */
  params: readonly string[];
  /** Optional query parameter names accepted by the route. */
  query: readonly string[];
  requestSchemaName: string | null;
  responseSchemaName: string | null;
  request: z.ZodType | null;
  response: z.ZodType | null;
  stream: boolean;
}

function extractParams(path: string): string[] {
  const names: string[] = [];
  for (const match of path.matchAll(/\{([A-Za-z0-9_]+)\}/g)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  return names;
}

function resolveSchema(name: string | undefined, routeId: string): z.ZodType | null {
  if (!name) return null;
  const schema = schemaRegistry[name];
  if (!schema) {
    throw new Error(`Route "${routeId}" references unknown schema "${name}"`);
  }
  return schema;
}

const table = routeTableJson as unknown as readonly RouteTableEntry[];

const descriptors: RouteDescriptor[] = table.map((entry) => {
  const method = common.HttpMethodSchema.parse(entry.method);
  const request = resolveSchema(entry.request, entry.id);
  const response = resolveSchema(entry.response, entry.id);
  return {
    id: entry.id,
    method,
    path: entry.path,
    params: Object.freeze(extractParams(entry.path)),
    query: Object.freeze([...(entry.query ?? [])]),
    requestSchemaName: entry.request ?? null,
    responseSchemaName: entry.response ?? null,
    request,
    response,
    stream: entry.stream === true,
  };
});

/** All routes in table order. */
export const ROUTE_LIST: readonly RouteDescriptor[] = Object.freeze(descriptors);

/** Routes keyed by id. */
export const ROUTES: Readonly<Record<string, RouteDescriptor>> = Object.freeze(
  Object.fromEntries(descriptors.map((descriptor) => [descriptor.id, descriptor])),
);

export function getRoute(id: string): RouteDescriptor {
  const route = ROUTES[id];
  if (!route) {
    throw new Error(`Unknown route id "${id}"`);
  }
  return route;
}

/**
 * Build a concrete path from a route id and placeholder values.
 * Values are URI-encoded; a missing placeholder throws (no silent fallback).
 */
export function routePath(id: string, params: Record<string, string | number> = {}): string {
  const route = getRoute(id);
  return route.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) {
      throw new Error(`Route "${id}" is missing path parameter "${name}"`);
    }
    return encodeURIComponent(String(value));
  });
}
