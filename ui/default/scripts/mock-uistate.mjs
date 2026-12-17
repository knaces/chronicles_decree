// Generic UI-state datastore + change feed for the dev-only mock API
// (ui/default/scripts). Mirrors server/internal/httpapi/uistate_routes.go and
// server/internal/uistate manager/feed semantics: address grammar, revision
// CAS with overwrite, RFC 7396 merge patch, caps, and one ordered feed.

import { state, tick, registerResetHook } from './mock-state.mjs';
import {
  HttpError,
  isPlainObject,
  cloneJson,
  writeSseHeaders,
  writeSseFrame,
  writeSseComment,
} from './mock-util.mjs';

export const DEFAULT_SCOPE = 'ui';
export const MAX_SCOPES_PER_READ = 8;
export const LIMITS = {
  rows_per_ui: 65536,
  bytes_per_ui: 8 * 1024 * 1024,
  bytes_per_profile: 64 * 1024 * 1024,
  row_bytes: 1024 * 1024,
};
const RETENTION = 2048;

const UI_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NS_RE = /^[a-z][a-z0-9._-]{0,47}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCOPE_ENTITY_RE = /^[a-z][a-z0-9]{0,15}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function validateUi(ui) {
  return typeof ui === 'string' && UI_RE.test(ui);
}
export function validateNamespace(ns) {
  return typeof ns === 'string' && NS_RE.test(ns);
}
export function validateKey(key) {
  return typeof key === 'string' && KEY_RE.test(key);
}
export function validateScope(scope) {
  return scope === DEFAULT_SCOPE || (typeof scope === 'string' && SCOPE_ENTITY_RE.test(scope));
}
export function normalizeScope(scope) {
  return scope === undefined || scope === null || scope === '' ? DEFAULT_SCOPE : String(scope);
}

function bad(message, detail) {
  const extras = detail ? { detail } : {};
  return new HttpError(400, 'validation', message, extras);
}

function validateAddress(ui, namespace, key, scope) {
  if (!validateUi(ui)) throw bad('invalid ui-state address', `invalid ui "${ui}"`);
  if (!validateNamespace(namespace)) throw bad('invalid ui-state address', `invalid namespace "${namespace}"`);
  if (!validateKey(key)) throw bad('invalid ui-state address', `invalid key "${key}"`);
  if (!validateScope(scope)) throw bad('invalid ui-state address', `invalid scope "${scope}"`);
}

function rowKey(ui, namespace, key, scope) {
  return `${ui}\u0001${namespace}\u0001${key}\u0001${scope}`;
}

function dtoRow(row) {
  return {
    namespace: row.namespace,
    key: row.key,
    scope: row.scope,
    revision: row.revision,
    schema_version: row.schema_version,
    updated_at: row.updated_at,
    bytes: row.bytes,
    value: cloneJson(row.value),
  };
}

function conflict(current) {
  return new HttpError(409, 'ui_state_conflict', 'ui-state revision conflict', {
    current: current ? dtoRow(current) : null,
  });
}

function limitError(limit, cap, current) {
  return new HttpError(413, 'ui_state_too_large', 'ui-state limit exceeded', {
    limit,
    cap,
    current,
  });
}

function usage() {
  const rows = [...state.uiState.rows.values()];
  const byUi = new Map();
  let profileBytes = 0;
  for (const row of rows) {
    profileBytes += row.bytes;
    const entry = byUi.get(row.ui) ?? { rows: 0, bytes: 0 };
    entry.rows += 1;
    entry.bytes += row.bytes;
    byUi.set(row.ui, entry);
  }
  return { byUi, profileBytes };
}

