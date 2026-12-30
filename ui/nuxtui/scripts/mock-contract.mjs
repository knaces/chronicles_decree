// Contract loader/validator for the dev-only mock API (ui/nuxtui/scripts).
// Loads the single server-generated route table and the generated Zod wire
// schemas (Node 26 native TypeScript stripping) so the mock decodes strict
// requests and validates responses against the same contract the UI uses.
// Request decode mirrors Go encoding/json zero values for omitted/null
// non-pointer fields (filled before strict Zod validation) and reports
// unknown-field/type/trailing-data details in Go wording; strict unknown-field
// rejection and the generated contract stay authoritative.

import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HttpError, isPlainObject, cloneJson, mergeSparse, applyClear, countTokens } from './mock-util.mjs';
import {
  CUSTOM_SHAPES,
  INT_TYPES,
  SCALAR_ALIASES,
  deriveShapeNames,
  validateContractMetadata,
} from './contract-metadata.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function locateProjectRoot() {
  const candidates = [
    resolve(here, '..'),
    resolve(process.cwd(), 'ui', 'nuxtui'),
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
  throw new Error('mock-contract: cannot locate ui/nuxtui src/contracts (route-table.json + wire.generated.ts)');
}

const projectRoot = locateProjectRoot();
const contractsDir = join(projectRoot, 'src', 'contracts');
const repoRoot = resolve(projectRoot, '..', '..');

function readGenerated(rel) {
  const path = join(repoRoot, 'docs', 'generated', rel);
  if (!existsSync(path)) {
    throw new Error(`mock-contract: missing generated server artifact docs/generated/${rel} (run scripts/docs.ps1)`);
  }
  return readFileSync(path, 'utf8');
}

export const routeTable = JSON.parse(readFileSync(join(contractsDir, 'route-table.json'), 'utf8'));
export const defaultsSnapshot = JSON.parse(readGenerated('defaults.json'));
export const httpContract = JSON.parse(readGenerated('http-contract.json'));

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

// Startup parity: shared contract metadata must match the server contract
// (custom shape overrides, scalar aliases, Go field type labels).
try {
  validateContractMetadata(httpContract);
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  throw new Error(`mock-contract: contract metadata drift: ${detail}`);
}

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

// Request schema export -> server contract shape (for Go zero-value decode
// normalization and Go-style decode error details).
const requestShapeBySchema = new Map();
{
  const { derived } = deriveShapeNames(httpContract.shapes);
  for (const route of httpContract.routes) {
    const request = route && route.request;
    if (!request || request.kind !== 'json' || typeof request.shape !== 'string') continue;
    const derivedName = derived.get(request.shape);
    if (derivedName) requestShapeBySchema.set(`${derivedName}StrictSchema`, request.shape);
  }
}

function shapeDefinition(shapeName) {
  const shape = httpContract.shapes[shapeName];
  if (!shape || shape.custom === true || !Array.isArray(shape.fields)) return null;
  return shape;
}

function isRawJsonType(typeLabel) {
  return typeLabel === 'any' || typeLabel === 'json.RawMessage';
}

function zeroValueForType(typeLabel) {
  const t = String(typeLabel ?? '').trim();
  if (t.startsWith('*')) return null;
  if (t.startsWith('[]')) return [];
  if (t.startsWith('map[')) return {};
  if (t === 'string' || SCALAR_ALIASES.has(t)) return '';
  if (t === 'bool') return false;
  if (INT_TYPES.has(t) || t === 'float32' || t === 'float64') return 0;
  if (t === 'any' || t === 'json.RawMessage') return null;
  if (shapeDefinition(t)) return zeroObjectForShape(t);
  return null;
}

// Go zero value of a struct shape in JSON terms: required fields only (the
// generated strict schema already accepts omitted omitempty fields).
function zeroObjectForShape(shapeName) {
  const shape = shapeDefinition(shapeName);
  if (!shape) return {};
  const out = {};
  for (const field of shape.fields) {
    if (field.required) out[field.json] = zeroValueForType(field.type);
  }
  return out;
}

function normalizeNestedTypeValue(typeLabel, value) {
  let t = String(typeLabel ?? '').trim();
  while (t.startsWith('*')) t = t.slice(1);
  if (value === null) return value;
  if (t.startsWith('[]')) {
    if (!Array.isArray(value)) return value;
    const elem = t.slice(2);
    return value.map((item) => normalizeNestedTypeValue(elem, item));
  }
  if (t.startsWith('map[')) {
    if (!isPlainObject(value)) return value;
    const valueType = t.slice('map[string]'.length);
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = normalizeNestedTypeValue(valueType, item);
    }
    return out;
  }
  if (shapeDefinition(t)) {
    return isPlainObject(value) ? normalizeRequestObject(t, value) : value;
  }
  return value;
}

// Mirrors Go encoding/json into a struct: omitted or null non-pointer fields
// decode to their zero values (json.RawMessage/any preserve an explicit null;
// pointer fields keep null), and nested struct values follow the same rules.
function normalizeRequestObject(shapeName, parsed) {
  const shape = shapeDefinition(shapeName);
  if (!shape || !isPlainObject(parsed)) return parsed;
  const out = { ...parsed };
  for (const field of shape.fields) {
    const type = String(field.type ?? '').trim();
    const pointer = type.startsWith('*');
    const present = Object.prototype.hasOwnProperty.call(out, field.json);
    if (!present) {
      if (field.required) out[field.json] = zeroValueForType(type);
      continue;
    }
    const value = out[field.json];
    if (value === null && !pointer && !isRawJsonType(type)) {
      if (field.required) out[field.json] = zeroValueForType(type);
      else delete out[field.json];
      continue;
    }
    out[field.json] = normalizeNestedTypeValue(type, value);
  }
  return out;
}

function normalizeRequestPayload(schemaName, parsed) {
  const rootShape = requestShapeBySchema.get(schemaName);
  if (!rootShape) return parsed;
  return normalizeRequestObject(rootShape, parsed);
}

function valueAtPath(root, path) {
  let cur = root;
  for (const seg of path) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      if (typeof seg !== 'number') return undefined;
      cur = cur[seg];
      continue;
    }
    if (typeof cur !== 'object') return undefined;
    cur = cur[seg];
  }
  return cur;
}

function goJsonKind(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string':
      return 'string';
    case 'boolean':
      return 'bool';
    case 'number':
      return 'number';
    case 'object':
      return 'object';
    case 'undefined':
      return 'undefined';
    default:
      return typeof value;
  }
}

function goShapeForType(typeLabel) {
  let t = String(typeLabel ?? '').trim();
  while (t.startsWith('*') || t.startsWith('[]')) t = t.slice(t.startsWith('*') ? 1 : 2);
  if (t.startsWith('map[')) t = t.slice('map[string]'.length);
  return shapeDefinition(t) ? t : '';
}

function goFieldTypeAtPath(rootShape, path) {
  let shapeName = rootShape;
  let lastType = '';
  for (const seg of path) {
    if (typeof seg === 'number' || /^\d+$/.test(String(seg))) continue;
    const shape = shapeDefinition(shapeName);
    if (!shape) break;
    const field = shape.fields.find((candidate) => candidate.json === String(seg));
    if (!field) break;
    lastType = String(field.type ?? '').trim();
    shapeName = goShapeForType(lastType);
    if (!shapeName) break;
  }
  return lastType;
}

function formatZodIssue(error) {
  const issue = error?.issues?.[0];
  if (!issue) return 'invalid request body';
  const path = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : '';
  return path ? `${path}: ${issue.message}` : issue.message;
}

function formatGoDecodeIssue(error, schemaName, normalizedInput) {
  const issue = error?.issues?.[0];
  if (!issue) return 'invalid request body';
  if (issue.code === 'unrecognized_keys') {
    const key = Array.isArray(issue.keys) && issue.keys.length > 0 ? String(issue.keys[0]) : '';
    if (key) return `json: unknown field ${JSON.stringify(key)}`;
  }
  const rootShape = requestShapeBySchema.get(schemaName);
  if (issue.code === 'invalid_type' && rootShape) {
    const path = Array.isArray(issue.path) ? issue.path : [];
    if (path.length > 0) {
      const value = valueAtPath(normalizedInput, path);
      if (value !== undefined) {
        const shortName = rootShape.split('.').pop();
        const fieldType = goFieldTypeAtPath(rootShape, path) || 'value';
        return `json: cannot unmarshal ${goJsonKind(value)} into Go struct field ${shortName}.${path.join('.')} of type ${fieldType}`;
      }
    }
  }
  return formatZodIssue(error);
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
    throw new HttpError(400, 'validation', 'request body is required');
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
    const message = error instanceof Error ? error.message : String(error);
    const detail = /after JSON/.test(message)
      ? 'unexpected trailing data'
      : /Unexpected end of JSON input/.test(message)
        ? 'unexpected EOF'
        : message;
    throw new HttpError(400, 'validation', 'invalid request body', { detail });
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, 'validation', 'invalid request body', {
      detail: 'request body must be a JSON object',
    });
  }
  const normalized = normalizeRequestPayload(schemaName, parsed);
  const result = schema.safeParse(normalized);
  if (!result.success) {
    throw new HttpError(400, 'validation', 'invalid request body', {
      detail: formatGoDecodeIssue(result.error, schemaName, normalized),
    });
  }
  return result.data;
}

// --- Strict response shape enforcement (http-contract.json shapes) ----------

function normalizePathKey(path) {
  return String(path)
    .replace(/\{[^}]*\}/g, '{}')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '') || '/';
}

const serverRouteByKey = new Map();
for (const route of httpContract.routes) {
  serverRouteByKey.set(`${route.method} ${normalizePathKey(route.path)}`, route);
}

export function shapeTypeError(typeLabel, value, path) {
  const label = String(typeLabel ?? '').trim();
  if (!label) return null;
  if (label.startsWith('*')) {
    if (value === null || value === undefined) return null;
    return shapeTypeError(label.slice(1), value, path);
  }
  if (label.startsWith('[]')) {
    if (!Array.isArray(value)) return `${path}: expected array`;
    for (let i = 0; i < value.length; i += 1) {
      const err = shapeTypeError(label.slice(2), value[i], `${path}[${i}]`);
      if (err) return err;
    }
    return null;
  }
  if (label.startsWith('map[')) {
    if (!label.startsWith('map[string]')) return `${path}: unsupported Go map type "${label}"`;
    if (!isPlainObject(value)) return `${path}: expected object`;
    const valueType = label.slice('map[string]'.length);
    for (const [key, item] of Object.entries(value)) {
      const err = shapeTypeError(valueType, item, `${path}.${key}`);
      if (err) return err;
    }
    return null;
  }
  if (label === 'string' || SCALAR_ALIASES.has(label)) {
    return typeof value === 'string' ? null : `${path}: expected string`;
  }
  if (label === 'bool') return typeof value === 'boolean' ? null : `${path}: expected boolean`;
  if (INT_TYPES.has(label)) {
    return Number.isInteger(value) ? null : `${path}: expected integer`;
  }
  if (label === 'float32' || label === 'float64') {
    return typeof value === 'number' && Number.isFinite(value) ? null : `${path}: expected number`;
  }
  if (label === 'any' || label === 'json.RawMessage') return null;
  if (Object.prototype.hasOwnProperty.call(httpContract.shapes, label)) {
    return shapeKeysError(label, value, path);
  }
  return `${path}: unknown shape type "${label}"`;
}

const DEFAULT_SCHEMA_KEYS = new Set([
  'type',
  'properties',
  'additionalProperties',
  'items',
  'enum',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'optional',
]);

function defaultSchemaKeysError(value, path) {
  if (!isPlainObject(value)) return `${path || 'schema'}: expected object`;
  for (const key of Object.keys(value)) {
    if (!DEFAULT_SCHEMA_KEYS.has(key)) return `${path || 'schema'}: unknown schema key "${key}"`;
  }
  if (typeof value.type !== 'string') return `${path || 'schema'}: type must be a string`;
  if (value.properties !== undefined) {
    if (!isPlainObject(value.properties)) return `${path || 'schema'}: properties must be an object`;
    for (const [key, child] of Object.entries(value.properties)) {
      const err = defaultSchemaKeysError(child, `${path || 'schema'}.properties.${key}`);
      if (err) return err;
    }
  }
  if (value.items !== undefined) {
    const err = defaultSchemaKeysError(value.items, `${path || 'schema'}.items`);
    if (err) return err;
  }
  return null;
}

function extensionDefinitionKeysError(value, path) {
  if (!isPlainObject(value)) return `${path || 'cardparts.ExtensionDefinition'}: expected object`;
  if ('ext_uid' in value && typeof value.ext_uid !== 'string') {
    return `${path ? `${path}.` : ''}ext_uid: expected string`;
  }
  return null;
}

const CUSTOM_SHAPE_VALIDATORS = {
  'defaults.Schema': defaultSchemaKeysError,
  'cardparts.ExtensionDefinition': extensionDefinitionKeysError,
};

// Startup parity: every curated custom shape has a mock response validator.
{
  const curated = Object.keys(CUSTOM_SHAPES).sort();
  const validators = Object.keys(CUSTOM_SHAPE_VALIDATORS).sort();
  const missing = curated.filter((name) => !Object.prototype.hasOwnProperty.call(CUSTOM_SHAPE_VALIDATORS, name));
  const extra = validators.filter((name) => !Object.prototype.hasOwnProperty.call(CUSTOM_SHAPES, name));
  if (missing.length > 0) {
    throw new Error(`mock-contract: missing response validators for custom shapes: ${missing.join(', ')}`);
  }
  if (extra.length > 0) {
    throw new Error(`mock-contract: response validators without curated custom shapes: ${extra.join(', ')}`);
  }
}

