#!/usr/bin/env node
// Contract check for ui/default (blueprint section 3).
//
// Format: `src/contracts/route-table.json` is the single machine-readable
// route table. It is a JSON array of entries:
//   { "id": string, "method": "GET|POST|PUT|PATCH|DELETE", "path": string,
//     "query"?: string[], "request"?: "<ExportedZodSchemaName>",
//     "response"?: "<ExportedZodSchemaName>", "stream"?: boolean }
// - `id` is unique and formatted `<family>.<action>[...]`.
// - `path` is origin-root absolute, has no query string, and uses `{name}`
//   placeholders. `query` lists optional query parameter names. The
//   `(method, normalized path)` pair is unique.
// - `request`/`response` names reference Zod schema constants exported from
//   `src/contracts/*.ts` (`export const <Name>Schema = ...`). `endpoints.ts`
//   resolves those names to the actual schemas at runtime, and `src/contracts/`
//   files must not import outside `zod` / contracts (enforced by boundary-lint).
// - `stream: true` marks an SSE route (`GET` or `POST`); the optional
//   `response` is the JSON fallback (e.g. `202 {action}`).
//
// The script also verifies every contract module that owns a referenced schema
// is imported by `endpoints.ts`. The server docsgen output at
// `docs/generated/http-contract.json` is required:
// - Freshness: `src/contracts/wire.generated.ts` must be byte-identical to a
//   fresh `generateWireContract(serverContract)` ("run npm run contracts:gen").
// - Parity: every server route must appear in route-table.json and every
//   route-table entry must match a server route (no UI/mock-only extras); the
//   `stream` flag and request/response-kind presence rules must agree.
// A missing server contract fails the check; isolated UI work can opt out
// explicitly with `--allow-missing-server-contract` or
// `CONTRACT_ALLOW_MISSING=1` (never set by package scripts or CI).
//
// Exit 0 on a valid setup, 1 on any violation.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateWireContract } from './gen-contracts.mjs';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const contractsDir = join(projectRoot, 'src', 'contracts');
const routeTablePath = join(contractsDir, 'route-table.json');
const endpointsPath = join(contractsDir, 'endpoints.ts');
const wireGeneratedPath = join(contractsDir, 'wire.generated.ts');

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const ALLOWED_KEYS = new Set(['id', 'method', 'path', 'query', 'request', 'response', 'stream']);
const ID_RE = /^[a-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)+$/;
const SCHEMA_NAME_RE = /^[A-Za-z_$][\w$]*Schema$/;

const errors = [];

function fail(message) {
  errors.push(message);
}

// --- Route table -------------------------------------------------------------

let routeTable;
try {
  routeTable = JSON.parse(readFileSync(routeTablePath, 'utf8'));
} catch (error) {
  console.error(`contract-check: cannot read route-table.json: ${error.message}`);
  process.exit(1);
}

if (!Array.isArray(routeTable)) {
  console.error('contract-check: route-table.json must be a JSON array');
  process.exit(1);
}

// --- Exported schema declarations -------------------------------------------

const tsFiles = readdirSync(contractsDir)
  .filter((name) => name.endsWith('.ts'))
  .sort();

const declarations = new Map(); // schema name -> [relative file names]
for (const file of tsFiles) {
  const text = readFileSync(join(contractsDir, file), 'utf8');
  const re = /^[ \t]*export\s+const\s+([A-Za-z_$][\w$]*Schema)\b/gm;
  let match;
  while ((match = re.exec(text)) !== null) {
    const name = match[1];
    const files = declarations.get(name) ?? [];
    files.push(file);
    declarations.set(name, files);
  }
}

for (const [name, files] of declarations) {
  if (files.length > 1) {
    fail(`schema "${name}" is declared in multiple files: ${files.join(', ')}`);
  }
}

const endpointsText = existsSync(endpointsPath) ? readFileSync(endpointsPath, 'utf8') : '';
if (!endpointsText) {
  fail('src/contracts/endpoints.ts is missing');
} else {
  if (!/from\s*['"]\.\/route-table\.json['"]/.test(endpointsText)) {
    fail('endpoints.ts must import the route data from "./route-table.json" (single route source)');
  }
  if (!/\bROUTES\b/.test(endpointsText)) {
    fail('endpoints.ts must export the resolved ROUTES registry');
  }
}

// --- Validate entries --------------------------------------------------------

const ids = new Set();
const methodPaths = new Map();
const referencedModules = new Set();
const normalizedPath = (path) =>
  path
    .replace(/\{[^}]*\}/g, '{}')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '') || '/';

const streamCount = routeTable.filter((entry) => entry && entry.stream === true).length;

