// Chat DTO helpers, row derivation, search, and the owner action queue + job
// SSE simulator for the dev-only mock API (ui/nuxtui/scripts). Mirrors
// server/internal/generation (action/job envelopes, event payloads, resume,
// idempotency replay-before-owner-checks, busy guard, cancel, reasoning stream,
// retract/throttled events, stage rollup with server zero-value '' stage state
// and terminal provisional clearing, lost running-action fixed job_lost replay)
// and chat DTO projections, plus httpapi.pumpEventSource transport-failure
// double error frames (server/internal/httpapi/action_handlers.go).

import { createHash } from 'node:crypto';
import { state, tick, allocId, registerResetHook } from './mock-state.mjs';
import {
  guidedArtifactError,
  guidedArtifactFieldErrors,
  guidedPayloadShapeError,
  guidedStyles,
  prepareGuidedPrompt,
} from './mock-contract.mjs';
import {
  HttpError,
  isPlainObject,
  cloneJson,
  stableStringify,
  writeSseHeaders,
  writeSseFrame,
  writeSseComment,
  makePngBuffer,
  makeToneWav,
  termsMatch,
} from './mock-util.mjs';

// --- DTO projections ---------------------------------------------------------

export function rowMetaOut(meta) {
  const out = {};
  if (meta && typeof meta.phase === 'string' && meta.phase !== '') out.phase = meta.phase;
  if (meta && typeof meta.job_id === 'string' && meta.job_id !== '') out.job_id = meta.job_id;
  if (meta && typeof meta.expression === 'string' && meta.expression !== '') {
    out.expression = meta.expression;
  }
  if (Array.isArray(meta?.choices) && meta.choices.length > 0) out.choices = [...meta.choices];
  if (meta?.hidden === true) out.hidden = true;
  if (meta?.asked === true) out.asked = true;
  if (meta?.renames?.length > 0) out.renames = meta.renames.map((line) => ({ ...line }));
  return out;
}

export function chatRowDto(row) {
  return {
    id: row.id,
    position: row.position,
    parent: row.parent ?? '',
    role: row.role,
    author: row.author ?? '',
    member_id: row.member_id ?? '',
    text: row.text ?? '',
    origin: row.origin ?? '',
    meta: rowMetaOut(row.meta),
    turn_ordinal: row.turn_ordinal ?? 0,
    variants: [...(row.variants ?? [])],
    variant_index: row.variant_index ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    revision: row.revision ?? 1,
  };
}

export function eventRow(row) {
  return {
    id: row.id,
    position: row.position,
    parent: row.parent ?? '',
    role: row.role,
    author: row.author ?? '',
    member_id: row.member_id ?? '',
    text: row.text ?? '',
    origin: row.origin ?? '',
    meta: rowMetaOut(row.meta),
    turn_ordinal: row.turn_ordinal ?? 0,
    variants: [...(row.variants ?? [])],
    variant_index: row.variant_index ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    revision: row.revision ?? 1,
  };
}

/** What a chat list shows of a chat, as the server keeps it on the registry row. */
function chatPreview(chat) {
  const values = chat.settings?.values ?? {};
  const last = (chat.rows ?? []).filter((row) => row.role !== 'system' && row.text).at(-1);
  const boundaries = sortedRows({ rows: chat.rows ?? [] }).filter(isBoundaryRow);
  return {
    ...(values.universe_id ? { universe_id: values.universe_id } : {}),
    ...(values.scenario ? { scenario: values.scenario } : {}),
    cast: (chat.party?.members ?? []).filter((member) => member.enabled !== false).map((member) => member.name),
    ...(last ? { last_author: last.meta?.author ?? '', last_text: last.text } : {}),
    // An opening greeting is turn 0.
    turns: boundaries.length - (boundaries[0]?.origin === 'greeting' ? 1 : 0),
  };
}

export function chatDto(chat) {
  return {
    id: chat.id,
    name: chat.name,
    created_at: chat.created_at,
    updated_at: chat.updated_at,
    active_at: chat.active_at ?? chat.updated_at,
    preview: chatPreview(chat),
    revision: chat.revision,
  };
}

export function chatSettingsDto(chat) {
  return {
    values: cloneJson(chat.settings.values ?? {}),
    revision: chat.settings.revision,
    updated_at: chat.settings.updated_at,
  };
}

/** Speaker a reply's variants carry over to; '' when they do not carry. */
function variantSpeaker(row) {
  if (row.origin === 'party') return `party:${row.member_id ?? ''}`;
  return row.role === 'assistant' && !row.origin && row.meta?.phase !== 'continue' ? 'main' : '';
}

/** Texts of the target turn's replaced replies, by speaker. */
function priorVariants(deleted) {
  const prior = new Map();
  for (const row of deleted) {
    if (isBoundaryRow(row)) break;
    const speaker = variantSpeaker(row);
    if (speaker && !prior.has(speaker)) {
      prior.set(speaker, row.variants?.length ? [...row.variants] : [row.text]);
    }
  }
  return prior;
}

/** Keep the replaced reply's texts on the new row and select the new text. */
function adoptPriorVariants(row, prior) {
  const texts = prior?.get(variantSpeaker(row));
  if (!texts) return;
  prior.delete(variantSpeaker(row));
  if (!texts.includes(row.text)) texts.push(row.text);
  if (texts.length < 2) return;
  row.variants = texts;
  row.variant_index = texts.indexOf(row.text);
}

export function partyMemberDto(m) {
  return {
    id: m.id,
    name: m.name,
    character_id: m.character_id ?? '',
    enabled: m.enabled ?? true,
    present: m.present ?? true,
    trigger_mode: m.trigger_mode ?? 'normal',
    triggers: Array.isArray(m.triggers) ? [...m.triggers] : [],
    match_turns: m.match_turns ?? 1,
    fuzzy: m.fuzzy ?? true,
    word_order: m.word_order ?? 'any_order',
    cooldown: m.cooldown ?? 0,
    connection_id: m.connection_id ?? '',
    overrides: cloneJson(m.overrides ?? {}),
    created_at: m.created_at,
    updated_at: m.updated_at,
    revision: m.revision ?? 1,
  };
}

export function partyDto(chat) {
  const p = chat.party;
  return {
    user: { name: p.user?.name ?? '', character_id: p.user?.character_id ?? '' },
    members: (p.members ?? []).map(partyMemberDto),
    fallback: p.fallback ?? 'none',
    order: p.order ?? 'roster',
    response_mode: p.response_mode ?? 'parallel',
    universe_reaction: p.universe_reaction ?? 'off',
    created_at: p.created_at,
    updated_at: p.updated_at,
    revision: p.revision ?? 1,
  };
}

/** The size in the header of a finished picture's PNG file. */
function fileSize(img) {
  if (img.status !== 'ready' || img._bytes?.toString('latin1', 1, 4) !== 'PNG') return {};
  return { file_width: img._bytes.readUInt32BE(16), file_height: img._bytes.readUInt32BE(20) };
}

export function chatImageDto(img) {
  return {
    ...fileSize(img),
    id: img.id,
    short_id: img.short_id ?? `picture-${img.id}`,
    tags: [...(img.tags ?? [])],
    position: img.position,
    anchor_turn_id: img.anchor_turn_id === undefined ? null : img.anchor_turn_id,
    ...(img.removed ? { removed: true } : {}),
    variant_of: img.variant_of ?? '',
    status: img.status,
    origin: img.origin ?? '',
    prompt: img.prompt ?? '',
    negative: img.negative ?? '',
    focus: img.focus ?? '',
    width: img.width,
    height: img.height,
    seed: img.seed ?? 0,
    steps: img.steps ?? 0,
    cfg: img.cfg ?? 0,
    provider: img.provider ?? '',
    model: img.model ?? '',
    mime: img.mime ?? 'image/png',
    error: img.error ?? '',
    created_at: img.created_at,
    updated_at: img.updated_at,
    revision: img.revision ?? 1,
  };
}

export function chatLorebookEntryDto(entry) {
  return {
    id: entry.id,
    key: entry.key,
    position: entry.position,
    character_id: entry.character_id ?? '',
    spec: cloneJson(entry.spec),
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    revision: entry.revision ?? 1,
  };
}

export function extensionRecordDto(rec) {
  return {
    ext_uid: rec.ext_uid,
    namespace: rec.namespace,
    entry: rec.entry,
    value: cloneJson(rec.value),
    revision: rec.revision,
    created_at: rec.created_at,
    updated_at: rec.updated_at,
  };
}