export function shapeKeysError(shapeName, value, path) {
  const shape = httpContract.shapes[shapeName];
  if (!shape) return `${path || shapeName}: unknown response shape "${shapeName}"`;
  if (shape.custom) {
    const validator = CUSTOM_SHAPE_VALIDATORS[shapeName];
    if (!validator) return `${path || shapeName}: no response validator for custom shape "${shapeName}"`;
    return validator(value, path);
  }
  if (!isPlainObject(value)) return `${path}: expected object for ${shapeName}`;
  const fields = new Map((shape.fields ?? []).map((field) => [field.json, field]));
  for (const key of Object.keys(value)) {
    if (!fields.has(key)) {
      return `${path || shapeName}: unknown response key "${key}"`;
    }
  }
  for (const [name, field] of fields) {
    const keyPath = path ? `${path}.${name}` : name;
    if (!(name in value)) {
      if (field.required) return `${keyPath}: missing required response key`;
      continue;
    }
    const err = shapeTypeError(field.type, value[name], keyPath);
    if (err) return err;
  }
  return null;
}

/** Returns an error string when a JSON response body violates its contract. */
export function validateResponse(route, body) {
  if (!route.response) return null;
  const schema = schemaRegistry.get(route.response);
  if (!schema) return `unknown response schema ${route.response}`;
  const result = schema.safeParse(body);
  if (!result.success) return `${route.response}: ${formatZodIssue(result.error)}`;
  const serverRoute = serverRouteByKey.get(`${route.method} ${normalizePathKey(route.path)}`);
  if (serverRoute) {
    const kind = serverRoute.response?.kind;
    const shapeName = serverRoute.response?.shape;
    if (kind === 'empty') {
      if (!isPlainObject(body) || Object.keys(body).length > 0) {
        return `${route.method} ${route.path}: empty response must be {}`;
      }
    } else if (kind === 'json' && shapeName) {
      const strictErr = shapeKeysError(shapeName, body, '');
      if (strictErr) return `${route.method} ${route.path}: ${strictErr}`;
    }
  }
  return null;
}

// --- Generated defaults schemas + strict validation utilities ---------------

export function catalogByID(id) {
  return (defaultsSnapshot.catalogs ?? []).find((catalog) => catalog.id === id) ?? null;
}

export const profileSchema = defaultsSnapshot.profile_schema;
export const appSchema = catalogByID('app')?.schema ?? null;

function schemaTypeError(schema, value, path) {
  const label = path || '(root)';
  if (!schema) return null;
  switch (schema.type) {
    case 'object': {
      if (!isPlainObject(value)) return `${label}: expected object`;
      const props = schema.properties ?? {};
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          if (schema.additionalProperties === false) {
            return `${path ? `${path}.${key}` : key}: unknown property`;
          }
        }
      }
      for (const [key, child] of Object.entries(props)) {
        const childPath = path ? `${path}.${key}` : key;
        if (!(key in value)) {
          if (child.optional !== true) return `${childPath}: missing required property`;
          continue;
        }
        const err = schemaValueError(child, value[key], childPath);
        if (err) return err;
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(value)) return `${label}: expected array`;
      if (schema.items) {
        for (let i = 0; i < value.length; i += 1) {
          const err = schemaValueError(schema.items, value[i], `${path}[${i}]`);
          if (err) return err;
        }
      }
      return null;
    }
    case 'string':
      if (typeof value !== 'string') return `${label}: expected string`;
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return `${label}: expected boolean`;
      break;
    case 'integer':
      if (!Number.isInteger(value)) return `${label}: expected integer`;
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${label}: expected number`;
      break;
    default:
      return `${label}: unsupported schema type "${schema.type}"`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `${label}: must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${label}: must be >= ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${label}: must be <= ${schema.maximum}`;
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      return `${label}: must be > ${schema.exclusiveMinimum}`;
    }
  }
  return null;
}

export function schemaValueError(schema, value, path = '') {
  return schemaTypeError(schema, value, path);
}

function expandPatchKeys(patch) {
  const out = {};
  const insert = (parts, val, rawKey) => {
    let cur = out;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) {
        cur[seg] = {};
      } else if (!isPlainObject(cur[seg])) {
        throw new Error(`${rawKey}: conflicting patch key (conflicts with a leaf value)`);
      }
      cur = cur[seg];
    }
    const last = parts[parts.length - 1];
    if (Object.prototype.hasOwnProperty.call(cur, last)) {
      throw new Error(`${rawKey}: duplicate or conflicting patch key`);
    }
    cur[last] = val;
  };
  for (const rawKey of Object.keys(patch ?? {}).sort()) {
    if (rawKey === '') throw new Error('patch key: empty key');
    const parts = rawKey.split('.');
    if (parts.some((p) => p === '')) throw new Error(`${rawKey}: invalid patch key: empty path segment`);
    let val = patch[rawKey];
    if (isPlainObject(val)) val = expandPatchKeys(val);
    insert(parts, val, rawKey);
  }
  return out;
}

export function expandPatch(patch) {
  return expandPatchKeys(patch ?? {});
}

function patchAtError(schema, value, path = '') {
  if (value === null) return null;
  if (!schema || schema.type !== 'object') {
    return schemaValueError(schema, value, path);
  }
  if (!isPlainObject(value)) return `${path}: expected object`;
  const props = schema.properties ?? {};
  for (const key of Object.keys(value).sort()) {
    const child = props[key];
    const childPath = path ? `${path}.${key}` : key;
    if (!child) return `${childPath}: unknown property`;
    const err = patchAtError(child, value[key], childPath);
    if (err) return err;
  }
  return null;
}

// storedPathExists mirrors config.storedPathExists: a clear may target a stale
// stored path that is no longer in the schema so stale keys stay removable.
function storedPathExists(values, dotted) {
  if (!isPlainObject(values)) return false;
  const parts = dotted.split('.');
  if (parts.length === 0 || parts.some((part) => part === '')) return false;
  let cur = values;
  for (let i = 0; i < parts.length; i += 1) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, parts[i])) return false;
    if (i === parts.length - 1) return true;
    cur = cur[parts[i]];
  }
  return false;
}

function clearSchemaPathError(schema, raw) {
  if (raw === '') return 'clear path: empty path';
  const parts = raw.split('.');
  let node = schema;
  let prefix = '';
  for (const part of parts) {
    if (part === '') return `${raw}: invalid clear path: empty path segment`;
    const nextPath = prefix ? `${prefix}.${part}` : part;
    if (!node || node.type !== 'object') return `${nextPath}: clear path does not exist in schema`;
    const child = node.properties?.[part];
    if (!child) return `${nextPath}: unknown clear path`;
    node = child;
    prefix = nextPath;
  }
  return null;
}

function clearPathError(schema, clear, storedValues = null) {
  for (const raw of clear ?? []) {
    if (typeof raw !== 'string') return 'clear must be an array of strings';
    const schemaErr = clearSchemaPathError(schema, raw);
    if (!schemaErr) continue;
    if (storedPathExists(storedValues, raw)) continue;
    return schemaErr;
  }
  return null;
}

/** Validates a sparse patch + clear list against a defaults catalog schema. */
export function schemaPatchError(schema, patch, clear, storedValues = null) {
  if (patch !== undefined && patch !== null && !isPlainObject(patch)) {
    return 'patch must be a JSON object';
  }
  if (clear !== undefined && clear !== null && (!Array.isArray(clear) || clear.some((p) => typeof p !== 'string'))) {
    return 'clear must be an array of strings';
  }
  let expanded;
  try {
    expanded = expandPatchKeys(patch ?? {});
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const patchErr = patchAtError(schema, expanded, '');
  if (patchErr) return patchErr;
  return clearPathError(schema, clear ?? [], storedValues);
}

// --- Regex semantic validation (Go inline flags imsU) ------------------------

const REQUEST_TARGETS = new Map([
  ['user_message', 'request'],
  ['party_generation_request', 'request'],
]);
const RESPONSE_TARGETS = new Map([
  ['to_user_response', 'response'],
  ['to_party_response', 'response'],
  ['to_party_generation', 'response'],
]);
const DISPLAY_TARGETS = new Map([
  ['shown_user_message', 'display'],
  ['shown_reply', 'display'],
  ['shown_party_reply', 'display'],
]);
const REGEX_FLAGS_ALLOWED = new Set(['i', 'm', 's', 'U']);
const REGEX_RULE_KEYS = new Set([
  'id',
  'name',
  'note',
  'targets',
  'boundary_begin',
  'boundary_end',
  'find',
  'replace',
  'flags',
  'command',
  'capture_once',
  'instruction',
  'lore',
  'scenario',
  'history',
  'older_than',
  'enabled',
]);

function goPatternError(pattern, flags = '') {
  if (typeof pattern !== 'string') return 'pattern must be a string';
  for (const ch of flags) {
    if (!REGEX_FLAGS_ALLOWED.has(ch)) return `flags must contain only i, m, s, U (got ${JSON.stringify(flags)})`;
  }
  try {
    // JS supports ims but not U; U (ungreedy) is compiled by Go only.
    const jsFlags = [...new Set(flags.replace(/U/g, '').split(''))].join('');
    new RegExp(pattern.replace(/\(\?P</g, '(?<'), jsFlags);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return null;
}

function regexRuleError(rule, section, index) {
  const label =
    (rule && typeof rule.name === 'string' && rule.name.trim()) ||
    (rule && typeof rule.id === 'string' && rule.id.trim()) ||
    `#${index}`;
  const where = `${section} rule ${label}`;
  if (!isPlainObject(rule)) return `${where}: rule must be an object`;
  for (const key of Object.keys(rule)) {
    if (!REGEX_RULE_KEYS.has(key)) return `${where}: unknown field "${key}"`;
  }
  if (rule.enabled === false) return null;
  if (rule.enabled !== undefined && rule.enabled !== null && typeof rule.enabled !== 'boolean') {
    return `${where}: enabled must be a boolean`;
  }
  if (typeof rule.find !== 'string' || rule.find.trim() === '') return `${where}: find is required`;
  if (rule.replace !== undefined && rule.replace !== null && typeof rule.replace !== 'string') {
    return `${where}: replace must be a string`;
  }
  if (rule.name !== undefined && typeof rule.name !== 'string') return `${where}: name must be a string`;
  const targets = rule.targets;
  if (!Array.isArray(targets) || targets.length === 0) return `${where}: at least one target is required`;
  let targetSection = '';
  for (const raw of targets) {
    const target = typeof raw === 'string' ? raw.trim() : '';
    const targetSec = REQUEST_TARGETS.get(target) ?? RESPONSE_TARGETS.get(target) ?? DISPLAY_TARGETS.get(target) ?? '';
    if (!targetSec) return `${where}: unknown target ${JSON.stringify(raw)}`;
    if (!targetSection) targetSection = targetSec;
    else if (targetSection !== targetSec) return `${where}: targets mix request and response sections`;
  }
  if (targetSection !== section) return `${where}: wrong list section: ${targetSection} rule in ${section} list`;
  const flags = rule.flags === undefined || rule.flags === null ? '' : String(rule.flags).trim();
  if (section === 'display') {
    if (rule.boundary_begin || rule.boundary_end || rule.command) {
      return `${where}: display rules have no boundaries or command`;
    }
    if (rule.instruction || rule.lore || rule.scenario || rule.history || (rule.older_than ?? -1) !== -1) {
      return `${where}: block groups and older_than are request-only`;
    }
  } else if (section === 'request') {
    if ((rule.boundary_begin ?? '') !== '' || (rule.boundary_end ?? '') !== '') {
      return `${where}: boundaries are response-only`;
    }
    if (!rule.instruction && !rule.lore && !rule.scenario && !rule.history) {
      return `${where}: choose at least one block group`;
    }
    if (rule.older_than !== undefined && rule.older_than !== null) {
      if (!Number.isInteger(rule.older_than) || rule.older_than < -1) return `${where}: older_than must be -1 or greater`;
      if (rule.older_than !== -1 && !rule.history) return `${where}: older_than requires the history group`;
    }
  } else {
    if (rule.instruction || rule.lore || rule.scenario || rule.history) {
      return `${where}: block groups are request-only`;
    }
    if (rule.older_than !== undefined && rule.older_than !== null) {
      return `${where}: older_than requires the history group`;
    }
  }
  const patternErr = goPatternError(rule.find, flags);
  if (patternErr) return `${where}: ${patternErr}`;
  if (section === 'response' && typeof rule.boundary_begin === 'string' && rule.boundary_begin.trim() !== '') {
    const beginErr = goPatternError(rule.boundary_begin);
    if (beginErr) return `${where}: boundary_begin: ${beginErr}`;
    const endErr = goPatternError(rule.boundary_end ?? '');
    if (endErr) return `${where}: boundary_end: ${endErr}`;
    if (new RegExp(rule.boundary_begin.replace(/\(\?P</g, '(?<')).test('')) {
      return `${where}: boundary_begin must not match an empty string`;
    }
  }
  return null;
}

export function validateRegexRuleSet(rules, { expectedSection = null } = {}) {
  if (!isPlainObject(rules)) return 'regex rules must be an object';
  for (const key of Object.keys(rules)) {
    if (!['request', 'response', 'display'].includes(key)) return `regex rules: unknown section "${key}"`;
  }
  for (const section of ['request', 'response', 'display']) {
    if (expectedSection && section !== expectedSection && rules[section] !== undefined) continue;
    const list = rules[section];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) return `${section}: must be an array`;
    for (let i = 0; i < list.length; i += 1) {
      const err = regexRuleError(list[i], section, i);
      if (err) return err;
    }
  }
  return null;
}

// --- Profile / system config validation -------------------------------------

export const PROFILE_CONNECTION_REFS = [
  { key: 'chat.connection_id', want: 'chat' },
  { key: 'image.connection_id', want: 'image' },
  { key: 'image.text_connection_id', want: 'chat' },
  { key: 'speech.connection_id', want: 'tts' },
  { key: 'music.connection_id', want: 'music' },
  { key: 'party.role.response_connection_id', want: 'chat' },
  { key: 'party.role.generation_connection_id', want: 'chat' },
  { key: 'guided.connection_id', want: 'chat' },
  { key: 'reword.connection_id', want: 'chat' },
  { key: 'compression.llm.connection_id', want: 'chat' },
];

