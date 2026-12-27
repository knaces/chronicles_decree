// Shared contract metadata for ui/nuxtui contract scripts.
// Owns the curated Go scalar aliases, custom-marshaler shape overrides, and
// shape export naming used by gen-contracts, contract-check, and mock-contract.
// Pure data + validation; never reads files or writes generated output.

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
// library.Action, backup.Integrity, storage.Tier).
export const SCALAR_ALIASES = new Set([
  'backup.Integrity',
  'commands.ResultKind',
  'promptscope.Surface',
  'scroll.BuildReason',
  'scroll.Grouping',
  'scroll.MainKind',
  'scroll.ProfileKind',
  'scroll.Section',
  'scroll.Source',
  'storage.Tier',
  'library.Action',
]);

// Custom-marshaler shapes (contract `custom: true`, no fields), curated from
// the Go definitions:
// - defaults.Schema (server/internal/defaults/schema.go): strict catalog
//   schema object; MarshalJSON always emits `type` and, for objects,
//   `properties` + `additionalProperties`; other keywords are optional.
// - cardparts.ExtensionDefinition (server/internal/cardparts/cardparts.go):
//   preserves the arbitrary definition object with top-level `ext_uid`;
//   writes require a string `ext_uid` and allow any extra fields.
export const CUSTOM_SHAPES = {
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
  'cardparts.ExtensionDefinition': {
    read: 'z.looseObject({ ext_uid: z.string().optional() })',
    strict: 'z.looseObject({ ext_uid: z.string() })',
  },
};

export const INT_TYPES = new Set([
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

export function deriveShapeNames(shapes) {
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
      throw new Error(
        `derived schema name collision: "${out}Schema" (shape "${name}") collides with a hand-written schema`,
      );
    }
    if (occupiedType.has(out)) {
      throw new Error(
        `derived type name collision: "${out}" (shape "${name}") collides with a hand-written type`,
      );
    }
    occupiedSchema.add(`${out}Schema`);
    occupiedType.add(out);
  }
  return { serverNames, derived, occupiedSchema, occupiedType };
}

function checkTypeLabel(rawType, ctx) {
  if (typeof rawType !== 'string' || rawType.trim().length === 0) {
    throw new Error(`shape "${ctx.shape}" field "${ctx.field}" has an invalid Go type label`);
  }
  const t = rawType.trim();
  if (t.startsWith('*')) {
    return checkTypeLabel(t.slice(1), ctx);
  }
  if (t.startsWith('[]')) {
    return checkTypeLabel(t.slice(2), ctx);
  }
  if (t.startsWith('map[')) {
    if (!t.startsWith('map[string]')) {
      throw new Error(
        `shape "${ctx.shape}" field "${ctx.field}": unsupported map key type in "${rawType}"`,
      );
    }
    const valueType = t.slice('map[string]'.length);
    if (!valueType) {
      throw new Error(
        `shape "${ctx.shape}" field "${ctx.field}": missing map value type in "${rawType}"`,
      );
    }
    return checkTypeLabel(valueType, ctx);
  }
  if (t === 'string' || t === 'bool' || t === 'any' || t === 'json.RawMessage') return;
  if (INT_TYPES.has(t) || t === 'float32' || t === 'float64') return;
  if (Object.prototype.hasOwnProperty.call(ctx.shapes, t)) return;
  if (SCALAR_ALIASES.has(t)) {
    ctx.usedAliases.add(t);
    return;
  }
  throw new Error(
    `shape "${ctx.shape}" field "${ctx.field}": unsupported Go type label "${t}" (in "${rawType}")`,
  );
}

/**
 * Asserts curated metadata and server contract shapes are in parity:
 * custom overrides cover every `custom: true` contract shape (and no stale
 * overrides exist), every Go field type label resolves to a built-in, contract
 * shape, or curated scalar alias, and every curated alias is actually used.
 */
export function validateContractMetadata(contractJson) {
  if (!contractJson || typeof contractJson !== 'object' || Array.isArray(contractJson)) {
    throw new Error('contract JSON must be an object');
  }
  const shapes = contractJson.shapes;
  if (!shapes || typeof shapes !== 'object' || Array.isArray(shapes)) {
    throw new Error('contract JSON is missing a shapes object');
  }

  const customInContract = Object.keys(shapes)
    .filter((name) => shapes[name] && shapes[name].custom === true)
    .sort();
  for (const name of Object.keys(CUSTOM_SHAPES).sort()) {
    const shape = shapes[name];
    if (!shape || typeof shape !== 'object' || Array.isArray(shape)) {
      throw new Error(`curated custom shape "${name}" is missing from contract shapes`);
    }
    if (shape.custom !== true) {
      throw new Error(`curated custom shape "${name}" is no longer marked custom in contract shapes`);
    }
    const override = CUSTOM_SHAPES[name];
    if (!override || typeof override !== 'object') {
      throw new Error(`curated custom shape "${name}" has a malformed override`);
    }
    if (typeof override.read !== 'string' || override.read.length === 0) {
      throw new Error(`curated custom shape "${name}" has an empty read override`);
    }
    if (override.strict !== null && (typeof override.strict !== 'string' || override.strict.length === 0)) {
      throw new Error(`curated custom shape "${name}" has an invalid strict override`);
    }
  }
  for (const name of customInContract) {
    if (!Object.prototype.hasOwnProperty.call(CUSTOM_SHAPES, name)) {
      throw new Error(`custom contract shape "${name}" has no curated override in contract-metadata.mjs`);
    }
  }

  const usedAliases = new Set();
  for (const name of Object.keys(shapes).sort()) {
    const shape = shapes[name];
    if (!shape || typeof shape !== 'object' || Array.isArray(shape)) {
      throw new Error(`shape "${name}" must be an object`);
    }
    if (shape.custom === true) continue;
    if (!Array.isArray(shape.fields)) {
      throw new Error(`shape "${name}" has no fields array`);
    }
    for (const field of shape.fields) {
      if (!field || typeof field.json !== 'string' || typeof field.type !== 'string') {
        throw new Error(`shape "${name}" has a malformed field`);
      }
      checkTypeLabel(field.type, { shape: name, field: field.json, shapes, usedAliases });
    }
  }
  for (const alias of SCALAR_ALIASES) {
    if (!usedAliases.has(alias)) {
      throw new Error(`scalar alias "${alias}" is not referenced by any contract shape field`);
    }
  }
}