/** `tag-1`, `tag-2`: the first free id after the picture's first telling tag. */
export function newShortId(assets, tags) {
  const base = tags.map((tag) => tag.slice(tag.lastIndexOf(':') + 1).trim().toLowerCase().replace(/\s+/g, '-'))
    .find((tag) => /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(tag) && tag !== 'generated') ?? 'picture';
  let n = 1;
  while (assets.some((asset) => asset.short_id === `${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

export function entityMediaAssetDto(asset) {
  return {
    id: asset.id,
    short_id: asset.short_id,
    mime: asset.mime,
    size_bytes: asset.size_bytes,
    tags: Array.isArray(asset.tags) ? [...asset.tags] : [],
    note: asset.note ?? '',
    ...(asset.made ? { made: { ...asset.made } } : {}),
    created_at: asset.created_at,
    updated_at: asset.updated_at,
    revision: asset.revision ?? 1,
  };
}

// --- Row helpers / derivation -------------------------------------------------

export function isBoundaryRow(row) {
  return row.role === 'user' || row.origin === 'greeting';
}

export function sortedRows(chat) {
  return [...chat.rows].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export function sortedImages(chat) {
  return [...(chat.images ?? [])].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Fills parent/turn_ordinal from (position, id) order like chat.DeriveRows. */
export function deriveChatRows(chat) {
  const rows = sortedRows(chat);
  let boundaryCount = 0;
  let lastBoundary = '';
  let currentOrdinal = 0;
  for (const row of rows) {
    if (isBoundaryRow(row)) {
      row.parent = '';
      row.turn_ordinal = boundaryCount;
      boundaryCount += 1;
      lastBoundary = row.id;
      currentOrdinal = row.turn_ordinal;
    } else {
      row.parent = lastBoundary;
      row.turn_ordinal = currentOrdinal;
    }
  }
  return rows;
}

export function maxHistoryPosition(chat) {
  let max = null;
  for (const row of chat.rows) if (max === null || row.position > max) max = row.position;
  for (const img of chat.images ?? []) if (!img.removed && (max === null || img.position > max)) max = img.position;
  return max;
}

export function nextFreePosition(chat) {
  const max = maxHistoryPosition(chat);
  return max === null ? 0 : max + 1000;
}

export function getChat(chatId) {
  return state.chats[chatId] ?? null;
}

export function requireChat(chatId) {
  const chat = getChat(chatId);
  if (!chat) throw new HttpError(404, 'not_found', 'chat not found');
  return chat;
}

export function addChatRow(chat, fields) {
  const now = tick();
  const row = {
    id: fields.id ?? allocId('r'),
    position: fields.position,
    parent: fields.parent ?? '',
    role: fields.role,
    author: fields.author ?? '',
    member_id: fields.member_id ?? '',
    text: fields.text ?? '',
    origin: fields.origin ?? '',
    meta: fields.meta ? rowMetaOut(fields.meta) : {},
    turn_ordinal: 0,
    variants: [],
    variant_index: 0,
    created_at: now,
    updated_at: now,
    revision: 1,
    _summary: '',
    _compressed_text: '',
    _compressed_at: 0,
    _compressed_model: '',
  };
  chat.rows.push(row);
  deriveChatRows(chat);
  chat.updated_at = now;
  return row;
}

export function touchChat(chat) {
  chat.updated_at = tick();
}

export function findRow(chat, rowId) {
  return chat.rows.find((row) => row.id === rowId) ?? null;
}

export function rowDisplayText(row) {
  return row.text ?? '';
}

// --- Search -------------------------------------------------------------------

export function parseSearchQuery(raw, limitRaw) {
  let q = String(raw ?? '').trim();
  const runes = [...q];
  if (runes.length > 256) q = runes.slice(0, 256).join('').trim();
  let limit = 50;
  if (limitRaw !== null && limitRaw !== undefined && String(limitRaw).trim() !== '') {
    if (!/^\d+$/.test(String(limitRaw).trim())) {
      throw new HttpError(400, 'validation', 'invalid limit', {
        detail: 'limit must be a non-negative integer',
      });
    }
    const n = Number.parseInt(String(limitRaw).trim(), 10);
    limit = n <= 0 ? 50 : Math.min(n, 100);
  }
  return { q, limit };
}

function searchChatIn(chat, q, limit) {
  const hits = [];
  for (const row of deriveChatRows(chat)) {
    if (hits.length >= limit) break;
    if (!termsMatch(row.text, q)) continue;
    hits.push({ chat_id: chat.id, row: chatRowDto(row), snippet: snippetOf(row.text, q) });
  }
  return hits;
}

/** Runs of a row around the first match: `{text, match}`. */
function snippetOf(text, q) {
  const term = q.trim().split(/\s+/)[0] ?? '';
  const at = String(text).toLowerCase().indexOf(term.toLowerCase());
  if (at < 0 || !term) return [{ text: String(text).slice(0, 120), match: false }];
  const start = Math.max(0, at - 40);
  return [
    { text: String(text).slice(start, at), match: false },
    { text: String(text).slice(at, at + term.length), match: true },
    { text: String(text).slice(at + term.length, at + term.length + 80), match: false },
  ].filter((part) => part.text !== '');
}

/** Empty q: rows newest first, chats by updated_at; the cursor names the last row returned. */
function browse(chats, limit, cursor) {
  const all = chats.flatMap((chat) =>
    [...deriveChatRows(chat)].reverse().map((row) => ({ chat_id: chat.id, row: chatRowDto(row) })),
  );
  let start = 0;
  if (cursor) {
    const after = Buffer.from(String(cursor), 'base64url').toString('utf8');
    start = all.findIndex((hit) => `${hit.chat_id}/${hit.row.id}` === after) + 1;
    if (start === 0) {
      throw new HttpError(400, 'validation', 'invalid search query', { detail: 'cursor is invalid' });
    }
  }
  const hits = all.slice(start, start + limit);
  if (start + limit >= all.length) return { hits };
  const last = hits[hits.length - 1];
  return { hits, next_cursor: Buffer.from(`${last.chat_id}/${last.row.id}`).toString('base64url') };
}

function requireNoCursor(cursor) {
  if (cursor) {
    throw new HttpError(400, 'validation', 'invalid search query', { detail: 'cursor applies to an empty q only' });
  }
}

export function searchChat(chatId, qRaw, limitRaw, cursor) {
  const chat = requireChat(chatId);
  const { q, limit } = parseSearchQuery(qRaw, limitRaw);
  if (!q) return browse([chat], limit, cursor);
  requireNoCursor(cursor);
  return { hits: searchChatIn(chat, q, limit) };
}

export function searchProfile(qRaw, limitRaw, cursor) {
  const { q, limit } = parseSearchQuery(qRaw, limitRaw);
  const chats = Object.values(state.chats).sort(
    (a, b) => b.updated_at - a.updated_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  if (!q) return browse(chats, limit, cursor);
  requireNoCursor(cursor);
  const hits = [];
  for (const chat of chats) {
    if (hits.length >= limit) break;
    hits.push(...searchChatIn(chat, q, limit - hits.length));
  }
  return { hits };
}

// --- Commands result shape helpers -------------------------------------------

export function chatCommandResult(kind, message, data) {
  return {
    kind,
    ...(message ? { message } : {}),
    ...(data !== undefined ? { data } : {}),
  };
}

// --- Action queue / job simulation -------------------------------------------

/** The `member_ids` of a party action name members of the chat, each once. */
function checkPartyMembers(chat, ids) {
  if (ids === undefined) return;
  if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) {
    throw badPayload('invalid action payload', 'member_ids must name each member once');
  }
  for (const id of ids) {
    if (!(chat.party?.members ?? []).some((m) => m.id === id)) {
      throw badPayload('no such party member in this chat', `member_ids: ${id}`);
    }
  }
}

const TEXT_ACTION_TYPES = new Set(['send', 'regenerate', 'continue', 'party']);
const ACTION_TYPES_BY_OWNER = {
  chat: new Set(['send', 'regenerate', 'continue', 'party', 'cancel', 'image', 'image.regenerate', 'speech', 'draft', 'reword', 'music']),
  character: new Set(['image.generate', 'cancel']),
  universe: new Set(['image.generate', 'music.generate', 'cancel']),
  guided: new Set(['card', 'speech.preview', 'music.generate', 'cancel']),
};
const IMAGE_MODES = new Set(['scene', 'focus', 'raw']);
const STAGE_ROLES = new Set(['user', 'assistant', 'system']);
const STAGE_ORIGINS = new Set(['', 'greeting', 'party', 'universe']);
const STAGE_PHASES = new Set(['', 'reply', 'party', 'universe', 'continue', 'greeting']);
const MAX_ACTION_TEXT_BYTES = 1 << 20;

function badPayload(message, detail) {
  return new HttpError(400, 'validation', message, detail ? { detail } : {});
}

function ownerKey(owner) {
  return `${owner.kind}\0${owner.id}`;
}

// --- Mock-only held-stream control (Playwright smoke) -------------------------
// Never part of the HTTP route contract: configured only through the mock
// control endpoint in mock-api.mjs. Default behavior is unchanged while `hold`
// is false. When enabled, the next text stream parks its continuation after
// `afterChunks` visible delta events remain until release or job cancellation.
// `script` is a one-job parity script consumed when the next text job starts:
// throttled event before deltas, retract after N delta chunks, and transport
// failure double-error frames after N delta chunks.

const STREAM_LOG_LIMIT = 64;
const streamControl = {
  hold: false,
  afterChunks: 0,
  parked: new Map(),
  streams: [],
  script: null,
};

export function configureMockStreamHold(afterChunks) {
  streamControl.hold = true;
  streamControl.afterChunks = afterChunks;
}

export function configureMockStreamScript(script) {
  streamControl.script = script ? cloneJson(script) : null;
}

function takeMockStreamScript() {
  const script = streamControl.script;
  streamControl.script = null;
  return script;
}

export function releaseMockStream() {
  streamControl.hold = false;
  streamControl.afterChunks = 0;
  const continuations = [...streamControl.parked.values()];
  streamControl.parked.clear();
  for (const continuation of continuations) continuation();
}

export function mockStreamDiagnostics() {
  return {
    hold: streamControl.hold,
    afterChunks: streamControl.afterChunks,
    script: streamControl.script ? cloneJson(streamControl.script) : null,
    parkedJobs: [...streamControl.parked.keys()],
    streams: streamControl.streams.map((entry) => ({ ...entry })),
    jobs: Object.values(state.jobs).map((job) => ({
      id: job.id,
      actionId: job.action_id,
      actionType: job.action_type,
      kind: job.kind,
      owner: { ...job.owner },
      state: job.state,
      lastSeq: job.last_seq,
      terminalSeq: job.terminal_seq,
      cancelRequested: job.cancelRequested === true,
      provisional: typeof job.runtime?.receivedText === 'string' ? job.runtime.receivedText : '',
      committedRowId: job.runtime?.mainRow?.id ?? '',
      subscribers: [...job.subscribers].map((sub) => sub.cursor),
    })),
  };
}

// Cache-intent presence reports: mock-only diagnostics for the browser smoke
// (last report per chat); cleared on mock reset alongside stream control.
const cacheIntents = new Map();

export function recordMockCacheIntent(chatId, report) {
  cacheIntents.set(chatId, { ...report, at: tick() });
}

export function mockCacheIntentDiagnostics() {
  const out = {};
  for (const [chatId, report] of cacheIntents) out[chatId] = { ...report };
  return out;
}

function resetMockStreamControl() {
  streamControl.hold = false;
  streamControl.afterChunks = 0;
  streamControl.script = null;
  streamControl.parked.clear();
  streamControl.streams = [];
  cacheIntents.clear();
}

function recordStreamRequest(entry) {
  streamControl.streams.push({ ...entry, at: tick() });
  if (streamControl.streams.length > STREAM_LOG_LIMIT) streamControl.streams.shift();
}

function parkTextContinuation(job, continuation) {
  if (job.state !== 'running' || job.cancelRequested) return;
  const resume = () => {
    streamControl.parked.delete(job.id);
    if (job.state !== 'running' || job.cancelRequested) return;
    try {
      continuation();
    } catch (err) {
      failJob(job, err);
    }
  };
  streamControl.parked.set(job.id, resume);
}

function continueOrHoldTextDelta(job, rt, continuation) {
  if (
    streamControl.hold &&
    rt.holdApplied !== true &&
    rt.deltaSeq >= streamControl.afterChunks
  ) {
    rt.holdApplied = true;
    parkTextContinuation(job, continuation);
    return;
  }
  continuation();
}

export function jobDto(job) {
  const out = {
    id: job.id,
    action_id: job.action_id,
    kind: job.kind,
    priority: job.priority,
    state: job.state,
    owner: { ...job.owner },
    created_at: job.created_at,
    updated_at: job.updated_at,
  };
  if (job.work) out.work = job.work;
  if (job.phase) out.phase = job.phase;
  if (job.chat_id) out.chat_id = job.chat_id;
  if (job.turn_id) out.turn_id = job.turn_id;
  if (job.image_id) out.image_id = job.image_id;
  if (job.request_id) out.request_id = job.request_id;
  if (job.error) out.error = job.error;
  if (job.code) out.code = job.code;
  if (job.attempt_errors && job.attempt_errors.length > 0) {
    out.attempt_errors = cloneJson(job.attempt_errors);
  }
  if (job.retry_attempt) out.retry_attempt = job.retry_attempt;
  if (job.retry_after) out.retry_after = job.retry_after;
  if (job.started_at) out.started_at = job.started_at;
  if (job.finished_at) out.finished_at = job.finished_at;
  if (job.target_lock) {
    const lock = {};
    if (job.target_lock.chat_id) lock.chat_id = job.target_lock.chat_id;
    if (job.target_lock.member) lock.member = job.target_lock.member;
    if (job.target_lock.turn) lock.turn = job.target_lock.turn;
    if (job.target_lock.type) lock.type = job.target_lock.type;
    if (Object.keys(lock).length > 0) out.target_lock = lock;
  }
  return out;
}

export function actionDto(action) {
  const out = {
    id: action.id,
    owner: { ...action.owner },
    type: action.type,
    payload: cloneJson(action.payload),
    state: action.state,
    seq: action.seq,
    job_id: action.job_id ?? '',
    created_at: action.created_at,
    updated_at: action.updated_at,
    revision: action.revision,
  };
  if (action.idempotency_key) out.idempotency_key = action.idempotency_key;
  if (action.body_hash) out.body_hash = action.body_hash;
  if (action.outcome && Object.keys(action.outcome).length > 0) out.outcome = cloneJson(action.outcome);
  if (action.terminal_at) out.terminal_at = action.terminal_at;
  return out;
}

export function getJobView(jobId) {
  const job = state.jobs[String(jobId ?? '').trim()];
  if (!job) throw new HttpError(410, 'job_lost', 'job not found');
  return jobDto(job);
}

function sameOwner(a, b) {
  return a.kind === b.kind && a.id === b.id;
}

function nonTerminalActions(owner) {
  return Object.values(state.actions)
    .filter((a) => sameOwner(a.owner, owner) && (a.state === 'queued' || a.state === 'running'))
    .sort((a, b) => a.seq - b.seq);
}

function maxSeqForOwner(owner) {
  let max = 0;
  for (const action of Object.values(state.actions)) {
    if (sameOwner(action.owner, owner) && action.seq > max) max = action.seq;
  }
  return max;
}

function bodyHashFor(owner, type, payload) {
  const canonical = stableStringify(payload);
  const input = `{"owner_kind":${JSON.stringify(owner.kind)},"owner_id":${JSON.stringify(owner.id)},"type":${JSON.stringify(type)},"payload":${canonical}}`;
  return createHash('sha256').update(input).digest('hex');
}

function analyzePayload(owner, type, payload) {
  const allowedTypes = ACTION_TYPES_BY_OWNER[owner.kind];
  if (!allowedTypes || !allowedTypes.has(type)) {
    throw badPayload('unknown action type', `action type "${type}" is not allowed for owner "${owner.kind}"`);
  }
  if (type === 'cancel') {
    rejectUnknown(payload, ['action_id'], 'invalid action payload');
    if (payload.action_id !== undefined && (typeof payload.action_id !== 'string' || payload.action_id === '')) {
      throw badPayload('invalid action payload', 'action_id must be a non-empty string');
    }
    return { kind: 'cancel', isCancel: true, textAction: false, priority: 0 };
  }
  if (owner.kind === 'chat') {
    switch (type) {
      case 'send': {
        rejectUnknown(payload, ['text'], 'invalid action payload');
        if (typeof payload.text !== 'string' || payload.text.trim() === '') {
          throw badPayload('invalid action payload', 'text is required');
        }
        if (Buffer.byteLength(payload.text, 'utf8') > MAX_ACTION_TEXT_BYTES) {
          throw badPayload('invalid action payload', 'text is too long');
        }
        return { kind: 'reply', priority: 0, textAction: true, lock: { chat_id: owner.id, type: 'text' } };
      }
      case 'regenerate': {
        const p = normalizeRegeneratePayload(payload);
        return { kind: 'regenerate', priority: 0, textAction: true, lock: { chat_id: owner.id, type: 'text' }, regenerate: p };
      }
      case 'continue':
        if (Object.keys(payload).length > 0) throw badPayload('invalid action payload', 'unexpected fields in continue payload');
        return { kind: 'continue', priority: 0, textAction: true, lock: { chat_id: owner.id, type: 'text' } };
      case 'party':
        rejectUnknown(payload, ['member_ids', 'world', 'after_row_id'], 'invalid action payload');
        if (payload.world && requireChat(owner.id).settings.values.chat_type !== 'party') {
          throw badPayload('invalid action payload', 'world: only in a party chat');
        }
        checkPartyMembers(requireChat(owner.id), payload.member_ids);
        return { kind: payload.member_ids || payload.world ? 'reply' : 'regenerate', priority: 0, textAction: true, lock: { chat_id: owner.id, type: 'text' } };
      case 'image': {
        const fields = validateImagePayload(payload);
        return {
          kind: 'image',
          priority: 2,
          textAction: false,
          lock: {
            chat_id: owner.id,
            ...(fields.variant_of ? { member: fields.variant_of } : {}),
            ...(fields.anchor_turn_id ? { turn: fields.anchor_turn_id } : {}),
            type: 'image',
          },
          image: fields,
        };
      }
      case 'draft':
        rejectUnknown(payload, ['text'], 'invalid action payload');
        if (payload.text !== undefined && typeof payload.text !== 'string') {
          throw badPayload('invalid action payload', 'text must be a string');
        }
        return {
          kind: 'draft',
          priority: 0,
          textAction: false,
          lock: { chat_id: owner.id, type: 'draft' },
          draft: { text: (payload.text ?? '').trim() },
        };
      case 'music':
        return musicSpec(owner, payload);
      case 'reword': {
        const rowId = typeof payload.row_id === 'string' ? payload.row_id.trim() : '';
        if (!rowId) throw badPayload('invalid action payload', 'row_id is required');
        return {
          kind: 'reword',
          priority: 0,
          textAction: false,
          lock: { chat_id: owner.id, turn: rowId, type: 'reword' },
          reword: { row_id: rowId, direction: String(payload.direction ?? '').trim() },
        };
      }
      case 'speech': {
        const rowId = typeof payload.row_id === 'string' ? payload.row_id.trim() : '';
        if (!rowId) throw badPayload('invalid action payload', 'row_id is required');
        return {
          kind: 'tts',
          priority: 1,
          textAction: false,
          lock: { chat_id: owner.id, turn: rowId, type: 'speech' },
          speech: { row_id: rowId },
        };
      }
      case 'image.regenerate': {
        rejectUnknown(payload, ['image_id', 'in_place', 'overrides'], 'invalid action payload');
        if (payload.in_place !== undefined && typeof payload.in_place !== 'boolean') {
          throw badPayload('invalid action payload', 'in_place must be a boolean');
        }
        if (typeof payload.image_id !== 'string' || payload.image_id.trim() === '') {
          throw badPayload('invalid action payload', 'image_id is required');
        }
        const overrides = payload.overrides === undefined ? {} : payload.overrides;
        if (!isPlainObject(overrides)) throw badPayload('invalid action payload', 'overrides must be a JSON object');
        const fields = validateImagePayload(overrides);
        if (payload.in_place && overrides.anchor_turn_id !== undefined) {
          throw badPayload('invalid action payload', 'an in_place regenerate keeps the anchor; overrides.anchor_turn_id is not allowed');
        }
        return {
          kind: 'image',
          priority: 2,
          textAction: false,
          lock: { chat_id: owner.id, member: payload.image_id.trim(), type: 'image' },
          imageRegenerate: { image_id: payload.image_id.trim(), in_place: payload.in_place === true, overrides, fields },
        };
      }
      default:
        throw badPayload('unknown action type', `action type "${type}" is not allowed for owner "chat"`);
    }
  }
  if (type === 'music.generate' && owner.kind !== 'character') return musicSpec(owner, payload);
  if (owner.kind === 'character' || owner.kind === 'universe') {
    if (type === 'image.generate') {
      const fields = validateImagePayload(payload);
      return {
        kind: 'entity_image',
        priority: 2,
        textAction: false,
        lock: { chat_id: `${owner.kind}:${owner.id}`, type: 'entity_image' },
        image: fields,
      };
    }
    throw badPayload('unknown action type', `action type "${type}" is not allowed for owner "${owner.kind}"`);
  }
  if (owner.kind === 'guided') {
    if (type === 'card') {
      const shapeErr = guidedPayloadShapeError(payload);
      if (shapeErr) throw badPayload('invalid action payload', shapeErr);
      // Server admission preflight: kind/brief/template/schema/connection/fit
      // run before any action row, guard, or idempotency-key write.
      prepareGuidedPrompt({
        payload,
        profileValues: mergeProfileValues(),
        connections: state.connections,
        apis: state.apis,
        mode: 'card',
      });
      return { kind: 'guided', priority: 1, textAction: false, lock: { type: 'guided' }, guided: cloneJson(payload) };
    }
    if (type === 'speech.preview') {
      rejectUnknown(payload, ['connection_id', 'voice', 'text'], 'invalid action payload');
      const text = (key) => {
        if (payload[key] !== undefined && typeof payload[key] !== 'string') throw badPayload('invalid action payload', `${key} must be a string`);
        return String(payload[key] ?? '').trim();
      };
      const preview = { connection_id: text('connection_id'), voice: text('voice'), text: text('text') };
      if (!preview.connection_id) throw badPayload('invalid action payload', 'connection_id is required');
      if ([...String(payload.text ?? '')].length > 300) throw badPayload('invalid action payload', 'text must be at most 300 characters');
      requireSpeechConnection(preview.connection_id);
      return { kind: 'tts', priority: 1, textAction: false, preview };
    }
    throw badPayload('unknown action type', `action type "${type}" is not allowed for owner "guided"`);
  }
  throw badPayload('invalid owner', `owner kind "${owner.kind}" is not allowed`);
}

function rejectUnknown(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw badPayload(label, `unknown field "${key}"`);
    }
  }
}

function normalizeRegeneratePayload(payload) {
  rejectUnknown(payload, ['keepThrough', 'stages', 'direction', 'row_id'], 'invalid action payload');
  if (payload.row_id !== undefined && (typeof payload.row_id !== 'string' || Object.keys(payload).length > 1)) {
    throw badPayload('invalid action payload', 'row_id takes no other fields');
  }
  if (payload.keepThrough !== undefined && typeof payload.keepThrough !== 'string') {
    throw badPayload('invalid action payload', 'keepThrough must be a string');
  }
  if (payload.direction !== undefined && typeof payload.direction !== 'string') {
    throw badPayload('invalid action payload', 'direction must be a string');
  }
  const stages = [];
  if (payload.stages !== undefined) {
    if (!Array.isArray(payload.stages)) throw badPayload('invalid action payload', 'stages must be an array');
    payload.stages.forEach((raw, index) => {
      if (!isPlainObject(raw)) throw badPayload('invalid action payload', `stages[${index}] must be an object`);
      rejectUnknown(raw, ['stage', 'kind', 'role', 'author', 'member_id', 'origin', 'meta'], 'invalid action payload');
      if (typeof raw.stage !== 'string' || raw.stage.trim() === '') {
        throw badPayload('invalid action payload', `stages[${index}].stage is required`);
      }
      if (raw.role !== undefined && !STAGE_ROLES.has(raw.role)) {
        throw badPayload('invalid action payload', `stages[${index}].role is not allowed`);
      }
      if (raw.origin !== undefined && !STAGE_ORIGINS.has(raw.origin)) {
        throw badPayload('invalid action payload', `stages[${index}].origin is not allowed`);
      }
      if (raw.meta !== undefined) {
        if (!isPlainObject(raw.meta)) throw badPayload('invalid action payload', `stages[${index}].meta must be an object`);
        rejectUnknown(raw.meta, ['phase', 'job_id'], 'invalid action payload');
        if (raw.meta.phase !== undefined && !STAGE_PHASES.has(raw.meta.phase)) {
          throw badPayload('invalid action payload', `stages[${index}].meta.phase is not allowed`);
        }
      }
      stages.push(cloneJson(raw));
    });
  }
  return { keepThrough: payload.keepThrough ? payload.keepThrough.trim() : '', stages };
}

function validateImagePayload(payload) {
  rejectUnknown(
    payload,
    [
      'mode',
      'prompt',
      'negative',
      'focus',
      'width',
      'height',
      'seed',
      'steps',
      'cfg',
      'connection_id',
      'anchor_turn_id',
      'variant_of',
      'without_avatars',
      'tags',
    ],
    'invalid action payload',
  );
  const fields = {};
  if (Array.isArray(payload.tags)) fields.tags = payload.tags.map(String);
  if (payload.mode !== undefined && payload.mode !== null) {
    if (typeof payload.mode !== 'string' || !IMAGE_MODES.has(payload.mode)) {
      throw badPayload('invalid action payload', 'mode must be scene, focus, or raw');
    }
    fields.mode = payload.mode;
  }
  for (const key of ['prompt', 'negative', 'focus', 'connection_id', 'anchor_turn_id', 'variant_of']) {
    if (payload[key] !== undefined && payload[key] !== null && typeof payload[key] !== 'string') {
      throw badPayload('invalid action payload', `${key} must be a string`);
    }
    if (typeof payload[key] === 'string') fields[key] = payload[key];
  }
  for (const key of ['width', 'height', 'seed', 'steps']) {
    if (payload[key] !== undefined && payload[key] !== null) {
      if (!Number.isInteger(payload[key]) || payload[key] < 0) {
        throw badPayload('invalid action payload', `${key} must be non-negative`);
      }
      fields[key] = payload[key];
    }
  }
  if (payload.cfg !== undefined && payload.cfg !== null) {
    if (typeof payload.cfg !== 'number' || !Number.isFinite(payload.cfg) || payload.cfg < 0) {
      throw badPayload('invalid action payload', 'cfg must be non-negative');
    }
    fields.cfg = payload.cfg;
  }
  const mode = fields.mode ?? 'scene';
  if (mode === 'raw' && (!fields.prompt || !fields.prompt.trim())) {
    throw badPayload('invalid action payload', 'raw mode requires a prompt');
  }
  return fields;
}

// Deterministic fixture triggers embedded in a guided brief (never produced by
// normal UI briefs) so UI/browser smoke can exercise diagnostics and cancel.
const GUIDED_MARKERS = {
  malformed: '__guided_invalid_malformed__',
  truncated: '__guided_invalid_truncated__',
  validation: '__guided_invalid_validation__',
  providerError: '__guided_provider_error__',
  slow: '__guided_slow__',
};

function guidedRawTail(raw) {
  const runes = Array.from(String(raw ?? ''));
  return runes.length <= 2048 ? runes.join('') : runes.slice(-2048).join('');
}

function guidedInvalidDetails(kind, reason, fields) {
  const details = {
    kind,
    reason,
    message: fields.message,
    raw_tail: guidedRawTail(fields.raw),
    finish_reason: fields.finishReason,
    response_id: fields.responseId,
    truncated: fields.truncated === true,
  };
  if (fields.truncated === true) details.truncation_cause = fields.truncationCause || 'unbalanced';
  if (Array.isArray(fields.validationErrors) && fields.validationErrors.length > 0) {
    details.validation_errors = fields.validationErrors.map((item) => ({
      path: String(item.path ?? ''),
      message: String(item.message ?? ''),
    }));
  }
  return details;
}

function guidedInvalidError(kind, reason, fields) {
  return new HttpError(
    422,
    'guided_invalid',
    'guided output is invalid',
    guidedInvalidDetails(kind, reason, fields),
  );
}

/** Like the server: what the model wrote arrives switched on. */
function guidedSwitchOn(artifact) {
  for (const set of [...(artifact.instructions ?? []), ...(artifact.post_instructions ?? [])]) {
    set.default_toggle ??= true;
  }
}

function guidedArtifactFor(kind, brief) {
  const briefText = String(brief ?? '').trim();
  const label = briefText.slice(0, 80) || 'Generated Artifact';
  if (kind === 'universe') {
    return {
      name: label,
      note: 'Generated mock universe',
      tags: ['generated', 'mock', 'guided'],
      instructions: [
        { name: 'setting', instructions: 'Ground every reply in the setting from the brief.' },
        {
          name: 'voice',
          instructions: 'Tell the scene clearly and play everyone in it.',
          scope: ['user', 'universe', 'narrative'],
        },
      ],
      post_instructions: [
        { name: 'guardrails', instructions: 'Never decide actions, thoughts, or dialogue for the user.' },
      ],
    };
  }
  if (kind === 'scenario') {
    return {
      name: label,
      note: 'Generated mock scenario',
      instruction: 'Establish the situation from the brief with clear stakes and sensory detail.',
      post_instruction: 'Keep the scenario overlay focused and never advance past the user.',
      image_style: 'painterly',
    };
  }
  if (kind === 'greeting') {
    return { greetings: ['An opening scene drawn from the brief.', 'A second entry angle into the scene.'] };
  }
  if (kind === 'character') {
    return {
      name: label,
      note: 'Generated mock character',
      tags: ['generated', 'mock', 'guided'],
      persona: false,
      appearance: 'Weathered traveler in a patched grey coat.',
      personality: 'Practical and observant.',
      example: '"Let us see what the day brings."',
      description: 'A reusable character generated from the brief.',
    };
  }
  if (kind === 'lorebook') {
    return {
      name: label,
      tags: ['generated', 'mock', 'guided'],
      entries: [
        {
          key: 'Harbor Guild',
          spec: {
            description: 'The Harbor Guild decides which ships may dock and takes a tenth of every cargo.',
            match: { keyword: { list: ['Harbor Guild', 'harbormaster'] } },
          },
        },
        {
          key: 'The tides',
          spec: { description: 'The tide turns twice a night and floods the lower quay.', match: { keyword: { list: [] } } },
        },
      ],
    };
  }
  if (kind === 'lore_entry') {
    return {
      key: 'Harbor Guild',
      spec: {
        description: 'The Harbor Guild decides which ships may dock.',
        match: { keyword: { list: ['Harbor Guild', 'harbormaster'] } },
      },
    };
  }
  if (kind === 'music') {
    const count = Number(/^Number of tracks: (\d+)$/m.exec(briefText)?.[1] ?? 1);
    const moods = (/^Moods: (.+)$/m.exec(briefText)?.[1] ?? 'calm').split(', ');
    return {
      tracks: Array.from({ length: count }, (_, i) => ({
        name: `Mock track ${i + 1}`,
        moods: [moods[i % moods.length]],
        prompt: `${moods[i % moods.length]}, soft lute and flute, ${70 + i * 5} bpm, background music, instrumental`,
      })),
    };
  }
  return { name: label };
}

function mergeProfileValues() {
  const merge = (a, b) => {
    if (!isPlainObject(a) || !isPlainObject(b)) return a;
    const out = cloneJson(a);
    for (const [k, v] of Object.entries(b)) {
      if (isPlainObject(v) && isPlainObject(out[k])) out[k] = merge(out[k], v);
      else out[k] = cloneJson(v);
    }
    return out;
  };
  return merge(state.defaultsValues ?? {}, state.profile?.values ?? {});
}

function requireSpeechConnection(id) {
  const conn = state.connections.find((c) => c.id === id);
  if (!conn) throw new HttpError(404, 'not_found', 'connection not found');
  if (conn.type !== 'tts') throw new HttpError(400, 'validation', 'invalid connection type');
  return conn;
}

const recentPreviews = [];

export function findSpeechPreview(id) {
  return recentPreviews.find((item) => item.id === id);
}

/** Says one short text; every preview is a call of its own. */
function runSpeechPreviewJob(job, action, spec) {
  scheduleStep(job, 15, () => {
    jobEmit(job, 'start', startPayload(job, action, { operation: 'tts', stages: [] }));
    const row = {
      id: allocId('preview'),
      ...spec.preview,
      text: spec.preview.text || 'Hello. This is how I sound when I read your story aloud.',
      mime: 'audio/wav',
    };
    recentPreviews.push(row);
    recentPreviews.splice(0, recentPreviews.length - 8);
    jobEmit(job, 'artifact', { kind: 'audio_preview', row });
    jobDone(job, { audio_id: row.id });
  });
}

/** Checks a speech action and returns what it needs, as the server does. */
function validateSpeechAdmission(chatId, spec) {
  const chat = requireChat(chatId);
  const own = String(chat.settings?.values?.['speech.connection_id'] ?? '').trim();
  const id = own || String(mergeProfileValues().speech?.connection_id ?? '').trim();
  if (!id) throw new HttpError(400, 'not_configured', 'speech connection is not configured');
  const conn = requireSpeechConnection(id);
  const row = findRow(chat, spec.speech.row_id);
  if (!row) throw new HttpError(404, 'not_found', 'chat row not found');
  return { chat, conn, row };
}

/** Announces one part per line of the row; a repeated part keeps its id. */
function runSpeechJob(job, action, spec) {
  const { chat, conn, row } = validateSpeechAdmission(job.owner.id, spec);
  const voice = String(conn.options?.voice ?? '');
  const texts = String(row.text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  scheduleStep(job, 15, () => {
    jobEmit(job, 'start', startPayload(job, action, { operation: 'speech', stages: [] }));
    chat._audio ??= [];
    texts.forEach((text, part) => {
      let audio = chat._audio.find((item) => item.row_id === row.id && item.text === text);
      if (!audio) {
        audio = { id: allocId('audio'), row_id: row.id, text, voice, mime: 'audio/wav' };
        chat._audio.push(audio);
      }
      jobEmit(job, 'artifact', { kind: 'audio', row: { ...audio, part, parts: texts.length } });
    });
    jobDone(job, { row_id: row.id, parts: texts.length });
  });
}

/** Announces a draft of the user's next message; no row is written. */
function runDraftJob(job, action, spec) {
  scheduleStep(job, 15, () => {
    jobEmit(job, 'start', startPayload(job, action, { operation: 'draft', stages: [] }));
    scheduleStep(job, 400, () => {
      if (job.cancelRequested) return;
      const text = spec.draft.text
        ? `I take a slow breath. "${spec.draft.text}," I say, and wait for an answer.`
        : 'I step closer and look around. "What happened here?"';
      jobEmit(job, 'artifact', { kind: 'draft', row: { text } });
      jobDone(job, {});
    });
  });
}

/** Writes a reply in other words; the old text stays a swipe. */
function runRewordJob(job, action, spec) {
  scheduleStep(job, 15, () => {
    jobEmit(job, 'start', startPayload(job, action, { operation: 'reword', stages: [], rewrite_row_id: spec.reword.row_id }));
    scheduleStep(job, 400, () => {
      if (job.cancelRequested) return;
      const chat = requireChat(job.owner.id);
      const row = findRow(chat, spec.reword.row_id);
      if (!row) return failJob(job, new HttpError(404, 'not_found', 'reply not found'));
      const text = `Reworded${spec.reword.direction ? ` (${spec.reword.direction})` : ''}: ${row.text}`;
      row.variants = [...(row.variants?.length ? row.variants : [row.text]), text];
      row.variant_index = row.variants.length - 1;
      row.text = text;
      row.updated_at = tick();
      row.revision += 1;
      touchChat(chat);
      jobEmit(job, 'commit', { rows: [eventRow(row)] });
      jobDone(job, { row_id: row.id });
    });
  });
}

function validateImageAdmission(owner, type, spec) {
  if (type === 'image' || type === 'image.generate') {
    const chatConnId = resolveImageConnectionId(spec.image, owner.kind === 'chat' ? owner.id : null);
    if (chatConnId && !state.connections.some((c) => c.id === chatConnId)) {
      throw new HttpError(404, 'not_found', 'connection not found');
    }
    if (!chatConnId) throw new HttpError(400, 'not_configured', 'image connection is not configured');
    if (owner.kind === 'chat') {
      const chat = requireChat(owner.id);
      const anchor = spec.image.anchor_turn_id?.trim();
      if (anchor) {
        const row = findRow(chat, anchor);
        if (!row) throw new HttpError(404, 'not_found', 'chat row not found');
        if (!isBoundaryRow(row)) throw new HttpError(400, 'validation', 'invalid boundary row', { detail: 'row is not a turn boundary' });
      }
      const variant = spec.image.variant_of?.trim();
      if (variant) {
        if (!chat.images.some((img) => img.id === variant)) {
          throw new HttpError(404, 'not_found', 'image not found');
        }
      }
    }
    if (owner.kind === 'character') {
      if (!state.characters.some((c) => c.id === owner.id)) {
        throw new HttpError(404, 'not_found', 'character not found');
      }
    }
    if (owner.kind === 'universe') {
      const [cardId, key] = owner.id.split('.');
      const card = state.universes.find((u) => u.id === cardId);
      if (!card || (key !== undefined && !(card.data?.characters ?? []).some((row) => row.key === key))) {
        throw new HttpError(404, 'not_found', 'universe not found');
      }
    }
  }
  if (type === 'image.regenerate') {
    const chat = requireChat(owner.id);
    const source = chat.images.find((img) => img.id === spec.imageRegenerate.image_id);
    if (!source) throw new HttpError(404, 'not_found', 'image not found');
    const ov = spec.imageRegenerate.overrides;
    const connId = resolveImageConnectionId(ov, owner.id);
    if (!connId || !state.connections.some((c) => c.id === connId)) {
      throw new HttpError(404, 'not_found', 'connection not found');
    }
    if (ov.anchor_turn_id !== undefined && ov.anchor_turn_id !== null && ov.anchor_turn_id !== '') {
      const row = findRow(chat, String(ov.anchor_turn_id));
      if (!row) throw new HttpError(404, 'not_found', 'chat row not found');
      if (!isBoundaryRow(row)) throw new HttpError(400, 'validation', 'invalid boundary row', { detail: 'row is not a turn boundary' });
    }
  }
}

function resolveImageConnectionId(imagePayload, chatId) {
  if (imagePayload && typeof imagePayload.connection_id === 'string' && imagePayload.connection_id.trim()) {
    return imagePayload.connection_id.trim();
  }
  if (chatId) {
    const chat = state.chats[chatId];
    if (chat && typeof chat.settings?.values?.['image.connection_id'] === 'string' && chat.settings.values['image.connection_id'].trim()) {
      return chat.settings.values['image.connection_id'].trim();
    }
  }
  const values = mergeProfileValues();
  if (values.image && typeof values.image.connection_id === 'string' && values.image.connection_id.trim()) {
    return values.image.connection_id.trim();
  }
  return '';
}

function isTextActionType(type) {
  return TEXT_ACTION_TYPES.has(type);
}

function checkTextGuard(owner) {
  const active = nonTerminalActions(owner).filter((a) => laneOf(a) === 'main');
  if (active.length === 0) return;
  const textRows = active.filter((a) => isTextActionType(a.type));
  if (textRows.length === 0) return;
  const head = active[0];
  const liveRow = textRows[0];
  if (textRows.length === 1 && liveRow.id === head.id && liveRow._cancelApplied) return;
  const live = textRows.length > 1 && liveRow.id === head.id ? textRows[textRows.length - 1] : liveRow;
  throw new HttpError(
    409,
    'conflict',
    `chat has a live text action "${live.id}" (job "${live.job_id}")`,
    { action_id: live.id, job_id: live.job_id, kind: live.type },
  );
}

function checkTargetLockGuard(owner, lock) {
  if (!lock || Object.keys(lock).length === 0) return;
  for (const job of Object.values(state.jobs)) {
    if (job.state !== 'running' || !sameOwner(job.owner, owner)) continue;
    if (!job.target_lock) continue;
    if (JSON.stringify(job.target_lock) === JSON.stringify(lock)) {
      throw new HttpError(
        409,
        'conflict',
        `action target is locked by live action "${job.action_id}" (job "${job.id}")`,
        { action_id: job.action_id, job_id: job.id, kind: job.action_type },
      );
    }
  }
}

function queueLimits() {
  const values = mergeProfileValues();
  const generation = isPlainObject(values.generation) ? values.generation : {};
  return {
    maxChatJobs: Number.isInteger(generation.max_chat_jobs) && generation.max_chat_jobs > 0 ? generation.max_chat_jobs : 32,
    maxGlobalJobs: Number.isInteger(generation.max_global_jobs) && generation.max_global_jobs > 0 ? generation.max_global_jobs : 32,
  };
}

export function parseLastEventIdHeader(req) {
  const raw = req.headers['last-event-id'];
  if (raw === undefined) return 0;
  const text = String(Array.isArray(raw) ? raw[0] : raw).trim();
  if (text === '') return 0;
  if (!/^\d+$/.test(text)) {
    throw new HttpError(400, 'validation', 'invalid last event id', {
      detail: 'Last-Event-ID must be a non-negative integer',
    });
  }
  return Number.parseInt(text, 10);
}

function acceptsEventStream(req) {
  const raw = req.headers.accept;
  if (!raw) return false;
  const values = Array.isArray(raw) ? raw : [raw];
  return values.some((v) => String(v).toLowerCase().includes('text/event-stream'));
}

// --- Job event/state machinery ------------------------------------------------

function isTerminalStageState(state) {
  return state === 'done' || state === 'remove' || state === 'error';
}

function ensureStage(job, stage) {
  let st = job.stageMap.get(stage);
  if (!st) {
    st = {
      stage,
      // Server stageRollup zero value before any stage event is "".
      state: '',
      error: '',
      code: '',
      provisional: '',
      reasoning: '',
      deltaSeq: 0,
      reasoningSeq: 0,
    };
    job.stageMap.set(stage, st);
    job.stageOrder.push(stage);
  }
  return st;
}

function appendRollup(job, event, payload) {
  switch (event) {
    case 'start':
      if (payload.operation === 'send') job.message_id = payload.boundary_id;
      for (const spec of payload.stages ?? []) ensureStage(job, spec.stage);
      break;
    case 'commit':
      for (const row of payload.rows ?? []) {
        if (!row || typeof row.id !== 'string' || row.id === '') continue;
        if (!job.committedMap.has(row.id)) job.committedOrder.push(row.id);
        job.committedMap.set(row.id, cloneJson(row));
      }
      // Reasoning is cleared on commit alongside provisional text.
      if (payload.stage) {
        const st = ensureStage(job, payload.stage);
        st.provisional = '';
        st.reasoning = '';
      }
      break;
    case 'delta': {
      const st = ensureStage(job, payload.stage);
      st.provisional += payload.text ?? '';
      if (typeof payload.sequence === 'number') st.deltaSeq = Math.max(st.deltaSeq, payload.sequence);
      break;
    }
    case 'reasoning': {
      const st = ensureStage(job, payload.stage);
      st.reasoning += payload.text ?? '';
      if (typeof payload.sequence === 'number') {
        st.reasoningSeq = Math.max(st.reasoningSeq, payload.sequence);
      }
      break;
    }
    case 'retract': {
      const st = ensureStage(job, payload.stage);
      const chars = [...st.provisional];
      const runes = Math.max(0, Math.floor(payload.runes ?? 0));
      st.provisional = chars.slice(0, Math.max(0, chars.length - runes)).join('');
      break;
    }
    case 'throttled': {
      job.retry_attempt = payload.attempt ?? 0;
      job.retry_after = payload.retry_after ?? 0;
      break;
    }
    case 'stage': {
      const st = ensureStage(job, payload.stage);
      st.state = payload.state;
      if (payload.state === 'error') {
        st.error = payload.error ?? '';
        st.code = payload.code ?? '';
      } else {
        st.error = '';
        st.code = '';
      }
      if (isTerminalStageState(payload.state)) {
        st.provisional = '';
        st.reasoning = '';
      }
      break;
    }
    case 'artifact':
      job.artifacts.push({ kind: payload.kind, row: cloneJson(payload.row) });
      break;
    default:
      break;
  }
}

function buildSnapshot(job) {
  const out = {
    job_id: job.id,
    state: job.state,
    last_seq: job.last_seq,
    stages: job.stageOrder.map((name) => {
      const st = job.stageMap.get(name);
      const item = { stage: st.stage, state: st.state };
      if (st.error) item.error = st.error;
      if (st.code) item.code = st.code;
      return item;
    }),
  };
  if (job.extend_row_id) out.extend_row_id = job.extend_row_id;
  if (job.rewrite_row_id) out.rewrite_row_id = job.rewrite_row_id;
  if (job.message_id) out.message_id = job.message_id;
  const provisional = {};
  const reasoning = {};
  for (const name of job.stageOrder) {
    const st = job.stageMap.get(name);
    if (isTerminalStageState(st.state)) continue;
    if (st.provisional) provisional[name] = st.provisional;
    if (st.reasoning) reasoning[name] = st.reasoning;
  }
  if (Object.keys(provisional).length > 0) out.provisional = provisional;
  if (Object.keys(reasoning).length > 0) out.reasoning = reasoning;
  if (job.committedOrder.length > 0) {
    out.committed_rows = job.committedOrder.map((id) => cloneJson(job.committedMap.get(id)));
  }
  if (job.artifacts.length > 0) out.artifacts = cloneJson(job.artifacts);
  if (job.outcome && Object.keys(job.outcome).length > 0) out.outcome = cloneJson(job.outcome);
  if (job.error) out.error = job.error;
  if (job.code) out.code = job.code;
  return out;
}

function cleanupJobSubscriber(job, sub) {
  job.subscribers.delete(sub);
  if (sub.heartbeat) {
    clearInterval(sub.heartbeat);
    sub.heartbeat = null;
  }
}

function endAllJobSubscribers(job) {
  for (const sub of [...job.subscribers]) {
    cleanupJobSubscriber(job, sub);
    try {
      if (sub.res && !sub.res.writableEnded && !sub.res.destroyed) sub.res.end();
    } catch {
      // ignore closed sockets
    }
  }
}

function broadcastJobEvent(job, entry) {
  for (const sub of [...job.subscribers]) {
    if (entry.seq > sub.cursor) {
      if (writeSseFrame(sub.res, entry.seq, entry.event, entry.data)) sub.cursor = entry.seq;
      else cleanupJobSubscriber(job, sub);
    }
  }
}

// Mirrors httpapi.pumpEventSource failure after headers: two error frames with
// monotonic ids and identical payload, then the transport ends; the job keeps
// running independently of the transport.
function emitTransportFailure(job) {
  const failure = { error: 'event stream failed', code: 'internal' };
  for (const sub of [...job.subscribers]) {
    const next = job.last_seq + 1;
    const wrote = writeSseFrame(sub.res, next, 'error', failure);
    if (wrote) writeSseFrame(sub.res, next + 1, 'error', failure);
    cleanupJobSubscriber(job, sub);
    try {
      if (sub.res && !sub.res.writableEnded && !sub.res.destroyed) sub.res.end();
    } catch {
      // ignore closed sockets
    }
  }
}

function jobEmit(job, event, payload) {
  if (job.state !== 'running') return;
  const seq = job.last_seq + 1;
  job.last_seq = seq;
  const entry = { seq, event, data: cloneJson(payload) };
  job.events.push(entry);
  appendRollup(job, event, entry.data);
  job.updated_at = tick();
  broadcastJobEvent(job, entry);
}

function jobTerminal(job, terminalState, eventName, data, outcome, error, code) {
  if (job.terminal_emitted) return;
  job.terminal_emitted = true;
  for (const timer of job.timers) clearTimeout(timer);
  job.timers.clear();
  if (job.cancelTimer) {
    clearTimeout(job.cancelTimer);
    job.cancelTimer = null;
  }
  const seq = job.last_seq + 1;
  job.last_seq = seq;
  const entry = { seq, event: eventName, data: cloneJson(data) };
  job.events.push(entry);
  streamControl.parked.delete(job.id);
  job.terminal_seq = seq;
  job.terminal_event = eventName;
  job.terminal_data = cloneJson(data);
  job.state = terminalState;
  job.outcome = { ...cloneJson(outcome ?? {}), ...(job.message_id ? { message_id: job.message_id } : {}) };
  job.error = error || '';
  job.code = code || '';
  job.updated_at = tick();
  job.finished_at = job.updated_at;
  const action = state.actions[job.action_id];
  if (action) {
    action.state = terminalState;
    action.outcome = cloneJson(job.outcome);
    action.updated_at = job.updated_at;
    action.terminal_at = job.updated_at;
    action.revision += 1;
    delete action._cancelApplied;
  }
  broadcastJobEvent(job, entry);
  endAllJobSubscribers(job);
  scheduleOwner(job.owner);
}

function jobDone(job, outcome) {
  const out = cloneJson(outcome ?? {});
  const payload = { job_id: job.id };
  if (Object.keys(out).length > 0) payload.outcome = out;
  jobTerminal(job, 'done', 'job_done', payload, out, '', '');
}

function failJob(job, err) {
  if (job.state !== 'running') return;
  let code = 'internal';
  let message = 'internal error';
  let details;
  if (err instanceof HttpError) {
    code = err.code;
    message = err.message;
    if (isPlainObject(err.extras) && Object.keys(err.extras).length > 0) {
      details = cloneJson(err.extras);
    }
  } else if (err && typeof err === 'object') {
    if (typeof err.code === 'string') code = err.code;
    if (typeof err.message === 'string' && err.message) message = err.message;
  }
  const rt = job.runtime ?? {};
  if (rt.stageStarted) {
    jobEmit(job, 'stage', { stage: rt.stageName ?? 'main', state: 'error', error: message, code });
  }
  const outcome = { code, error: message };
  if (details !== undefined) outcome.details = details;
  const terminalData = { job_id: job.id, error: message, code };
  if (details !== undefined) terminalData.details = details;
  jobTerminal(job, 'error', 'error', terminalData, outcome, message, code);
}

function scheduleStep(job, delay, fn) {
  const timer = setTimeout(() => {
    job.timers.delete(timer);
    if (job.state !== 'running' || job.cancelRequested) return;
    try {
      fn();
    } catch (err) {
      failJob(job, err);
    }
  }, delay);
  job.timers.add(timer);
  if (typeof timer.unref === 'function') timer.unref();
}

function splitChunks(text, count) {
  const tokens = String(text ?? '').match(/\S+\s*/g) ?? [];
  if (tokens.length === 0) return [];
  const n = Math.max(1, Math.min(count, tokens.length));
  const chunks = [];
  let index = 0;
  for (let i = 0; i < n; i += 1) {
    const take = Math.ceil((tokens.length - index) / (n - i));
    chunks.push(tokens.slice(index, index + take).join(''));
    index += take;
  }
  return chunks.filter((c) => c.length > 0);
}

const REPLY_TEXT =
  'Mara sets her cloth down and meets your gaze. "That is a heavier question than most travelers bring through the door," she says, "but the hearth remembers every bargain struck in front of it." She nods toward the shadowed corner where an old coat hangs untouched.';
const REGEN_TEXT =
  'Mara pauses, choosing her words with care. "The cellar keeps its secrets," she says, "but the silver key was never meant for the lock you see. Ask the traveler by the fire what he traded for his map."';
const CONTINUE_TEXT =
  'The fire pops and sends a thin ribbon of smoke toward the rafters. Outside, the rain eases to a steady hush, and somewhere in the room a chair creaks as someone leans closer to listen.';
const PARTY_TEXT =
  'Mara leans on the bar and says, "If you mean to go down there, take a lamp. The stairs have a way of moving in the dark."';
const WORLD_TEXT = 'A gust pushes the door open. Rain blows in, and the lamp by the stairs goes out.';
const PARTY_CHAT_TEXTS = [
  '"You came back wet and without the lamp," she says. "So either you lost it, or you left it with someone."',
  '"Left it," he admits. "There was a light below already. It moved when I did." He rubs his hands. "I did not stay to ask."',
  '"A light that follows you. Lovely." She pulls the ledger closer. "The last party that saw one signed out on the ninth and never signed back in."',
  '"Then we ask the one who sold them the map."',
];
const partyChatText = (chat) =>
  PARTY_CHAT_TEXTS[chat.rows.filter((row) => row.origin === 'party').length % PARTY_CHAT_TEXTS.length];
const PARTY_VERSION_TEXT = 'Mara shakes her head. "Not tonight. Ask me again when the lamps are lit."';
// Provisional per-stage reasoning text.
// Emitted before visible deltas as `reasoning` events and carried in running
// snapshots; never committed to rows, history, state, or search.
const REASONING_SEND_TEXT =
  'The traveller is asking about the silver key. Mara knows more than she says; keep the cellar mystery alive and let her answer sideways, ending on a hook toward the back room.';
const REASONING_REGEN_TEXT =
  'Rework Mara\'s answer so she deflects toward the old coat and the traveller by the fire, hinting the silver key was never meant for the visible lock.';
const REASONING_CONTINUE_TEXT =
  'Continue the quiet beat with sensory detail: the popping fire, the rain easing, and a small movement that raises the tension.';
const REASONING_PARTY_TEXT =
  'Have Mara respond in character with a practical warning about the stairs and the need for a lamp.';

function startPayload(job, action, fields) {
  const out = { job_id: job.id, action_id: action.id };
  if (job.owner.kind === 'chat' && job.owner.id) out.chat_id = job.owner.id;
  out.operation = fields.operation;
  if (job.work) out.work = job.work;
  out.stages = (fields.stages ?? []).map((s) => {
    const spec = { stage: s.stage };
    if (s.kind) spec.kind = s.kind;
    if (s.role) spec.role = s.role;
    if (s.author) spec.author = s.author;
    if (s.member_id) spec.member_id = s.member_id;
    if (s.origin) spec.origin = s.origin;
    spec.position = s.position;
    return spec;
  });
  if (fields.reserved && fields.reserved.length > 0) {
    out.reserved = fields.reserved.map((r) => ({
      stage: r.stage,
      row_id: r.row_id ?? '',
      member: r.member ?? '',
      position: r.position,
    }));
  }
  if (fields.boundary_id) out.boundary_id = fields.boundary_id;
  if (fields.boundary_position) out.boundary_position = fields.boundary_position;
  if (fields.primary_position) out.primary_position = fields.primary_position;
  if (fields.keep_through_row_id) out.keep_through_row_id = fields.keep_through_row_id;
  if (fields.tail_row_id) out.tail_row_id = fields.tail_row_id;
  if (fields.extend_row_id) out.extend_row_id = fields.extend_row_id;
  if (fields.rewrite_row_id) out.rewrite_row_id = fields.rewrite_row_id;
  return out;
}

function userAuthor(chat) {
  return chat.party?.user?.name?.trim() || 'The Traveller';
}

function applyPostDeltaScripts(job, rt, stage) {
  const script = rt.script;
  if (!script) return;
  // Scripted parity (mock-only): a retract removes up to `runes` trailing
  // provisional runes without replacement deltas; later deltas continue the
  // monotonic sequence and the commit row still carries the full planned text.
  if (script.retract && rt.retractApplied !== true && rt.deltaSeq >= script.retract.afterChunks) {
    rt.retractApplied = true;
    const st = job.stageMap.get(stage);
    const chars = [...(st?.provisional ?? '')];
    const actual = Math.min(script.retract.runes, chars.length);
    if (actual > 0) {
      jobEmit(job, 'retract', { stage, runes: actual });
      const received = [...rt.receivedText];
      rt.receivedText = received
        .slice(0, Math.max(0, received.length - Math.min(actual, received.length)))
        .join('');
    }
  }
  if (
    script.transportFailure &&
    rt.transportFailureApplied !== true &&
    rt.deltaSeq >= script.transportFailure.afterChunks
  ) {
    rt.transportFailureApplied = true;
    emitTransportFailure(job);
  }
}

/** Join a reply and its continuation like chat.joinContinuation. */
function joinContinuation(text, next) {
  const tail = next.trimEnd();
  const last = text.slice(-1);
  if (/\s/.test(last)) return text + tail.trimStart();
  if (/^\s/.test(tail)) return text + tail;
  if (`.!?"'*_~\`)]}>\u2026\u201d\u2019\u3002\uff01\uff1f\u300d\u300f`.includes(last)) return `${text}\n\n${tail}`;
  return /^[,.;:!?)\]}\u2026\u201d\u2019]/.test(tail) ? text + tail : `${text} ${tail}`;
}