function pathGet(obj, dotted) {
  let cur = obj;
  for (const part of dotted.split('.')) {
    if (!isPlainObject(cur) || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function validateGuidedOverrides(values) {
  const guided = isPlainObject(values?.guided) ? values.guided : {};
  const kinds = new Set((defaultsSnapshot.guided?.kinds ?? []).map((k) => k.kind));
  for (const kind of Object.keys(guided)) {
    if (kind === 'connection_id') continue;
    if (!kinds.has(kind)) return `guided.${kind}: unknown guided kind`;
    const entry = guided[kind];
    if (!isPlainObject(entry)) continue;
    if (typeof entry.template === 'string' && entry.template.trim() !== '') {
      const err = guidedTemplateError(entry.template);
      if (err) return `guided.${kind}.template: ${err}`;
    }
    if (typeof entry.schema === 'string' && entry.schema.trim() !== '') {
      const err = guidedSchemaTextError(entry.schema);
      if (err) return `guided.${kind}.schema: ${err}`;
    }
  }
  return null;
}

const GUIDED_TEMPLATE_ALLOWED = new Set(['SCHEMA', 'CONTEXT']);
const GUIDED_TEMPLATE_RUNTIME_MACROS = new Set([
  'user',
  'universe',
  'self',
  'party',
  'allparty',
  'allnotuser',
  'firstnotuser',
  'image_model',
]);

function guidedTemplateIdentifier(value) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value ?? ''));
}

/** Parse a guided template into render nodes, mirroring guided/grammar/template.go. */
function parseGuidedTemplate(text) {
  if (typeof text !== 'string' || text.trim() === '') return { error: 'template is empty' };
  const nodes = [];
  let inCond = false;
  let condCount = 0;
  let briefCount = 0;
  let pendingCond = null;
  let pendingChildren = null;
  const append = (node) => {
    if (inCond) pendingChildren.push(node);
    else nodes.push(node);
  };
  const snippet = (value) => (value.length > 24 ? `${value.slice(0, 24)}...` : value);
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{{', i);
    if (open < 0) {
      const rest = text.slice(i);
      if (rest.includes('}}')) return { error: 'unexpected }} in template text' };
      append({ kind: 'text', text: rest });
      break;
    }
    const literal = text.slice(i, open);
    if (literal.includes('}}')) return { error: 'unexpected }} in template text' };
    if (literal !== '') append({ kind: 'text', text: literal });
    const closeRel = text.indexOf('}}', open + 2);
    if (closeRel < 0) return { error: `unterminated template tag near ${JSON.stringify(snippet(text.slice(open)))}` };
    const rawTag = text.slice(open, closeRel + 2);
    const tag = text.slice(open + 2, closeRel).trim();
    i = closeRel + 2;
    if (tag === '') return { error: 'empty template tag' };
    if (tag === 'IF' || tag.startsWith('IF ') || tag.startsWith('IF\t')) {
      const fields = tag.split(/\s+/).filter(Boolean);
      if (fields.length !== 2) return { error: 'invalid {{IF}} tag: expected {{IF NAME}}' };
      const name = fields[1];
      if (!guidedTemplateIdentifier(name)) return { error: `invalid {{IF}} variable name ${JSON.stringify(name)}` };
      if (GUIDED_TEMPLATE_RUNTIME_MACROS.has(name)) {
        return { error: `runtime macro ${JSON.stringify(name)} cannot be used in {{IF}}` };
      }
      if (inCond) return { error: 'nested {{IF}} blocks are not allowed' };
      if (condCount >= 1) return { error: 'at most one {{IF}} conditional block is allowed' };
      condCount += 1;
      inCond = true;
      pendingCond = { kind: 'cond', name, children: [] };
      pendingChildren = pendingCond.children;
    } else if (tag === 'END') {
      if (!inCond) return { error: 'unexpected {{END}} without matching {{IF}}' };
      inCond = false;
      nodes.push(pendingCond);
      pendingCond = null;
      pendingChildren = null;
    } else if (tag === 'BRIEF') {
      if (inCond) return { error: '{{BRIEF}} must not be inside a conditional block' };
      if (briefCount >= 1) return { error: 'duplicate {{BRIEF}} split marker' };
      briefCount += 1;
      append({ kind: 'brief' });
    } else if (guidedTemplateIdentifier(tag)) {
      if (GUIDED_TEMPLATE_RUNTIME_MACROS.has(tag)) append({ kind: 'macro', raw: rawTag });
      else append({ kind: 'var', name: tag });
    } else {
      return { error: `unknown or invalid template tag ${rawTag}` };
    }
  }
  if (inCond) return { error: 'unclosed {{IF}} block' };
  if (briefCount !== 1) return { error: 'template must contain exactly one {{BRIEF}} split marker' };
  return { nodes };
}

function validateGuidedTemplateNodes(nodes, allowed) {
  for (const node of nodes) {
    if (node.kind === 'var' && !allowed.has(node.name)) {
      return `unresolved template variable {{${node.name}}}`;
    }
    if (node.kind === 'cond') {
      if (!allowed.has(node.name)) return `unresolved template variable {{${node.name}}}`;
      const childErr = validateGuidedTemplateNodes(node.children, allowed);
      if (childErr) return childErr;
    }
  }
  return null;
}

function guidedTemplateError(text) {
  const parsed = parseGuidedTemplate(text);
  if (parsed.error) return parsed.error;
  return validateGuidedTemplateNodes(parsed.nodes, GUIDED_TEMPLATE_ALLOWED);
}

const GUIDED_SCHEMA_KEYS = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'description',
  'title',
]);

function guidedSchemaNodeError(node, path) {
  if (!isPlainObject(node)) return `${path}: expected schema object`;
  for (const key of Object.keys(node)) {
    if (!GUIDED_SCHEMA_KEYS.has(key)) return `${path}: unknown schema keyword "${key}"`;
  }
  if (typeof node.type !== 'string' || !['object', 'array', 'string', 'number', 'integer', 'boolean'].includes(node.type)) {
    return `${path}.type: invalid or missing schema type`;
  }
  if (node.type === 'object') {
    if (node.properties !== undefined) {
      if (!isPlainObject(node.properties)) return `${path}.properties: must be an object`;
      for (const [key, child] of Object.entries(node.properties)) {
        const err = guidedSchemaNodeError(child, `${path}.properties.${key}`);
        if (err) return err;
      }
    }
    if (node.required !== undefined) {
      if (!Array.isArray(node.required) || node.required.some((r) => typeof r !== 'string')) {
        return `${path}.required: must be an array of strings`;
      }
    }
  }
  if (node.type === 'array') {
    if (node.items !== undefined) {
      const err = guidedSchemaNodeError(node.items, `${path}.items`);
      if (err) return err;
    }
  }
  return null;
}

export function guidedSchemaTextError(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (error) {
    return `schema is not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!isPlainObject(parsed) || Object.keys(parsed).length === 0) return 'schema object is empty';
  return guidedSchemaNodeError(parsed, 'schema');
}

function connectionRefsError(values, { connections = [] } = {}) {
  const byId = new Map((connections ?? []).map((c) => [c.id, c]));
  for (const ref of PROFILE_CONNECTION_REFS) {
    const raw = pathGet(values, ref.key);
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw !== 'string') return `${ref.key}: must be a string`;
    const id = raw.trim();
    if (!id) continue;
    const conn = byId.get(id);
    if (!conn) return `${ref.key}: connection not found`;
    if (conn.type !== ref.want) {
      return `${ref.key}: must reference ${ref.want === 'image' ? 'an image' : 'a chat'} connection`;
    }
  }
  const response = pathGet(values, 'party.role.response_connection_id');
  const generation = pathGet(values, 'party.role.generation_connection_id');
  const hasResponse = typeof response === 'string' && response.trim() !== '';
  const hasGeneration = typeof generation === 'string' && generation.trim() !== '';
  if (hasResponse !== hasGeneration) {
    return 'party.role.response_connection_id and party.role.generation_connection_id must be set together';
  }
  return null;
}

/** Mirrors server reqEngines: strict ids server|browser|llm, no duplicates. */
function compressionEnginesError(values) {
  const engines = values?.compression?.engines;
  if (engines === undefined) return null;
  if (!Array.isArray(engines)) return 'compression.engines: must be an array of objects';
  const seen = new Set();
  for (let i = 0; i < engines.length; i++) {
    const entry = engines[i];
    const itemPath = `compression.engines[${i}]`;
    if (!isPlainObject(entry)) return `${itemPath}: must be an object`;
    for (const key of Object.keys(entry)) {
      if (key !== 'id' && key !== 'enabled') return `${itemPath}.${key}: unknown key`;
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : entry.id;
    if (id !== 'server' && id !== 'browser' && id !== 'llm') {
      return `${itemPath}.id: must be server|browser|llm`;
    }
    if (seen.has(id)) return `${itemPath}.id: duplicate engine id`;
    seen.add(id);
    if (typeof entry.enabled !== 'boolean') return `${itemPath}.enabled: must be a boolean`;
  }
  return null;
}

/** Validates stored/sparse profile values (allows absent leaves). */
export function validateProfileValues(values, opts = {}) {
  if (!isPlainObject(values)) return 'profile config must be a JSON object';
  let expanded;
  try {
    expanded = expandPatchKeys(values);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const patchErr = patchAtError(profileSchema, expanded, '');
  if (patchErr) return patchErr;
  const refErr = connectionRefsError(values, opts);
  if (refErr) return refErr;
  const regex = values.prompting?.regex;
  if (regex !== undefined) {
    const regexErr = validateRegexRuleSet(regex);
    if (regexErr) return `prompting.regex: ${regexErr}`;
  }
  const guidedErr = validateGuidedOverrides(values);
  if (guidedErr) return guidedErr;
  const enginesErr = compressionEnginesError(values);
  if (enginesErr) return enginesErr;
  return null;
}

export function validateProfilePatch(currentValues, patch, clear, opts = {}) {
  if (patch !== undefined && patch !== null && !isPlainObject(patch)) return 'patch must be a JSON object';
  if (clear !== undefined && clear !== null && (!Array.isArray(clear) || clear.some((p) => typeof p !== 'string'))) {
    return 'clear must be an array of strings';
  }
  const schemaErr = schemaPatchError(profileSchema, patch ?? {}, clear ?? [], currentValues ?? {});
  if (schemaErr) return schemaErr;
  // Expand dotted/nested patch keys before merging (mirrors config.ExpandPatch).
  let expanded;
  try {
    expanded = expandPatchKeys(patch ?? {});
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const merged = applyClear(mergeSparse(currentValues ?? {}, expanded), clear ?? []);
  return validateProfileValues(merged, opts);
}

export function validateSystemPatch(currentValues, patch, clear) {
  if (!appSchema) return 'app schema is missing from generated defaults';
  const schemaErr = schemaPatchError(appSchema, patch ?? {}, clear ?? []);
  if (schemaErr) return schemaErr;
  const merged = applyClear(mergeSparse(currentValues ?? {}, patch ?? {}), clear ?? []);
  // Cross-aggregate: trusted proxies must be IP/CIDR strings.
  const proxies = pathGet(merged, 'http.trusted_proxies');
  if (proxies !== undefined) {
    if (!Array.isArray(proxies) || proxies.some((p) => typeof p !== 'string' || p.trim() === '')) {
      return 'http.trusted_proxies: entries must be non-empty IP/CIDR strings';
    }
    for (const raw of proxies) {
      const entry = raw.trim();
      const [addr, prefix, extra] = entry.split('/');
      if (extra !== undefined) return `http.trusted_proxies: invalid entry "${entry}"`;
      const family = isIP(addr);
      if (!family) return `http.trusted_proxies: invalid entry "${entry}"`;
      if (prefix !== undefined) {
        if (!/^\d+$/.test(prefix)) return `http.trusted_proxies: invalid entry "${entry}"`;
        const bits = Number.parseInt(prefix, 10);
        const max = family === 4 ? 32 : 128;
        if (bits < 0 || bits > max) return `http.trusted_proxies: invalid entry "${entry}"`;
      }
    }
  }
  return null;
}

export function systemConfigEffects(before, after) {
  const changed = [];
  const collect = (prefix, a, b) => {
    const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
    for (const key of [...keys].sort()) {
      const path = prefix ? `${prefix}.${key}` : key;
      const av = a?.[key];
      const bv = b?.[key];
      if (isPlainObject(av) && isPlainObject(bv)) {
        collect(path, av, bv);
      } else if (isPlainObject(av) || isPlainObject(bv)) {
        collect(path, isPlainObject(av) ? av : {}, isPlainObject(bv) ? bv : {});
      } else if (JSON.stringify(av) !== JSON.stringify(bv)) {
        changed.push(path);
        if (isPlainObject(av)) for (const p of leafPaths(av, path)) changed.push(p);
      }
    }
  };
  collect('', before ?? {}, after ?? {});
  const unique = [...new Set(changed)].sort();
  const rules = [
    ['server.listen', 'listen', 11],
    ['http.max_body_bytes', '', 19],
    ['http.trusted_proxies', 'http', 19],
    ['compression.server.', '', 17],
    ['compression.browser.', '', 17],
    ['vectors.', '', 8],
    ['companion.', 'companion', 9],
    ['companion.enabled', '', 17],
  ];
  const reasons = new Map();
  for (const path of unique) {
    let best = null;
    for (const [prefix, reason, weight] of rules) {
      const match = prefix.endsWith('.') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}.`);
      if (!match) continue;
      const score = prefix.length + (prefix.endsWith('.') ? 0 : 100);
      if (!best || score > best.score) best = { reason, score, weight };
    }
    const reason = best ? best.reason : 'config';
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const restartReasons = [...reasons.keys()].sort();
  return { changed: unique, restart_reasons: restartReasons, restart_required: restartReasons.length > 0 };
}

