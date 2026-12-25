#!/usr/bin/env node
// Contract check for ui/nuxtui (blueprint section 3).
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
//   `stream` flag and request/response-kind presence rules must agree. Route
//   request/response schema names must equal the shape-derived exports from
//   the server contract (`<Shape>StrictSchema` / `<Shape>Schema`) and exist in
//   `src/contracts/wire.generated.ts`.
// - Source literals: literal `requestRoute('id', ...)` and `routePath('id',...)`
//   calls under `src/` must resolve to route-table ids; literal `rpc('id')`
//   calls must resolve to `RPC_METHOD_IDS`, handler keys must equal
//   `RPC_METHOD_IDS`, and the facade literal RPC set must equal
//   `RPC_METHOD_IDS` (dynamic/template arguments are skipped).
// A missing server contract fails the check; isolated UI work can opt out
// explicitly with `--allow-missing-server-contract` or
// `CONTRACT_ALLOW_MISSING=1` (never set by package scripts or CI). The static
// check selftests scan a fixture root via `CONTRACT_PROJECT_ROOT` (test-only
// override, never set by package scripts or CI).
//
// Exit 0 on a valid setup, 1 on any violation.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { generateWireContract } from './gen-contracts.mjs';
import { deriveShapeNames } from './contract-metadata.mjs';