/** Write a stage's text: into the reply it targets, or as a new row. */
function commitReply(chat, rt, text, jobId, phase) {
  if (rt.extendRow) return addVersion(chat, rt.extendRow, joinContinuation(rt.extendRow.text, text), jobId);
  if (rt.rewriteRow) return addVersion(chat, rt.rewriteRow, text, jobId);
  const row = addChatRow(chat, {
    position: rt.primaryPosition,
    parent: rt.parent ?? '',
    role: 'assistant',
    author: rt.author || 'Assistant',
    member_id: rt.memberId ?? '',
    text,
    origin: rt.origin ?? '',
    meta: { phase, job_id: jobId, asked: rt.asked === true },
  });
  adoptPriorVariants(row, rt.priorVariants);
  return row;
}

/** The text becomes a new selected variant of a committed reply. */
function addVersion(chat, row, text, jobId) {
  const variants = row.variants?.length ? [...row.variants] : [row.text];
  row.text = text;
  if (!variants.includes(row.text)) variants.push(row.text);
  row.variants = variants;
  row.variant_index = variants.indexOf(row.text);
  row.meta = { ...row.meta, job_id: jobId };
  row.updated_at = tick();
  row.revision += 1;
  chat.updated_at = row.updated_at;
  return row;
}

function runTextPlan(job, action, initial) {
  const chat = requireChat(job.owner.id);
  const rt = {
    stageName: 'main',
    stageStarted: false,
    mainCommitted: false,
    mainRow: null,
    receivedText: '',
    deltaSeq: 0,
    reasoningSeqs: {},
    outcome: {},
    ...initial,
    script: takeMockStreamScript(),
    throttleApplied: false,
    retractApplied: false,
    transportFailureApplied: false,
  };
  job.runtime = rt;
  const deliver = (text, stage, phase, chunks, reasoningText, onCommitted, last = true) => {
    rt.stageName = stage;
    rt.stagePhase = phase;
    // Provider throttle retries happen before visible deltas (possibly before
    // start; emitting after stage start is also pre-delta parity).
    if (rt.script?.throttled && rt.throttleApplied !== true) {
      rt.throttleApplied = true;
      const throttle = rt.script.throttled;
      jobEmit(job, 'throttled', {
        attempt: throttle.attempt,
        retry_after: throttle.retry_after,
        network: throttle.network,
      });
    }
    const parts = splitChunks(text, chunks);
    let index = 0;
    const stepDelta = () => {
      if (index >= parts.length) {
        scheduleStep(job, 15, () => {
          const row = commitReply(chat, rt, text, job.id, phase);
          rt.mainCommitted = true;
          rt.mainRow = row;
          rt.outcome.row_id = row.id;
          rt.outcome.turn_id = row.id;
          jobEmit(job, 'commit', { rows: [eventRow(row)], stage });
          jobEmit(job, 'stage', { stage, state: 'done' });
          if (onCommitted) onCommitted(row);
          if (last) jobDone(job, rt.outcome);
        });
        return;
      }
      const delay = index === 0 ? 15 : 25;
      const part = parts[index];
      index += 1;
      scheduleStep(job, delay, () => {
        rt.receivedText += part;
        rt.deltaSeq += 1;
        jobEmit(job, 'delta', { stage, sequence: rt.deltaSeq, text: part });
        applyPostDeltaScripts(job, rt, stage);
        continueOrHoldTextDelta(job, rt, stepDelta);
      });
    };
    // Provisional reasoning increments precede visible deltas (frozen stream
    // contract: reasoning event payload {stage, sequence, text}, per-stage
    // monotonic sequence independent of visible delta sequence).
    const reasoningParts = splitChunks(reasoningText, 4);
    let reasoningIndex = 0;
    const stepReasoning = () => {
      if (reasoningIndex >= reasoningParts.length) {
        stepDelta();
        return;
      }
      const part = reasoningParts[reasoningIndex];
      reasoningIndex += 1;
      const delay = reasoningIndex === 1 ? 15 : 20;
      scheduleStep(job, delay, () => {
        const seq = (rt.reasoningSeqs[stage] ?? 0) + 1;
        rt.reasoningSeqs[stage] = seq;
        jobEmit(job, 'reasoning', { stage, sequence: seq, text: part });
        stepReasoning();
      });
    };
    stepReasoning();
  };

  if (action.type === 'send') {
    scheduleStep(job, 15, () => {
      const boundaryPos = nextFreePosition(chat);
      const userRow = addChatRow(chat, {
        position: boundaryPos,
        role: 'user',
        author: userAuthor(chat),
        text: action.payload.text,
        origin: '',
        meta: {},
      });
      job.turn_id = userRow.id;
      rt.userRow = userRow;
      rt.parent = userRow.id;
      rt.primaryPosition = boundaryPos + 1000;
      rt.stageStarted = true;
      if (chat.settings.values.chat_type === 'party') {
        // Nobody answers by itself: the client asks who is next.
        job.work = 'message';
        jobEmit(job, 'start', startPayload(job, action, {
          operation: 'send', stages: [], reserved: [], boundary_id: userRow.id, boundary_position: userRow.position,
          primary_position: rt.primaryPosition, tail_row_id: userRow.id,
        }));
        jobEmit(job, 'commit', { rows: [eventRow(userRow)] });
        jobDone(job, {});
        return;
      }
      const primary = rt.primaryPosition;
      jobEmit(
        job,
        'start',
        startPayload(job, action, {
          operation: 'send',
          stages: [{ stage: 'main', kind: 'primary', role: 'assistant', position: primary }],
          reserved: [{ stage: 'main', row_id: '', member: '', position: primary }],
          boundary_id: userRow.id,
          boundary_position: userRow.position,
          primary_position: primary,
          tail_row_id: userRow.id,
        }),
      );
      jobEmit(job, 'commit', { rows: [eventRow(userRow)] });
      jobEmit(job, 'stage', { stage: 'main', state: 'start' });
      deliver(REPLY_TEXT, 'main', 'reply', 6, REASONING_SEND_TEXT);
    });
    return;
  }

  if (action.type === 'continue') {
    scheduleStep(job, 15, () => {
      const rows = deriveChatRows(chat);
      if (rows.length === 0) {
        throw new HttpError(400, 'generate_required', 'nothing to continue');
      }
      let lastBoundary = -1;
      rows.forEach((row, i) => {
        if (isBoundaryRow(row)) lastBoundary = i;
      });
      if (lastBoundary === rows.length - 1) {
        throw new HttpError(400, 'generate_required', 'tail is empty or user-ended');
      }
      const lastRow = rows[rows.length - 1];
      if (lastRow.role === 'user') {
        throw new HttpError(400, 'generate_required', 'tail is user-ended');
      }
      const boundary = lastBoundary >= 0 ? rows[lastBoundary] : null;
      rt.parent = boundary ? boundary.id : '';
      // A primary reply tail is extended in place; any other tail gets a new row.
      const extends_ =
        lastRow.role === 'assistant' &&
        !lastRow.origin &&
        !lastRow.member_id &&
        ['', 'reply', 'continue'].includes(lastRow.meta?.phase ?? '') &&
        String(lastRow.text ?? '').trim() !== '';
      rt.extendRow = extends_ ? findRow(chat, lastRow.id) : null;
      job.extend_row_id = rt.extendRow?.id;
      rt.primaryPosition = extends_ ? lastRow.position : nextFreePosition(chat);
      rt.stageStarted = true;
      job.turn_id = boundary ? boundary.id : lastRow.id;
      jobEmit(
        job,
        'start',
        startPayload(job, action, {
          operation: 'continue',
          stages: [{ stage: 'main', kind: 'continue', role: 'assistant', position: rt.primaryPosition }],
          reserved: [{ stage: 'main', row_id: '', member: '', position: rt.primaryPosition }],
          boundary_id: boundary ? boundary.id : '',
          boundary_position: boundary ? boundary.position : 0,
          primary_position: rt.primaryPosition,
          keep_through_row_id: lastRow.id,
          tail_row_id: lastRow.id,
          extend_row_id: rt.extendRow?.id,
        }),
      );
      jobEmit(job, 'stage', { stage: 'main', state: 'start' });
      deliver(CONTINUE_TEXT, 'main', 'continue', 5, REASONING_CONTINUE_TEXT);
    });
    return;
  }

  if (action.type === 'regenerate' && action.payload.row_id) {
    scheduleStep(job, 15, () => {
      const rows = deriveChatRows(chat);
      const row = findRow(chat, action.payload.row_id);
      const member = (chat.party?.members ?? []).find((m) => m.id === row?.member_id);
      if (!row) throw new HttpError(404, 'not_found', 'chat row not found');
      if (row.origin !== 'party' || !member) {
        throw badPayload('invalid regenerate target', 'row_id is not the reply of one party member');
      }
      const boundary = rows.findLast(isBoundaryRow) ?? null;
      if (boundary && row.position < boundary.position) {
        throw badPayload('only the last turn can switch versions; branch the chat to use another one here', 'variant');
      }
      const stage = `party:${member.id}`;
      rt.rewriteRow = row;
      rt.stageName = stage;
      rt.stageStarted = true;
      rt.outcome.row_id = row.id;
      job.rewrite_row_id = row.id;
      job.turn_id = boundary ? boundary.id : row.id;
      jobEmit(job, 'start', startPayload(job, action, {
        operation: 'regenerate',
        stages: [{ stage, kind: 'party', role: 'assistant', author: member.name, member_id: member.id, origin: 'party', position: row.position }],
        reserved: [],
        boundary_id: boundary ? boundary.id : '',
        boundary_position: boundary ? boundary.position : 0,
        primary_position: row.position - 1000,
        tail_row_id: rows[rows.length - 1].id,
        rewrite_row_id: row.id,
      }));
      jobEmit(job, 'stage', { stage, state: 'start' });
      if (rt.script?.silent) {
        scheduleStep(job, 15, () => {
          rt.outcome.silent = [member.id];
          jobEmit(job, 'stage', { stage, state: 'remove' });
          jobDone(job, rt.outcome);
        });
        return;
      }
      deliver(PARTY_VERSION_TEXT, stage, 'party', 4, REASONING_PARTY_TEXT);
    });
    return;
  }

  if (action.type === 'regenerate') {
    scheduleStep(job, 15, () => {
      const p = action.payload;
      const rows = deriveChatRows(chat);
      if (rows.length === 0) throw new HttpError(400, 'validation', 'no turn boundary exists');
      let target = null;
      if (typeof p.keepThrough === 'string' && p.keepThrough.trim()) {
        target = rows.find((row) => row.id === p.keepThrough.trim()) ?? null;
        if (!target) throw new HttpError(404, 'not_found', 'chat row not found');
      } else {
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (isBoundaryRow(rows[i])) {
            target = rows[i];
            break;
          }
        }
        if (!target) throw new HttpError(400, 'validation', 'no turn boundary exists');
      }
      let boundary = null;
      let phase = 'reply';
      let parent = '';
      if (isBoundaryRow(target)) {
        boundary = target;
        parent = target.id;
        phase = 'reply';
      } else {
        // response row target
        boundary = rows.find((row) => row.id === target.parent) ?? null;
        parent = target.parent || '';
        phase = 'party';
      }
      // Delete rows after target.
      const targetIndex = rows.findIndex((row) => row.id === target.id);
      // Replies the user asked for stay with their turn; later turns go whole.
      const after = rows.slice(targetIndex + 1);
      const nextTurn = after.findIndex(isBoundaryRow);
      const turnEnd = nextTurn < 0 ? after.length : nextTurn;
      const deleted = after.filter((row, i) => i >= turnEnd || !row.meta?.asked);
      const kept = after.slice(0, turnEnd).find((row) => row.meta?.asked);
      rt.priorVariants = priorVariants(deleted);
      chat.rows = chat.rows.filter((row) => !deleted.some((d) => d.id === row.id));
      deriveChatRows(chat);
      let primaryPosition;
      if (boundary) {
        primaryPosition = target.position + 1000;
      } else {
        primaryPosition = nextFreePosition(chat);
      }
      if (kept && primaryPosition >= kept.position) {
        primaryPosition = Math.floor((target.position + kept.position) / 2);
      }
      rt.parent = parent;
      rt.primaryPosition = primaryPosition;
      rt.stageStarted = true;
      job.turn_id = boundary ? boundary.id : target.id;
      const stages = Array.isArray(p.stages) && p.stages.length > 0 ? p.stages : null;
      const mainPlan = stages?.find((s) => s.stage === 'main') ?? null;
      if (stages && !mainPlan) {
        // Party-only stage plans: generate each requested stage after target.
        const stage = stages[0];
        const stageName = stage.stage;
        rt.stageName = stageName;
        rt.author = stage.author || 'Assistant';
        rt.memberId = stage.member_id || '';
        rt.origin = stage.origin || 'party';
        jobEmit(
          job,
          'start',
          startPayload(job, action, {
            operation: 'regenerate',
            stages: [{ stage: stageName, kind: stage.kind || 'party', role: stage.role || 'assistant', author: rt.author, member_id: rt.memberId, origin: rt.origin, position: primaryPosition }],
            reserved: [],
            boundary_id: boundary ? boundary.id : '',
            boundary_position: boundary ? boundary.position : 0,
            primary_position: primaryPosition,
            keep_through_row_id: target.id,
            tail_row_id: target.id,
          }),
        );
        jobEmit(job, 'stage', { stage: stageName, state: 'start' });
        deliver(PARTY_TEXT, stageName, stage.meta?.phase || 'party', 4, REASONING_PARTY_TEXT);
        return;
      }
      jobEmit(
        job,
        'start',
        startPayload(job, action, {
          operation: 'regenerate',
          stages: [{ stage: 'main', kind: mainPlan?.kind || 'primary', role: mainPlan?.role || 'assistant', author: mainPlan?.author || '', position: primaryPosition }],
          reserved: [{ stage: 'main', row_id: '', member: mainPlan?.member_id || '', position: primaryPosition }],
          boundary_id: boundary ? boundary.id : '',
          boundary_position: boundary ? boundary.position : 0,
          primary_position: primaryPosition,
          keep_through_row_id: target.id,
          tail_row_id: target.id,
        }),
      );
      jobEmit(job, 'stage', { stage: 'main', state: 'start' });
      deliver(REGEN_TEXT, 'main', 'reply', 6, REASONING_REGEN_TEXT);
    });
    return;
  }

  if (action.type === 'party' && (action.payload.member_ids || action.payload.world)) {
    scheduleStep(job, 15, () => {
      const rows = deriveChatRows(chat);
      if (rows.length === 0) throw new HttpError(400, 'generate_required', 'there is nothing to reply to yet');
      const after = action.payload.after_row_id;
      if (after && rows.at(-1).id !== after) throw new HttpError(409, 'conflict', 'the chat went on after that message');
      const boundary = rows.findLast(isBoundaryRow) ?? null;
      const members = (action.payload.member_ids ?? []).map((id) => chat.party.members.find((m) => m.id === id));
      const first = nextFreePosition(chat);
      const stages = members.map((member, i) => ({
        stage: `party:${member.id}`, kind: 'party', role: 'assistant', author: member.name, member_id: member.id, origin: 'party', position: first + i * 1000,
      }));
      if (action.payload.world) {
        stages.push({ stage: 'universe:1', kind: 'universe', role: 'assistant', author: 'World', member_id: '', origin: 'universe', position: first });
      }
      rt.stageStarted = true;
      rt.asked = true;
      rt.origin = action.payload.world ? 'universe' : 'party';
      rt.parent = boundary ? boundary.id : '';
      job.turn_id = boundary ? boundary.id : rows[rows.length - 1].id;
      jobEmit(job, 'start', startPayload(job, action, {
        operation: 'party',
        stages,
        reserved: [],
        boundary_id: boundary ? boundary.id : '',
        boundary_position: boundary ? boundary.position : 0,
        primary_position: first - 1000,
        tail_row_id: rows[rows.length - 1].id,
      }));
      // Members reply in turn, as on a connection that takes one call at a time.
      const speak = (index) => {
        const stage = stages[index];
        rt.author = stage.author || 'Assistant';
        rt.memberId = stage.member_id;
        rt.primaryPosition = stage.position;
        rt.receivedText = '';
        rt.deltaSeq = 0;
        rt.mainCommitted = false;
        jobEmit(job, 'stage', { stage: stage.stage, state: 'start' });
        const last = index === stages.length - 1;
        // Scripted: every asked member answers with nothing.
        if (rt.script?.silent) {
          scheduleStep(job, 15, () => {
            (rt.outcome.silent ??= []).push(stage.member_id);
            jobEmit(job, 'stage', { stage: stage.stage, state: 'remove' });
            if (last) jobDone(job, rt.outcome);
            else speak(index + 1);
          });
          return;
        }
        const text = stage.kind === 'universe' ? WORLD_TEXT : chat.settings.values.chat_type === 'party' ? partyChatText(chat) : PARTY_TEXT;
        deliver(text, stage.stage, stage.kind, 4, REASONING_PARTY_TEXT, last ? undefined : () => speak(index + 1), last);
      };
      speak(0);
    });
    return;
  }

  if (action.type === 'party') {
    scheduleStep(job, 15, () => {
      const rows = deriveChatRows(chat);
      if (rows.length === 0) {
        throw new HttpError(400, 'generate_required', 'nothing to generate party after');
      }
      let lastBoundary = -1;
      rows.forEach((row, i) => {
        if (isBoundaryRow(row)) lastBoundary = i;
      });
      if (lastBoundary === rows.length - 1) {
        throw new HttpError(400, 'generate_required', 'no reply row to regenerate party after');
      }
      const boundary = lastBoundary >= 0 ? rows[lastBoundary] : null;
      const member = (chat.party?.members ?? []).find((m) => m.enabled) ?? {
        id: 'party:group',
        name: 'The Party',
      };
      const stageName = member.id.startsWith('party:') ? member.id : `party:${member.id}`;
      rt.stageName = stageName;
      rt.author = member.name || 'Assistant';
      rt.memberId = member.id.startsWith('party:') ? '' : member.id;
      rt.origin = 'party';
      rt.parent = boundary ? boundary.id : rows[rows.length - 1].parent ?? '';
      rt.primaryPosition = nextFreePosition(chat);
      rt.stageStarted = true;
      job.turn_id = boundary ? boundary.id : rows[rows.length - 1].id;
      jobEmit(
        job,
        'start',
        startPayload(job, action, {
          operation: 'regenerate',
          stages: [{ stage: stageName, kind: 'party', role: 'assistant', author: rt.author, member_id: rt.memberId, origin: 'party', position: rt.primaryPosition }],
          reserved: [],
          boundary_id: boundary ? boundary.id : '',
          boundary_position: boundary ? boundary.position : 0,
          primary_position: rt.primaryPosition,
        }),
      );
      jobEmit(job, 'stage', { stage: stageName, state: 'start' });
      deliver(PARTY_TEXT, stageName, 'party', 4, REASONING_PARTY_TEXT);
    });
    return;
  }

  scheduleStep(job, 15, () => {
    throw new HttpError(400, 'validation', `unsupported reply action type "${action.type}"`);
  });
}