function leafPaths(obj, prefix) {
  const out = [];
  for (const [key, value] of Object.entries(obj ?? {})) {
    const path = `${prefix}.${key}`;
    if (isPlainObject(value)) out.push(...leafPaths(value, path));
    else out.push(path);
  }
  return out;
}

// --- Connection scroll / party / options validation --------------------------

const SCROLL_BUDGET_KEYS = new Set([
  'mode',
  'preset',
  'compression',
  'cot',
  'rebuild_turns',
  'recent_rounds',
  'shares',
]);
const SCROLL_CACHE_KEYS = new Set([
  'ttl_secs',
  'death_secs',
  'previous_response_id',
  'prompt_cache_key',
  'breakpoints',
  'breakpoint_ttl',
  'billing_mode',
  'keepalive',
  'override',
]);
const SCROLL_CACHE_OVERRIDE_KEYS = new Set(['profile', 'bands', 'capabilities', 'pricing', 'economics']);
const SCROLL_CACHE_BAND_KEYS = new Set(['from_secs', 'until_secs', 'action']);
const SCROLL_CACHE_BAND_ACTIONS = new Set(['none', 'probe', 'refresh', 'compact']);
const SCROLL_CACHE_CAPABILITY_KEYS = new Set([
  'probe',
  'refresh',
  'probe_max_tokens',
  'usage_hit_signal',
  'requires_prompt_cache_key',
]);
const SCROLL_CACHE_PRICING_KEYS = new Set([
  'input_cost_per_token',
  'output_cost_per_token',
  'cache_read_input_cost_per_token',
  'cache_creation_input_cost_per_token',
]);
const SCROLL_CACHE_ECONOMICS_KEYS = new Set([
  'min_refresh_discount',
  'max_refresh_write_multiplier',
  'max_warm_cost_ratio',
  'max_probe_cost_ratio',
  'min_interval_secs',
  'miss_cooldown_secs',
  'max_calls_per_hour',
]);
const SCROLL_SHARE_KEYS = new Set(['reserved', 'verbatim', 'compression']);

function validateScrollConfig(raw) {
  if (raw === undefined || raw === null) return { value: {} };
  if (!isPlainObject(raw)) return { error: 'scroll must be a JSON object' };
  for (const key of Object.keys(raw)) {
    if (key !== 'budget' && key !== 'cache') return { error: `scroll: unknown field "${key}"` };
  }
  const out = {};
  if (raw.budget !== undefined && raw.budget !== null) {
    if (!isPlainObject(raw.budget)) return { error: 'scroll.budget must be a JSON object' };
    const budget = {};
    for (const [key, value] of Object.entries(raw.budget)) {
      if (!SCROLL_BUDGET_KEYS.has(key)) return { error: `scroll.budget: unknown field "${key}"` };
      if (key === 'shares') {
        if (value === undefined || value === null) continue;
        if (!isPlainObject(value)) return { error: 'scroll.budget.shares must be an object' };
        const shares = {};
        for (const [shareKey, shareVal] of Object.entries(value)) {
          if (!SCROLL_SHARE_KEYS.has(shareKey)) return { error: `scroll.budget.shares: unknown field "${shareKey}"` };
          if (typeof shareVal !== 'number' || !Number.isFinite(shareVal) || shareVal < 0 || shareVal > 100) {
            return { error: `scroll.budget.shares.${shareKey} must be in 0..100` };
          }
          shares[shareKey] = shareVal;
        }
        budget.shares = shares;
        continue;
      }
      if (key === 'mode') {
        if (value !== '' && !['simple', 'advanced'].includes(value)) return { error: 'scroll.budget.mode must be simple or advanced' };
      } else if (key === 'preset') {
        if (value !== '' && !['balanced', 'traditional'].includes(value)) return { error: 'scroll.budget.preset must be balanced or traditional' };
      } else if (key === 'compression') {
        if (value !== '' && !['off', 'light', 'balanced', 'strong', 'custom'].includes(value)) {
          return { error: 'scroll.budget.compression must be off|light|balanced|strong|custom' };
        }
      } else if (key === 'cot') {
        if (value !== null && typeof value !== 'boolean') return { error: 'scroll.budget.cot must be a boolean' };
      } else if (key === 'recent_rounds') {
        if (value !== null && value !== undefined && (!Number.isInteger(value) || value < 0)) {
          return { error: `scroll.budget.${key} must be a non-negative integer` };
        }
      } else {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
          return { error: `scroll.budget.${key} must be a non-negative integer` };
        }
      }
      budget[key] = value;
    }
    out.budget = budget;
  }
  if (raw.cache !== undefined && raw.cache !== null) {
    if (!isPlainObject(raw.cache)) return { error: 'scroll.cache must be a JSON object' };
    const cache = {};
    for (const [key, value] of Object.entries(raw.cache)) {
      if (!SCROLL_CACHE_KEYS.has(key)) return { error: `scroll.cache: unknown field "${key}"` };
      if (key === 'previous_response_id' || key === 'prompt_cache_key' || key === 'breakpoints') {
        if (value !== '' && !['auto', 'on', 'off'].includes(value)) return { error: `scroll.cache.${key} must be auto|on|off` };
      } else if (key === 'breakpoint_ttl') {
        if (value !== '' && !['5m', '1h'].includes(value)) return { error: 'scroll.cache.breakpoint_ttl must be 5m|1h' };
      } else if (key === 'billing_mode') {
        if (value !== '' && !['payg', 'subscription'].includes(value)) return { error: 'scroll.cache.billing_mode must be payg|subscription' };
      } else if (key === 'keepalive') {
        if (value !== '' && !['auto', 'off'].includes(value)) return { error: 'scroll.cache.keepalive must be auto|off' };
      } else if (key === 'override') {
        if (!isPlainObject(value)) return { error: 'scroll.cache.override must be a JSON object' };
        const override = validateScrollCacheOverride(value);
        if (override.error) return override;
        cache.override = override.value;
        continue;
      } else if (!Number.isInteger(value) || value < 0) {
        return { error: `scroll.cache.${key} must be a non-negative integer` };
      }
      cache[key] = value;
    }
    out.cache = cache;
  }
  return { value: out };
}

// Mirrors the strict connection scroll cache override decode: unknown keys and
// wrong types fail loud; band ordering/overlap and economics gating live in
// the server's cachekeep policy engine, not here.
function validateScrollCacheOverride(raw) {
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!SCROLL_CACHE_OVERRIDE_KEYS.has(key)) return { error: `scroll.cache.override: unknown field "${key}"` };
  }
  if (optionPresent(raw.profile)) {
    if (typeof raw.profile !== 'string') return { error: 'scroll.cache.override.profile must be a string' };
    out.profile = raw.profile;
  }
  if (optionPresent(raw.bands)) {
    if (!Array.isArray(raw.bands)) return { error: 'scroll.cache.override.bands must be an array' };
    const bands = [];
    for (let i = 0; i < raw.bands.length; i++) {
      const band = raw.bands[i];
      const label = `scroll.cache.override.bands[${i}]`;
      if (!isPlainObject(band)) return { error: `${label} must be a JSON object` };
      for (const bandKey of Object.keys(band)) {
        if (!SCROLL_CACHE_BAND_KEYS.has(bandKey)) return { error: `${label}: unknown field "${bandKey}"` };
      }
      if (!Number.isInteger(band.from_secs) || band.from_secs < 0) return { error: `${label}.from_secs must be a non-negative integer` };
      if (optionPresent(band.until_secs) && (!Number.isInteger(band.until_secs) || band.until_secs < 0)) {
        return { error: `${label}.until_secs must be a non-negative integer` };
      }
      if (!SCROLL_CACHE_BAND_ACTIONS.has(band.action)) return { error: `${label}.action must be none|probe|refresh|compact` };
      const normalized = { from_secs: band.from_secs, action: band.action };
      if (optionPresent(band.until_secs)) normalized.until_secs = band.until_secs;
      bands.push(normalized);
    }
    out.bands = bands;
  }
  if (optionPresent(raw.capabilities)) {
    if (!isPlainObject(raw.capabilities)) return { error: 'scroll.cache.override.capabilities must be a JSON object' };
    const capabilities = {};
    for (const [key, value] of Object.entries(raw.capabilities)) {
      if (!SCROLL_CACHE_CAPABILITY_KEYS.has(key)) return { error: `scroll.cache.override.capabilities: unknown field "${key}"` };
      if (key === 'probe_max_tokens') {
        if (!Number.isInteger(value) || value < 0) return { error: 'scroll.cache.override.capabilities.probe_max_tokens must be a non-negative integer' };
      } else if (typeof value !== 'boolean') {
        return { error: `scroll.cache.override.capabilities.${key} must be a boolean` };
      }
      capabilities[key] = value;
    }
    out.capabilities = capabilities;
  }
  for (const [group, allowed] of [['pricing', SCROLL_CACHE_PRICING_KEYS], ['economics', SCROLL_CACHE_ECONOMICS_KEYS]]) {
    if (!optionPresent(raw[group])) continue;
    if (!isPlainObject(raw[group])) return { error: `scroll.cache.override.${group} must be a JSON object` };
    const numbers = {};
    for (const [key, value] of Object.entries(raw[group])) {
      if (!allowed.has(key)) return { error: `scroll.cache.override.${group}: unknown field "${key}"` };
      if (typeof value !== 'number' || !Number.isFinite(value)) return { error: `scroll.cache.override.${group}.${key} must be a finite number` };
      numbers[key] = value;
    }
    out[group] = numbers;
  }
  return { value: out };
}

function validatePartyConfig(raw) {
  if (raw === undefined || raw === null) return { value: {} };
  if (!isPlainObject(raw)) return { error: 'party must be a JSON object' };
  for (const key of Object.keys(raw)) {
    if (key !== 'specialize' && key !== 'max_window' /* accepted, not kept */) return { error: `party: unknown field "${key}"` };
  }
  const out = {};
  if (raw.specialize !== undefined && raw.specialize !== null) {
    if (typeof raw.specialize !== 'boolean') return { error: 'party.specialize must be a boolean' };
    if (raw.specialize) out.specialize = true;
  }
  return { value: out };
}

const CHAT_OPTION_KEYS = new Set([
  'temperature',
  'top_p',
  'top_k',
  'max_tokens',
  'max_completion_tokens',
  'frequency_penalty',
  'presence_penalty',
  'seed',
  'stop',
  'min_p',
  'top_a',
  'repetition_penalty',
  'reasoning',
  'reasoning_effort',
  'thinking',
  'include_reasoning',
  'pdf_input',
  'extra_params',
]);
const IMAGE_OPTION_KEYS = new Set([
  'size',
  'width',
  'height',
  'steps',
  'cfg',
  'negative_prompt',
  'sampler',
  'scheduler',
  'workflow',
  'seed',
  'n',
  'daily_max',
  'send_avatars',
  'quality',
  'style',
  'response_format',
  'extra_params',
]);

const SPEECH_OPTION_KEYS = new Set(['voice', 'response_format', 'speed', 'instructions', 'extra_params']);
const MUSIC_OPTION_KEYS = new Set(['seconds', 'daily_max', 'during_chat', 'extra_params']);
const SPEECH_FORMATS = ['mp3', 'opus', 'aac', 'flac', 'wav'];

function optionPresent(value) {
  return value !== undefined && value !== null;
}