function appendEvent(fields) {
  const st = state.uiState;
  st.seq += 1;
  const evt = {
    seq: st.seq,
    op: fields.op,
    ui: fields.ui ?? '',
    namespace: fields.namespace ?? '',
    key: fields.key ?? '',
    scope: fields.scope ?? '',
    revision: fields.revision ?? 0,
    created_at: tick(),
  };
  st.feed.push(evt);
  if (st.feed.length > RETENTION) st.feed.splice(0, st.feed.length - RETENTION);
  for (const sub of [...st.subscribers]) {
    if (evt.seq > sub.cursor) {
      if (writeSseFrame(sub.res, evt.seq, '', evt)) sub.cursor = evt.seq;
      else cleanupSubscriber(sub);
    }
  }
  return evt;
}

function cleanupSubscriber(sub) {
  const st = state.uiState;
  if (sub.set) sub.set.delete(sub);
  if (sub.heartbeat) {
    clearInterval(sub.heartbeat);
    sub.heartbeat = null;
  }
}

registerResetHook((oldState) => {
  const st = oldState.uiState;
  if (!st) return;
  for (const sub of [...(st.subscribers ?? [])]) {
    if (sub.heartbeat) clearInterval(sub.heartbeat);
    try {
      if (sub.res && !sub.res.writableEnded && !sub.res.destroyed) sub.res.end();
    } catch {
      // ignore closed sockets
    }
  }
});

// --- Operations --------------------------------------------------------------

export function uiStateRead(body) {
  const ui = body.ui;
  if (!validateUi(ui)) throw bad('invalid ui-state address', `invalid ui "${ui}"`);
  const select = body.select;
  if (!isPlainObject(select) || Object.keys(select).length === 0) {
    throw bad('invalid ui-state read', 'select must not be empty');
  }
  const seenScopes = new Set();
  const scopes = [];
  for (const scope of body.scopes ?? []) {
    if (seenScopes.has(scope)) continue;
    if (!validateScope(scope)) throw bad('invalid ui-state read', `invalid scope "${scope}"`);
    seenScopes.add(scope);
    scopes.push(scope);
  }
  if (scopes.length === 0) scopes.push(DEFAULT_SCOPE);
  if (scopes.length > MAX_SCOPES_PER_READ) {
    throw bad(
      'invalid ui-state read',
      `${scopes.length} scopes exceeds max ${MAX_SCOPES_PER_READ}`,
    );
  }
  const selectMap = new Map();
  for (const [namespace, keys] of Object.entries(select)) {
    if (!validateNamespace(namespace)) throw bad('invalid ui-state read', `invalid namespace "${namespace}"`);
    if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string')) {
      throw bad('invalid ui-state read', `select.${namespace} must be an array of keys`);
    }
    const clean = [];
    const seenKeys = new Set();
    for (const key of keys) {
      if (!validateKey(key)) throw bad('invalid ui-state read', `invalid key "${key}"`);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      clean.push(key);
    }
    selectMap.set(namespace, clean);
  }
  const rows = [];
  for (const row of state.uiState.rows.values()) {
    if (row.ui !== ui) continue;
    if (!scopes.includes(row.scope)) continue;
    const keys = selectMap.get(row.namespace);
    if (!keys) continue;
    if (keys.length > 0 && !keys.includes(row.key)) continue;
    rows.push(dtoRow(row));
  }
  rows.sort((a, b) => {
    if (a.namespace !== b.namespace) return a.namespace < b.namespace ? -1 : 1;
    if (a.key !== b.key) return a.key < b.key ? -1 : 1;
    return a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0;
  });
  return { ui, limits: { ...LIMITS }, rows };
}

export function uiStateGet(ui, namespace, key, scopeRaw) {
  const scope = normalizeScope(scopeRaw);
  validateAddress(ui, namespace, key, scope);
  const row = state.uiState.rows.get(rowKey(ui, namespace, key, scope));
  if (!row) throw new HttpError(404, 'not_found', 'ui-state row not found');
  return dtoRow(row);
}

function mergePatch(target, patch) {
  if (!isPlainObject(patch)) return patch;
  const out = isPlainObject(target) ? cloneJson(target) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete out[key];
    } else if (isPlainObject(value)) {
      out[key] = mergePatch(out[key], value);
    } else {
      out[key] = cloneJson(value);
    }
  }
  return out;
}