function runImageJob(job, action, spec) {
  if (action.type === 'image.regenerate') {
    const chat = requireChat(job.owner.id);
    const regen = spec.imageRegenerate;
    const source = chat.images.find((img) => img.id === regen.image_id);
    if (!source) throw new HttpError(404, 'not_found', 'image not found');
    const ov = regen.overrides;
    const fields = regen.fields;
    const now = tick();
    const position = nextFreePosition(chat);
    const mode = fields.mode ?? source.origin ?? 'scene';
    const row = {
      id: allocId('img'),
      short_id: newShortId(chat.images, source.tags ?? []),
      tags: [...(source.tags ?? [])],
      position,
      anchor_turn_id:
        ov.anchor_turn_id !== undefined
          ? ov.anchor_turn_id || null
          : source.anchor_turn_id === undefined
            ? null
            : source.anchor_turn_id,
      variant_of: source.variant_of || source.id,
      status: 'queued',
      origin: mode,
      prompt: typeof ov.prompt === 'string' ? ov.prompt : source.prompt,
      negative: typeof ov.negative === 'string' ? ov.negative : source.negative,
      focus: typeof ov.focus === 'string' ? ov.focus : source.focus,
      width: fields.width || source.width,
      height: fields.height || source.height,
      seed: fields.seed !== undefined ? fields.seed : source.seed,
      steps: fields.steps || source.steps,
      cfg: fields.cfg !== undefined ? fields.cfg : source.cfg,
      provider: source.provider,
      model: source.model,
      mime: 'image/png',
      error: '',
      created_at: now,
      updated_at: now,
      revision: 1,
      _bytes: Buffer.from(makePngBuffer()),
    };
    if (mode === 'raw' && !String(row.prompt ?? '').trim()) {
      throw badPayload('invalid action payload', 'raw mode requires a prompt');
    }
    const conn = state.connections.find((c) => c.id === resolveImageConnectionId(ov, job.owner.id));
    if (conn) {
      row.provider = conn.api_id ? state.apis.find((a) => a.id === conn.api_id)?.protocol || conn.type : conn.type;
      row.model = conn.model || row.model;
    }
    if (regen.in_place) {
      // The row keeps its picture until the new one is ready, then switches once.
      job.image_id = source.id;
      job.phase = 'generating';
      scheduleStep(job, 15, () => {
        jobEmit(job, 'start', startPayload(job, action, { operation: 'image', stages: [] }));
        scheduleStep(job, 100, () => {
          const { id, position: kept, anchor_turn_id, variant_of, created_at, revision } = source;
          Object.assign(source, row, {
            id, position: kept, anchor_turn_id, variant_of, created_at,
            status: 'ready', updated_at: tick(), revision: revision + 1,
          });
          chat.updated_at = source.updated_at;
          jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(source) });
          jobDone(job, { image_id: source.id, status: 'ready' });
        });
      });
      return;
    }
    chat.images.push(row);
    chat.updated_at = now;
    job.image_id = row.id;
    job.phase = 'generating';
    scheduleStep(job, 15, () => {
      jobEmit(job, 'start', startPayload(job, action, { operation: 'image', stages: [] }));
      jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(row) });
      scheduleStep(job, 40, () => {
        row.status = 'generating';
        row.updated_at = tick();
        row.revision += 1;
        chat.updated_at = row.updated_at;
        jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(row) });
        scheduleStep(job, 60, () => {
          if (job.cancelRequested) return;
          row.status = 'ready';
          row.updated_at = tick();
          row.revision += 1;
          chat.updated_at = row.updated_at;
          jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(row) });
          scheduleStep(job, 10, () => {
            jobDone(job, { image_id: row.id, status: 'ready' });
          });
        });
      });
    });
    return;
  }
  const chat = requireChat(job.owner.id);
  const fields = spec.image ?? {};
  const mode = fields.mode ?? 'scene';
  const connectionId = resolveImageConnectionId(fields, job.owner.id);
  const conn = state.connections.find((c) => c.id === connectionId);
  const values = mergeProfileValues();
  const imageDefaults = values.image ?? {};
  let anchor = null;
  if (typeof fields.anchor_turn_id === 'string' && fields.anchor_turn_id.trim()) {
    anchor = fields.anchor_turn_id.trim();
  } else {
    const rows = deriveChatRows(chat);
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (isBoundaryRow(rows[i])) {
        anchor = rows[i].id;
        break;
      }
    }
  }
  let variantOf = '';
  if (typeof fields.variant_of === 'string' && fields.variant_of.trim()) {
    const source = chat.images.find((img) => img.id === fields.variant_of.trim());
    variantOf = source ? source.variant_of || source.id : fields.variant_of.trim();
  }
  const chatSettings = chat.settings?.values ?? {};
  const promptImage = isPlainObject(values.prompting?.image) ? values.prompting.image : {};
  const universe = state.universes.find((u) => u.id === String(chatSettings.universe_id ?? '').trim());
  const scenario = (universe?.data?.scenarios ?? []).find(
    (sc) => sc.name === String(chatSettings.scenario ?? '').trim(),
  );
  const style = [
    String(promptImage.style ?? '').trim(),
    String(scenario?.image_style ?? '').trim(),
    String(conn?.options?.style ?? '').trim(),
    String(chatSettings['image.style'] ?? '').trim(),
  ]
    .filter((layer) => layer !== '')
    .pop() ?? '';
  const basePrompt =
    typeof fields.prompt === 'string' && fields.prompt.trim()
      ? fields.prompt.trim()
      : `A scene for ${resolveUniverseDisplayName(chat)}: firelight, rain, and a hint of mystery`;
  const prompt = style ? `${basePrompt}, ${style}` : basePrompt;
  const now = tick();
  const row = {
    id: allocId('img'),
    short_id: newShortId(chat.images, fields.tags ?? []),
    tags: [...(fields.tags ?? [])],
    position: nextFreePosition(chat),
    anchor_turn_id: anchor,
    variant_of: variantOf,
    status: 'queued',
    origin: mode,
    prompt,
    negative: typeof fields.negative === 'string' ? fields.negative : '',
    focus: typeof fields.focus === 'string' ? fields.focus : String(promptImage.focus ?? ''),
    width: fields.width || Number(imageDefaults.width) || 512,
    height: fields.height || Number(imageDefaults.height) || 512,
    seed: fields.seed ?? 0,
    steps: fields.steps || Number(imageDefaults.steps) || 20,
    cfg: fields.cfg !== undefined ? fields.cfg : Number(imageDefaults.cfg) || 7,
    provider: conn ? state.apis.find((a) => a.id === conn.api_id)?.protocol || 'mock' : 'mock',
    model: conn?.model || 'mock-image',
    mime: 'image/png',
    error: '',
    created_at: now,
    updated_at: now,
    revision: 1,
    _bytes: Buffer.from(makePngBuffer()),
  };
  job.image_id = row.id;
  job.phase = 'generating';
  scheduleStep(job, 15, () => {
    chat.images.push(row);
    chat.updated_at = tick();
    jobEmit(job, 'start', startPayload(job, action, { operation: 'image', stages: [] }));
    jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(row) });
    scheduleStep(job, 40, () => {
      row.status = 'generating';
      row.updated_at = tick();
      row.revision += 1;
      chat.updated_at = row.updated_at;
      jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(row) });
      scheduleStep(job, 60, () => {
        if (job.cancelRequested) return;
        row.status = 'ready';
        row.updated_at = tick();
        row.revision += 1;
        chat.updated_at = row.updated_at;
        jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(row) });
        scheduleStep(job, 10, () => {
          jobDone(job, { image_id: row.id, status: 'ready' });
        });
      });
    });
  });
}