routeTable.forEach((entry, index) => {
  const where = `route-table.json [${index}]`;
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    fail(`${where}: entry must be an object`);
    return;
  }
  for (const key of Object.keys(entry)) {
    if (!ALLOWED_KEYS.has(key)) fail(`${where}: unknown property "${key}"`);
  }

  const id = entry.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    fail(`${where}: invalid id ${JSON.stringify(id)}`);
  } else if (ids.has(id)) {
    fail(`${where}: duplicate route id "${id}"`);
  } else {
    ids.add(id);
  }

  const method = entry.method;
  if (typeof method !== 'string' || !METHODS.has(method)) {
    fail(`${where} (${id ?? '?'}): invalid method ${JSON.stringify(method)}`);
  }

  const path = entry.path;
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    /\s/.test(path) ||
    path.includes('?') ||
    path.includes('#')
  ) {
    fail(`${where} (${id ?? '?'}): path must be an origin-root absolute path without query/hash`);
  } else {
    const withoutParams = path.replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, '');
    if (/[{}]/.test(withoutParams)) {
      fail(`${where} (${id ?? '?'}): malformed placeholder in path "${path}"`);
    }
    if (typeof method === 'string' && METHODS.has(method)) {
      const key = `${method} ${normalizedPath(path)}`;
      if (methodPaths.has(key)) {
        fail(`${where} (${id ?? '?'}): duplicate route shape "${key}" (also ${methodPaths.get(key)})`);
      } else {
        methodPaths.set(key, id ?? '?');
      }
    }
  }

  for (const field of ['request', 'response']) {
    if (!(field in entry) || entry[field] === undefined) continue;
    const name = entry[field];
    if (typeof name !== 'string' || !SCHEMA_NAME_RE.test(name)) {
      fail(`${where} (${id ?? '?'}): ${field} must be an exported schema name ending in "Schema"`);
      continue;
    }
    const owners = declarations.get(name);
    if (!owners) {
      fail(`${where} (${id ?? '?'}): ${field} schema "${name}" is not exported from src/contracts/*.ts`);
      continue;
    }
    referencedModules.add(owners[0]);
  }

  if ('query' in entry && entry.query !== undefined) {
    if (!Array.isArray(entry.query)) {
      fail(`${where} (${id ?? '?'}): query must be an array of parameter names`);
    } else {
      const seen = new Set();
      for (const name of entry.query) {
        if (typeof name !== 'string' || !/^[a-z][a-z0-9_]*$/.test(name)) {
          fail(`${where} (${id ?? '?'}): invalid query parameter name ${JSON.stringify(name)}`);
        } else if (seen.has(name)) {
          fail(`${where} (${id ?? '?'}): duplicate query parameter "${name}"`);
        }
        seen.add(name);
      }
    }
  }

  if ('stream' in entry && typeof entry.stream !== 'boolean') {
    fail(`${where} (${id ?? '?'}): stream must be a boolean`);
  }
  if (entry.stream === true && method !== 'GET' && method !== 'POST') {
    fail(`${where} (${id ?? '?'}): stream routes must use GET or POST`);
  }
});