export function uiStatePut(ui, namespace, key, scopeRaw, body) {
  const scope = normalizeScope(scopeRaw);
  validateAddress(ui, namespace, key, scope);
  const revision = body.revision;
  if (!Number.isInteger(revision) || revision < 0) {
    throw bad('invalid ui-state write', 'revision must not be negative');
  }
  const schemaVersion = body.schema_version ?? 0;
  if (!Number.isInteger(schemaVersion) || schemaVersion < 0) {
    throw bad('invalid ui-state write', 'schema_version must not be negative');
  }
  const hasValue = Object.prototype.hasOwnProperty.call(body, 'value');
  const hasPatch = Object.prototype.hasOwnProperty.call(body, 'patch');
  if (hasValue === hasPatch) {
    throw bad('invalid ui-state write', 'exactly one of value or patch is required');
  }
  const overwrite = body.overwrite === true;
  const mapKey = rowKey(ui, namespace, key, scope);
  const existing = state.uiState.rows.get(mapKey);
  let preparedValue;
  if (hasValue) {
    if (body.value === undefined) throw bad('invalid ui-state write', 'value is not valid JSON');
    preparedValue = cloneJson(body.value);
  } else {
    if (!isPlainObject(body.patch)) throw bad('invalid ui-state write', 'patch must be a JSON object');
    if (!existing) throw bad('invalid ui-state write', 'patch requires an existing row');
    if (!isPlainObject(existing.value)) throw bad('invalid ui-state write', 'patch target is not a JSON object');
    preparedValue = mergePatch(existing.value, body.patch);
  }
  if (!overwrite) {
    if (revision === 0) {
      if (existing) throw conflict(existing);
    } else if (!existing || existing.revision !== revision) {
      throw conflict(existing ?? null);
    }
  }
  const serialized = JSON.stringify(preparedValue);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > LIMITS.row_bytes) {
    throw new HttpError(413, 'ui_state_too_large', 'ui-state row exceeds byte cap', {
      bytes,
      cap: LIMITS.row_bytes,
    });
  }
  const { byUi, profileBytes } = usage();
  const uiUsage = byUi.get(ui) ?? { rows: 0, bytes: 0 };
  const oldBytes = existing ? existing.bytes : 0;
  const projectedRows = uiUsage.rows + (existing ? 0 : 1);
  const projectedUiBytes = uiUsage.bytes - oldBytes + bytes;
  const projectedProfileBytes = profileBytes - oldBytes + bytes;
  if (projectedRows > LIMITS.rows_per_ui) {
    throw limitError('rows_per_ui', LIMITS.rows_per_ui, projectedRows);
  }
  if (projectedUiBytes > LIMITS.bytes_per_ui) {
    throw limitError('bytes_per_ui', LIMITS.bytes_per_ui, projectedUiBytes);
  }
  if (projectedProfileBytes > LIMITS.bytes_per_profile) {
    throw limitError('bytes_per_profile', LIMITS.bytes_per_profile, projectedProfileBytes);
  }
  const now = tick();
  const newRevision = existing ? existing.revision + 1 : 1;
  const row = {
    ui,
    namespace,
    key,
    scope,
    revision: newRevision,
    schema_version: schemaVersion,
    updated_at: now,
    bytes,
    value: preparedValue,
  };
  state.uiState.rows.set(mapKey, row);
  appendEvent({ op: 'put', ui, namespace, key, scope, revision: newRevision });
  return dtoRow(row);
}

export function uiStateDelete(ui, namespace, key, scopeRaw) {
  const scope = normalizeScope(scopeRaw);
  validateAddress(ui, namespace, key, scope);
  const mapKey = rowKey(ui, namespace, key, scope);
  const current = state.uiState.rows.get(mapKey);
  if (!current) throw new HttpError(404, 'not_found', 'ui-state row not found');
  state.uiState.rows.delete(mapKey);
  appendEvent({ op: 'delete', ui, namespace, key, scope, revision: current.revision });
  return {};
}

