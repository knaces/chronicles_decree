#!/usr/bin/env node
// Generates src/contracts/wire.generated.ts from the server docsgen HTTP
// contract (docs/generated/http-contract.json).
//
// Usage (from ui/nuxtui): node scripts/gen-contracts.mjs [contract-path]
//
// The generated module imports only zod. Every server shape becomes a loose
// read schema `<Name>Schema` plus `<Name>` type; shapes reachable from a route
// JSON request body also get a strict `<Name>StrictSchema` / `<Name>Strict`
// pair. Custom-marshaler shapes, named scalar aliases, and shape naming live
// in contract-metadata.mjs; an unrecognized Go type label or a name collision
// throws.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CUSTOM_SHAPES,
  INT_TYPES,
  SCALAR_ALIASES,
  deriveShapeNames,
  validateContractMetadata,
} from './contract-metadata.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(scriptPath), '..');
const defaultContractPath = resolve(
  projectRoot,
  '..',
  '..',
  'docs',
  'generated',
  'http-contract.json',
);
const generatedPath = resolve(projectRoot, 'src', 'contracts', 'wire.generated.ts');

function quoteKey(key) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function mapType(rawType, variant, ctx, deps) {
  if (typeof rawType !== 'string' || rawType.length === 0) {
    throw new Error(`shape "${ctx.currentShape}" field "${ctx.currentField}" has an invalid Go type label`);
  }
  const t = rawType.trim();
  if (t.startsWith('*')) {
    return `${mapType(t.slice(1), variant, ctx, deps)}.nullable()`;
  }
  if (t.startsWith('[]')) {
    return `z.array(${mapType(t.slice(2), variant, ctx, deps)})`;
  }
  if (t.startsWith('map[')) {
    if (!t.startsWith('map[string]')) {
      throw new Error(
        `shape "${ctx.currentShape}" field "${ctx.currentField}": unsupported map key type in "${rawType}"`,
      );
    }
    const valueType = t.slice('map[string]'.length);
    if (!valueType) {
      throw new Error(
        `shape "${ctx.currentShape}" field "${ctx.currentField}": missing map value type in "${rawType}"`,
      );
    }
    return `z.record(z.string(), ${mapType(valueType, variant, ctx, deps)})`;
  }
  if (t === 'string') return 'z.string()';
  if (t === 'bool') return 'z.boolean()';
  if (INT_TYPES.has(t)) return 'z.number().int()';
  if (t === 'float32' || t === 'float64') return 'z.number()';
  if (t === 'any' || t === 'json.RawMessage') return 'z.unknown()';
  if (Object.prototype.hasOwnProperty.call(ctx.shapes, t)) {
    deps.add(t);
    const derivedName = ctx.derived.get(t);
    if (variant === 'strict') {
      if (!ctx.reachable.has(t)) {
        throw new Error(
          `strict shape "${ctx.currentShape}" references "${t}", which is not reachable from a route request`,
        );
      }
      return `${derivedName}StrictSchema`;
    }
    return `${derivedName}Schema`;
  }
  if (SCALAR_ALIASES.has(t)) return 'z.string()';
  throw new Error(
    `shape "${ctx.currentShape}" field "${ctx.currentField}": unsupported Go type label "${t}" (in "${rawType}")`,
  );
}