function resolveUniverseDisplayName(chat) {
  const universeId = chat.settings?.values?.universe_id;
  const card = state.universes.find((u) => u.id === universeId);
  return card?.display_name || card?.name || chat.name || 'the scene';
}

function runEntityImageJob(job, action, spec) {
  const isUniverse = job.owner.kind === 'universe';
  const entity = isUniverse
    ? state.universes.find((u) => u.id === job.owner.id.split('.')[0])
    : state.characters.find((c) => c.id === job.owner.id);
  if (!entity) {
    scheduleStep(job, 10, () => {
      throw new HttpError(404, 'not_found', isUniverse ? 'universe not found' : 'character not found');
    });
    return;
  }
  const fields = spec.image ?? {};
  const connectionId = resolveImageConnectionId(fields, null);
  const conn = state.connections.find((c) => c.id === connectionId);
  const name = entity.display_name || entity.name || (isUniverse ? 'the world' : 'the subject');
  const about = isUniverse
    ? entity.data?.scenarios?.[0]?.instruction || 'a world worth exploring'
    : entity.data?.description?.content || 'a memorable figure';
  const prompt =
    typeof fields.prompt === 'string' && fields.prompt.trim()
      ? fields.prompt.trim()
      : isUniverse
        ? `Illustration of ${name}: ${about}`
        : `Portrait of ${name}: ${about}`;
  const bytes = makePngBuffer();
  job.phase = 'generating';
  scheduleStep(job, 15, () => {
    jobEmit(job, 'start', startPayload(job, action, { operation: 'entity_image', stages: [] }));
    scheduleStep(job, 60, () => {
      if (job.cancelRequested) return;
      const now = tick();
      const asset = {
        id: allocId('ga'),
        mime: 'image/png',
        size_bytes: bytes.length,
        tags: ['generated', ...(fields.tags ?? [])],
        note: prompt.slice(0, 500),
        made: { prompt, model: conn?.model || 'mock-image' },
        created_at: now,
        updated_at: now,
        revision: 1,
        _bytes: Buffer.from(bytes),
      };
      const buckets = isUniverse ? state.media.universe : state.media.character;
      const bucket = (buckets[job.owner.id] ??= []);
      asset.short_id = newShortId(bucket, asset.tags);
      bucket.push(asset);
      job.image_id = asset.id;
      jobEmit(job, 'artifact', { kind: 'entity_image', row: entityMediaAssetDto(asset) });
      scheduleStep(job, 10, () => {
        jobDone(job, {
          asset_id: asset.id,
          entity_kind: job.owner.kind,
          entity_id: job.owner.id,
          prompt,
          status: 'ready',
          provider: conn ? state.apis.find((a) => a.id === conn.api_id)?.protocol || 'mock' : 'mock',
          model: conn?.model || 'mock-image',
        });
      });
    });
  });
}