for (const moduleFile of referencedModules) {
  const moduleName = basename(moduleFile, '.ts');
  if (endpointsText && !new RegExp(`from\\s*['"]\\./${moduleName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(endpointsText)) {
    fail(`endpoints.ts does not import contract module "./${moduleName}" (needed by route schemas)`);
  }
}

// --- Server docsgen contract: freshness + parity -----------------------------

const serverContractPath = resolve(
  projectRoot,
  '..',
  '..',
  'docs',
  'generated',
  'http-contract.json',
);
const allowMissingServerContract =
  process.argv.includes('--allow-missing-server-contract') ||
  process.env.CONTRACT_ALLOW_MISSING === '1';
let serverContractNote = 'server contract not generated (explicitly skipped)';

if (!existsSync(serverContractPath)) {
  if (!allowMissingServerContract) {
    fail(
      'missing docs/generated/http-contract.json; run server docsgen (or pass --allow-missing-server-contract / CONTRACT_ALLOW_MISSING=1 for isolated UI work)',
    );
  }
} else {
  let serverJson = null;
  try {
    serverJson = JSON.parse(readFileSync(serverContractPath, 'utf8'));
  } catch (error) {
    fail(`docs/generated/http-contract.json is not valid JSON: ${error.message}`);
  }

  if (serverJson !== null) {
    if (
      !serverJson ||
      typeof serverJson !== 'object' ||
      Array.isArray(serverJson) ||
      !Array.isArray(serverJson.routes) ||
      !serverJson.shapes ||
      typeof serverJson.shapes !== 'object'
    ) {
      fail('docs/generated/http-contract.json has an unrecognized shape (expected {routes, shapes})');
    } else {
      // Freshness: committed wire.generated.ts must match fresh generator output.
      let fresh = false;
      let expected = null;
      try {
        expected = generateWireContract(serverJson);
      } catch (error) {
        fail(`gen-contracts failed on docs/generated/http-contract.json: ${error.message}`);
      }
      if (expected !== null) {
        if (!existsSync(wireGeneratedPath)) {
          fail('src/contracts/wire.generated.ts is missing; run npm run contracts:gen');
        } else {
          const committed = readFileSync(wireGeneratedPath, 'utf8');
          if (committed === expected) {
            fresh = true;
          } else {
            fail('stale generated contract; run npm run contracts:gen');
          }
        }
      }

      // Parity: route set, stream flag, request/response-kind presence.
      const serverRoutes = new Map(); // "METHOD normalizedPath" -> { route, key }
      for (const route of serverJson.routes) {
        if (!route || typeof route !== 'object') {
          fail('docs/generated/http-contract.json contains a malformed route entry');
          continue;
        }
        const method = route.method;
        const path = route.path;
        if (typeof method !== 'string' || !METHODS.has(method)) {
          fail(`server contract route has invalid method ${JSON.stringify(method)} (${JSON.stringify(path)})`);
          continue;
        }
        if (typeof path !== 'string' || !path.startsWith('/')) {
          fail(`server contract route has invalid path ${JSON.stringify(path)} (${method})`);
          continue;
        }
        if (typeof route.stream !== 'boolean') {
          fail(`server contract route ${method} ${path} is missing boolean stream`);
          continue;
        }
        if (!route.request || typeof route.request.kind !== 'string') {
          fail(`server contract route ${method} ${path} is missing request.kind`);
          continue;
        }
        if (!route.response || typeof route.response.kind !== 'string') {
          fail(`server contract route ${method} ${path} is missing response.kind`);
          continue;
        }
        const key = `${method} ${normalizedPath(path)}`;
        if (serverRoutes.has(key)) {
          fail(`server contract lists duplicate route shape ${key}`);
          continue;
        }
        serverRoutes.set(key, route);
      }

      const tableByKey = new Map(); // "METHOD normalizedPath" -> entry
      for (const entry of routeTable) {
        if (!entry || typeof entry !== 'object') continue;
        if (typeof entry.method !== 'string' || !METHODS.has(entry.method)) continue;
        if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) continue;
        tableByKey.set(`${entry.method} ${normalizedPath(entry.path)}`, entry);
      }

      let missing = 0;
      for (const [key, route] of serverRoutes) {
        const entry = tableByKey.get(key);
        if (!entry) {
          fail(`server contract route is missing from route-table.json: ${route.method} ${route.path}`);
          missing++;
          continue;
        }
        const where = `route-table.json (${entry.id ?? '?'}) for ${route.method} ${route.path}`;
        const tableStream = entry.stream === true;
        if (tableStream !== route.stream) {
          fail(`${where}: stream must be ${route.stream}`);
        }
        const hasRequest = typeof entry.request === 'string';
        const hasResponse = typeof entry.response === 'string';
        const reqKind = route.request.kind;
        if (reqKind === 'json') {
          if (!hasRequest) fail(`${where}: json request must reference a schema`);
        } else if (reqKind === 'empty') {
          if (entry.request !== 'EmptyRequestSchema') {
            fail(`${where}: empty request must reference "EmptyRequestSchema"`);
          }
        } else if (reqKind === 'none' || reqKind === 'raw_upload') {
          if (hasRequest) fail(`${where}: ${reqKind} request must not reference a request schema`);
        } else {
          fail(`${where}: unsupported server request kind ${JSON.stringify(reqKind)}`);
        }
        const resKind = route.response.kind;
        const resShape = route.response.shape;
        if (resKind === 'json') {
          if (resShape === null || resShape === undefined) {
            if (hasResponse) fail(`${where}: binary/json-null response must not reference a response schema`);
          } else if (!hasResponse) {
            fail(`${where}: json response must reference a response schema`);
          }
        } else if (resKind === 'empty') {
          if (entry.response !== 'EmptyResponseSchema') {
            fail(`${where}: empty response must reference "EmptyResponseSchema"`);
          }
        } else if (resKind === 'no_content' || resKind === 'none') {
          if (hasResponse) fail(`${where}: ${resKind} response must not reference a response schema`);
        } else {
          fail(`${where}: unsupported server response kind ${JSON.stringify(resKind)}`);
        }
      }

      let extra = 0;
      for (const [key, entry] of tableByKey) {
        if (!serverRoutes.has(key)) {
          fail(
            `route-table.json route is not in the server contract: ${entry.method} ${entry.path} (${entry.id ?? '?'})`,
          );
          extra++;
        }
      }

      serverContractNote = `server contract compared (${serverRoutes.size} routes, ${missing} missing, ${extra} extra, generated ${fresh ? 'fresh' : 'stale'})`;
    }
  }
}

// --- Report ------------------------------------------------------------------

if (errors.length > 0) {
  for (const error of errors) console.error(`contract-check: ${error}`);
  console.error(`contract-check: ${errors.length} error(s)`);
  process.exit(1);
}

console.log(
  `contract-check: ${routeTable.length} routes (${streamCount} streamed), ${declarations.size} schema exports; ${serverContractNote}; ok`,
);