function buildShapeBody(serverName, variant, ctx) {
  const shape = ctx.shapes[serverName];
  if (!shape || typeof shape !== 'object') {
    throw new Error(`shape "${serverName}" is missing from contract shapes`);
  }
  if (shape.custom) {
    const override = CUSTOM_SHAPES[serverName];
    if (!override || typeof override.read !== 'string' || !override.read) {
      throw new Error(`custom shape "${serverName}" has no curated override in contract-metadata.mjs`);
    }
    if (variant === 'strict') {
      const strictExpr = override.strict ?? override.read;
      if (typeof strictExpr !== 'string' || !strictExpr) {
        throw new Error(`custom shape "${serverName}" has an invalid strict override`);
      }
      return strictExpr;
    }
    return override.read;
  }
  if (!Array.isArray(shape.fields)) {
    throw new Error(`shape "${serverName}" has no fields array`);
  }
  if (shape.fields.length === 0) {
    return variant === 'strict' ? 'z.strictObject({})' : 'z.looseObject({})';
  }
  const lines = [];
  const seenJson = new Set();
  for (const field of shape.fields) {
    if (!field || typeof field.json !== 'string' || typeof field.type !== 'string') {
      throw new Error(`shape "${serverName}" has a malformed field`);
    }
    if (typeof field.required !== 'boolean') {
      throw new Error(`shape "${serverName}" field "${field.json}" is missing boolean required`);
    }
    if (seenJson.has(field.json)) {
      throw new Error(`shape "${serverName}" has duplicate field "${field.json}"`);
    }
    seenJson.add(field.json);
    ctx.currentField = field.json;
    const fieldDeps = new Set();
    const expr = mapType(field.type, variant, ctx, fieldDeps);
    const declaredNested = new Set(Array.isArray(field.nested) ? field.nested : []);
    for (const nestedName of declaredNested) {
      if (!Object.prototype.hasOwnProperty.call(ctx.shapes, nestedName)) {
        throw new Error(
          `shape "${serverName}" field "${field.json}" nested ref "${nestedName}" is not a contract shape`,
        );
      }
    }
    const sameDeps =
      fieldDeps.size === declaredNested.size &&
      [...fieldDeps].every((dep) => declaredNested.has(dep));
    if (!sameDeps) {
      throw new Error(
        `shape "${serverName}" field "${field.json}" nested refs [${[...declaredNested].join(', ')}] do not match type "${field.type}" refs [${[...fieldDeps].join(', ')}]`,
      );
    }
    for (const dep of fieldDeps) ctx.deps.add(dep);
    const optional = field.required ? '' : '.optional()';
    lines.push(`  ${quoteKey(field.json)}: ${expr}${optional},`);
  }
  const kind = variant === 'strict' ? 'z.strictObject' : 'z.looseObject';
  return `${kind}({\n${lines.join('\n')}\n})`;
}

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Build the generated wire contract module text from the parsed server
 * contract JSON. Pure; no file IO.
 */