function runGuidedJob(job, action, spec) {
  const p = spec.guided;
  const rawBrief = typeof p.brief === 'string' ? p.brief : '';
  const brief = rawBrief.trim();
  const responseId = `resp_${job.id}`;
  scheduleStep(job, 15, () => {
    // Execution runs the same Prepare preflight as admission (profile may
    // have changed since the action was accepted).
    const prepared = prepareGuidedPrompt({
      payload: p,
      profileValues: mergeProfileValues(),
      connections: state.connections,
      apis: state.apis,
      mode: 'card',
    });
    job.phase = 'generating';
    jobEmit(job, 'start', startPayload(job, action, { operation: 'guided', stages: [] }));
    const artifactKind = prepared.kind;
    if (rawBrief.includes(GUIDED_MARKERS.providerError)) {
      scheduleStep(job, 10, () => {
        throw new HttpError(502, 'upstream', 'provider request failed');
      });
      return;
    }
    const slowDelay = rawBrief.includes(GUIDED_MARKERS.slow) ? 500 : 40;
    if (rawBrief.includes(GUIDED_MARKERS.malformed)) {
      scheduleStep(job, slowDelay, () => {
        if (job.cancelRequested) return;
        throw guidedInvalidError(artifactKind, 'malformed', {
          message: 'guided output did not contain a JSON object',
          raw: 'this is not valid JSON',
          finishReason: 'stop',
          responseId,
          truncated: false,
        });
      });
      return;
    }
    if (rawBrief.includes(GUIDED_MARKERS.truncated)) {
      scheduleStep(job, slowDelay, () => {
        if (job.cancelRequested) return;
        throw guidedInvalidError(artifactKind, 'truncated', {
          message: 'guided output was truncated by the output cap',
          raw: '{"name": "Partial',
          finishReason: 'length',
          responseId,
          truncated: true,
          truncationCause: 'output_cap',
        });
      });
      return;
    }
    if (rawBrief.includes(GUIDED_MARKERS.validation)) {
      scheduleStep(job, slowDelay, () => {
        if (job.cancelRequested) return;
        const validationErrors = guidedArtifactFieldErrors(artifactKind, {}, prepared.schema);
        throw guidedInvalidError(artifactKind, 'validation_failed', {
          message: 'guided output did not match the kind contract',
          raw: '{}',
          finishReason: 'stop',
          responseId,
          truncated: false,
          validationErrors,
        });
      });
      return;
    }
    const artifact = guidedArtifactFor(artifactKind, brief);
    const artifactErr = guidedArtifactError(artifactKind, artifact, prepared.schema);
    scheduleStep(job, slowDelay, () => {
      if (job.cancelRequested) return;
      if (artifactErr) {
        const validationErrors = guidedArtifactFieldErrors(artifactKind, artifact, prepared.schema);
        throw guidedInvalidError(artifactKind, 'validation_failed', {
          message: 'guided output did not match the kind contract',
          raw: JSON.stringify(artifact),
          finishReason: 'stop',
          responseId,
          truncated: false,
          validationErrors,
        });
      }
      guidedSwitchOn(artifact);
      if (p.style) artifact.tags = [...artifact.tags, guidedStyles(artifactKind)[p.style].tag];
      const sources = (p.sources ?? [])
        .filter((source) => source.url)
        .map((source) => ({ url: source.url, ...(source.title ? { title: source.title } : {}) }));
      if (p.web_search) sources.push({ url: 'https://example.org/mock-search', title: 'Mock search result' });
      const row = { kind: artifactKind, artifact, ...(sources.length > 0 ? { sources } : {}) };
      jobEmit(job, 'artifact', { kind: 'guided', row });
      scheduleStep(job, 10, () => {
        if (job.cancelRequested) return;
        jobDone(job, {
          kind: artifactKind,
          response_id: responseId,
          finish_reason: 'stop',
        });
      });
    });
  });
}