export function normalizeConnectionOptions(type, raw) {
  // Mirrors provider/options.go: typed fields are pointers, so JSON null is
  // absent; empty strings on trimmed string options collapse away.
  if (raw === undefined || raw === null) return { value: {} };
  if (!isPlainObject(raw)) return { error: 'options must be a JSON object' };
  if (type === 'chat') {
    const allowed = CHAT_OPTION_KEYS;
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) return { error: `options: unknown field "${key}"` };
    }
    const out = {};
    if (optionPresent(raw.temperature)) {
      if (typeof raw.temperature !== 'number' || raw.temperature < 0 || raw.temperature > 2) {
        return { error: 'temperature must be in 0..2' };
      }
      out.temperature = raw.temperature;
    }
    if (optionPresent(raw.top_p)) {
      if (typeof raw.top_p !== 'number' || raw.top_p < 0 || raw.top_p > 1) return { error: 'top_p must be in 0..1' };
      out.top_p = raw.top_p;
    }
    if (optionPresent(raw.top_k)) {
      if (!Number.isInteger(raw.top_k) || raw.top_k < 0) return { error: 'top_k must be >= 0' };
      out.top_k = raw.top_k;
    }
    let maxTokens = optionPresent(raw.max_tokens) ? raw.max_tokens : undefined;
    if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
      return { error: 'max_tokens must be > 0' };
    }
    if (optionPresent(raw.max_completion_tokens)) {
      if (!Number.isInteger(raw.max_completion_tokens) || raw.max_completion_tokens <= 0) {
        return { error: 'max_completion_tokens must be > 0' };
      }
      // max_completion_tokens folds into max_tokens and the duplicate clears.
      maxTokens = raw.max_completion_tokens;
    }
    if (maxTokens !== undefined) out.max_tokens = maxTokens;
    for (const key of ['frequency_penalty', 'presence_penalty']) {
      if (optionPresent(raw[key])) {
        if (typeof raw[key] !== 'number' || raw[key] < -2 || raw[key] > 2) return { error: `${key} must be in -2..2` };
        out[key] = raw[key];
      }
    }
    if (optionPresent(raw.seed)) {
      if (!Number.isInteger(raw.seed)) return { error: 'seed must be an integer' };
      out.seed = raw.seed;
    }
    if (optionPresent(raw.stop)) {
      if (!Array.isArray(raw.stop) || raw.stop.some((s) => typeof s !== 'string' || s === '')) {
        return { error: 'stop entries must be non-empty' };
      }
      if (raw.stop.length > 0) out.stop = [...raw.stop];
    }
    for (const key of ['min_p', 'top_a']) {
      if (optionPresent(raw[key])) {
        if (typeof raw[key] !== 'number' || raw[key] < 0 || raw[key] > 1) return { error: `${key} must be in 0..1` };
        out[key] = raw[key];
      }
    }
    if (optionPresent(raw.repetition_penalty)) {
      if (typeof raw.repetition_penalty !== 'number' || raw.repetition_penalty < 0 || raw.repetition_penalty > 2) {
        return { error: 'repetition_penalty must be in 0..2' };
      }
      out.repetition_penalty = raw.repetition_penalty;
    }
    if (optionPresent(raw.reasoning)) {
      if (typeof raw.reasoning !== 'string') return { error: 'reasoning must be a string' };
      if (raw.reasoning.trim() !== '') out.reasoning = raw.reasoning.trim();
    }
    if (optionPresent(raw.reasoning_effort)) {
      if (typeof raw.reasoning_effort !== 'string') {
        return { error: 'reasoning_effort must be none|minimal|low|medium|high|xhigh|max' };
      }
      const effort = raw.reasoning_effort.trim().toLowerCase();
      if (!['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
        return { error: 'reasoning_effort must be none|minimal|low|medium|high|xhigh|max' };
      }
      if (effort !== '') out.reasoning_effort = effort;
    }
    for (const key of ['thinking', 'include_reasoning']) {
      if (optionPresent(raw[key])) {
        if (typeof raw[key] !== 'boolean') return { error: `${key} must be a boolean` };
        out[key] = raw[key];
      }
    }
    if (optionPresent(raw.pdf_input)) {
      if (!['on', 'off'].includes(raw.pdf_input)) return { error: 'pdf_input must be on|off' };
      out.pdf_input = raw.pdf_input;
    }
    if (optionPresent(raw.extra_params)) {
      if (!isPlainObject(raw.extra_params)) return { error: 'extra_params must be an object' };
      for (const key of Object.keys(raw.extra_params)) {
        if (key.trim() === '') return { error: 'extra_params keys must be non-empty' };
        if (/[\x00-\x1f\x7f]/.test(key)) return { error: 'extra_params key contains invalid characters' };
      }
      if (Object.keys(raw.extra_params).length > 0) out.extra_params = cloneJson(raw.extra_params);
    }
    return { value: out };
  }
  const allowed = type === 'tts' ? SPEECH_OPTION_KEYS : type === 'music' ? MUSIC_OPTION_KEYS : IMAGE_OPTION_KEYS;
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return { error: `options: unknown field "${key}"` };
  }
  const out = {};
  for (const key of ['width', 'height', 'steps']) {
    if (optionPresent(raw[key])) {
      if (!Number.isInteger(raw[key]) || raw[key] <= 0) return { error: `${key} must be > 0` };
      out[key] = raw[key];
    }
  }
  if (optionPresent(raw.cfg)) {
    if (typeof raw.cfg !== 'number' || raw.cfg < 0) return { error: 'cfg must be >= 0' };
    out.cfg = raw.cfg;
  }
  if (optionPresent(raw.seed)) {
    if (!Number.isInteger(raw.seed)) return { error: 'seed must be an integer' };
    out.seed = raw.seed;
  }
  if (optionPresent(raw.n)) {
    if (!Number.isInteger(raw.n) || raw.n < 1) return { error: 'n must be >= 1' };
    out.n = raw.n;
  }
  if (optionPresent(raw.daily_max)) {
    if (!Number.isInteger(raw.daily_max) || raw.daily_max < 0) return { error: 'daily_max must be >= 0' };
    if (raw.daily_max > 0) out.daily_max = raw.daily_max;
  }
  if (optionPresent(raw.seconds)) {
    if (!Number.isInteger(raw.seconds) || raw.seconds < 1 || raw.seconds > 600) return { error: 'seconds must be from 1 to 600' };
    out.seconds = raw.seconds;
  }
  if (optionPresent(raw.during_chat)) {
    if (typeof raw.during_chat !== 'boolean') return { error: 'during_chat must be true or false' };
    out.during_chat = raw.during_chat;
  }
  if (optionPresent(raw.send_avatars)) {
    if (typeof raw.send_avatars !== 'boolean') return { error: 'send_avatars must be true or false' };
    if (raw.send_avatars) out.send_avatars = true;
  }
  if (optionPresent(raw.speed)) {
    if (typeof raw.speed !== 'number' || raw.speed <= 0) return { error: 'speed must be > 0' };
    out.speed = raw.speed;
  }
  if (type === 'tts' && optionPresent(raw.response_format) && !SPEECH_FORMATS.includes(String(raw.response_format).trim())) {
    return { error: `response_format must be one of ${SPEECH_FORMATS.join(', ')}` };
  }
  if (isPlainObject(raw.workflow) && Object.keys(raw.workflow).length > 0) out.workflow = raw.workflow;
  for (const key of ['size', 'negative_prompt', 'sampler', 'scheduler', 'quality', 'style', 'voice', 'instructions', 'response_format']) {
    if (optionPresent(raw[key])) {
      if (typeof raw[key] !== 'string') return { error: `${key} must be a string` };
      if (raw[key].trim() !== '') out[key] = raw[key].trim();
    }
  }
  if (optionPresent(raw.extra_params)) {
    if (!isPlainObject(raw.extra_params)) return { error: 'extra_params must be an object' };
    for (const key of Object.keys(raw.extra_params)) {
      if (key.trim() === '') return { error: 'extra_params keys must be non-empty' };
      if (/[\x00-\x1f\x7f]/.test(key)) return { error: 'extra_params key contains invalid characters' };
    }
    if (Object.keys(raw.extra_params).length > 0) out.extra_params = cloneJson(raw.extra_params);
  }
  return { value: out };
}

export function validateScrollConfigValue(raw) {
  const res = validateScrollConfig(raw);
  if (res.error) throw new Error(res.error);
  return res.value;
}

export function validatePartyConfigValue(raw) {
  const res = validatePartyConfig(raw);
  if (res.error) throw new Error(res.error);
  return res.value;
}

export function validateScrollConfigError(raw) {
  return validateScrollConfig(raw).error ?? null;
}

export function validatePartyConfigError(raw) {
  return validatePartyConfig(raw).error ?? null;
}

// --- Chat settings registry + ConnectionRef validation -----------------------

export const CHAT_SETTING_SPECS = new Map([
  ['universe_id', { type: 'string' }],
  ['scenario', { type: 'string' }],
  ['connection_id', { type: 'string', ref: 'chat' }],
  ['promptbook.refs', { type: 'ref-array' }],
  ['lorebook.refs', { type: 'ref-array' }],
  ['greetings', { type: 'string-array' }],
  ['greeting_index', { type: 'int', min: 0 }],
  ['context.settings.max_tokens', { type: 'int', min: 1 }],
  ['context.settings.rebuild_turns', { type: 'int', min: 0 }],
  ['toggles.instructions', { type: 'bool-map' }],
  ['toggles.promptbook', { type: 'bool-map' }],
  ['toggles.lorebook', { type: 'bool-map' }],
  ['toggles.lore_entries', { type: 'bool-map' }],
  ['lorebook.changes', { type: 'lore-changes' }],
  ['regex.disabled', { type: 'string-array' }],
  ['actions.toggles.db', { type: 'bool' }],
  ['actions.toggles.texts', { type: 'bool' }],
  ['party.enabled', { type: 'bool' }],
  ['chat_type', { type: 'string', values: ['story', 'party'] }],
  ['party.chat.reading_speed', { type: 'float' }],
  ['party.chat.wait_for_me', { type: 'bool' }],
  ['party.chat.reply_limit', { type: 'int', min: 1 }],
  ['party.chat.cut_on_pause', { type: 'bool' }],
  ['party.chat.mentions', { type: 'float' }],
  ['party.chat.waiting', { type: 'float' }],
  ['party.chat.variety', { type: 'float' }],
  ['party.chat.world', { type: 'bool' }],
  ['party.chat.world_triggers', { type: 'string-array' }],
  ['party.response_connection_id', { type: 'string', ref: 'chat' }],
  ['party.generation_connection_id', { type: 'string', ref: 'chat' }],
  ['party.world_advance', { type: 'string', values: ['none', 'micro_beat', 'half_beat', 'beat', 'full_turn'] }],
  ['music.mode', { type: 'string', values: ['off', 'me', 'choose', 'create'] }],
  ['music.connection_id', { type: 'string', ref: 'any' }],
  ['music.auto_max', { type: 'int', min: 0 }],
  ['music.auto_turns', { type: 'int', min: 1 }],
  ['music.auto_rest', { type: 'int', min: 0 }],
  ['music.per_mood', { type: 'int', min: 0 }],
  ['music.categories', { type: 'string-array' }],
  ['music.pick', { type: 'object' }],
  ['expressions.mode', { type: 'string', values: ['auto', 'model', 'keywords', 'off'] }],
  ['chat.internet_pictures', { type: 'string', values: ['ask', 'always', 'never'] }],
  ['image.scene_backgrounds', { type: 'bool' }],
  ['image.scenes_per_place', { type: 'int', min: 0 }],
  ['speech.connection_id', { type: 'string', ref: 'any' }],
  ['speech.auto', { type: 'bool' }],
  ['speech.read', { type: 'string', values: ['all', 'dialogue'] }],
  ['speech.narrator_voice', { type: 'string' }],
  ['image.connection_id', { type: 'string', ref: 'any' }],
  ['image.text_connection_id', { type: 'string', ref: 'chat' }],
  ['image.style', { type: 'string' }],
  ['image.auto_every', { type: 'int', min: 0 }],
  ['image.auto_max', { type: 'int', min: 0 }],
  ['image.auto_turns', { type: 'int', min: 1 }],
  ['image.auto_rest', { type: 'int', min: 0 }],
  ['image.auto_per_speaker', { type: 'bool' }],
  ['image.max_tokens', { type: 'int', min: 1 }],
  ['image.max_turns', { type: 'int', min: 1 }],
  ['image.width', { type: 'int', min: 1 }],
  ['image.height', { type: 'int', min: 1 }],
  ['image.steps', { type: 'int', min: 1 }],
  ['image.cfg', { type: 'float-positive' }],
  ['scroll.lore.percent', { type: 'int', min: 0, max: 80 }],
  ['scroll.lore.tokens', { type: 'int', min: 0, max: 64000 }],
  ['scroll.recall.max_tokens', { type: 'int', min: 0, max: 64000 }],
  ['scroll.examples.mode', { type: 'string', values: ['once', 'always', 'periodic'] }],
  ['scroll.examples.turns', { type: 'int', min: 0 }],
  ['history.main_turns', { type: 'int', min: 1 }],
  ['history.older_turns', { type: 'int', min: 1 }],
  ['history.main_images', { type: 'int', min: 1 }],
  ['history.older_images', { type: 'int', min: 1 }],
]);

/** Chat settings a chat copies from the profile when it is made, and their profile keys. */
export const CHAT_SETTING_DEFAULTS = new Map([
  ['connection_id', 'chat.connection_id'],
  ['party.response_connection_id', 'party.role.response_connection_id'],
  ['party.generation_connection_id', 'party.role.generation_connection_id'],
  ...[
    'image.connection_id',
    'image.text_connection_id',
    'image.auto_every',
    'image.auto_max',
    'image.auto_turns',
    'image.auto_rest',
    'image.auto_per_speaker',
    'image.max_tokens',
    'image.scene_backgrounds',
    'image.scenes_per_place',
    'image.max_turns',
    'image.width',
    'image.height',
    'image.steps',
    'image.cfg',
    'speech.connection_id',
    'speech.auto',
    'speech.read',
    'speech.narrator_voice',
    'party.world_advance',
    'party.chat.reading_speed',
    'party.chat.world',
    'party.chat.world_triggers',
    'music.mode',
    'music.connection_id',
    'music.auto_max',
    'music.auto_turns',
    'music.auto_rest',
    'music.per_mood',
    'music.categories',
    'expressions.mode',
    'chat.internet_pictures',
    'scroll.lore.percent',
    'scroll.lore.tokens',
    'scroll.recall.max_tokens',
    'scroll.examples.mode',
    'scroll.examples.turns',
  ].map((key) => [key, key]),
]);

export function parseChatSettingValue(key, value) {
  const spec = CHAT_SETTING_SPECS.get(key);
  if (!spec) return { error: `${key}: unknown key` };
  if (value === null || value === undefined) return { error: `${key}: null is not allowed; use clear` };
  switch (spec.type) {
    case 'string':
      if (typeof value !== 'string') return { error: `${key}: must be a string` };
      if (spec.values && !spec.values.includes(value.trim())) return { error: `${key}: must be ${spec.values.join(' or ')}` };
      return { value: value.trim() };
    case 'string-array':
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
        return { error: `${key}: must be a string array` };
      }
      return { value: [...value] };
    case 'ref-array': {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
        return { error: `${key}: must be a string array` };
      }
      const out = [];
      for (const raw of value) {
        const ref = raw.trim();
        if (ref && !out.includes(ref)) out.push(ref);
      }
      return { value: out };
    }
    case 'int':
      if (!Number.isInteger(value)) return { error: `${key}: must be an integer` };
      if (spec.min !== undefined && value < spec.min) return { error: `${key}: must be >= ${spec.min}` };
      if (spec.max !== undefined && value > spec.max) return { error: `${key}: must be at most ${spec.max}` };
      return { value };
    case 'float':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return { error: `${key}: must be 0 or more` };
      return { value };
    case 'float-positive':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return { error: `${key}: must be > 0` };
      return { value };
    case 'bool':
      if (typeof value !== 'boolean') return { error: `${key}: must be a boolean` };
      return { value };
    case 'lore-changes':
      for (const [ref, change] of Object.entries(isPlainObject(value) ? value : { '': null })) {
        const named = isPlainObject(change) && change.name && change.book && isPlainObject(change.base);
        if (!/^(card|book|character):/.test(ref) || !named || (!change.spec && !change.removed) || 'enabled' in (change.spec ?? {})) {
          return { error: `${key}: must be an object of entry changes` };
        }
      }
      return { value };
    case 'bool-map': {
      if (!isPlainObject(value)) return { error: `${key}: must be an object of booleans` };
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (typeof v !== 'boolean') return { error: `${key}: must be an object of booleans` };
        out[k] = v;
      }
      return { value: out };
    }
    default:
      return { error: `${key}: unsupported setting type` };
  }
}