export function generateWireContract(contractJson) {
  if (!contractJson || typeof contractJson !== 'object') {
    throw new Error('contract JSON must be an object');
  }
  const shapes = contractJson.shapes;
  const routes = contractJson.routes;
  if (!shapes || typeof shapes !== 'object' || Array.isArray(shapes)) {
    throw new Error('contract JSON is missing a shapes object');
  }
  if (!Array.isArray(routes)) {
    throw new Error('contract JSON is missing a routes array');
  }

  validateContractMetadata(contractJson);
  const { serverNames, derived, occupiedSchema, occupiedType } = deriveShapeNames(shapes);

  // Pass 1: build read bodies and dependency graph (validates every field type,
  // custom override, and nested ref list).
  const readBodies = new Map();
  const depsByShape = new Map();
  const allReachable = new Set(serverNames);
  for (const name of serverNames) {
    const ctx = {
      shapes,
      derived,
      reachable: allReachable,
      variant: 'read',
      currentShape: name,
      currentField: '',
      deps: new Set(),
    };
    readBodies.set(name, buildShapeBody(name, 'read', ctx));
    depsByShape.set(name, ctx.deps);
  }

  // Request-reachable shapes (strict exports) follow route JSON request bodies
  // and nested refs transitively.
  const reachable = new Set();
  const visit = (name) => {
    if (reachable.has(name)) return;
    if (!Object.prototype.hasOwnProperty.call(shapes, name)) {
      throw new Error(`route request references unknown shape "${name}"`);
    }
    reachable.add(name);
    for (const dep of depsByShape.get(name)) visit(dep);
  };
  for (const route of routes) {
    const request = route && route.request;
    if (request && request.kind === 'json' && typeof request.shape === 'string') {
      visit(request.shape);
    }
  }

  // Reserve strict export names for reachable shapes and fail on collisions.
  for (const name of serverNames) {
    if (!reachable.has(name)) continue;
    const out = derived.get(name);
    if (occupiedSchema.has(`${out}StrictSchema`)) {
      throw new Error(`derived strict schema name collision: "${out}StrictSchema" (shape "${name}")`);
    }
    if (occupiedType.has(`${out}Strict`)) {
      throw new Error(`derived strict type name collision: "${out}Strict" (shape "${name}")`);
    }
    occupiedSchema.add(`${out}StrictSchema`);
    occupiedType.add(`${out}Strict`);
  }

  // Topological order over shape refs (stable lexical tie-break on derived
  // name); cycles throw because object field expressions evaluate at load.
  const state = new Map();
  const order = [];
  const visitTopo = (name, stack) => {
    const seen = state.get(name) ?? 0;
    if (seen === 2) return;
    if (seen === 1) {
      const start = stack.indexOf(name);
      const cycle = [...stack.slice(start), name].map((n) => derived.get(n)).join(' -> ');
      throw new Error(`shape reference cycle detected: ${cycle}`);
    }
    state.set(name, 1);
    stack.push(name);
    const deps = [...depsByShape.get(name)].sort((a, b) =>
      compareNames(derived.get(a), derived.get(b)),
    );
    for (const dep of deps) visitTopo(dep, stack);
    stack.pop();
    state.set(name, 2);
    order.push(name);
  };
  for (const name of [...serverNames].sort((a, b) =>
    compareNames(derived.get(a), derived.get(b)),
  )) {
    visitTopo(name, []);
  }
  if (order.length !== serverNames.length) {
    throw new Error('shape ordering did not cover every server shape');
  }

  // Emit.
  const out = [];
  out.push('// Generated file; do not edit.');
  out.push('// Source: docs/generated/http-contract.json (emitted by server docsgen).');
  out.push('// Regenerate: run server docsgen, then `npm run contracts:gen` in ui/nuxtui.');
  out.push("import { z } from 'zod';");
  for (const name of order) {
    const outName = derived.get(name);
    out.push('');
    out.push(`export const ${outName}Schema = ${readBodies.get(name)};`);
    out.push(`export type ${outName} = z.infer<typeof ${outName}Schema>;`);
    if (reachable.has(name)) {
      const ctx = {
        shapes,
        derived,
        reachable,
        variant: 'strict',
        currentShape: name,
        currentField: '',
        deps: new Set(),
      };
      const strictBody = buildShapeBody(name, 'strict', ctx);
      out.push('');
      out.push(`export const ${outName}StrictSchema = ${strictBody};`);
      out.push(`export type ${outName}Strict = z.infer<typeof ${outName}StrictSchema>;`);
    }
  }
  const text = `${out.join('\n')}\n`;
  if (!/^[\x00-\x7F]*$/.test(text)) {
    throw new Error('generated contract contains non-ASCII characters');
  }
  return text;
}

function runCli() {
  const contractPath =
    process.argv[2] !== undefined
      ? resolve(process.cwd(), process.argv[2])
      : defaultContractPath;
  const contractJson = JSON.parse(readFileSync(contractPath, 'utf8'));
  const output = generateWireContract(contractJson);
  writeFileSync(generatedPath, output, 'utf8');
  const relOut = relative(process.cwd(), generatedPath).split('\\').join('/');
  const relIn = relative(process.cwd(), contractPath).split('\\').join('/');
  console.log(
    `gen-contracts: wrote ${relOut} from ${relIn} (${contractJson.routes.length} routes, ${Object.keys(contractJson.shapes).length} shapes, ${output.length} bytes)`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === scriptPath) {
  runCli();
}
