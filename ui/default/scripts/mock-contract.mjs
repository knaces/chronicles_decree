// Contract loader/validator for the dev-only mock API (ui/default/scripts).
// Loads the single server-generated route table and the generated Zod wire
// schemas (Node 26 native TypeScript stripping) so the mock decodes strict
// requests and validates responses against the same contract the UI uses.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HttpError, isPlainObject } from './mock-util.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function locateProjectRoot() {
  const candidates = [
    resolve(here, '..'),
    resolve(process.cwd(), 'ui', 'default'),
    resolve(process.cwd()),
  ];
  for (const candidate of candidates) {
    if (
      existsSync(join(candidate, 'src', 'contracts', 'route-table.json')) &&
      existsSync(join(candidate, 'src', 'contracts', 'wire.generated.ts'))
    ) {
      return candidate;
    }
  }
  throw new Error('mock-contract: cannot locate ui/default src/contracts (route-table.json + wire.generated.ts)');
}

const projectRoot = locateProjectRoot();
const contractsDir = join(projectRoot, 'src', 'contracts');

export const routeTable = JSON.parse(readFileSync(join(contractsDir, 'route-table.json'), 'utf8'));

async function loadSchemaModules() {
  const wire = await import(pathToFileURL(join(contractsDir, 'wire.generated.ts')).href);
  const common = await import(pathToFileURL(join(contractsDir, 'common.ts')).href);
  return { ...common, ...wire };
}

const schemaModules = await loadSchemaModules();

const schemaRegistry = new Map();
for (const [name, value] of Object.entries(schemaModules)) {
  if (name.endsWith('Schema') && value && typeof value.safeParse === 'function') {
    schemaRegistry.set(name, value);
  }
}

export function getSchema(name) {
  return name ? schemaRegistry.get(name) : undefined;
}

for (const entry of routeTable) {
  for (const field of ['request', 'response']) {
    const name = entry[field];
    if (name && !schemaRegistry.has(name)) {
      throw new Error(`mock-contract: route "${entry.id}" references unknown ${field} schema "${name}"`);
    }
  }
}

export const schemaExportCount = schemaRegistry.size;

// --- Route compilation -------------------------------------------------------

function compileRoute(entry) {
  const segments = entry.path.split('/').filter(Boolean);
  const params = [];
  let literalWeight = 0;
  const source = segments
    .map((segment) => {
      const m = /^\{([A-Za-z0-9_]+)\}$/.exec(segment);
      if (m) {
        params.push(m[1]);
        return '([^/]+)';
      }
      literalWeight += 2;
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return {
    ...entry,
    params,
    literalWeight,
    segments: segments.length,
    regex: new RegExp(`^/${source}$`),
  };
}

export const compiledRoutes = routeTable
  .map(compileRoute)
  .sort(
    (a, b) =>
      b.literalWeight - a.literalWeight ||
      b.segments - a.segments ||
      a.params.length - b.params.length,
  );

export const apiFirstSegments = new Set(
  routeTable.map((entry) => entry.path.split('/').filter(Boolean)[0]).filter(Boolean),
);

export function matchRoute(method, pathname) {
  const allowed = new Set();
  let knownPath = false;
  for (const route of compiledRoutes) {
    const m = route.regex.exec(pathname);
    if (!m) continue;
    knownPath = true;
    allowed.add(route.method);
    if (route.method === method) {
      const params = {};
      route.params.forEach((name, index) => {
        let value = m[index + 1];
        try {
          value = decodeURIComponent(value);
        } catch {
          // keep raw captured value
        }
        params[name] = value;
      });
      return { route, params, knownPath: true, allowed: [...allowed].sort() };
    }
  }
  return { route: null, params: null, knownPath, allowed: [...allowed].sort() };
}

export function firstSegment(pathname) {
  const part = pathname.split('/').filter(Boolean)[0];
  return part ?? '';
}

// --- Strict JSON request decoding (mirrors httpapi/decode.go) ---------------

function formatZodIssue(error) {
  const issue = error?.issues?.[0];
  if (!issue) return 'invalid request body';
  const path = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : '';
  return path ? `${path}: ${issue.message}` : issue.message;
}

export function decodeJsonRequest(route, rawBody, contentType) {
  const schemaName = route.request;
  if (!schemaName) return undefined;
  if (contentType !== undefined && String(contentType).trim() !== '') {
    const ct = String(contentType);
    const mediaType = ct.split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      throw new HttpError(415, 'validation', 'Content-Type must be application/json');
    }
  }
  const schema = schemaRegistry.get(schemaName);
  const optionalBody = schemaName === 'EmptyRequestSchema';
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : '';
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    if (optionalBody) return {};
    throw new HttpError(400, 'validation', 'request body is required', { detail: 'request body is required' });
  }
  if (trimmed[0] !== '{') {
    throw new HttpError(400, 'validation', 'invalid request body', {
      detail: 'request body must be a JSON object',
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new HttpError(400, 'validation', 'invalid request body', {
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, 'validation', 'invalid request body', {
      detail: 'request body must be a JSON object',
    });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new HttpError(400, 'validation', 'invalid request body', {
      detail: formatZodIssue(result.error),
    });
  }
  return result.data;
}

/** Returns an error string when a JSON response body violates its contract. */
export function validateResponse(route, body) {
  if (!route.response) return null;
  const schema = schemaRegistry.get(route.response);
  if (!schema) return `unknown response schema ${route.response}`;
  const result = schema.safeParse(body);
  if (result.success) return null;
  return `${route.response}: ${formatZodIssue(result.error)}`;
}
