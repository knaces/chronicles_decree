#!/usr/bin/env node
// Generates src/contracts/wire.generated.ts from the server docsgen HTTP
// contract (docs/generated/http-contract.json).
//
// Usage (from ui/default): node scripts/gen-contracts.mjs [contract-path]
//
// The generated module imports only zod. Every server shape becomes a loose
// read schema `<Name>Schema` plus `<Name>` type; shapes reachable from a route
// JSON request body also get a strict `<Name>StrictSchema` / `<Name>Strict`
// pair. Custom-marshaler shapes and named scalar aliases are curated maps in
// this script; an unrecognized Go type label or a name collision throws.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

// Export names owned by hand-written contract modules (common.ts). Generated
// shape names (and their Strict variants) must not collide with these.
const HAND_SCHEMA_NAMES = [
  'EmptyRequestSchema',
  'EmptyResponseSchema',
  'ErrorEnvelopeSchema',
  'TimestampSchema',
  'IdSchema',
  'JsonValueSchema',
  'JsonObjectSchema',
  'HttpMethodSchema',
  'KnownErrorCodeSchema',
];
const HAND_TYPE_NAMES = [
  'EmptyRequest',
  'EmptyResponse',
  'ErrorEnvelope',
  'Timestamp',
  'Id',
  'JsonValue',
  'JsonObject',
  'HttpMethod',
  'KnownErrorCode',
];

// Named Go scalar aliases that are string kinds in the server packages
// (commands.ResultKind, promptscope.Surface, scroll.* kinds/sections/sources,
// library.Action).
const SCALAR_ALIASES = new Set([
  'commands.ResultKind',
  'promptscope.Surface',
  'scroll.Grouping',
  'scroll.MainKind',
  'scroll.ProfileKind',
  'scroll.Section',
  'scroll.Source',
  'library.Action',
]);

// Custom-marshaler shapes (contract `custom: true`, no fields), curated from
// the Go definitions:
// - defaults.Schema (server/internal/defaults/schema.go): strict catalog
//   schema object; MarshalJSON always emits `type` and, for objects,
//   `properties` + `additionalProperties`; other keywords are optional.
// - universe.ExtensionDefinition (server/internal/universe/types.go):
//   preserves the arbitrary definition object with top-level `ext_uid`;
//   writes require a string `ext_uid` and allow any extra fields.
const CUSTOM_SHAPES = {
  'defaults.Schema': {
    read: [
      'z.looseObject({',
      '  type: z.string(),',
      '  properties: z.record(z.string(), z.lazy((): z.ZodType => SchemaSchema)).optional(),',
      '  additionalProperties: z.boolean().optional(),',
      '  items: z.lazy((): z.ZodType => SchemaSchema).optional(),',
      '  enum: z.array(z.unknown()).optional(),',
      '  minimum: z.number().optional(),',
      '  maximum: z.number().optional(),',
      '  exclusiveMinimum: z.number().optional(),',
      '  optional: z.boolean().optional(),',
      '})',
    ].join('\n'),
    strict: null,
  },
  'universe.ExtensionDefinition': {
    read: 'z.looseObject({ ext_uid: z.string().optional() })',
    strict: 'z.looseObject({ ext_uid: z.string() })',
  },
};

const INT_TYPES = new Set([
  'int',
  'int8',
  'int16',
  'int32',
  'int64',
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
]);

function quoteKey(key) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function deriveShapeNames(shapes) {
  const serverNames = Object.keys(shapes).sort();
  const baseCount = new Map();
  for (const name of serverNames) {
    const base = name.split('.').pop();
    baseCount.set(base, (baseCount.get(base) ?? 0) + 1);
  }
  const derived = new Map();
  const ownerByDerived = new Map();
  for (const name of serverNames) {
    const base = name.split('.').pop();
    let out;
    if (!name.includes('.') || baseCount.get(base) === 1) {
      out = base;
    } else {
      const pkg = name.split('.')[0];
      out = pkg.charAt(0).toUpperCase() + pkg.slice(1) + base;
    }
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(out)) {
      throw new Error(`shape "${name}" derives invalid identifier "${out}"`);
    }
    if (ownerByDerived.has(out)) {
      throw new Error(
        `derived shape name collision: "${ownerByDerived.get(out)}" and "${name}" both map to "${out}"`,
      );
    }
    ownerByDerived.set(out, name);
    derived.set(name, out);
  }

  const occupiedSchema = new Set(HAND_SCHEMA_NAMES);
  const occupiedType = new Set(HAND_TYPE_NAMES);
  for (const name of serverNames) {
    const out = derived.get(name);
    if (occupiedSchema.has(`${out}Schema`)) {
      throw new Error(`derived schema name collision: "${out}Schema" (shape "${name}") collides with a hand-written schema`);
    }
    if (occupiedType.has(out)) {
      throw new Error(`derived type name collision: "${out}" (shape "${name}") collides with a hand-written type`);
    }
    occupiedSchema.add(`${out}Schema`);
    occupiedType.add(out);
  }
  return { serverNames, derived, occupiedSchema, occupiedType };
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
      throw new Error(`custom shape "${serverName}" has no curated override in gen-contracts.mjs`);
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
  out.push('// Regenerate: run server docsgen, then `npm run contracts:gen` in ui/default.');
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