/** The connection that makes a track: the one named, that of the chat, or the profile's. */
function musicConnection(owner, asked) {
  const id = asked || (owner.kind === 'chat' ? requireChat(owner.id).settings.values['music.connection_id'] : '') || mergeProfileValues().music?.connection_id;
  const conn = state.connections.find((one) => one.id === id);
  if (!conn) throw new HttpError(400, 'not_configured', 'no connection for music is chosen');
  return conn;
}

function musicSpec(owner, payload) {
  rejectUnknown(payload, ['prompt', 'words', 'name', 'moods', 'categories', 'seconds', 'connection_id', 'reply_row_id'], 'invalid action payload');
  if (!String(payload.prompt ?? '').trim() && !(payload.moods?.length > 0)) throw badPayload('invalid action payload', 'prompt or moods is required');
  musicConnection(owner, payload.connection_id);
  return { kind: 'music', priority: 3, textAction: false, music: cloneJson(payload) };
}

/** One track: a tone, stored where it was asked for. */
function runMusicJob(job, action, spec) {
  const { prompt, name, moods = [], categories = [], connection_id: asked } = spec.music;
  const chat = job.owner.kind === 'chat' ? requireChat(job.owner.id) : null;
  const conn = musicConnection(job.owner, asked);
  const [kind, owner] = chat ? ['chat', chat.id] : job.owner.kind === 'universe' ? ['universe', job.owner.id] : ['profile', 'music'];
  scheduleStep(job, 15, () => {
    jobEmit(job, 'start', startPayload(job, action, { operation: 'music', stages: [] }));
    scheduleStep(job, prompt?.includes('__slow__') ? 3000 : 400, () => {
      if (job.cancelRequested) return;
      if (prompt?.includes('__fail__')) throw new HttpError(502, 'upstream', 'the music service gave no sound');
      const bucket = (state.media[kind][owner] ??= []);
      const bytes = makeToneWav(200 + bucket.length * 40, 12);
      const now = tick();
      const tags = [...moods.map((mood) => `mood:${mood}`), ...categories.map((one) => `category:${one}`)];
      const asset = {
        id: allocId('ga'), mime: 'audio/wav', size_bytes: bytes.length, tags, note: name || `${moods[0] ?? 'New'} track`,
        made: { prompt: prompt || moods.join(', '), model: conn.model }, created_at: now, updated_at: now, revision: 1, _bytes: bytes,
        ...(chat ? { _madeIn: chat.id } : {}),
      };
      asset.short_id = newShortId(bucket, tags);
      bucket.push(asset);
      jobEmit(job, 'artifact', { kind: 'track', row: entityMediaAssetDto(asset) });
      jobDone(job, { asset_id: asset.id, entity_kind: kind, entity_id: owner, name: asset.note });
    });
  });
}

/** The queue lane of an action: reading aloud, pictures and drafts run beside the rest. */
const SIDE_LANES = { speech: 'speech', 'speech.preview': 'speech', draft: 'draft', reword: 'reword', music: 'music', 'music.generate': 'music', image: 'image', 'image.regenerate': 'image' };
const laneOf = (action) => SIDE_LANES[action.type] ?? 'main';

function scheduleOwner(owner) {
  for (const name of ['main', 'speech', 'draft', 'reword', 'music', 'image']) {
    const lane = nonTerminalActions(owner).filter((a) => laneOf(a) === name);
    if (lane.some((a) => a.state === 'running')) continue;
    if (lane.length === 0) continue;
    // A picture shows the reply that was being written when it was asked for.
    const waits = name === 'image' && nonTerminalActions(owner).some((a) => laneOf(a) === 'main' && a.seq < lane[0].seq);
    if (!waits) startAction(lane[0]);
  }
}

function startAction(action) {
  if (action.state !== 'queued') return;
  const now = tick();
  const jobId = allocId('job');
  const spec = action._spec ?? analyzePayload(action.owner, action.type, action.payload);
  const chatId = action.owner.kind === 'chat' ? action.owner.id : '';
  const job = {
    id: jobId,
    action_id: action.id,
    action_type: action.type,
    owner: { ...action.owner },
    kind: spec.kind,
    work: action.type === 'party' ? (action.payload.world ? 'world' : action.payload.member_ids ? 'party_reply' : 'party') : '',
    priority: spec.priority ?? 0,
    state: 'running',
    phase: '',
    chat_id: chatId || undefined,
    turn_id: undefined,
    image_id: undefined,
    request_id: action._request_id || undefined,
    error: '',
    code: '',
    attempt_errors: [],
    retry_attempt: 0,
    retry_after: 0,
    target_lock: spec.lock,
    created_at: action.created_at,
    started_at: now,
    updated_at: now,
    finished_at: undefined,
    events: [],
    last_seq: 0,
    terminal_seq: 0,
    terminal_event: '',
    terminal_data: null,
    terminal_emitted: false,
    stageMap: new Map(),
    stageOrder: [],
    committedMap: new Map(),
    committedOrder: [],
    artifacts: [],
    outcome: {},
    subscribers: new Set(),
    timers: new Set(),
    cancelRequested: false,
    cancelTimer: null,
    runtime: {},
  };
  state.jobs[jobId] = job;
  action.state = 'running';
  action.job_id = jobId;
  action.updated_at = now;
  action.revision += 1;
  const waiters = action._streamWaiters ?? [];
  action._streamWaiters = [];
  for (const waiter of waiters) attachStreamToJob(job, waiter.res, waiter.reqId, waiter.cursor, true, waiter.req);
  try {
    switch (spec.kind) {
      case 'reply':
      case 'regenerate':
      case 'continue':
        runTextPlan(job, action, {});
        break;
      case 'tts':
        if (spec.preview) runSpeechPreviewJob(job, action, spec);
        else runSpeechJob(job, action, spec);
        break;
      case 'reword':
        runRewordJob(job, action, spec);
        break;
      case 'draft':
        runDraftJob(job, action, spec);
        break;
      case 'image':
        runImageJob(job, action, spec);
        break;
      case 'music':
        runMusicJob(job, action, spec);
        break;
      case 'entity_image':
        runEntityImageJob(job, action, spec);
        break;
      case 'guided':
        runGuidedJob(job, action, spec);
        break;
      default:
        failJob(job, new HttpError(500, 'internal', 'no executor registered for job kind ' + spec.kind));
    }
  } catch (err) {
    failJob(job, err);
  }
}

function settleCancelledJob(job) {
  if (job.state !== 'running') return;
  const rt = job.runtime ?? {};
  if (job.kind === 'image') {
    if (job.image_id) {
      const chat = state.chats[job.owner.id];
      const img = chat?.images?.find((item) => item.id === job.image_id);
      if (img && !['ready', 'cancelled', 'error'].includes(img.status)) {
        img.status = 'cancelled';
        img.updated_at = tick();
        img.revision += 1;
        chat.updated_at = img.updated_at;
        jobEmit(job, 'artifact', { kind: 'image', row: chatImageDto(img) });
      }
    }
  } else if (rt.stageStarted && !rt.mainCommitted) {
    const stage = rt.stageName ?? 'main';
    const chat = state.chats[job.owner.id];
    if (chat && String(rt.receivedText ?? '').trim() !== '') {
      const row = commitReply(chat, rt, rt.receivedText, job.id, rt.stagePhase || (job.kind === 'continue' ? 'continue' : 'reply'));
      rt.mainCommitted = true;
      rt.mainRow = row;
      rt.outcome = { ...(rt.outcome ?? {}), row_id: row.id, turn_id: row.id };
      jobEmit(job, 'commit', { rows: [eventRow(row)], stage });
      jobEmit(job, 'stage', { stage, state: 'done' });
    } else {
      jobEmit(job, 'stage', { stage, state: 'remove' });
    }
  }
  jobTerminal(job, 'cancelled', 'cancelled', { job_id: job.id }, rt.outcome ?? {}, '', '');
}

// --- SSE stream attachment ----------------------------------------------------

function writeTerminalFixedStream(res, reqId, job) {
  writeSseHeaders(res, reqId);
  const snapshot = buildSnapshot(job);
  snapshot.last_seq = job.terminal_seq;
  writeSseFrame(res, job.terminal_seq, 'snapshot', snapshot);
  writeSseFrame(res, job.terminal_seq, job.terminal_event || 'error', job.terminal_data);
  if (!res.writableEnded) res.end();
}

function attachStreamToJob(job, res, reqId, cursor, headersWritten, req) {
  if (job.state !== 'running') {
    writeTerminalFixedStream(res, reqId, job);
    return;
  }
  if (!headersWritten) writeSseHeaders(res, reqId);
  let pos = cursor;
  const oldest = job.events.length > 0 ? job.events[0].seq : null;
  const gap = pos > job.last_seq || (oldest !== null && pos < oldest - 1);
  if (gap) {
    const snapshot = buildSnapshot(job);
    writeSseFrame(res, job.last_seq, 'snapshot', snapshot);
    pos = job.last_seq;
  } else {
    for (const entry of job.events) {
      if (entry.seq > pos) {
        if (!writeSseFrame(res, entry.seq, entry.event, entry.data)) return;
        pos = entry.seq;
      }
    }
  }
  const sub = { res, cursor: pos, heartbeat: null };
  job.subscribers.add(sub);
  sub.heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      writeSseComment(res, 'ping');
    } catch {
      cleanupJobSubscriber(job, sub);
    }
  }, 15000);
  if (typeof sub.heartbeat.unref === 'function') sub.heartbeat.unref();
  const cleanup = () => cleanupJobSubscriber(job, sub);
  if (req) req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

function writeFixedActionStream(res, reqId, action) {
  writeSseHeaders(res, reqId);
  const snapshot = {
    job_id: action.job_id ?? '',
    state: action.state,
    last_seq: 1,
    stages: [],
  };
  if (action.outcome && Object.keys(action.outcome).length > 0) snapshot.outcome = cloneJson(action.outcome);
  if (action.outcome?.message_id) snapshot.message_id = action.outcome.message_id;
  let termName = 'error';
  let termData = { job_id: action.job_id ?? '', error: 'unknown', code: 'internal' };
  if (action.state === 'done') {
    termName = 'job_done';
    termData = { job_id: action.job_id ?? '' };
    if (action.outcome && Object.keys(action.outcome).length > 0) termData.outcome = cloneJson(action.outcome);
  } else if (action.state === 'cancelled') {
    termName = 'cancelled';
    termData = { job_id: action.job_id ?? '' };
  } else {
    const code = action.outcome?.code || 'internal';
    const msg = action.outcome?.error || code;
    snapshot.code = code;
    snapshot.error = msg;
    termName = 'error';
    termData = { job_id: action.job_id ?? '', error: msg, code };
    if (action.outcome?.details) termData.details = cloneJson(action.outcome.details);
  }
  writeSseFrame(res, 1, 'snapshot', snapshot);
  writeSseFrame(res, 1, termName, termData);
  if (!res.writableEnded) res.end();
}