export function validateChatSettingsResult(values, { connections = [] } = {}) {
  for (const key of Object.keys(values ?? {})) {
    const spec = CHAT_SETTING_SPECS.get(key);
    if (!spec) continue; // unknown persisted keys are preserved/skipped on read
    const parsed = parseChatSettingValue(key, values[key]);
    if (parsed.error) return parsed.error;
  }
  const byId = new Map((connections ?? []).map((c) => [c.id, c]));
  for (const [key, spec] of CHAT_SETTING_SPECS) {
    if (!spec.ref) continue;
    const raw = values?.[key];
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id) continue;
    const conn = byId.get(id);
    if (!conn) return `${key}: connection not found`;
    if (spec.ref !== 'any' && conn.type !== spec.ref) {
      return `${key}: must reference a ${spec.ref} connection`;
    }
  }
  const greetings = Array.isArray(values?.greetings) ? values.greetings : [];
  const index = Number.isInteger(values?.greeting_index) ? values.greeting_index : 0;
  if (greetings.length === 0) {
    if (index !== 0) return 'greeting_index: must be 0 when greetings is empty';
  } else if (index < 0 || index >= greetings.length) {
    return 'greeting_index: out of range for greetings';
  }
  return null;
}

// --- Lore spec validation ----------------------------------------------------

const LORE_SPEC_KEYS = new Set([
  'enabled',
  'description',
  'note',
  'compressed',
  'compressed_at',
  'compressed_model',
  'transient',
  'priority',
  'ignore_budget',
  'surfaces',
  'scope',
  'turn_type',
  'on_turn_count',
  'probability',
  'probability_gate',
  'sticky',
  'cooldown',
  'match',
]);
const LORE_SURFACES = new Set(['user', 'party', 'universe', 'self']);
const LORE_SCOPE_KEYS = new Set([
  'chat',
  'instructions',
  'active_party',
  'lorebooks',
  'recursion_max',
  'recursion_only',
]);
const LORE_MATCH_KEYS = new Set(['match_turns', 'match_token_window', 'keyword']);
const LORE_TURN_TYPES = new Set(['user', 'universe', 'any']);

export function validateLoreSpec(key, rawSpec) {
  if (!isPlainObject(rawSpec)) return { error: 'spec must be a JSON object' };
  for (const name of Object.keys(rawSpec)) {
    if (!LORE_SPEC_KEYS.has(name)) return { error: `unknown field "${name}"` };
  }
  if (typeof rawSpec.description !== 'string' || rawSpec.description.trim() === '') {
    return { error: 'description is required' };
  }
  for (const field of ['enabled', 'transient', 'ignore_budget', 'probability_gate']) {
    if (rawSpec[field] !== undefined && rawSpec[field] !== null && typeof rawSpec[field] !== 'boolean') {
      return { error: `${field} must be a boolean` };
    }
  }
  for (const field of ['priority', 'on_turn_count', 'compressed_at', 'sticky', 'cooldown']) {
    if (rawSpec[field] !== undefined && rawSpec[field] !== null && !Number.isInteger(rawSpec[field])) {
      return { error: `${field} must be an integer` };
    }
  }
  if (rawSpec.priority !== undefined && rawSpec.priority !== null) {
    // priority may be any integer in the server (no range bound)
  }
  if (rawSpec.compressed !== undefined && rawSpec.compressed !== null && typeof rawSpec.compressed !== 'string') {
    return { error: 'compressed must be a string' };
  }
  if (rawSpec.compressed_model !== undefined && rawSpec.compressed_model !== null && typeof rawSpec.compressed_model !== 'string') {
    return { error: 'compressed_model must be a string' };
  }
  if (rawSpec.probability !== undefined && rawSpec.probability !== null) {
    if (typeof rawSpec.probability !== 'number' || rawSpec.probability < 0 || rawSpec.probability > 100) {
      return { error: 'probability must be 0..100' };
    }
  }
  if (rawSpec.turn_type !== undefined && rawSpec.turn_type !== null && rawSpec.turn_type !== '') {
    if (!LORE_TURN_TYPES.has(rawSpec.turn_type)) return { error: 'turn_type must be user|universe|any' };
  }
  if (rawSpec.surfaces !== undefined && rawSpec.surfaces !== null) {
    if (!Array.isArray(rawSpec.surfaces)) return { error: 'surfaces must be an array' };
    for (const surface of rawSpec.surfaces) {
      if (typeof surface !== 'string' || !LORE_SURFACES.has(surface.trim())) {
        return { error: `invalid surface "${surface}"` };
      }
    }
    if (rawSpec.surfaces.length > 1 && rawSpec.surfaces.some((surface) => surface.trim() === 'self')) {
      return { error: 'surface self stands alone' };
    }
  }
  if (rawSpec.scope !== undefined && rawSpec.scope !== null) {
    if (!isPlainObject(rawSpec.scope)) return { error: 'scope must be a JSON object' };
    for (const k of Object.keys(rawSpec.scope)) {
      if (!LORE_SCOPE_KEYS.has(k)) return { error: `scope: unknown field "${k}"` };
    }
    for (const k of ['chat', 'instructions', 'active_party', 'lorebooks']) {
      if (rawSpec.scope[k] !== undefined && rawSpec.scope[k] !== null && typeof rawSpec.scope[k] !== 'boolean') {
        return { error: `scope.${k} must be a boolean` };
      }
    }
    for (const k of ['recursion_max', 'recursion_only']) {
      if (rawSpec.scope[k] !== undefined && rawSpec.scope[k] !== null && (!Number.isInteger(rawSpec.scope[k]) || rawSpec.scope[k] < 0)) {
        return { error: `scope.${k} must be >= 0` };
      }
    }
    const recursionMax = rawSpec.scope.recursion_max ?? 1;
    const recursionOnly = rawSpec.scope.recursion_only ?? 0;
    if (recursionOnly > recursionMax) return { error: 'recursion_only exceeds recursion_max' };
  }
  const scope = rawSpec.scope ?? {};
  const recursionOnly = scope.recursion_only ?? 0;
  let keywords = [];
  if (rawSpec.match !== undefined && rawSpec.match !== null) {
    if (!isPlainObject(rawSpec.match)) return { error: 'match must be a JSON object' };
    for (const k of Object.keys(rawSpec.match)) {
      if (!LORE_MATCH_KEYS.has(k)) return { error: `match: unknown field "${k}"` };
    }
    for (const k of ['match_turns', 'match_token_window']) {
      if (rawSpec.match[k] !== undefined && rawSpec.match[k] !== null && (!Number.isInteger(rawSpec.match[k]) || rawSpec.match[k] < 0)) {
        return { error: `match.${k} must be >= 0` };
      }
    }
    if (rawSpec.match.keyword !== undefined && rawSpec.match.keyword !== null) {
      if (!isPlainObject(rawSpec.match.keyword)) return { error: 'match.keyword must be an object' };
      for (const k of Object.keys(rawSpec.match.keyword)) {
        if (k !== 'list' && k !== 'fuzzy' && k !== 'word_order') return { error: `match.keyword: unknown field "${k}"` };
      }
      if (rawSpec.match.keyword.list !== undefined) {
        if (!Array.isArray(rawSpec.match.keyword.list) || rawSpec.match.keyword.list.some((v) => typeof v !== 'string')) {
          return { error: 'match.keyword.list must be an array of strings' };
        }
        keywords = rawSpec.match.keyword.list.map((v) => v.trim()).filter(Boolean);
      }
      if (rawSpec.match.keyword.fuzzy !== undefined && rawSpec.match.keyword.fuzzy !== null && typeof rawSpec.match.keyword.fuzzy !== 'boolean') {
        return { error: 'match.keyword.fuzzy must be a boolean' };
      }
      if (rawSpec.match.keyword.word_order && !['phrase', 'in_order', 'any_order', 'any_word'].includes(rawSpec.match.keyword.word_order)) {
        return { error: 'word_order must be phrase, in_order, any_order or any_word' };
      }
    }
  }
  if (recursionOnly > 0 && keywords.length === 0) return { error: 'recursion_only requires keywords' };
  if (recursionOnly > 0 && rawSpec.probability !== undefined && rawSpec.probability !== null) {
    return { error: 'recursion_only cannot be combined with probability' };
  }
  if (recursionOnly > 0 && rawSpec.on_turn_count !== undefined && rawSpec.on_turn_count !== null && rawSpec.on_turn_count > 0) {
    return { error: 'recursion_only cannot be combined with on_turn_count' };
  }
  return { value: cloneJson(rawSpec) };
}

// --- Scroll share semantics ---------------------------------------------------

function normalizeCompressionProfileName(profile) {
  const name = String(profile ?? '').trim().toLowerCase();
  if (['off', 'light', 'balanced', 'strong', 'custom'].includes(name)) return name;
  return 'balanced';
}

function explicitShares(shares) {
  if (!isPlainObject(shares)) return null;
  const keys = ['reserved', 'verbatim', 'compression'];
  if (keys.some((k) => typeof shares[k] !== 'number')) return null;
  const [r, v, c] = keys.map((k) => shares[k]);
  if ([r, v, c].some((n) => !Number.isFinite(n) || n < 0)) return null;
  const sum = r + v + c;
  if (r <= 1 && v <= 1 && c <= 1) {
    if (sum > 1.0000001) return null;
    return { reserved: r, verbatim: v, compress: c };
  }
  if (r <= 100 && v <= 100 && c <= 100 && sum <= 100.0000001) {
    return { reserved: r / 100, verbatim: v / 100, compress: c / 100 };
  }
  return null;
}

function roundedShareTargets(at, shares) {
  if (at <= 0) return { reserved: 0, verbatim: 0, compression: 0, summary: 0 };
  const t = {
    reserved: Math.round(shares.reserved * at),
    verbatim: Math.round(shares.verbatim * at),
    compression: Math.round(shares.compress * at),
    summary: 0,
  };
  if (shares.summaryOn) {
    t.summary = at - t.reserved - t.verbatim - t.compression;
    if (t.summary < 0) {
      let over = -t.summary;
      t.summary = 0;
      if (t.compression >= over) {
        t.compression -= over;
      } else {
        over -= t.compression;
        t.compression = 0;
        if (t.verbatim >= over) {
          t.verbatim -= over;
        } else {
          t.verbatim = 0;
          t.reserved = at;
        }
      }
    }
  } else {
    t.compression = 0;
    t.summary = 0;
    t.verbatim = at - t.reserved;
    if (t.verbatim < 0) {
      t.verbatim = 0;
      t.reserved = at;
    }
  }
  const sum = t.reserved + t.verbatim + t.compression + t.summary;
  if (sum !== at) {
    if (shares.summaryOn) {
      t.summary += at - sum;
      if (t.summary < 0) t.summary = 0;
    } else {
      t.verbatim += at - sum;
      if (t.verbatim < 0) t.verbatim = 0;
    }
  }
  return t;
}

export function draftShares(req) {
  const mcw = req?.mcw;
  if (!Number.isInteger(mcw) || mcw <= 0) {
    return { error: `context window (MCW) must be positive: got ${mcw}` };
  }
  const mode = String(req.mode ?? '').trim().toLowerCase() === 'advanced' ? 'advanced' : 'simple';
  const preset = String(req.preset ?? '').trim().toLowerCase() === 'traditional' ? 'traditional' : 'balanced';
  const compression = normalizeCompressionProfileName(req.compression_profile);
  const warnings = [];
  const scale = Math.min(1, Math.max(0, (mcw - 8192) / (65536 - 8192)));
  let shares = {
    reserved: 0.15 + 0.05 * scale,
    verbatim: 0.55 - 0.1 * scale,
    compress: 0.2 + 0.05 * scale,
    summaryOn: true,
  };
  const applySimplePreset = () => {
    if (preset !== 'traditional') return;
    shares.compress = 0;
    shares.summaryOn = false;
    shares.verbatim = 1 - shares.reserved;
  };
  if (mode === 'advanced') {
    const explicit = explicitShares(req.shares);
    if (explicit) {
      shares = { ...explicit, summaryOn: true };
    } else {
      applySimplePreset();
      warnings.push('advanced shares incomplete or over 100%; using the Simple split');
    }
  } else {
    applySimplePreset();
  }
  if (compression === 'off') shares.compress = 0;
  shares.reserved = Math.max(0, shares.reserved);
  shares.verbatim = Math.max(0, shares.verbatim);
  shares.compress = Math.max(0, shares.compress);
  if (shares.reserved + shares.verbatim + shares.compress > 1.0000001) {
    let over = shares.reserved + shares.verbatim + shares.compress - 1;
    if (shares.compress >= over) {
      shares.compress -= over;
    } else {
      over -= shares.compress;
      shares.compress = 0;
      if (shares.verbatim >= over) {
        shares.verbatim -= over;
      } else {
        shares.verbatim = 0;
        shares.reserved = 1;
      }
    }
    warnings.push('budget shares exceeded 100%; clamped');
  }
  const targets = roundedShareTargets(mcw, shares);
  return { value: { mcw, mode, preset, targets, warnings } };
}

// --- Guided payload / artifact helpers --------------------------------------

export function guidedKinds() {
  return defaultsSnapshot.guided?.kinds ?? [];
}

export function guidedDefinitions() {
  return defaultsSnapshot.guided?.definitions ?? [];
}

/** The chat types a kind can be written for, with their tag and instruction. */
export function guidedStyles(kind) {
  return guidedDefinitions().find((def) => def.kind === kind)?.styles ?? {};
}

export function guidedCatalogVersion() {
  return defaultsSnapshot.guided?.catalog_version ?? '';
}