export function uiStateDeleteNamespace(ui, namespace, scopeRaw) {
  const scope = normalizeScope(scopeRaw);
  if (!validateUi(ui)) throw bad('invalid ui-state address', `invalid ui "${ui}"`);
  if (!validateNamespace(namespace)) {
    throw bad('invalid ui-state address', `invalid namespace "${namespace}"`);
  }
  if (!validateScope(scope)) throw bad('invalid ui-state address', `invalid scope "${scope}"`);
  const removed = [];
  for (const [mapKey, row] of state.uiState.rows.entries()) {
    if (row.ui === ui && row.namespace === namespace && row.scope === scope) {
      removed.push(row);
      state.uiState.rows.delete(mapKey);
    }
  }
  removed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const row of removed) {
    appendEvent({
      op: 'delete',
      ui: row.ui,
      namespace: row.namespace,
      key: row.key,
      scope: row.scope,
      revision: row.revision,
    });
  }
  return { deleted: removed.length };
}

export function removeUiScope(scope, ui) {
  const matches = [];
  for (const [mapKey, row] of state.uiState.rows.entries()) {
    if (row.scope === scope && (ui === undefined || row.ui === ui)) {
      matches.push(row);
      state.uiState.rows.delete(mapKey);
    }
  }
  if (matches.length === 0) return 0;
  appendEvent({ op: 'scope_removed', scope });
  return matches.length;
}

/** Clears all rows and appends one reset feed event (profile reset). */
export function resetUiState() {
  state.uiState.rows.clear();
  state.uiState.feed = [];
  state.uiState.seq += 1;
  const evt = {
    seq: state.uiState.seq,
    op: 'reset',
    ui: '',
    namespace: '',
    key: '',
    scope: '',
    revision: 0,
    created_at: tick(),
  };
  state.uiState.feed.push(evt);
  for (const sub of [...state.uiState.subscribers]) {
    if (evt.seq > sub.cursor) {
      if (writeSseFrame(sub.res, evt.seq, '', evt)) sub.cursor = evt.seq;
      else cleanupSubscriber(sub);
    }
  }
}

export function uiStateFeed(ctx) {
  const { req, res, reqId, query } = ctx;
  const afterRaw = query.get('after') ?? '';
  let after = 0;
  if (afterRaw !== '') {
    if (!/^\d+$/.test(afterRaw)) {
      throw bad('invalid ui-state feed cursor', 'after must be a non-negative integer');
    }
    after = Number.parseInt(afterRaw, 10);
  }
  writeSseHeaders(res, reqId);
  const st = state.uiState;
  const lastSeq = st.seq;
  let cursor = after;
  const oldest = st.feed.length > 0 ? st.feed[0].seq : null;
  let reset = false;
  if (after > lastSeq) reset = true;
  else if (oldest !== null && after < oldest - 1) reset = true;
  else if (oldest === null && after < lastSeq) reset = true;
  if (reset) {
    const evt = {
      seq: lastSeq,
      op: 'reset',
      ui: '',
      namespace: '',
      key: '',
      scope: '',
      revision: 0,
      created_at: tick(),
    };
    writeSseFrame(res, evt.seq, '', evt);
    cursor = lastSeq;
  } else {
    for (const evt of st.feed) {
      if (evt.seq > cursor) {
        if (!writeSseFrame(res, evt.seq, '', evt)) return;
        cursor = evt.seq;
      }
    }
  }
  const sub = { res, cursor, heartbeat: null, set: st.subscribers };
  st.subscribers.add(sub);
  sub.heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      writeSseComment(res, 'ping');
    } catch {
      cleanupSubscriber(sub);
    }
  }, 15000);
  if (typeof sub.heartbeat.unref === 'function') sub.heartbeat.unref();
  const cleanup = () => cleanupSubscriber(sub);
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}