const projectRoot = resolve(
  process.env.CONTRACT_PROJECT_ROOT || fileURLToPath(new URL('..', import.meta.url)),
);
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
      // Exports available in the generated wire module (asserted by schema
      // identity checks below; freshness verifies exact content).
      let wireSchemaExports = null;
      if (existsSync(wireGeneratedPath)) {
        wireSchemaExports = new Set();
        const wireText = readFileSync(wireGeneratedPath, 'utf8');
        const exportRe = /^[ \t]*export\s+const\s+([A-Za-z_$][\w$]*)\b/gm;
        let exportMatch;
        while ((exportMatch = exportRe.exec(wireText)) !== null) {
          wireSchemaExports.add(exportMatch[1]);
        }
      }
      let shapeNames = null;
      try {
        shapeNames = deriveShapeNames(serverJson.shapes);
      } catch (error) {
        fail(
          `docs/generated/http-contract.json shape naming failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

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

        if (shapeNames) {
          if (reqKind === 'json') {
            const reqShape = route.request.shape;
            if (typeof reqShape !== 'string' || reqShape.length === 0) {
              fail(`${where}: server json request has no request.shape`);
            } else if (!Object.prototype.hasOwnProperty.call(serverJson.shapes, reqShape)) {
              fail(`${where}: server request shape "${reqShape}" is missing from contract shapes`);
            } else {
              const derivedName = shapeNames.derived.get(reqShape);
              const expectedSchema = `${derivedName}StrictSchema`;
              if (wireSchemaExports && !wireSchemaExports.has(expectedSchema)) {
                fail(
                  `${where}: request shape "${reqShape}" has no generated wire schema export "${expectedSchema}" (run npm run contracts:gen)`,
                );
              }
              if (typeof entry.request === 'string' && entry.request !== expectedSchema) {
                fail(
                  `${where}: request schema must be "${expectedSchema}" for server request shape "${reqShape}" (found "${entry.request}")`,
                );
              }
            }
          }
          if (resKind === 'json' && resShape !== null && resShape !== undefined) {
            if (typeof resShape !== 'string' || resShape.length === 0) {
              fail(`${where}: server json response shape must be a non-empty string`);
            } else if (!Object.prototype.hasOwnProperty.call(serverJson.shapes, resShape)) {
              fail(`${where}: server response shape "${resShape}" is missing from contract shapes`);
            } else {
              const derivedName = shapeNames.derived.get(resShape);
              const expectedSchema = `${derivedName}Schema`;
              if (wireSchemaExports && !wireSchemaExports.has(expectedSchema)) {
                fail(
                  `${where}: response shape "${resShape}" has no generated wire schema export "${expectedSchema}" (run npm run contracts:gen)`,
                );
              }
              if (typeof entry.response === 'string' && entry.response !== expectedSchema) {
                fail(
                  `${where}: response schema must be "${expectedSchema}" for server response shape "${resShape}" (found "${entry.response}")`,
                );
              }
            }
          }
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

// --- RPC + route literal checks ----------------------------------------------

const DELETED_RPC_METHOD_IDS = new Set([
  'uiState.write',
  'uiState.delete',
  'jobs.attach',
  'chat.search',
  'action.cancel',
  'action.stopAndSend',
  'action.submit',
  'guided.cancel',
  'guided.card',
]);

const RPC_CONTRACT_REL = 'src/sync/rpc-contract.ts';
const RPC_METHODS_REL = 'src/sync/rpc-methods.ts';
const FACADE_REL = 'src/sync/facade.ts';
const ACTIONS_REL = 'src/sync/actions.ts';
const RPC_CONTRACT_PATH = join(projectRoot, 'src', 'sync', 'rpc-contract.ts');
const RPC_METHODS_PATH = join(projectRoot, 'src', 'sync', 'rpc-methods.ts');
const SRC_DIR = join(projectRoot, 'src');

function tsScriptKind(filePath) {
  return filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function unwrapExpression(node) {
  let current = node;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function nodeLine(sourceFile, node, lineOffset = 0) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + lineOffset + 1;
}

function relPathOf(filePath) {
  return relative(projectRoot, filePath).split('\\').join('/');
}

function collectSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (
      !entry.name.endsWith('.d.ts') &&
      (entry.name.endsWith('.ts') ||
        entry.name.endsWith('.tsx') ||
        entry.name.endsWith('.mts') ||
        entry.name.endsWith('.cts') ||
        entry.name.endsWith('.vue'))
    ) {
      out.push(full);
    }
  }
  return out;
}

// Literal ids passed to an `rpc(...)`, `queued(...)` or `routePath(...)` first argument;
// conditional expressions contribute each literal branch, while
// dynamic/template arguments contribute none and are skipped.
function collectFirstArgLiteralIds(expr) {
  if (!expr) return [];
  const node = unwrapExpression(expr);
  if (!node) return [];
  if (ts.isStringLiteral(node)) return [node.text];
  if (ts.isConditionalExpression(node)) {
    const ids = [
      ...collectFirstArgLiteralIds(node.whenTrue),
      ...collectFirstArgLiteralIds(node.whenFalse),
    ];
    return [...new Set(ids)];
  }
  return [];
}

function callCalleeName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return null;
}

function scanSourceUnit(unitName, text, lineOffset, calls, facadeIds) {
  const sourceFile = ts.createSourceFile(
    unitName,
    text,
    ts.ScriptTarget.Latest,
    true,
    tsScriptKind(unitName),
  );
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = callCalleeName(callee);
      if (name === 'requestRoute' && ts.isIdentifier(callee)) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteral(arg)) {
          calls.requestRoute.push({
            id: arg.text,
            file: unitName,
            line: nodeLine(sourceFile, node, lineOffset),
          });
        } else {
          calls.requestRouteDynamic += 1;
        }
      } else if (name === 'routePath' && ts.isIdentifier(callee)) {
        const arg = node.arguments[0];
        const ids = collectFirstArgLiteralIds(arg);
        if (ids.length > 0) {
          const line = nodeLine(sourceFile, node, lineOffset);
          for (const id of ids) {
            calls.routePath.push({ id, file: unitName, line });
          }
        } else {
          calls.routePathDynamic += 1;
        }
      } else if (name === 'rpc' || name === 'queued') {
        const arg = node.arguments[0];
        const ids = collectFirstArgLiteralIds(arg);
        if (ids.length > 0) {
          const line = nodeLine(sourceFile, node, lineOffset);
          for (const id of ids) {
            calls.rpc.push({ id, file: unitName, line });
            if (unitName === FACADE_REL && facadeIds) facadeIds.set(id, line);
          }
        } else {
          calls.rpcDynamic += 1;
        }
      }
    }
    // An action that merges what it queues writes its outbox row itself.
    if (
      unitName === ACTIONS_REL &&
      facadeIds &&
      ts.isPropertyAssignment(node) &&
      node.name.getText(sourceFile) === 'actionType' &&
      ts.isStringLiteral(node.initializer)
    ) {
      facadeIds.set(node.initializer.text, nodeLine(sourceFile, node, lineOffset));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function scanSourceCalls() {
  const calls = {
    requestRoute: [],
    requestRouteDynamic: 0,
    routePath: [],
    routePathDynamic: 0,
    rpc: [],
    rpcDynamic: 0,
  };
  const facadeIds = new Map();
  const files = collectSourceFiles(SRC_DIR).sort();
  for (const filePath of files) {
    const rel = relPathOf(filePath);
    const text = readFileSync(filePath, 'utf8');
    if (filePath.endsWith('.vue')) {
      const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
      let match;
      while ((match = scriptRe.exec(text)) !== null) {
        const content = match[1];
        const contentStart = match.index + match[0].indexOf('>') + 1;
        const lineOffset = (text.slice(0, contentStart).match(/\n/g) ?? []).length;
        scanSourceUnit(`${rel}.script`, content, lineOffset, calls, facadeIds);
      }
    } else {
      scanSourceUnit(rel, text, 0, calls, facadeIds);
    }
  }
  return { calls, facadeIds };
}

function findVariableInitializer(sourceFile, name) {
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer
    ) {
      found = { declaration: node, initializer: unwrapExpression(node.initializer) };
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function readRpcContractIds() {
  if (!existsSync(RPC_CONTRACT_PATH)) {
    fail(`${RPC_CONTRACT_REL}: missing RPC contract module`);
    return null;
  }
  const sourceFile = ts.createSourceFile(
    RPC_CONTRACT_REL,
    readFileSync(RPC_CONTRACT_PATH, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found = findVariableInitializer(sourceFile, 'RPC_METHOD_IDS');
  if (!found || !ts.isArrayLiteralExpression(found.initializer)) {
    fail(`${RPC_CONTRACT_REL}: RPC_METHOD_IDS array literal not found`);
    return null;
  }
  const ids = new Map();
  for (const element of found.initializer.elements) {
    const line = nodeLine(sourceFile, element);
    if (!ts.isStringLiteral(element)) {
      fail(`${RPC_CONTRACT_REL}:${line}: RPC_METHOD_IDS entries must be string literals`);
      continue;
    }
    if (ids.has(element.text)) {
      fail(
        `${RPC_CONTRACT_REL}:${line}: duplicate RPC_METHOD_IDS entry "${element.text}" (also line ${ids.get(element.text)})`,
      );
      continue;
    }
    ids.set(element.text, line);
  }
  if (ids.size === 0) fail(`${RPC_CONTRACT_REL}: RPC_METHOD_IDS is empty`);
  return ids;
}

function readRpcHandlerKeys() {
  if (!existsSync(RPC_METHODS_PATH)) {
    fail(`${RPC_METHODS_REL}: missing RPC method handler module`);
    return null;
  }
  const sourceFile = ts.createSourceFile(
    RPC_METHODS_REL,
    readFileSync(RPC_METHODS_PATH, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found = findVariableInitializer(sourceFile, 'rpcMethodHandlers');
  if (!found || !ts.isObjectLiteralExpression(found.initializer)) {
    fail(`${RPC_METHODS_REL}: rpcMethodHandlers object literal not found`);
    return null;
  }
  const keys = new Map();
  for (const property of found.initializer.properties) {
    const line = nodeLine(sourceFile, property);
    let name = null;
    if (
      (ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property) ||
        ts.isMethodDeclaration(property)) &&
      property.name &&
      (ts.isStringLiteral(property.name) || ts.isIdentifier(property.name))
    ) {
      name = property.name.text;
    }
    if (name === null) {
      fail(`${RPC_METHODS_REL}:${line}: rpcMethodHandlers key must be a literal property name`);
      continue;
    }
    if (keys.has(name)) {
      fail(
        `${RPC_METHODS_REL}:${line}: duplicate rpcMethodHandlers key "${name}" (also line ${keys.get(name)})`,
      );
      continue;
    }
    keys.set(name, line);
  }
  if (keys.size === 0) fail(`${RPC_METHODS_REL}: rpcMethodHandlers is empty`);
  return keys;
}

function checkRpcAndRouteLiterals() {
  const rpcIds = readRpcContractIds();
  const handlerKeys = readRpcHandlerKeys();
  if (rpcIds && handlerKeys) {
    for (const [id, line] of rpcIds) {
      if (!handlerKeys.has(id)) {
        fail(
          `${RPC_METHODS_REL}: rpcMethodHandlers is missing RPC method "${id}" (declared at ${RPC_CONTRACT_REL}:${line})`,
        );
      }
    }
    for (const [id, line] of handlerKeys) {
      if (!rpcIds.has(id)) {
        fail(`${RPC_METHODS_REL}:${line}: rpcMethodHandlers key "${id}" is not in RPC_METHOD_IDS`);
      }
    }
    for (const id of DELETED_RPC_METHOD_IDS) {
      if (rpcIds.has(id)) {
        fail(
          `${RPC_CONTRACT_REL}:${rpcIds.get(id)}: deleted RPC method id "${id}" must be removed from RPC_METHOD_IDS`,
        );
      }
      if (handlerKeys.has(id)) {
        fail(`${RPC_METHODS_REL}:${handlerKeys.get(id)}: deleted RPC method handler "${id}" must be removed`);
      }
    }
  }

  const { calls, facadeIds } = scanSourceCalls();
  if (rpcIds) {
    for (const call of calls.rpc) {
      if (DELETED_RPC_METHOD_IDS.has(call.id)) {
        fail(`${call.file}:${call.line}: rpc("${call.id}") is a deleted RPC method id`);
        continue;
      }
      if (!rpcIds.has(call.id)) {
        fail(`${call.file}:${call.line}: rpc("${call.id}") is not listed in RPC_METHOD_IDS`);
      }
    }
    const missingFacade = [...rpcIds.keys()].filter((id) => !facadeIds.has(id)).sort();
    if (missingFacade.length > 0) {
      fail(
        `${FACADE_REL}: literal rpc() calls are missing RPC method id(s) declared in RPC_METHOD_IDS: ${missingFacade.map((id) => `"${id}"`).join(', ')}`,
      );
    }
  }
  for (const call of calls.requestRoute) {
    if (!ids.has(call.id)) {
      fail(`${call.file}:${call.line}: requestRoute("${call.id}") is not a route-table id`);
    }
  }
  for (const call of calls.routePath) {
    if (!ids.has(call.id)) {
      fail(`${call.file}:${call.line}: routePath("${call.id}") is not a route-table id`);
    }
  }
  return {
    rpcIds: rpcIds ? rpcIds.size : 0,
    handlerKeys: handlerKeys ? handlerKeys.size : 0,
    facadeIds: facadeIds.size,
    rpcLiterals: calls.rpc.length,
    rpcDynamic: calls.rpcDynamic,
    requestRouteLiterals: calls.requestRoute.length,
    requestRouteDynamic: calls.requestRouteDynamic,
    routePathLiterals: calls.routePath.length,
    routePathDynamic: calls.routePathDynamic,
  };
}

const literalCheck = checkRpcAndRouteLiterals();
const literalNote = `RPC ${literalCheck.rpcIds} ids (${literalCheck.handlerKeys} handlers, ${literalCheck.facadeIds} facade ids, ${literalCheck.rpcLiterals} literal calls, ${literalCheck.rpcDynamic} dynamic skipped); requestRoute ${literalCheck.requestRouteLiterals} literal calls (${literalCheck.requestRouteDynamic} dynamic skipped); routePath ${literalCheck.routePathLiterals} literal calls (${literalCheck.routePathDynamic} dynamic skipped)`;

// --- Report ------------------------------------------------------------------

if (errors.length > 0) {
  for (const error of errors) console.error(`contract-check: ${error}`);
  console.error(`contract-check: ${errors.length} error(s)`);
  process.exit(1);
}

console.log(
  `contract-check: ${routeTable.length} routes (${streamCount} streamed), ${declarations.size} schema exports; ${serverContractNote}; ${literalNote}; ok`,
);