/** Strict guided card payload shape/type validation (fields and string types). */
export function guidedPayloadShapeError(payload) {
  if (!isPlainObject(payload)) return 'payload must be a JSON object';
  const allowed = new Set(['kind', 'brief', 'template', 'schema', 'connection_id', 'context', 'style']);
  for (const key of Object.keys(payload)) {
    if (key !== 'sources' && key !== 'web_search' && !allowed.has(key)) return `unknown field "${key}"`;
  }
  if (payload.web_search !== undefined && typeof payload.web_search !== 'boolean') return 'web_search must be a boolean';
  if (payload.sources !== undefined && !Array.isArray(payload.sources)) return 'sources must be an array';
  for (const source of payload.sources ?? []) {
    if (!isPlainObject(source)) return 'sources must hold objects';
    for (const [key, value] of Object.entries(source)) {
      if (!['url', 'title', 'text'].includes(key)) return `unknown field "${key}"`;
      if (typeof value !== 'string') return `${key} must be a string`;
    }
  }
  for (const key of allowed) {
    if (payload[key] !== undefined && typeof payload[key] !== 'string') return `${key} must be a string`;
  }
  return null;
}

function guidedProfileText(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : '';
}

/** Resolve effective guided template/schema (shipped -> profile -> request). */
export function resolveGuidedPromptConfig(kindRaw, profileValues, requestTemplate = '', requestSchema = '') {
  const kind = String(kindRaw ?? '').trim();
  const kinds = guidedKinds().map((entry) => entry.kind);
  const definition = guidedDefinitions().find((entry) => entry.kind === kind);
  if (!definition) {
    throw new HttpError(400, 'validation', 'invalid guided kind', {
      detail: `kind must be one of: ${kinds.join(', ')}`,
    });
  }
  const profileKind = isPlainObject(profileValues?.guided?.[kind]) ? profileValues.guided[kind] : {};
  const profileTemplate = guidedProfileText(profileKind.template);
  const profileSchemaText = guidedProfileText(profileKind.schema);
  const reqTemplate = guidedProfileText(requestTemplate);
  const reqSchemaText = guidedProfileText(requestSchema);
  let template = definition.template ?? '';
  let templateSource = 'shipped';
  if (profileTemplate) {
    const err = guidedTemplateError(profileTemplate);
    if (err) {
      throw new HttpError(400, 'validation', 'invalid guided template', {
        detail: `profile override: ${err}`,
      });
    }
    template = profileTemplate;
    templateSource = 'profile';
  }
  if (reqTemplate) {
    const err = guidedTemplateError(reqTemplate);
    if (err) {
      throw new HttpError(400, 'validation', 'invalid guided template', {
        detail: `request override: ${err}`,
      });
    }
    template = reqTemplate;
    templateSource = 'request';
  }
  let schema = cloneJson(definition.schema ?? {});
  let schemaSource = 'shipped';
  if (profileSchemaText) {
    const err = guidedSchemaTextError(profileSchemaText);
    if (err) {
      throw new HttpError(400, 'validation', 'invalid guided schema', {
        detail: `profile override: ${err}`,
      });
    }
    schema = JSON.parse(profileSchemaText);
    schemaSource = 'profile';
  }
  if (reqSchemaText) {
    const err = guidedSchemaTextError(reqSchemaText);
    if (err) {
      throw new HttpError(400, 'validation', 'invalid guided schema', {
        detail: `request override: ${err}`,
      });
    }
    schema = JSON.parse(reqSchemaText);
    schemaSource = 'request';
  }
  if (String(template).trim() === '') {
    throw new HttpError(400, 'not_configured', 'guided template is not configured');
  }
  if (!isPlainObject(schema) || Object.keys(schema).length === 0) {
    throw new HttpError(400, 'not_configured', 'guided schema is not configured');
  }
  const parsed = parseGuidedTemplate(template);
  if (parsed.error) {
    throw new HttpError(400, 'validation', 'invalid guided template', {
      detail: templateSource === 'shipped' ? parsed.error : `${templateSource} override: ${parsed.error}`,
    });
  }
  return {
    kind,
    template,
    templateSource,
    schema,
    schemaSource,
    profileTemplate: Boolean(profileTemplate),
    profileSchema: Boolean(profileSchemaText),
    nodes: parsed.nodes,
  };
}

/** Single shared host-context formatter for preview and card generation. */
export function formatGuidedContext(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function renderGuidedTemplateNodes(nodes, values, brief) {
  let full = '';
  let splitAt = -1;
  const walk = (list) => {
    for (const node of list) {
      if (node.kind === 'text') full += node.text;
      else if (node.kind === 'macro') full += node.raw;
      else if (node.kind === 'var') {
        if (!(node.name in values)) throw new Error(`unresolved template variable {{${node.name}}}`);
        full += values[node.name];
      } else if (node.kind === 'cond') {
        const value = values[node.name];
        if (value !== undefined && value.trim() !== '') walk(node.children);
      } else if (node.kind === 'brief') {
        splitAt = full.length;
        full += brief;
      }
    }
  };
  walk(nodes);
  if (splitAt < 0) throw new Error('template is missing the {{BRIEF}} split marker');
  return {
    prefix: full.slice(0, splitAt).trim(),
    brief,
    suffix: full.slice(splitAt + brief.length).trim(),
    prompt: full.trim(),
  };
}

function guidedMessages(rendered) {
  const messages = [];
  if (rendered.prefix !== '') messages.push({ role: 'system', content: rendered.prefix });
  let user = rendered.brief;
  if (rendered.suffix !== '') {
    if (user !== '') user += '\n\n';
    user += rendered.suffix;
  }
  if (user !== '') messages.push({ role: 'user', content: user });
  return messages;
}

function resolveGuidedConnection(requestId, profileValues, connections) {
  let id = typeof requestId === 'string' ? requestId.trim() : '';
  if (!id) {
    const profileValue = profileValues?.guided?.connection_id;
    if (typeof profileValue === 'string' && profileValue.trim() !== '') id = profileValue.trim();
  }
  if (!id) throw new HttpError(400, 'not_configured', 'guided connection is not configured');
  const connection = Array.isArray(connections) ? connections.find((entry) => entry && entry.id === id) : undefined;
  if (!connection) {
    throw new HttpError(400, 'validation', 'invalid guided connection', { detail: 'connection not found' });
  }
  if (connection.type !== 'chat') {
    throw new HttpError(400, 'validation', 'invalid guided connection', {
      detail: 'must reference a chat connection',
    });
  }
  const contextSize = Number.isInteger(connection.context_size) ? connection.context_size : 0;
  if (contextSize <= 0) {
    throw new HttpError(400, 'not_configured', 'guided connection context size is not configured');
  }
  return { connection, contextSize };
}

function guidedOutputCapFor(connection) {
  const options = connection?.options;
  if (!isPlainObject(options)) return 0;
  const raw = options.max_tokens;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

/**
 * Shared preview/card preflight: resolves kind, brief, template/schema
 * precedence, renders the prompt, resolves the connection and checks fit.
 * Mock connections omit provider tokenizers, so token counts approximate the
 * connection counter with countTokens (ceil(length / 4)). No writes occur.
 */
/** API protocols whose provider can search the web (api.WebSearchProtocol). */
export const GUIDED_WEB_SEARCH_PROTOCOLS = ['nanogpt', 'openrouter'];

/** Validates sources and web search, then renders their part of the user message. */
function guidedResearch(kind, body, connection, apis) {
  const sources = Array.isArray(body.sources) ? body.sources : [];
  if (sources.length === 0 && body.web_search !== true) return '';
  const fail = (message, detail) => new HttpError(400, 'validation', message, { detail });
  if (!guidedKinds().find((entry) => entry.kind === kind)?.research) {
    throw fail('invalid guided request', `${kind} does not take sources or web search`);
  }
  const attr = (name, value) => {
    const text = String(value ?? '').trim().replace(/\s+/g, ' ');
    const escaped = text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return text ? ` ${name}="${escaped}"` : '';
  };
  const parts = [];
  if (sources.length > 0) {
    const quoted = sources.map((source, i) => {
      if (!String(source.text ?? '').trim()) throw fail('A source has no text', `sources[${i}].text`);
      if (source.url && !/^https?:\/\/[^/]/i.test(source.url)) {
        throw fail('A source has an invalid address', `sources[${i}].url`);
      }
      const text = formatGuidedContext(source.text).replace(/<(\s*\/?\s*source)/gi, '&lt;$1');
      return `<source number="${i + 1}"${attr('title', source.title)}${attr('url', source.url)}>\n${text}\n</source>`;
    });
    parts.push(['# SOURCE MATERIAL', ...quoted].join('\n\n'));
  }
  if (body.web_search === true) {
    const protocol = apis.find((api) => api.id === connection.api_id)?.protocol;
    if (!GUIDED_WEB_SEARCH_PROTOCOLS.includes(protocol)) {
      throw fail("This connection's provider cannot search the web", 'web_search');
    }
    parts.push('# WEB SEARCH');
  }
  return parts.join('\n\n');
}

export function prepareGuidedPrompt({ payload, profileValues, connections, apis = [], mode = 'preview' }) {
  const body = isPlainObject(payload) ? payload : {};
  const kinds = guidedKinds().map((entry) => entry.kind);
  const rawKind = typeof body.kind === 'string' ? body.kind : '';
  const kind = rawKind.trim();
  if (!kinds.includes(mode === 'card' ? rawKind : kind)) {
    const detail = `kind must be one of: ${kinds.join(', ')}`;
    if (mode === 'card') throw new HttpError(400, 'validation', 'invalid action payload', { detail });
    throw new HttpError(400, 'validation', 'invalid guided kind', { detail });
  }
  const brief = typeof body.brief === 'string' ? body.brief.trim() : '';
  if (!brief) {
    if (mode === 'card') {
      throw new HttpError(400, 'validation', 'invalid action payload', { detail: 'brief is required' });
    }
    throw new HttpError(400, 'validation', 'brief is required', { detail: 'brief' });
  }
  const config = resolveGuidedPromptConfig(
    kind,
    profileValues,
    typeof body.template === 'string' ? body.template : '',
    typeof body.schema === 'string' ? body.schema : '',
  );
  const context = formatGuidedContext(typeof body.context === 'string' ? body.context : '');
  const schemaText = JSON.stringify(config.schema, null, 2);
  const rendered = renderGuidedTemplateNodes(config.nodes, { SCHEMA: schemaText, CONTEXT: context }, brief);
  const { connection, contextSize } = resolveGuidedConnection(
    typeof body.connection_id === 'string' ? body.connection_id : '',
    profileValues,
    connections,
  );
  let messages = guidedMessages(rendered);
  let prompt = rendered.prompt;
  const systemNote = (note) => {
    messages =
      messages[0]?.role === 'system'
        ? [{ ...messages[0], content: `${messages[0].content}\n\n${note}` }, ...messages.slice(1)]
        : [{ role: 'system', content: note }, ...messages];
    prompt = messages.map((message) => message.content).join('\n\n');
  };
  if (!rendered.prompt.includes(schemaText)) {
    systemNote(`# TARGET OUTPUT FORMAT\n\nReturn only one JSON object that matches this schema:\n\n${schemaText}`);
  }
  if (body.style) {
    const style = guidedStyles(kind)[body.style];
    if (!style) throw new HttpError(400, 'validation', 'invalid guided request', { detail: `${kind} has no style "${body.style}"` });
    systemNote(style.instruction);
  }
  const research = guidedResearch(kind, body, connection, apis);
  if (research) {
    const last = messages.at(-1);
    messages =
      last?.role === 'user'
        ? [...messages.slice(0, -1), { ...last, content: `${research}\n\n# BRIEF\n\n${last.content}` }]
        : [...messages, { role: 'user', content: research }];
    prompt = messages.map((message) => message.content).join('\n\n');
  }
  const blocks = [];
  let promptTokens = 0;
  for (const message of messages) {
    const tokens = countTokens(message.content);
    promptTokens += tokens;
    blocks.push({ name: message.role, role: message.role, text: message.content, tokens });
  }
  const outputCap = guidedOutputCapFor(connection);
  if (promptTokens + outputCap > contextSize) {
    const message =
      outputCap > 0
        ? `guided prompt does not fit: prompt tokens ${promptTokens} + output cap ${outputCap} exceed context size ${contextSize}`
        : `guided prompt does not fit: prompt tokens ${promptTokens} exceed context size ${contextSize}`;
    throw new HttpError(400, 'validation', message, {
      prompt_tokens: promptTokens,
      output_cap: outputCap,
      context_size: contextSize,
    });
  }
  return {
    kind: config.kind,
    template: config.template,
    templateSource: config.templateSource,
    schema: config.schema,
    schemaText,
    schemaSource: config.schemaSource,
    prompt,
    promptTokens,
    blocks,
    contextSize,
    outputCap,
    connectionId: connection.id,
  };
}

function guidedKindContractError(kind, artifact) {
  if (!isPlainObject(artifact)) return 'artifact must be a JSON object';
  const requireNonBlank = (key) => {
    if (typeof artifact[key] !== 'string' || artifact[key].trim() === '') return `${key} must not be blank`;
    return null;
  };
  if (kind === 'universe') {
    const nameErr = requireNonBlank('name');
    if (nameErr) return nameErr;
    if (artifact.tags !== undefined && !Array.isArray(artifact.tags)) return 'tags: expected array';
    for (const tag of artifact.tags ?? []) {
      if (typeof tag !== 'string' || tag.trim() === '') return 'tag must be a non-empty string';
      if (tag !== tag.toLowerCase()) return 'tag must be lowercase';
    }
    const checkSets = (key, min, max) => {
      if (!Array.isArray(artifact[key]) || artifact[key].length < min || artifact[key].length > max) {
        return `${key} must contain ${min} to ${max} items`;
      }
      const seen = new Set();
      for (const entry of artifact[key]) {
        if (!isPlainObject(entry)) return `${key}: entries must be objects`;
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (!name) return `${key}: name must not be blank`;
        if (seen.has(name)) return `${key}: duplicate name "${name}"`;
        seen.add(name);
        if (typeof entry.instructions !== 'string' || entry.instructions.trim() === '') {
          return `${key}: instructions must not be blank`;
        }
      }
      return null;
    };
    return checkSets('instructions', 1, 8) ?? (artifact.post_instructions === undefined ? null : checkSets('post_instructions', 0, 8));
  }
  if (kind === 'scenario') {
    return requireNonBlank('name') ?? requireNonBlank('instruction');
  }
  if (kind === 'greeting') {
    if (!Array.isArray(artifact.greetings) || artifact.greetings.length === 0) {
      return 'greetings: at least one greeting is required';
    }
    for (let i = 0; i < artifact.greetings.length; i += 1) {
      const item = artifact.greetings[i];
      if (typeof item !== 'string' || item.trim() === '') return `greetings[${i}]: greeting must be a non-empty string`;
    }
    return null;
  }
  if (kind === 'character') {
    const nameErr = requireNonBlank('name');
    if (nameErr) return nameErr;
    if (artifact.tags !== undefined && !Array.isArray(artifact.tags)) return 'tags: expected array';
    for (const tag of artifact.tags ?? []) {
      if (typeof tag !== 'string' || tag.trim() === '') return 'tag must be a non-empty string';
      if (tag !== tag.toLowerCase()) return 'tag must be lowercase';
    }
    return requireNonBlank('description');
  }
  if (kind === 'lorebook') {
    const nameErr = requireNonBlank('name');
    if (nameErr) return nameErr;
    if (!Array.isArray(artifact.entries) || artifact.entries.length === 0) {
      return 'entries: at least one entry is required';
    }
    for (let i = 0; i < artifact.entries.length; i += 1) {
      const entry = artifact.entries[i];
      if (typeof entry?.key !== 'string' || entry.key.trim() === '') return `entries[${i}].key: must not be blank`;
      if (!isPlainObject(entry.spec)) return `entries[${i}].spec: expected object`;
    }
    return null;
  }
  if (kind === 'music') {
    if (!Array.isArray(artifact.tracks) || artifact.tracks.length === 0) return 'tracks: at least one track is required';
    const blank = artifact.tracks.findIndex((track) => typeof track?.prompt !== 'string' || track.prompt.trim() === '');
    return blank < 0 ? null : `tracks[${blank}].prompt: must not be blank`;
  }
  return `unknown kind "${kind}"`;
}

/** Validates a guided artifact and returns every schema/kind field error. */
export function guidedArtifactFieldErrors(kind, artifact, schema) {
  if (!isPlainObject(schema)) return [{ path: 'schema', message: 'schema is not an object' }];
  const errors = [];
  collectGuidedSchemaErrors(schema, artifact, '', errors);
  if (errors.length > 0) return errors;
  const contractErr = guidedKindContractError(kind, artifact);
  if (!contractErr) return [];
  const idx = contractErr.indexOf(': ');
  if (idx > 0 && guidedTemplateIdentifier(contractErr.slice(0, idx))) {
    return [{ path: contractErr.slice(0, idx), message: contractErr.slice(idx + 2) }];
  }
  return [{ path: '', message: contractErr }];
}

/** Validates a guided artifact against its effective schema (subset) and kind contract. */
export function guidedArtifactError(kind, artifact, schema) {
  const errors = guidedArtifactFieldErrors(kind, artifact, schema);
  if (errors.length === 0) return null;
  const first = errors[0];
  return first.path ? `${first.path}: ${first.message}` : first.message;
}

function collectGuidedSchemaErrors(schema, value, path, out) {
  const label = path || '(root)';
  if (!schema || typeof schema !== 'object') return;
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const checkType = (t) => {
    switch (t) {
      case 'object':
        return isPlainObject(value);
      case 'array':
        return Array.isArray(value);
      case 'string':
        return typeof value === 'string';
      case 'boolean':
        return typeof value === 'boolean';
      case 'integer':
        return Number.isInteger(value);
      case 'number':
        return typeof value === 'number' && Number.isFinite(value);
      default:
        return true;
    }
  };
  if (types.length > 0 && !types.some(checkType)) {
    out.push({ path: label, message: `expected ${types.join('|')}` });
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    out.push({ path: label, message: 'must be one of the enum values' });
    return;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      out.push({ path: label, message: `must be >= ${schema.minimum}` });
      return;
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      out.push({ path: label, message: `must be <= ${schema.maximum}` });
      return;
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      out.push({ path: label, message: `must be > ${schema.exclusiveMinimum}` });
      return;
    }
  }
  if (isPlainObject(value)) {
    const props = schema.properties ?? {};
    for (const key of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(props, key) && schema.additionalProperties === false) {
        out.push({ path: path ? `${path}.${key}` : key, message: 'unknown property' });
      }
    }
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in value)) {
          out.push({ path: path ? `${path}.${key}` : key, message: 'missing required property' });
        }
      }
    }
    for (const [key, child] of Object.entries(props)) {
      if (!(key in value)) continue;
      collectGuidedSchemaErrors(child, value[key], path ? `${path}.${key}` : key, out);
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i += 1) {
      collectGuidedSchemaErrors(schema.items, value[i], `${path}[${i}]`, out);
    }
  }
}