function synthActionSnapshot(action) {
  const snapshot = { job_id: action.job_id ?? '', state: action.state, last_seq: 1, stages: [] };
  if (action.outcome && Object.keys(action.outcome).length > 0) snapshot.outcome = cloneJson(action.outcome);
  if (action.outcome?.message_id) snapshot.message_id = action.outcome.message_id;
  let termName = 'error';
  let termData = { error: 'internal error', code: 'internal', job_id: action.job_id ?? '' };
  if (action.state === 'cancelled') {
    termName = 'cancelled';
    termData = { job_id: action.job_id ?? '' };
  } else if (action.state === 'error') {
    const code = action.outcome?.code || 'internal';
    const msg = action.outcome?.error || code;
    snapshot.code = code;
    snapshot.error = msg;
    termName = 'error';
    termData = { job_id: action.job_id ?? '', error: msg, code, ...(action.outcome?.details ? { details: cloneJson(action.outcome.details) } : {}) };
  }
  return { seq: 1, snapshot, termName, termData };
}

// Server synthLostActionFixed: durable running action with no live job yields
// snapshot state error outcome {code: job_lost} plus error terminal at seq 1.
function writeLostActionStream(res, reqId, action) {
  writeSseHeaders(res, reqId);
  const snapshot = {
    job_id: action.job_id ?? '',
    state: 'error',
    last_seq: 1,
    stages: [],
    outcome: { code: 'job_lost' },
    error: 'job lost',
    code: 'job_lost',
  };
  writeSseFrame(res, 1, 'snapshot', snapshot);
  writeSseFrame(res, 1, 'error', { job_id: action.job_id ?? '', error: 'job lost', code: 'job_lost' });
  if (!res.writableEnded) res.end();
}

function openActionStream(owner, action, req, res, reqId, cursor) {
  const job = action.job_id ? state.jobs[action.job_id] : undefined;
  recordStreamRequest({
    surface: 'actions.submit',
    owner: { ...owner },
    actionId: action.id,
    jobId: action.job_id ?? '',
    lastEventId: cursor,
    jobState: job?.state ?? action.state,
    lastSeq: job?.last_seq ?? 0,
  });
  if (action.job_id && state.jobs[action.job_id]) {
    attachStreamToJob(state.jobs[action.job_id], res, reqId, cursor, false, req);
    return;
  }
  if (action.state === 'done' || action.state === 'cancelled' || action.state === 'error') {
    writeFixedActionStream(res, reqId, action);
    return;
  }
  if (action.state !== 'queued') {
    // Missing live job for a running (or otherwise non-queued) action must not
    // park a waiter forever; mirror server lost-action snapshot + job_lost.
    writeLostActionStream(res, reqId, action);
    return;
  }
  // queued action: wait for its job to start (or terminalize)
  writeSseHeaders(res, reqId);
  const waiter = { res, reqId, cursor, req };
  (action._streamWaiters ??= []).push(waiter);
  const cleanup = () => {
    action._streamWaiters = (action._streamWaiters ?? []).filter((w) => w !== waiter);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
}

// --- Cancel -------------------------------------------------------------------

function submitCancelLocked(owner, type, idempotencyKey, bodyHash, payload) {
  const existingId = state.idempotency[`${ownerKey(owner)}\0${idempotencyKey}`];
  if (existingId) {
    const existing = state.actions[existingId];
    if (!existing) delete state.idempotency[`${ownerKey(owner)}\0${idempotencyKey}`];
    else if (existing.body_hash !== bodyHash) {
      throw new HttpError(409, 'idempotency_conflict', 'idempotency key conflicts with a different action', {
        action_id: existing.id,
      });
    } else {
      return { action: existing, replay: true };
    }
  }
  // Named target, or the oldest live action (side lanes last); a finished or unknown id is a no-op.
  const live = nonTerminalActions(owner);
  const head = (payload.action_id ? live.find((a) => a.id === payload.action_id) : live.find((a) => laneOf(a) === 'main') ?? live[0]) ?? null;
  const outcome = {};
  let headWasQueued = false;
  if (!head) {
    outcome.noop = true;
  } else if (head.state === 'queued') {
    const now = tick();
    head.state = 'cancelled';
    head.outcome = {};
    head.updated_at = now;
    head.terminal_at = now;
    head.revision += 1;
    outcome.action_id = head.id;
    outcome.cancelled_queued = true;
    headWasQueued = true;
    for (const waiter of head._streamWaiters ?? []) {
      const synth = synthActionSnapshot(head);
      writeSseFrame(waiter.res, synth.seq, 'snapshot', synth.snapshot);
      writeSseFrame(waiter.res, synth.seq, synth.termName, synth.termData);
      try {
        if (!waiter.res.writableEnded) waiter.res.end();
      } catch {
        // ignore
      }
    }
    head._streamWaiters = [];
  } else {
    outcome.action_id = head.id;
    outcome.job_id = head.job_id;
    outcome.cancel_requested = true;
    head._cancelApplied = true;
    const job = state.jobs[head.job_id];
    if (job && job.state === 'running') {
      job.cancelRequested = true;
      for (const timer of job.timers) clearTimeout(timer);
      job.timers.clear();
      if (job.cancelTimer) clearTimeout(job.cancelTimer);
      job.cancelTimer = setTimeout(() => {
        job.cancelTimer = null;
        settleCancelledJob(job);
      }, 20);
      if (typeof job.cancelTimer.unref === 'function') job.cancelTimer.unref();
    }
  }
  const now = tick();
  const action = {
    id: allocId('act'),
    owner: { ...owner },
    type,
    payload: cloneJson(payload),
    state: 'done',
    seq: maxSeqForOwner(owner) + 1,
    job_id: '',
    idempotency_key: idempotencyKey,
    body_hash: bodyHash,
    outcome,
    created_at: now,
    updated_at: now,
    terminal_at: now,
    revision: 1,
  };
  state.actions[action.id] = action;
  state.idempotency[`${ownerKey(owner)}\0${idempotencyKey}`] = action.id;
  if (headWasQueued) scheduleOwner(owner);
  return { action, replay: false };
}

// --- Public submission / job stream API --------------------------------------

export function submitOwnerAction(ctx, owner, body) {
  // Mirror handler order: idempotency key and payload shape are validated before
  // replay resolution; replay skips payload validation and owner-existence
  // checks (streaming.md:16), which happen only for new actions.
  const streamResponse = acceptsEventStream(ctx.req);
  let cursor = 0;
  if (streamResponse) cursor = parseLastEventIdHeader(ctx.req);
  const keyRaw = ctx.req.headers['idempotency-key'];
  const key = String(Array.isArray(keyRaw) ? keyRaw[0] : keyRaw ?? '').trim();
  if (!key) {
    throw new HttpError(400, 'validation', 'invalid idempotency key', {
      detail: 'Idempotency-Key is required',
    });
  }
  if (Buffer.byteLength(key, 'utf8') > 128) {
    throw new HttpError(400, 'validation', 'invalid idempotency key', {
      detail: 'Idempotency-Key is too long',
    });
  }
  const type = body.type;
  if (typeof type !== 'string' || type.trim() === '') {
    throw new HttpError(400, 'validation', 'invalid action type', { detail: 'type is required' });
  }
  if (!isPlainObject(body.payload)) {
    throw new HttpError(400, 'validation', 'invalid action payload', {
      detail: 'payload must be a JSON object',
    });
  }
  const payload = cloneJson(body.payload);
  const bodyHash = bodyHashFor(owner, type, payload);

  const idemKey = `${ownerKey(owner)}\0${key}`;
  const existingId = state.idempotency[idemKey];
  if (existingId && state.actions[existingId]) {
    const existing = state.actions[existingId];
    if (existing.body_hash !== bodyHash) {
      throw new HttpError(409, 'idempotency_conflict', 'idempotency key conflicts with a different action', {
        action_id: existing.id,
      });
    }
    if (streamResponse) {
      openActionStream(owner, existing, ctx.req, ctx.res, ctx.reqId, cursor);
      return undefined;
    }
    return { status: 202, body: actionDto(existing) };
  }

  const spec = analyzePayload(owner, type, payload);
  if (owner.kind === 'chat') requireChat(owner.id);
  if (owner.kind === 'character' && !state.characters.some((c) => c.id === owner.id)) {
    throw new HttpError(404, 'not_found', 'character not found');
  }
  if (owner.kind === 'universe' && !state.universes.some((u) => u.id === owner.id)) {
    throw new HttpError(404, 'not_found', 'universe not found');
  }
  if (spec.isCancel) {
    const res = submitCancelLocked(owner, type, key, bodyHash, payload);
    if (streamResponse) {
      openActionStream(owner, res.action, ctx.req, ctx.res, ctx.reqId, cursor);
      return undefined;
    }
    return { status: 202, body: actionDto(res.action) };
  }
  if (type === 'speech') validateSpeechAdmission(owner.id, spec);
  validateImageAdmission(owner, type, spec);

  if (spec.textAction || spec.kind === 'draft') checkTextGuard(owner);
  if (!spec.textAction && spec.lock) checkTargetLockGuard(owner, spec.lock);

  const limits = queueLimits();
  const nonTerminal = nonTerminalActions(owner);
  if (owner.kind === 'chat' && nonTerminal.length >= limits.maxChatJobs) {
    throw new HttpError(429, 'queue_full', 'action queue is full', {
      limit: limits.maxChatJobs,
      retry_after: 1,
    });
  }
  if (Object.keys(state.actions).length >= limits.maxGlobalJobs * 4) {
    throw new HttpError(429, 'queue_full', 'action queue is full', {
      limit: limits.maxGlobalJobs,
      retry_after: 1,
    });
  }

  const now = tick();
  const action = {
    id: allocId('act'),
    owner: { ...owner },
    type,
    payload,
    state: 'queued',
    seq: maxSeqForOwner(owner) + 1,
    job_id: '',
    idempotency_key: key,
    body_hash: bodyHash,
    outcome: {},
    created_at: now,
    updated_at: now,
    terminal_at: 0,
    revision: 1,
    _spec: spec,
    _request_id: ctx.reqId,
  };
  state.actions[action.id] = action;
  state.idempotency[idemKey] = action.id;
  try {
    scheduleOwner(owner);
  } catch (err) {
    // Roll back admission if starting synchronously failed.
    delete state.actions[action.id];
    delete state.idempotency[idemKey];
    throw err;
  }
  if (streamResponse) {
    openActionStream(owner, action, ctx.req, ctx.res, ctx.reqId, cursor);
    return undefined;
  }
  return { status: 202, body: actionDto(action) };
}

export function jobEventsSse(ctx) {
  const jobId = String(ctx.params.jobID ?? '').trim();
  const job = state.jobs[jobId];
  if (!job) throw new HttpError(410, 'job_lost', 'job not found');
  const cursor = parseLastEventIdHeader(ctx.req);
  recordStreamRequest({
    surface: 'jobs.events',
    jobId,
    lastEventId: cursor,
    jobState: job.state,
    lastSeq: job.last_seq,
  });
  attachStreamToJob(job, ctx.res, ctx.reqId, cursor, false, ctx.req);
  return undefined;
}

export function activeActionsForOwner(owner) {
  return nonTerminalActions(owner).map(actionDto);
}

export function runningJobsForOwner(owner) {
  return Object.values(state.jobs)
    .filter((job) => job.state === 'running' && sameOwner(job.owner, owner))
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(jobDto);
}

export function hasLiveTextAction(chatId) {
  return nonTerminalActions({ kind: 'chat', id: chatId }).some((a) => isTextActionType(a.type));
}

// Chat live-action guard: the server registers the live action while a chat
// text generation job is running (scheduler.BeginLiveAction; released at job
// terminal), and chat mutations reject any registered live action. Queued
// actions and non-text jobs are not registered live.
export function activeActionConflictDetails(chatId) {
  const live = nonTerminalActions({ kind: 'chat', id: chatId }).find(
    (a) => a.state === 'running' && isTextActionType(a.type),
  );
  if (!live) return null;
  const job = live.job_id ? state.jobs[live.job_id] : null;
  return {
    action_id: live.id,
    job_id: live.job_id || '',
    kind: job?.kind || live.type,
  };
}

// Chat delete cleanup: stop chat jobs/streams, terminalize and close queued
// waiters, then remove chat-owned action records and idempotency entries
// (server chat DB deletion removes durable chat actions).
export function cancelChatWork(chatId) {
  const owner = { kind: 'chat', id: chatId };
  const now = tick();
  for (const action of Object.values(state.actions)) {
    if (!sameOwner(action.owner, owner)) continue;
    const waiters = action._streamWaiters ?? [];
    action._streamWaiters = [];
    if (action.state === 'queued' || action.state === 'running') {
      action.state = 'cancelled';
      action.outcome = {};
      action.updated_at = now;
      action.terminal_at = now;
      action.revision += 1;
      if (waiters.length > 0) {
        const synth = synthActionSnapshot(action);
        for (const waiter of waiters) {
          writeSseFrame(waiter.res, synth.seq, 'snapshot', synth.snapshot);
          writeSseFrame(waiter.res, synth.seq, synth.termName, synth.termData);
          try {
            if (waiter.res && !waiter.res.writableEnded && !waiter.res.destroyed) waiter.res.end();
          } catch {
            // ignore closed sockets
          }
        }
      }
    } else {
      for (const waiter of waiters) {
        try {
          if (waiter.res && !waiter.res.writableEnded && !waiter.res.destroyed) waiter.res.end();
        } catch {
          // ignore closed sockets
        }
      }
    }
    delete state.actions[action.id];
  }
  const idemPrefix = `${ownerKey(owner)}\0`;
  for (const key of Object.keys(state.idempotency)) {
    if (key.startsWith(idemPrefix)) delete state.idempotency[key];
  }
  for (const job of Object.values(state.jobs)) {
    if (!sameOwner(job.owner, owner)) continue;
    for (const timer of job.timers ?? []) clearTimeout(timer);
    job.timers?.clear?.();
    if (job.cancelTimer) {
      clearTimeout(job.cancelTimer);
      job.cancelTimer = null;
    }
    if (job.state === 'running') {
      jobTerminal(job, 'cancelled', 'cancelled', { job_id: job.id }, {}, '', '');
    }
  }
}

registerResetHook((oldState) => {
  resetMockStreamControl();
  for (const job of Object.values(oldState.jobs ?? {})) {
    for (const timer of job.timers ?? []) clearTimeout(timer);
    if (job.cancelTimer) clearTimeout(job.cancelTimer);
    for (const sub of [...(job.subscribers ?? [])]) {
      if (sub.heartbeat) clearInterval(sub.heartbeat);
      try {
        if (sub.res && !sub.res.writableEnded && !sub.res.destroyed) sub.res.end();
      } catch {
        // ignore
      }
    }
    for (const action of Object.values(oldState.actions ?? {})) {
      for (const waiter of action._streamWaiters ?? []) {
        try {
          if (waiter.res && !waiter.res.writableEnded && !waiter.res.destroyed) waiter.res.end();
        } catch {
          // ignore
        }
      }
    }
  }
});

// Helpers reused by mock-api for commands / context preview.
export const mockChatInternals = {
  REPLY_TEXT,
  REGEN_TEXT,
  CONTINUE_TEXT,
  PARTY_TEXT,
  splitChunks,
};