// --- Card regex / extension semantics validation -----------------------------

const EXT_DEF_KEYS = new Set([
  'displays',
  'ext_uid',
  'name',
  'title',
  'description',
  'namespaces',
  'commands',
  'init',
  'surfaces',
  'prompt',
]);
const EXT_NS_KEYS = new Set(['name', 'label', 'description', 'section', 'fields', 'schema']);
const EXT_FIELD_KEYS = new Set(['name', 'type', 'label', 'description', 'default', 'min', 'max']);
const EXT_COMMAND_KEYS = new Set(['name', 'target', 'description', 'args_schema']);
const EXT_PROMPT_KEYS = new Set(['enabled', 'order']);
const EXT_FIELD_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'image', 'images']);

/** Port of extensions.validateDisplays. */
function displaysError(displays, path, namespaces) {
  if (!Array.isArray(displays)) return `${path}: must be an array`;
  if (displays.length > 16) return `${path}: at most 16 displays`;
  const names = new Set();
  for (const [i, display] of displays.entries()) {
    const at = `${path}[${i}]`;
    if (!isPlainObject(display)) return `${at}: must be a JSON object`;
    for (const key of Object.keys(display)) {
      if (!['name', 'data', 'label', 'show', 'view', 'fields', 'actions', 'layout'].includes(key)) return `${at}: unknown field "${key}"`;
    }
    if (typeof display.name !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(display.name)) return `${at}.name: is not a valid name`;
    if (names.has(display.name)) return `${at}.name: duplicates display "${display.name}"`;
    names.add(display.name);
    const fields = namespaces.get(display.data);
    if (!fields) return `${at}.data: is not a declared namespace`;
    if (display.view !== undefined && !['cards', 'table'].includes(display.view)) return `${at}.view: must be one of cards, table`;
    for (const name of display.fields ?? []) {
      if (!fields.has(name)) return `${at}.fields: "${name}" does not name a declared field`;
    }
    const actions = display.actions ?? [];
    if (!Array.isArray(actions)) return `${at}.actions: must be an array`;
    if (actions.length > 6) return `${at}.actions: at most 6 actions`;
    for (const [n, action] of actions.entries()) {
      for (const [key, max] of [['label', 40], ['text', 500]]) {
        const text = typeof action?.[key] === 'string' ? action[key].trim() : '';
        if (text === '' || [...text].length > max) return `${at}.actions[${n}].${key}: must have 1 to ${max} characters`;
      }
    }
  }
  return null;
}

export function validateExtensionDefinitions(defs) {
  if (defs === undefined || defs === null) return null;
  if (!Array.isArray(defs)) return 'extensions must be an array';
  const seenUids = new Set();
  for (let i = 0; i < defs.length; i += 1) {
    const def = defs[i];
    const where = `extensions[${i}]`;
    if (!isPlainObject(def)) return `${where}: must be a JSON object`;
    for (const key of Object.keys(def)) {
      if (!EXT_DEF_KEYS.has(key)) return `extension: unknown field "${key}"`;
    }
    if (typeof def.ext_uid !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(def.ext_uid)) {
      return `extension.ext_uid ${JSON.stringify(def.ext_uid)} is invalid`;
    }
    if (seenUids.has(def.ext_uid)) return `duplicate extension definition ext_uid "${def.ext_uid}"`;
    seenUids.add(def.ext_uid);
    for (const k of ['name', 'title', 'description']) {
      if (def[k] !== undefined && typeof def[k] !== 'string') return `extension.${k}: must be a string`;
    }
    const namespaces = new Map();
    if (def.namespaces !== undefined) {
      if (!Array.isArray(def.namespaces)) return 'extension.namespaces: must be an array';
      for (let j = 0; j < def.namespaces.length; j += 1) {
        const ns = def.namespaces[j];
        const nsPath = `extension.namespaces[${j}]`;
        if (!isPlainObject(ns)) return `${nsPath}: must be a JSON object`;
        for (const key of Object.keys(ns)) {
          if (!EXT_NS_KEYS.has(key)) return `${nsPath}: unknown field "${key}"`;
        }
        if (typeof ns.name !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(ns.name)) {
          return `${nsPath}.name ${JSON.stringify(ns.name)} is invalid`;
        }
        if (namespaces.has(ns.name)) return `${nsPath}.name duplicates namespace "${ns.name}"`;
        for (const k of ['label', 'description', 'section']) {
          if (ns[k] !== undefined && typeof ns[k] !== 'string') return `${nsPath}.${k}: must be a string`;
        }
        const fields = new Set();
        namespaces.set(ns.name, fields);
        if (ns.fields !== undefined) {
          if (!Array.isArray(ns.fields)) return `${nsPath}.fields: must be an array`;
          for (let k = 0; k < ns.fields.length; k += 1) {
            const field = ns.fields[k];
            const fieldPath = `${nsPath}.fields[${k}]`;
            if (!isPlainObject(field)) return `${fieldPath}: must be a JSON object`;
            for (const key of Object.keys(field)) {
              if (!EXT_FIELD_KEYS.has(key)) return `${fieldPath}: unknown field "${key}"`;
            }
            if (typeof field.name !== 'string' || field.name.trim() === '') return `${fieldPath}.name is required`;
            if (fields.has(field.name.trim())) return `${fieldPath}.name duplicates field "${field.name}"`;
            fields.add(field.name.trim());
            if (field.type !== undefined) {
              if (typeof field.type !== 'string' || !EXT_FIELD_TYPES.has(field.type)) {
                return `${fieldPath}.type ${JSON.stringify(field.type)} is invalid`;
              }
            }
            for (const key of ['label', 'description']) {
              if (field[key] !== undefined && typeof field[key] !== 'string') return `${fieldPath}.${key}: must be a string`;
            }
          }
        }
        if (ns.schema !== undefined) {
          if (!isPlainObject(ns.schema)) return `${nsPath}.schema: must be a JSON object`;
          const err = guidedSchemaNodeError(ns.schema, `${nsPath}.schema`);
          if (err) return err;
        }
      }
    }
    if (def.commands !== undefined) {
      if (!Array.isArray(def.commands)) return 'extension.commands: must be an array';
      for (let j = 0; j < def.commands.length; j += 1) {
        const cmd = def.commands[j];
        const cmdPath = `extension.commands[${j}]`;
        if (!isPlainObject(cmd)) return `${cmdPath}: must be a JSON object`;
        for (const key of Object.keys(cmd)) {
          if (!EXT_COMMAND_KEYS.has(key)) return `${cmdPath}: unknown field "${key}"`;
        }
        if (typeof cmd.name !== 'string' || cmd.name.trim() === '') return `${cmdPath}.name must not be blank`;
        if (cmd.target !== undefined) {
          if (typeof cmd.target !== 'string') return `${cmdPath}.target must be a string`;
          if (cmd.target !== '' && !namespaces.has(cmd.target)) {
            return `${cmdPath}.target "${cmd.target}" does not name a declared namespace`;
          }
        }
        if (cmd.description !== undefined && typeof cmd.description !== 'string') {
          return `${cmdPath}.description: must be a string`;
        }
        if (cmd.args_schema !== undefined && !isPlainObject(cmd.args_schema)) {
          return `${cmdPath}.args_schema: must be a JSON object`;
        }
      }
    }
    if (def.init !== undefined) {
      if (!isPlainObject(def.init)) return 'extension.init: must be a JSON object';
      for (const [nsName, entries] of Object.entries(def.init)) {
        if (!namespaces.has(nsName)) return `extension.init: namespace "${nsName}" is not declared`;
        if (!isPlainObject(entries)) return `extension.init.${nsName}: must be a JSON object`;
        for (const entry of Object.keys(entries)) {
          if (entry.trim() === '') return `extension.init.${nsName}: init entry id must not be empty`;
        }
      }
    }
    if (def.displays !== undefined) {
      const err = displaysError(def.displays, 'extension.displays', namespaces);
      if (err) return err;
    }
    if (def.surfaces !== undefined) {
      if (!Array.isArray(def.surfaces)) return 'extension.surfaces: must be an array';
      for (const s of def.surfaces) {
        if (typeof s !== 'string' || !LORE_SURFACES.has(s.trim())) return 'extension.surfaces: invalid surface';
      }
    }
    if (def.prompt !== undefined) {
      if (!isPlainObject(def.prompt)) return 'extension.prompt: must be a JSON object';
      for (const key of Object.keys(def.prompt)) {
        if (!EXT_PROMPT_KEYS.has(key)) return `extension.prompt: unknown field "${key}"`;
      }
      if (def.prompt.enabled !== undefined && typeof def.prompt.enabled !== 'boolean') {
        return 'extension.prompt.enabled: must be a boolean';
      }
      if (def.prompt.order !== undefined && !Number.isInteger(def.prompt.order)) {
        return 'extension.prompt.order: must be an integer';
      }
    }
  }
  return null;
}

export function validateCardRegex(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (error) {
      return `regex: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  if (!isPlainObject(raw)) return 'regex: must be a JSON object';
  return validateRegexRuleSet(raw, { expectedSection: null });
}
