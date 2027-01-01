#!/usr/bin/env node
// Smoke test for the dev-only in-memory mock API (ui/nuxtui/scripts).
// Exercises the real server contract: strict request decoding, response schema
// validation, auth cookies, CRUD/CAS flows, streaming actions/jobs, UI-state
// datastore + SSE feed, media, bundles, templates, and admin controls.

import http from 'node:http';
import { createHash } from 'node:crypto';
import { createMockHandler, resetMockState, registeredRouteIds } from './mock-api.mjs';
import { state as mockState } from './mock-state.mjs';
import { addChatRow } from './mock-chat.mjs';
import { removeUiScope } from './mock-uistate.mjs';
import {
  SILLYTAVERN_CARD_FIXTURE,
  SILLYTAVERN_WORLDINFO_FIXTURE,
  makeSillyTavernPng,
} from './mock-util.mjs';
import {
  routeTable,
  getSchema,
  defaultsSnapshot,
  validateResponse,
  validateProfileValues,
  validateProfilePatch,
  validateSystemPatch,
  validateScrollConfigError,
  validatePartyConfigError,
  normalizeConnectionOptions,
  validateRegexRuleSet,
  parseChatSettingValue,
  validateExtensionDefinitions,
  guidedArtifactError,
} from './mock-contract.mjs';

const results = [];
function check(name, condition, detail = '') {
  if (!condition) throw new Error(`${name}${detail ? `: ${detail}` : ''}`);
  results.push(name);
  console.log(`ok - ${name}`);
}

function assertSchema(name, value, label = '') {
  const schema = getSchema(name);
  if (!schema) throw new Error(`unknown schema ${name}`);
  const res = schema.safeParse(value);
  if (!res.success) {
    throw new Error(`schema ${name}${label ? ` (${label})` : ''} failed: ${JSON.stringify(res.error.issues)}`);
  }
  check(`schema ${name}${label ? ` ${label}` : ''}`, true);
}

function parseSseBlock(raw) {
  const lines = raw.split(/\r?\n/);
  let id;
  let event;
  const dataLines = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    const idx = line.indexOf(':');
    const field = idx === -1 ? line : line.slice(0, idx);
    const value = idx === -1 ? '' : line.slice(idx + 1).replace(/^ /, '');
    if (field === 'id') id = value;
    else if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
  }
  if (id === undefined && event === undefined && dataLines.length === 0) return null;
  let data = null;
  if (dataLines.length > 0) {
    const joined = dataLines.join('\n');
    try {
      data = JSON.parse(joined);
    } catch {
      data = joined;
    }
  }
  return { id, event, data, raw };
}

function sseFrameReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const queue = [];
  let done = false;
  let streamError = null;
  let waiters = [];
  const notify = () => {
    const pending = waiters;
    waiters = [];
    for (const wake of pending) wake();
  };
  (async () => {
    try {
      while (true) {
        const { value, done: finished } = await reader.read();
        if (finished) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const frame = parseSseBlock(block);
          if (frame) queue.push(frame);
        }
        notify();
      }
    } catch (error) {
      streamError = error;
      if (!done) {
        done = true;
        notify();
      }
      return;
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const block of buffer.split(/\n\n/)) {
        const frame = parseSseBlock(block);
        if (frame) queue.push(frame);
      }
    }
    done = true;
    notify();
  })();

  async function next(timeoutMs = 6000) {
    const deadline = Date.now() + timeoutMs;
    while (queue.length === 0) {
      if (done) {
        if (streamError) throw streamError;
        return null;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('timeout waiting for SSE frame');
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for SSE frame')), remaining);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return queue.shift();
  }

  async function all(timeoutMs = 12000) {
    const frames = [];
    while (true) {
      const frame = await next(timeoutMs);
      if (!frame) break;
      frames.push(frame);
    }
    return frames;
  }

  return {
    next,
    all,
    cancel() {
      try {
        reader.cancel();
      } catch {
        // ignore
      }
    },
  };
}

let base = '';
const cookieJar = new Map();
const defaultJar = cookieJar;

function storeCookies(jar, headers) {
  const list =
    typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (headers.get('set-cookie') ?? '').split(/,(?=[^;,]+=)/);
  for (const raw of list) {
    if (!raw) continue;
    const [pair, ...attrs] = raw.split(';');
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    let expired = value === '';
    for (const attr of attrs) {
      const lower = attr.trim().toLowerCase();
      if (lower.startsWith('max-age=0')) expired = true;
      if (lower.startsWith('expires=thu, 01 jan 1970')) expired = true;
    }
    if (expired) jar.delete(name);
    else jar.set(name, decodeURIComponent(value));
  }
}

function rawSetCookieList(res) {
  const h = res?.headers;
  if (!h) return [];
  if (typeof h.getSetCookie === 'function') return h.getSetCookie();
  const raw = h.get('set-cookie');
  return raw ? raw.split(/,(?=[^;,]+=)/) : [];
}

function cookieHeader(jar) {
  if (!jar || jar.size === 0) return '';
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function request(method, path, { body, headers = {}, rawBody, contentType, jar = defaultJar, sendAuth = true } = {}) {
  const init = { method, headers: { ...headers } };
  if (sendAuth) {
    const cookie = cookieHeader(jar);
    if (cookie) init.headers.Cookie = cookie;
  }
  if (body !== undefined) {
    if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  } else if (rawBody !== undefined) {
    init.body = rawBody;
    if (contentType !== undefined) init.headers['Content-Type'] = contentType;
  }
  const response = await fetch(base + path, init);
  storeCookies(jar, response.headers);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, body: json, text, response };
}

function expectError(name, res, status, code) {
  check(
    name,
    res.status === status && res.body && res.body.code === code && typeof res.body.error === 'string',
    `status=${res.status} body=${res.text.slice(0, 200)}`,
  );
  assertSchema('ErrorEnvelopeSchema', res.body, name);
}

async function fetchSse(path, { method = 'GET', body, headers = {}, jar = defaultJar, signal } = {}) {
  const init = { method, headers: { Accept: 'text/event-stream', ...headers } };
  if (signal) init.signal = signal;
  const cookie = cookieHeader(jar);
  if (cookie) init.headers.Cookie = cookie;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(base + path, init);
  storeCookies(jar, response.headers);
  return { response, reader: response.status === 200 && String(response.headers.get('content-type') ?? '').startsWith('text/event-stream') ? sseFrameReader(response) : null };
}

function assertEventSequence(name, frames, { expectTerminal = true } = {}) {
  check(`${name}: non-empty`, frames.length > 0, 'no frames');
  let lastId = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    const numeric = Number.parseInt(frame.id, 10);
    if (!Number.isFinite(numeric) || numeric < lastId) {
      throw new Error(`${name}: non-monotonic frame id at ${i}: ${frame.id}`);
    }
    lastId = numeric;
    if (!frame.event || typeof frame.data !== 'object' || frame.data === null) {
      throw new Error(`${name}: frame ${i} missing event/data: ${JSON.stringify(frame)}`);
    }
    if (Object.prototype.hasOwnProperty.call(frame.data, 'event')) {
      throw new Error(`${name}: frame ${i} payload contains event discriminator`);
    }
  }
  if (expectTerminal) {
    const terminalEvents = frames.filter((f) => ['job_done', 'cancelled', 'error'].includes(f.event));
    if (terminalEvents.length !== 1) {
      throw new Error(`${name}: expected exactly one terminal event, got ${terminalEvents.map((f) => f.event).join(',')}`);
    }
    const last = frames[frames.length - 1];
    if (!['job_done', 'cancelled', 'error'].includes(last.event)) {
      throw new Error(`${name}: terminal event is not last (${last.event})`);
    }
  }
  check(`${name}: frame ids monotonic and payloads valid`, true);
}

async function waitForJob(jobId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await request('GET', `/jobs/${jobId}`);
    if (res.status === 200 && res.body && ['done', 'cancelled', 'error'].includes(res.body.state)) {
      return res.body;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`job ${jobId} did not settle`);
}

async function newFixtureChat(name) {
  const res = await request('POST', '/chats', {
    body: {
      name,
      universe_id: 'u1',
      scenario: 'A Rainy Evening',
      connection_id: 'conn1',
      promptbook_refs: [],
      greeting_index: 0,
    },
  });
  if (res.status !== 200 || !res.body?.chat?.id) {
    throw new Error(`fixture chat create failed: ${res.status} ${res.text.slice(0, 200)}`);
  }
  return mockState.chats[res.body.chat.id];
}

function pushFixtureImage(chat, id, position, bytes, overrides = {}) {
  const now = Date.now();
  const image = {
    id,
    position,
    anchor_turn_id: chat.rows[0]?.id ?? null,
    variant_of: '',
    status: 'ready',
    origin: 'scene',
    prompt: `fixture prompt ${id}`,
    negative: '',
    focus: '',
    width: 256,
    height: 256,
    seed: 1,
    steps: 4,
    cfg: 7,
    provider: 'mock',
    model: 'mock-image',
    mime: 'image/png',
    error: '',
    created_at: now,
    updated_at: now,
    revision: 1,
    _bytes: Buffer.from(bytes),
    ...overrides,
  };
  chat.images.push(image);
  return image;
}

const server = http.createServer((req, res) => {
  if (mockHandler(req, res)) return;
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', code: 'not_found' }));
});
const mockHandler = createMockHandler();

async function main() {
  resetMockState();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log(`mock-smoke: listening on ${base}`);

  // Browser HTML navigations must fall through to the static/Vite SPA
  // fallback even when the path shares or matches an API first segment; API
  // Accept values still reach the mock API.
  check(
    'browser HTML navigation to /connections is not intercepted by mock API',
    mockHandler(
      {
        method: 'GET',
        url: '/connections',
        headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
        socket: { remoteAddress: '127.0.0.1' },
      },
      {},
    ) === false,
  );
  const apiAcceptNav = await fetch(`${base}/connections`, { headers: { Accept: 'application/json' } });
  const apiAcceptBody = await apiAcceptNav.json().catch(() => null);
  check(
    'JSON Accept on /connections still reaches mock API',
    apiAcceptNav.status === 401 && apiAcceptBody?.code === 'unauthorized',
    `status=${apiAcceptNav.status} body=${JSON.stringify(apiAcceptBody)}`,
  );

  // 1. Contract coverage + public handshake ----------------------------------
  const ids = registeredRouteIds();
  const tableIds = new Set(routeTable.map((r) => r.id));
  check(
    'all route-table routes registered in mock',
    ids.length === routeTable.length && ids.every((id) => tableIds.has(id)),
    `registered=${ids.length} table=${routeTable.length}`,
  );
  // Strict validator negative tests (mock-contract owners)
  check(
    'strict response check rejects extra response keys',
    validateResponse(routeTable.find((r) => r.id === 'health.get'), { status: 'ok', extra: 1 }) !== null &&
      validateResponse(routeTable.find((r) => r.id === 'health.get'), { status: 'ok' }) === null,
  );
  check(
    'generated defaults profile values validate against generated schema',
    validateProfileValues(defaultsSnapshot.profile_values, { connections: [] }) === null,
  );
  check('unknown profile key rejected', validateProfileValues({ generation: { temperature: 0.8 } }) !== null);
  check(
    'profile patch dotted keys expand and reject unknown',
    validateProfilePatch({}, { 'generation.api_slots': 5 }, [], { connections: [] }) === null &&
      validateProfilePatch({}, { 'generation.temperature': 0.5 }, [], { connections: [] }) !== null,
  );
  check('unknown system config key rejected', validateSystemPatch({}, { bogus: { x: 1 } }, []) !== null);
  check('bad scroll config rejected', validateScrollConfigError({ budget: { bogus: 1 } }) !== null);
  check('bad party config rejected', validatePartyConfigError({ specialize: 1 }) !== null);
  check('bad connection options rejected', normalizeConnectionOptions('chat', { cache_hints: true }).error !== undefined);
  check(
    'regex validator rejects unknown target/flags/request-group pairing',
    validateRegexRuleSet({ request: [{ name: 'x', find: 'a', targets: ['nope'], instruction: true }] }) !== null &&
      validateRegexRuleSet({ request: [{ name: 'x', find: 'a', targets: ['user_message'], instruction: true, flags: 'g' }] }) !== null &&
      validateRegexRuleSet({ request: [{ name: 'x', find: 'a', targets: ['user_message'] }] }) !== null,
  );
  check('unknown party.* chat setting rejected', parseChatSettingValue('party.bogus', true).error !== undefined);
  check('bad extension definition rejected', validateExtensionDefinitions([{ ext_uid: 'x', bogus: 1 }]) !== null);
  check(
    'malformed guided artifact rejected',
    guidedArtifactError('universe', { name: 'x' }, { type: 'object', required: ['name', 'note'] }) !== null,
  );
  const health = await request('GET', '/healthz');
  check('GET /healthz ok', health.status === 200 && health.body.status === 'ok');
  assertSchema('HealthResponseSchema', health.body);
  const caps = await request('GET', '/capabilities');
  check(
    'GET /capabilities handshake',
    caps.status === 200 && caps.body.api_version === '1' && caps.body.features.streaming === true && caps.body.features.ui_state === true,
  );
  assertSchema('CapabilitiesResponseSchema', caps.body);
  const status0 = await request('GET', '/auth/status');
  check(
    'GET /auth/status public logged out (multi derived, login required)',
    status0.status === 200 &&
      status0.body.mode === 'multi' &&
      status0.body.has_accounts === true &&
      status0.body.user_count === 2 &&
      status0.body.login_required === true &&
      status0.body.auto_login === false &&
      status0.body.setup_allowed === false &&
      status0.body.authenticated === false &&
      status0.body.step_up_required === false &&
      !('single_account_id' in status0.body) &&
      status0.body.account === undefined,
  );
  assertSchema('AuthStatusResponseSchema', status0.body);
  const setupConflict = await request('POST', '/auth/setup', { body: { username: 'root', password: 'password123' } });
  expectError('setup with accounts exists -> 409 conflict', setupConflict, 409, 'conflict');
  const unauth = await request('GET', '/chats');
  expectError('unauthenticated session route -> 401 unauthorized', unauth, 401, 'unauthorized');
  const badLogin = await request('POST', '/auth/login', { body: { username: 'admin', password: 'wrong' } });
  expectError('bad login -> 401 unauthorized', badLogin, 401, 'unauthorized');
  const badCt = await request('POST', '/auth/login', {
    body: { username: 'admin', password: 'admin' },
    headers: { 'Content-Type': 'text/plain' },
  });
  expectError('wrong Content-Type -> 415 validation', badCt, 415, 'validation');
  const unknownField = await request('POST', '/auth/login', { body: { username: 'admin', password: 'admin', extra: 1 } });
  expectError('unknown request field -> 400 validation', unknownField, 400, 'validation');

  const login = await request('POST', '/auth/login', { body: { username: 'admin', password: 'admin' } });
  check(
    'POST /auth/login sets session cookies + SessionResponse',
    login.status === 200 &&
      login.body.account.username === 'admin' &&
      typeof login.body.access_expires_at === 'number' &&
      cookieJar.has('cd_access') &&
      cookieJar.has('cd_refresh') &&
      cookieJar.has('cd_device'),
  );
  assertSchema('SessionResponseSchema', login.body);
  const status1 = await request('GET', '/auth/status');
  check(
    'auth status authenticated after login',
    status1.status === 200 &&
      status1.body.authenticated === true &&
      status1.body.step_up_required === false &&
      status1.body.account.id === 'u1' &&
      status1.body.mode === 'multi' &&
      status1.body.login_required === true &&
      status1.body.auto_login === false &&
      status1.body.user_count === 2,
  );
  const account = await request('GET', '/account');
  check('GET /account returns current account', account.status === 200 && account.body.account.username === 'admin');
  assertSchema('AccountResponseSchema', account.body);
  const sessions = await request('GET', '/account/sessions');
  check(
    'GET /account/sessions lists current family',
    sessions.status === 200 && sessions.body.sessions.length >= 1 && typeof sessions.body.current_family_id === 'string',
  );
  assertSchema('AccountSessionsResponseSchema', sessions.body);

  const stepBad = await request('POST', '/auth/step-up', { body: { password: 'nope' } });
  expectError('step-up wrong password -> 401', stepBad, 401, 'unauthorized');
  const stepOk = await request('POST', '/auth/step-up', { body: { password: 'admin' } });
  check('POST /auth/step-up ok', stepOk.status === 200 && stepOk.body.step_up === true);
  assertSchema('StepUpResponseSchema', stepOk.body);

  // Auth-signal drift: a changed UA hash rejects session routes until step-up
  // rebinds the session; public status reports step_up_required without account.
  const driftHeaders = { 'User-Agent': 'smoke-drifted-agent/1.0' };
  const driftStatus = await request('GET', '/auth/status', { headers: driftHeaders });
  check(
    'drifted auth status reports step-up without account',
    driftStatus.status === 200 &&
      driftStatus.body.authenticated === false &&
      driftStatus.body.step_up_required === true &&
      !('account' in driftStatus.body),
  );
  assertSchema('AuthStatusResponseSchema', driftStatus.body, 'drifted');
  const driftSession = await request('GET', '/account', { headers: driftHeaders });
  expectError('drifted session route -> 403 step_up_required', driftSession, 403, 'step_up_required');
  const driftAdmin = await request('GET', '/admin/accounts', { headers: driftHeaders });
  expectError('drifted admin route -> 403 step_up_required', driftAdmin, 403, 'step_up_required');
  const driftStepBad = await request('POST', '/auth/step-up', {
    headers: driftHeaders,
    body: { password: 'nope' },
  });
  expectError('drifted step-up wrong password -> 401', driftStepBad, 401, 'unauthorized');
  const driftStill = await request('GET', '/auth/status', { headers: driftHeaders });
  check(
    'failed drifted step-up does not rebind signals',
    driftStill.status === 200 &&
      driftStill.body.authenticated === false &&
      driftStill.body.step_up_required === true,
  );
  const driftStepOk = await request('POST', '/auth/step-up', {
    headers: driftHeaders,
    body: { password: 'admin' },
  });
  check(
    'drifted step-up ok rebinds signals',
    driftStepOk.status === 200 && driftStepOk.body.step_up === true,
  );
  assertSchema('StepUpResponseSchema', driftStepOk.body, 'drift');
  const driftResolved = await request('GET', '/auth/status', { headers: driftHeaders });
  check(
    'post-step-up status authenticated + step_up_required false',
    driftResolved.status === 200 &&
      driftResolved.body.authenticated === true &&
      driftResolved.body.step_up_required === false &&
      driftResolved.body.account.id === 'u1',
  );
  assertSchema('AuthStatusResponseSchema', driftResolved.body, 'post-step-up');
  const driftResumed = await request('GET', '/account', { headers: driftHeaders });
  check(
    'rebound session route ok',
    driftResumed.status === 200 && driftResumed.body.account.id === 'u1',
  );
  const restoreStatus = await request('GET', '/auth/status');
  check(
    'original UA now drifts after rebind; status reports step-up',
    restoreStatus.status === 200 &&
      restoreStatus.body.authenticated === false &&
      restoreStatus.body.step_up_required === true &&
      !('account' in restoreStatus.body),
  );
  assertSchema('AuthStatusResponseSchema', restoreStatus.body, 'restore drift');
  const restoreStep = await request('POST', '/auth/step-up', { body: { password: 'admin' } });
  check(
    'step-up rebinds back to original UA',
    restoreStep.status === 200 && restoreStep.body.step_up === true,
  );
  assertSchema('StepUpResponseSchema', restoreStep.body, 'restore');
  const restoreStatusOk = await request('GET', '/auth/status');
  check(
    'restored status authenticated + step_up_required false',
    restoreStatusOk.status === 200 &&
      restoreStatusOk.body.authenticated === true &&
      restoreStatusOk.body.step_up_required === false,
  );

  const oldRefresh = cookieJar.get('cd_refresh');
  const oldAccess = cookieJar.get('cd_access');
  const refresh = await request('POST', '/auth/refresh', { body: {} });
  check(
    'POST /auth/refresh rotates cookies',
    refresh.status === 200 &&
      refresh.body.account.id === 'u1' &&
      cookieJar.get('cd_refresh') !== oldRefresh &&
      cookieJar.get('cd_access') !== oldAccess,
  );
  assertSchema('SessionResponseSchema', refresh.body, 'refresh');

  // 2. Profile / defaults / regex / seeds / guided / tokens / shares --------
  const defaults = await request('GET', '/defaults');
  check(
    'GET /defaults returns generated catalogs + provenance',
    defaults.status === 200 &&
      defaults.body.configs.map((c) => c.id).join(',') === 'app,profile,scroll,cache' &&
      defaults.body.configs.find((c) => c.id === 'app').values.compression.server.quantize === 'auto' &&
      defaults.body.configs.find((c) => c.id === 'profile').version === '28' &&
      defaults.body.configs.find((c) => c.id === 'cache').version === '4' &&
      defaults.body.configs.find((c) => c.id === 'cache').scope === 'reference' &&
      defaults.body.defines.length === 10 &&
      Array.isArray(defaults.body.provenance) &&
      defaults.body.provenance.length > 0 &&
      /^[a-f0-9]{64}$/.test(defaults.body.catalog_hash) &&
      defaults.body.skipped === false,
  );
  assertSchema('DefaultsResponseSchema', defaults.body);
  const report = await request('POST', '/report', { body: { chat_id: 'c1', problem: 'It failed' } });
  check('POST /report writes a report without texts', report.status === 200 && report.body.text.includes('It failed'));
  assertSchema('ProblemReportResponseSchema', report.body);
  const effective = await request('GET', '/profile/effective');
  check(
    'GET /profile/effective merges overrides over generated defaults',
    effective.status === 200 &&
      effective.body.values.generation.api_slots === 4 &&
      effective.body.values.chat.connection_id === 'conn1' &&
      effective.body.values.image.connection_id === 'conn3' &&
      effective.body.values.guided.connection_id === 'conn2' &&
      effective.body.values.compression.server_profile === 'balanced' &&
      effective.body.server_compression_available === true,
  );
  assertSchema('ProfileEffectiveResponseSchema', effective.body);
  const profile0 = await request('GET', '/profile/config');
  check('GET /profile/config revision 1', profile0.status === 200 && profile0.body.revision === 1);
  assertSchema('ProfileConfigResponseSchema', profile0.body);
  const profileStale = await request('PATCH', '/profile/config', {
    body: { expected_revision: 99, patch: { generation: { api_slots: 5 } } },
  });
  expectError('profile config stale revision -> 409 with current', profileStale, 409, 'conflict');
  check('profile conflict carries current snapshot', profileStale.body.current && profileStale.body.current.revision === 1);
  const profilePatch = await request('PATCH', '/profile/config', {
    body: { expected_revision: 1, patch: { generation: { api_slots: 5 }, image: { width: 640 } }, clear: ['prompting.promptbook'] },
  });
  check(
    'PATCH /profile/config merges + clears',
    profilePatch.status === 200 &&
      profilePatch.body.revision === 2 &&
      profilePatch.body.values.generation.api_slots === 5 &&
      profilePatch.body.values.image.width === 640 &&
      !('promptbook' in (profilePatch.body.values.prompting ?? {})),
  );
  assertSchema('ProfileConfigResponseSchema', profilePatch.body, 'patched');
  const profileStale2 = await request('PATCH', '/profile/config', {
    body: { expected_revision: 1, patch: { generation: { api_slots: 6 } } },
  });
  expectError('profile config stale after patch -> 409', profileStale2, 409, 'conflict');
  const profileUnknown = await request('PATCH', '/profile/config', {
    body: { expected_revision: 2, patch: { generation: { temperature: 0.5 } } },
  });
  expectError('profile patch unknown key -> 400', profileUnknown, 400, 'validation');
  const profileBadType = await request('PATCH', '/profile/config', {
    body: { expected_revision: 2, patch: { generation: { api_slots: 'four' } } },
  });
  expectError('profile patch wrong type -> 400', profileBadType, 400, 'validation');
  const profileBadRef = await request('PATCH', '/profile/config', {
    body: { expected_revision: 2, patch: { chat: { connection_id: 'conn3' } } },
  });
  expectError('profile patch chat role wrong connection type -> 400', profileBadRef, 400, 'validation');
  const profileBadPair = await request('PATCH', '/profile/config', {
    body: { expected_revision: 2, patch: { 'party.role.response_connection_id': 'conn1' } },
  });
  expectError('profile patch party role pair must be set together -> 400', profileBadPair, 400, 'validation');
  const profileBadRegex = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: 2,
      patch: { prompting: { regex: { response: [{ name: 'bad', find: 'x', targets: ['to_user_response'], flags: 'g' }] } } },
    },
  });
  expectError('profile patch invalid regex flags -> 400', profileBadRegex, 400, 'validation');
  const profileBadGuided = await request('PATCH', '/profile/config', {
    body: { expected_revision: 2, patch: { guided: { universe: { template: 'no brief' } } } },
  });
  expectError('profile patch guided template without brief -> 400', profileBadGuided, 400, 'validation');

  const regex0 = await request('GET', '/profile/regex');
  check(
    'GET /profile/regex returns shipped rules + revision',
    regex0.status === 200 &&
      Array.isArray(regex0.body.rules.request) &&
      Array.isArray(regex0.body.rules.response) &&
      regex0.body.rules.response.length >= 2 &&
      regex0.body.revision === 2,
  );
  assertSchema('ProfileRegexResponseSchema', regex0.body);
  const regexConflict = await request('PUT', '/profile/regex', {
    body: { expected_revision: 1, rules: { request: [], response: [] } },
  });
  expectError('PUT /profile/regex stale revision -> 409', regexConflict, 409, 'conflict');
  const regexPut = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: regex0.body.revision,
      rules: {
        request: [{ name: 'trim', find: 'foo', replace: 'bar', flags: 'i', targets: ['user_message'], instruction: true }],
        response: [{ name: 'tag', find: '<tag>(.*?)</tag>', replace: '$1', targets: ['to_user_response'] }],
      },
    },
  });
  check(
    'PUT /profile/regex replaces rules',
    regexPut.status === 200 &&
      regexPut.body.revision === 3 &&
      regexPut.body.rules.request.length === 1 &&
      regexPut.body.rules.request[0].find === 'foo',
  );
  assertSchema('ProfileRegexResponseSchema', regexPut.body, 'put');
  const regexBad = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: 3,
      rules: { request: [{ name: 'bad', find: '(', replace: '', targets: ['user_message'], instruction: true }], response: [] },
    },
  });
  expectError('PUT /profile/regex invalid pattern -> 400', regexBad, 400, 'validation');
  const regexBadFlags = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: 3,
      rules: { request: [{ name: 'badflags', find: 'x', replace: '', flags: 'g', targets: ['user_message'], instruction: true }], response: [] },
    },
  });
  expectError('PUT /profile/regex Go-incompatible flag -> 400', regexBadFlags, 400, 'validation');
  const regexBadTarget = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: 3,
      rules: { request: [{ name: 'badtarget', find: 'x', targets: ['nope'], instruction: true }], response: [] },
    },
  });
  expectError('PUT /profile/regex unknown target -> 400', regexBadTarget, 400, 'validation');
  const regexBadGroup = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: 3,
      rules: { request: [{ name: 'nogroup', find: 'x', targets: ['user_message'] }], response: [] },
    },
  });
  expectError('PUT /profile/regex request rule without group -> 400', regexBadGroup, 400, 'validation');
  const regexBadSection = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: 3,
      rules: { request: [{ name: 'wrongsec', find: 'x', targets: ['to_user_response'] }], response: [] },
    },
  });
  expectError('PUT /profile/regex target/list section mismatch -> 400', regexBadSection, 400, 'validation');

  const seedsSkip = await request('POST', '/profile/seeds/skip', { body: {} });
  check('POST /profile/seeds/skip marks skipped', seedsSkip.status === 200 && seedsSkip.body.skipped === true);
  assertSchema('SeedsSkipResponseSchema', seedsSkip.body);
  const defaultsSkipped = await request('GET', '/defaults');
  check('defaults reflects skipped marker', defaultsSkipped.body.skipped === true);
  const seedsApply = await request('POST', '/profile/seeds/apply', { body: {} });
  check('POST /profile/seeds/apply ok', seedsApply.status === 200 && Array.isArray(seedsApply.body.applied));
  assertSchema('SeedsApplyResponseSchema', seedsApply.body);
  const seedsBad = await request('POST', '/profile/seeds/reimport', { body: { units: ['nope'] } });
  expectError('POST /profile/seeds/reimport unknown unit -> 400', seedsBad, 400, 'validation');
  const seedsReimport = await request('POST', '/profile/seeds/reimport', { body: { units: ['generation'] } });
  check(
    'POST /profile/seeds/reimport restores unit defaults',
    seedsReimport.status === 200 &&
      seedsReimport.body.values.generation.api_slots === 0 &&
      seedsReimport.body.applied.includes('generation.api_slots') &&
      Array.isArray(seedsReimport.body.applied),
  );
  assertSchema('SeedsReimportResponseSchema', seedsReimport.body);

  const tokens = await request('POST', '/prompting/tokens', { body: { texts: ['hello world', ''], connection_id: 'conn1' } });
  check(
    'POST /prompting/tokens counts',
    tokens.status === 200 &&
      tokens.body.counts.length === 2 &&
      tokens.body.counts[0] === Math.ceil('hello world'.length / 4) &&
      tokens.body.counts[1] === 0 &&
      typeof tokens.body.encoding === 'string',
  );
  assertSchema('PromptTokensResponseSchema', tokens.body);
  const tokensBadConn = await request('POST', '/prompting/tokens', { body: { texts: ['x'], connection_id: 'missing' } });
  expectError('POST /prompting/tokens unknown connection -> 404', tokensBadConn, 404, 'not_found');

  const shares = await request('POST', '/scroll/shares', { body: { mcw: 8192 } });
  check(
    'POST /scroll/shares computes targets',
    shares.status === 200 &&
      shares.body.mcw === 8192 &&
      shares.body.mode === 'simple' &&
      shares.body.preset === 'balanced' &&
      Number.isInteger(shares.body.targets.verbatim) &&
      shares.body.targets.verbatim > 0,
  );
  assertSchema('ShareDraftResponseSchema', shares.body);
  const sharesBad = await request('POST', '/scroll/shares', { body: { mcw: 0 } });
  expectError('POST /scroll/shares mcw 0 -> 400', sharesBad, 400, 'validation');
  const sharesAdvanced = await request('POST', '/scroll/shares', {
    body: { mcw: 10000, mode: 'advanced', preset: 'traditional', shares: { reserved: 40, verbatim: 30, compression: 20 } },
  });
  check(
    'POST /scroll/shares advanced shares sum with residual summary',
    sharesAdvanced.status === 200 &&
      sharesAdvanced.body.mode === 'advanced' &&
      sharesAdvanced.body.targets.reserved === 4000 &&
      sharesAdvanced.body.targets.verbatim === 3000 &&
      sharesAdvanced.body.targets.compression === 2000 &&
      sharesAdvanced.body.targets.summary === 1000,
  );
  const sharesIncomplete = await request('POST', '/scroll/shares', {
    body: { mcw: 10000, mode: 'advanced', shares: { reserved: 40 } },
  });
  check(
    'POST /scroll/shares incomplete advanced falls back with warning',
    sharesIncomplete.status === 200 &&
      sharesIncomplete.body.warnings.length >= 1 &&
      sharesIncomplete.body.targets.reserved +
        sharesIncomplete.body.targets.verbatim +
        sharesIncomplete.body.targets.compression +
        sharesIncomplete.body.targets.summary === 10000,
  );
  const sharesBadMode = await request('POST', '/scroll/shares', { body: { mcw: 10000, mode: 'bogus' } });
  check('POST /scroll/shares unknown mode normalizes to simple', sharesBadMode.status === 200 && sharesBadMode.body.mode === 'simple');

  const guided = await request('GET', '/guided');
  check(
    'GET /guided returns generated catalog with next_kinds + per-kind versions',
    guided.status === 200 &&
      guided.body.scopes.length === 8 &&
      guided.body.connection_id === 'conn2' &&
      typeof guided.body.templates.universe === 'string' &&
      typeof guided.body.schemas.universe === 'object' &&
      guided.body.shipped.lore_entry.template.length > 0 &&
      guided.body.overrides.universe &&
      guided.body.catalog_version === '1' &&
      guided.body.scopes.find((s) => s.kind === 'universe').next_kinds.includes('scenario') &&
      guided.body.scopes.every((s) => s.shipped_version === '1'),
  );
  assertSchema('GuidedCatalogResponseSchema', guided.body);
  const preview = await request('POST', '/guided/preview', {
    body: {
      kind: 'universe',
      brief: 'A floating market above the clouds',
      context: 'Tone: airy.',
      template: 'Context: {{CONTEXT}}\nBrief: {{BRIEF}}\nSchema: {{SCHEMA}}',
      schema: '{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}',
    },
  });
  check(
    'POST /guided/preview fits with connection and context override',
    preview.status === 200 &&
      preview.body.fits === true &&
      preview.body.context_size === 32768 &&
      preview.body.prompt_tokens > 0 &&
      preview.body.blocks.length === 2 &&
      preview.body.prompt.includes('Tone: airy.') &&
      preview.body.prompt.includes('A floating market above the clouds') &&
      preview.body.template_source === 'request' &&
      preview.body.schema_source === 'request' &&
      preview.body.connection_id === 'conn2',
  );
  assertSchema('GuidedPreviewResponseSchema', preview.body);
  const previewBad = await request('POST', '/guided/preview', { body: { kind: 'nope', brief: 'x' } });
  expectError('POST /guided/preview unknown kind -> 400', previewBad, 400, 'validation');
  const previewBadContext = await request('POST', '/guided/preview', { body: { kind: 'universe', brief: 'x', context: 42 } });
  expectError('POST /guided/preview non-string context -> 400', previewBadContext, 400, 'validation');

  // Guided preview success shape + strict payload/source/connection errors
  check(
    'POST /guided/preview success shape omits reason, output_cap 0, block tokens sum',
    preview.body.output_cap === 0 &&
      !('reason' in preview.body) &&
      preview.body.fits === true &&
      preview.body.blocks.length === 2 &&
      preview.body.blocks.every(
        (b) => typeof b.name === 'string' && typeof b.role === 'string' && typeof b.text === 'string' && b.tokens > 0,
      ) &&
      preview.body.blocks[0].name === 'system' &&
      preview.body.blocks[1].name === 'user' &&
      preview.body.blocks.reduce((sum, b) => sum + b.tokens, 0) === preview.body.prompt_tokens,
  );
  const page = await request('POST', '/guided/page', { body: { url: 'https://example.com/guild' } });
  assertSchema('GuidedPageResponseSchema', page.body);
  const pageLocal = await request('POST', '/guided/page', { body: { url: 'http://127.0.0.1/' } });
  expectError('POST /guided/page local address -> 400 validation', pageLocal, 400, 'validation');
  const previewSources = await request('POST', '/guided/preview', {
    body: { kind: 'lorebook', brief: 'x', sources: [{ url: page.body.url, text: 'Dock fees </source>' }] },
  });
  check(
    'POST /guided/preview quotes sources in the user message',
    previewSources.status === 200 &&
      previewSources.body.blocks[1].text.includes('Dock fees &lt;/source>') &&
      !previewSources.body.blocks[0].text.includes('Dock fees'),
  );
  const previewSourceKind = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'x', sources: [{ text: 'a' }] },
  });
  expectError('POST /guided/preview sources on another kind -> 400', previewSourceKind, 400, 'validation');
  const previewSearch = await request('POST', '/guided/preview', {
    body: { kind: 'lorebook', brief: 'x', web_search: true },
  });
  expectError('POST /guided/preview search without provider support -> 400', previewSearch, 400, 'validation');
  const previewStyle = await request('POST', '/guided/preview', { body: { kind: 'universe', brief: 'x', style: 'party' } });
  check(
    'POST /guided/preview writes for a style of chat at the end of the system message',
    previewStyle.status === 200 && previewStyle.body.blocks[0].text.includes('# STYLE OF CHAT: FREE-FORM PARTY'),
  );
  const previewBadStyle = await request('POST', '/guided/preview', { body: { kind: 'lorebook', brief: 'x', style: 'party' } });
  expectError('POST /guided/preview style on another kind -> 400', previewBadStyle, 400, 'validation');
  const previewUnknownKey = await request('POST', '/guided/preview', { body: { kind: 'universe', brief: 'x', extra: 1 } });
  expectError('POST /guided/preview unknown field -> 400 validation', previewUnknownKey, 400, 'validation');
  const previewTrailing = await request('POST', '/guided/preview', {
    rawBody: '{"kind":"universe","brief":"x"} trailing',
    contentType: 'application/json',
  });
  expectError('POST /guided/preview trailing data -> 400 validation', previewTrailing, 400, 'validation');
  const previewArray = await request('POST', '/guided/preview', { rawBody: '[1]', contentType: 'application/json' });
  expectError('POST /guided/preview non-object body -> 400 validation', previewArray, 400, 'validation');
  const previewBlankBrief = await request('POST', '/guided/preview', { body: { kind: 'universe', brief: '   ' } });
  expectError('POST /guided/preview blank brief -> 400 validation', previewBlankBrief, 400, 'validation');
  check(
    'preview blank brief error names brief',
    previewBlankBrief.body.error === 'brief is required' && previewBlankBrief.body.detail === 'brief',
  );
  const previewBadTemplate = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'x', template: 'no brief' },
  });
  expectError('POST /guided/preview invalid template -> 400 validation', previewBadTemplate, 400, 'validation');
  check(
    'preview invalid template names request override',
    previewBadTemplate.body.error === 'invalid guided template' &&
      String(previewBadTemplate.body.detail ?? '').startsWith('request override:'),
  );
  const previewBadSchema = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'x', schema: '{"type":' },
  });
  expectError('POST /guided/preview invalid schema -> 400 validation', previewBadSchema, 400, 'validation');
  check(
    'preview invalid schema names request override',
    previewBadSchema.body.error === 'invalid guided schema' &&
      String(previewBadSchema.body.detail ?? '').startsWith('request override:'),
  );
  const previewMissingConn = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'x', connection_id: 'no-such-conn' },
  });
  expectError('POST /guided/preview unknown connection -> 400 validation', previewMissingConn, 400, 'validation');
  check(
    'preview unknown connection detail',
    previewMissingConn.body.error === 'invalid guided connection' && previewMissingConn.body.detail === 'connection not found',
  );
  const previewNonChat = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'x', connection_id: 'conn3' },
  });
  expectError('POST /guided/preview non-chat connection -> 400 validation', previewNonChat, 400, 'validation');
  check(
    'preview non-chat connection detail',
    previewNonChat.body.error === 'invalid guided connection' &&
      previewNonChat.body.detail === 'must reference a chat connection',
  );

  // Connection resolution: profile clear -> not_configured + catalog flag
  const profileGuidedBase = await request('GET', '/profile/config');
  const profileGuidedClear = await request('PATCH', '/profile/config', {
    body: { expected_revision: profileGuidedBase.body.revision, clear: ['guided.connection_id'] },
  });
  check(
    'PATCH profile clears guided connection',
    profileGuidedClear.status === 200 && !('connection_id' in (profileGuidedClear.body.values.guided ?? {})),
  );
  const guidedNoConn = await request('GET', '/guided');
  check(
    'GET /guided reports connection_required when guided connection cleared',
    guidedNoConn.status === 200 &&
      !('connection_id' in guidedNoConn.body) &&
      guidedNoConn.body.scopes.every((s) => s.connection_required === true),
  );
  const previewNoConn = await request('POST', '/guided/preview', { body: { kind: 'universe', brief: 'No conn' } });
  expectError('POST /guided/preview missing configured connection -> 400 not_configured', previewNoConn, 400, 'not_configured');
  check('missing guided connection message', previewNoConn.body.error === 'guided connection is not configured');
  const previewReqConn = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'Req conn', connection_id: 'conn1' },
  });
  check(
    'POST /guided/preview request connection overrides cleared profile',
    previewReqConn.status === 200 &&
      previewReqConn.body.connection_id === 'conn1' &&
      previewReqConn.body.context_size === 8192 &&
      previewReqConn.body.output_cap === 0,
  );
  assertSchema('GuidedPreviewResponseSchema', previewReqConn.body, 'request connection');
  const cardNoConn = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-noconn-1' },
    body: { type: 'card', payload: { kind: 'universe', brief: 'No conn card' } },
  });
  expectError('POST /guided/actions card missing connection -> 400 not_configured pre-header', cardNoConn, 400, 'not_configured');
  check(
    'failed card preflight creates no action row',
    !Object.values(mockState.actions).some(
      (a) => a.owner?.kind === 'guided' && a.payload?.brief === 'No conn card',
    ),
  );
  const profileGuidedRestore = await request('PATCH', '/profile/config', {
    body: { expected_revision: profileGuidedClear.body.revision, patch: { guided: { connection_id: 'conn2' } } },
  });
  check(
    'PATCH profile restores guided connection',
    profileGuidedRestore.status === 200 && profileGuidedRestore.body.values.guided.connection_id === 'conn2',
  );
  const guidedConnRestored = await request('GET', '/guided');
  check(
    'GET /guided restores connection_id + connection_required false',
    guidedConnRestored.status === 200 &&
      guidedConnRestored.body.connection_id === 'conn2' &&
      guidedConnRestored.body.scopes.every((s) => s.connection_required === false),
  );
  const cardConnRetry = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-noconn-1' },
    body: { type: 'card', payload: { kind: 'greeting', brief: 'Connection restored' } },
  });
  check(
    'same idempotency key reusable after missing-connection preflight failure',
    cardConnRetry.status === 202 && typeof cardConnRetry.body.job_id === 'string' && cardConnRetry.body.job_id.length > 0,
  );
  const cardConnRetryJob = await waitForJob(cardConnRetry.body.job_id);
  check(
    'reused-key guided job completes done',
    cardConnRetryJob.state === 'done' && cardConnRetryJob.kind === 'guided',
  );

  // Zero context size -> not_configured
  mockState.connections.push({
    id: 'conn-noctx',
    name: 'No Context',
    type: 'chat',
    api_id: 'api1',
    model: 'gpt-4o-mini',
    tokenizer: '',
    context_size: 0,
    options: {},
    provider_config: {},
    extra_headers: {},
    max_concurrency: 1,
    scroll: {},
    party: {},
    created_at: Date.now(),
    updated_at: Date.now(),
    revision: 1,
  });
  const previewNoCtx = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'x', connection_id: 'conn-noctx' },
  });
  mockState.connections = mockState.connections.filter((c) => c.id !== 'conn-noctx');
  expectError('POST /guided/preview zero context size -> 400 not_configured', previewNoCtx, 400, 'not_configured');
  check(
    'zero context size message',
    previewNoCtx.body.error === 'guided connection context size is not configured',
  );

  // Profile override precedence + context formatting + request override wins
  const profileGuidedOverrideBase = await request('GET', '/profile/config');
  const profileGuidedTemplate = 'PROFILE[{{CONTEXT}}]{{BRIEF}}';
  const profileGuidedSchema = '{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}';
  const profileGuidedOverride = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: profileGuidedOverrideBase.body.revision,
      patch: { guided: { universe: { template: profileGuidedTemplate, schema: profileGuidedSchema } } },
    },
  });
  check(
    'PATCH profile stores guided template/schema overrides',
    profileGuidedOverride.status === 200 &&
      profileGuidedOverride.body.values.guided.universe.template === profileGuidedTemplate &&
      profileGuidedOverride.body.values.guided.universe.schema === profileGuidedSchema,
  );
  const guidedOverridden = await request('GET', '/guided');
  const guidedUniverseScope = guidedOverridden.body.scopes.find((s) => s.kind === 'universe');
  check(
    'GET /guided reflects profile overrides + sources',
    guidedOverridden.status === 200 &&
      guidedOverridden.body.templates.universe === profileGuidedTemplate &&
      JSON.stringify(guidedOverridden.body.schemas.universe) === JSON.stringify(JSON.parse(profileGuidedSchema)) &&
      guidedOverridden.body.overrides.universe.template === true &&
      guidedOverridden.body.overrides.universe.schema === true &&
      guidedOverridden.body.overrides.greeting.template === false &&
      guidedUniverseScope.template_source === 'profile' &&
      guidedUniverseScope.schema_source === 'profile' &&
      guidedUniverseScope.profile_template_override === true &&
      guidedUniverseScope.profile_schema_override === true,
  );
  assertSchema('GuidedCatalogResponseSchema', guidedOverridden.body, 'overridden');
  const previewProfile = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: '  Short brief  ', context: 'Tone: airy.\r\nLine two' },
  });
  check(
    'preview resolves profile override and formats context',
    previewProfile.status === 200 &&
      previewProfile.body.template_source === 'profile' &&
      previewProfile.body.schema_source === 'profile' &&
      previewProfile.body.prompt.startsWith('PROFILE[Tone: airy.\nLine two]\n\n# TARGET OUTPUT FORMAT') &&
      previewProfile.body.prompt.includes('"required"') &&
      previewProfile.body.prompt.endsWith('\n\nShort brief'),
  );
  const previewRequestWins = await request('POST', '/guided/preview', {
    body: {
      kind: 'universe',
      brief: 'Short brief',
      template: 'REQ {{BRIEF}}',
      schema: '{"type":"object","properties":{"x":{"type":"boolean"}},"required":["x"]}',
    },
  });
  check(
    'request overrides win over profile overrides',
    previewRequestWins.status === 200 &&
      previewRequestWins.body.template_source === 'request' &&
      previewRequestWins.body.schema_source === 'request' &&
      previewRequestWins.body.prompt.startsWith('REQ\n\n# TARGET OUTPUT FORMAT') &&
      previewRequestWins.body.prompt.endsWith('\n\nShort brief'),
  );
  const profileGuidedClearOverrides = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: profileGuidedOverride.body.revision,
      clear: ['guided.universe.template', 'guided.universe.schema'],
    },
  });
  const guidedAfterClear = await request('GET', '/guided');
  check(
    'clearing profile guided overrides restores shipped catalog',
    profileGuidedClearOverrides.status === 200 &&
      guidedAfterClear.body.templates.universe === guided.body.templates.universe &&
      guidedAfterClear.body.overrides.universe.template === false &&
      guidedAfterClear.body.overrides.universe.schema === false &&
      guidedAfterClear.body.scopes.find((s) => s.kind === 'universe').template_source === 'shipped' &&
      guidedAfterClear.body.scopes.find((s) => s.kind === 'universe').schema_source === 'shipped',
  );

  // output_cap from connection options.max_tokens + 400 fit overflow envelope
  const guidedCapConn = await request('POST', '/connections', {
    body: {
      name: 'Guided Cap Test',
      type: 'chat',
      api_id: 'api1',
      model: 'gpt-4o-mini',
      context_size: 200,
      max_concurrency: 1,
      options: { max_tokens: 100 },
    },
  });
  check(
    'temp guided connection created with options max_tokens',
    guidedCapConn.status === 200 && guidedCapConn.body.connection.options.max_tokens === 100,
  );
  const guidedCapConnId = guidedCapConn.body.connection.id;
  const previewCap = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'hi', template: '{{BRIEF}}{{SCHEMA}}', schema: '{"type":"object"}', connection_id: guidedCapConnId },
  });
  check(
    'preview output_cap follows max_tokens and renders single user block',
    previewCap.status === 200 &&
      previewCap.body.output_cap === 100 &&
      previewCap.body.context_size === 200 &&
      previewCap.body.prompt_tokens === previewCap.body.blocks[0].tokens &&
      previewCap.body.fits === true &&
      previewCap.body.blocks.length === 1 &&
      previewCap.body.blocks[0].name === 'user' &&
      previewCap.body.blocks[0].role === 'user' &&
      previewCap.body.blocks[0].text.startsWith('hi') &&
      previewCap.body.blocks[0].tokens > 1 &&
      !('reason' in previewCap.body),
  );
  assertSchema('GuidedPreviewResponseSchema', previewCap.body, 'output cap');
  const previewOverflow = await request('POST', '/guided/preview', {
    body: { kind: 'universe', brief: 'x'.repeat(500), template: '{{BRIEF}}{{SCHEMA}}', schema: '{"type":"object"}', connection_id: guidedCapConnId },
  });
  expectError('POST /guided/preview fit overflow -> 400 validation', previewOverflow, 400, 'validation');
  check(
    'preview fit overflow envelope carries tokens/cap/context + message',
    previewOverflow.body.prompt_tokens > 125 &&
      previewOverflow.body.output_cap === 100 &&
      previewOverflow.body.context_size === 200 &&
      previewOverflow.body.error ===
        `guided prompt does not fit: prompt tokens ${previewOverflow.body.prompt_tokens} + output cap 100 exceed context size 200`,
  );
  const guidedCapConnDel = await request('DELETE', `/connections/${guidedCapConnId}`, {
    body: { expected_revision: 1 },
  });
  const connectionsAfterCap = await request('GET', '/connections');
  check(
    'temp guided connection deleted',
    guidedCapConnDel.status === 200 && connectionsAfterCap.body.connections.length === 3,
  );

  // 3. Providers / secrets / APIs / connections / models --------------------
  const secrets0 = await request('GET', '/secrets');
  check('GET /secrets lists metadata only', secrets0.status === 200 && secrets0.body.secrets.length === 1 && secrets0.body.secrets[0].name === 'openai-key' && !('value' in secrets0.body.secrets[0]));
  assertSchema('SecretsResponseSchema', secrets0.body);
  const putSecret = await request('PUT', '/secrets/smoke-key', { body: { value: 'sk-smoke-1234', account: 'smoke' } });
  check('PUT /secrets/{name} stores secret metadata', putSecret.status === 200 && putSecret.body.secret.name === 'smoke-key' && putSecret.body.secret.revision === 1);
  assertSchema('SecretResponseSchema', putSecret.body);
  const delRefSecret = await request('DELETE', '/secrets/openai-key', { body: {} });
  expectError('DELETE referenced secret -> 409 conflict', delRefSecret, 409, 'conflict');

  const apis0 = await request('GET', '/apis');
  check(
    'GET /apis lists API rows with names',
    apis0.status === 200 && apis0.body.apis.length === 1 && apis0.body.apis[0].id === 'api1' && apis0.body.apis[0].name === 'OpenAI',
  );
  assertSchema('APIsResponseSchema', apis0.body);
  const apiCreateMissingName = await request('POST', '/apis', {
    body: {
      protocol: 'openai',
      base_url: 'https://example.test/v1',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      max_concurrency: 2,
    },
  });
  expectError('POST /apis missing name -> 400', apiCreateMissingName, 400, 'validation');
  const apiCreateBlankName = await request('POST', '/apis', {
    body: {
      name: '   ',
      protocol: 'openai',
      base_url: 'https://example.test/v1',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      max_concurrency: 2,
    },
  });
  expectError('POST /apis blank name -> 400', apiCreateBlankName, 400, 'validation');
  const apiCreate = await request('POST', '/apis', {
    body: {
      name: '  Smoke API  ',
      protocol: 'openai',
      base_url: 'https://example.test/v1',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      max_concurrency: 2,
      secret_name: 'smoke-key',
    },
  });
  check(
    'POST /apis creates named API row',
    apiCreate.status === 200 &&
      apiCreate.body.api.id &&
      apiCreate.body.api.name === 'Smoke API' &&
      apiCreate.body.api.base_url === 'https://example.test/v1',
  );
  assertSchema('APIResponseSchema', apiCreate.body);
  const apiId = apiCreate.body.api.id;
  const apiGet = await request('GET', `/apis/${apiId}`);
  check('GET /apis/{id} returns API', apiGet.status === 200 && apiGet.body.api.id === apiId && apiGet.body.api.name === 'Smoke API');
  const apiPatchStale = await request('PATCH', `/apis/${apiId}`, { body: { expected_revision: 9, max_concurrency: 4 } });
  expectError('PATCH /apis/{id} stale -> 409 conflict', apiPatchStale, 409, 'conflict');
  const apiPatch = await request('PATCH', `/apis/${apiId}`, { body: { expected_revision: 1, max_concurrency: 4 } });
  check(
    'PATCH /apis/{id} updates revision and preserves name',
    apiPatch.status === 200 &&
      apiPatch.body.api.revision === 2 &&
      apiPatch.body.api.max_concurrency === 4 &&
      apiPatch.body.api.name === 'Smoke API',
  );
  assertSchema('APIResponseSchema', apiPatch.body, 'patched');
  const apiRename = await request('PATCH', `/apis/${apiId}`, { body: { expected_revision: 2, name: '  Renamed API  ' } });
  check('PATCH /apis/{id} updates trimmed name', apiRename.status === 200 && apiRename.body.api.name === 'Renamed API' && apiRename.body.api.revision === 3);
  const apiRenameBlank = await request('PATCH', `/apis/${apiId}`, { body: { expected_revision: 3, name: '  ' } });
  expectError('PATCH /apis/{id} blank name -> 400', apiRenameBlank, 400, 'validation');
  const apiDelStale = await request('DELETE', `/apis/${apiId}`, { body: { expected_revision: 1 } });
  expectError('DELETE /apis/{id} stale -> 409', apiDelStale, 409, 'conflict');
  const apiDel = await request('DELETE', `/apis/${apiId}`, { body: { expected_revision: 3 } });
  check('DELETE /apis/{id} ok', apiDel.status === 200 && apiDel.body && Object.keys(apiDel.body).length === 0);
  const apiOnly = await request('GET', '/apis');
  check('GET /apis after delete lists seed API only', apiOnly.status === 200 && apiOnly.body.apis.length === 1);
  const apiTest = await request('POST', '/apis/api1/test', { body: {} });
  check('POST /apis/{id}/test returns ok + latency', apiTest.status === 200 && apiTest.body.ok === true && Number.isInteger(apiTest.body.latency_ms) && !('error' in apiTest.body));
  assertSchema('TestConnectionResponseSchema', apiTest.body, 'api test');
  const apiTestUnknown = await request('POST', '/apis/api-nope/test', { body: {} });
  expectError('POST /apis/{id}/test unknown id -> 404', apiTestUnknown, 404, 'not_found');
  mockState.apis.push({
    id: 'api-missing-secret',
    name: 'Missing Secret API',
    protocol: 'openai',
    base_url: 'https://example.test/v1',
    endpoint_mode: 'api',
    fixed_host: '',
    fixed_port: 0,
    auth_mode: 'bearer',
    auth_header: '',
    secret_name: 'gone-secret',
    extra_headers: {},
    max_concurrency: 1,
    created_at: Date.now(),
    updated_at: Date.now(),
    revision: 1,
  });
  const apiTestMissingSecret = await request('POST', '/apis/api-missing-secret/test', { body: {} });
  mockState.apis = mockState.apis.filter((api) => api.id !== 'api-missing-secret');
  check(
    'POST /apis/{id}/test missing secret returns ok false',
    apiTestMissingSecret.status === 200 &&
      apiTestMissingSecret.body.ok === false &&
      apiTestMissingSecret.body.latency_ms === 0 &&
      apiTestMissingSecret.body.error === 'not_configured: secret "gone-secret" is not configured',
  );
  assertSchema('TestConnectionResponseSchema', apiTestMissingSecret.body, 'missing secret');
  const apiConns = await request('GET', '/apis/api1/connections');
  check('GET /apis/{id}/connections', apiConns.status === 200 && apiConns.body.connections.length === 3);
  assertSchema('ConnectionsResponseSchema', apiConns.body);
  const apiModels = await request('GET', '/apis/api1/models');
  check('GET /apis/{id}/models', apiModels.status === 200 && apiModels.body.models.length >= 1 && Array.isArray(apiModels.body.warnings));
  assertSchema('ModelsResponseSchema', apiModels.body);
  const noProviders = await request('GET', '/apis/api1/providers?model=openai%2Fgpt-4o');
  check('GET /apis/{id}/providers is empty for an API that is no router', noProviders.status === 200 && noProviders.body.providers.length === 0);
  const routerApi = await request('POST', '/apis', {
    body: { name: 'Router', protocol: 'openrouter', endpoint_mode: 'api', base_url: 'https://router.example/api/v1', auth_mode: 'bearer', max_concurrency: 0 },
  });
  const routerId = routerApi.body.api.id;
  const apiProviders = await request('GET', `/apis/${routerId}/providers?model=deepseek%2Fdeepseek-v3.2`);
  check('GET /apis/{id}/providers lists who serves a model', apiProviders.status === 200 && apiProviders.body.providers.length >= 2);
  assertSchema('ProvidersResponseSchema', apiProviders.body);
  const routerModels = await request('GET', `/apis/${routerId}/models?type=chat`);
  check('GET /apis/{id}/models lists prices', routerModels.body.models.some((m) => m.cached_input_cost_per_million > 0));
  assertSchema('ModelsResponseSchema', routerModels.body);
  await request('DELETE', `/apis/${routerId}`, { body: { expected_revision: 1 } });

  const conns = await request('GET', '/connections');
  check('GET /connections lists seeded connections', conns.status === 200 && conns.body.connections.length === 3);
  assertSchema('ConnectionsResponseSchema', conns.body);
  const connFiltered = await request('GET', '/connections?api_id=api1');
  check('GET /connections?api_id filters', connFiltered.status === 200 && connFiltered.body.connections.every((c) => c.api_id === 'api1'));
  const connGet = await request('GET', '/connections/conn1');
  check(
    'GET /connections/{id}',
    connGet.status === 200 &&
      connGet.body.connection.id === 'conn1' &&
      /^[a-f0-9]{64}$/.test(connGet.body.connection.cache_identity) &&
      !('cache_hints' in connGet.body.connection),
  );
  assertSchema('ConnectionResponseSchema', connGet.body);
  const apiBadClient = await request('POST', '/apis', {
    body: {
      name: 'Bad Client API',
      protocol: 'openai',
      base_url: 'https://example.test/v1',
      endpoint_mode: 'client',
      auth_mode: 'bearer',
      max_concurrency: 1,
    },
  });
  expectError('POST /apis endpoint_mode client -> 400', apiBadClient, 400, 'validation');
  const connCreate = await request('POST', '/connections', {
    body: {
      name: 'Smoke Connection',
      type: 'chat',
      api_id: 'api1',
      model: 'gpt-4o-mini',
      context_size: 4096,
      max_concurrency: 1,
      options: { temperature: 0.5 },
    },
  });
  check('POST /connections creates connection', connCreate.status === 200 && connCreate.body.connection.id && connCreate.body.connection.context_size === 4096);
  assertSchema('ConnectionResponseSchema', connCreate.body);
  const connId = connCreate.body.connection.id;
  const connFolded = await request('POST', '/connections', {
    body: {
      name: 'Folded Options',
      type: 'chat',
      api_id: 'api1',
      model: 'gpt-4o-mini',
      context_size: 4096,
      max_concurrency: 1,
      options: { max_tokens: 100, max_completion_tokens: 250, min_p: 0.1, top_a: 0.2, repetition_penalty: 1.1 },
      scroll: {
        budget: { mode: 'simple', preset: 'traditional', rebuild_turns: 4 },
        cache: {
          ttl_secs: 60,
          billing_mode: 'subscription',
          keepalive: 'off',
          override: {
            profile: 'deepseek-disk',
            bands: [{ from_secs: 0, until_secs: 240, action: 'none' }],
            capabilities: { probe: true, probe_max_tokens: 2048, usage_hit_signal: true },
            pricing: { input_cost_per_token: 0.000001, output_cost_per_token: 0.000002, cache_read_input_cost_per_token: 0.0000001, cache_creation_input_cost_per_token: 0.0000015 },
            economics: { min_interval_secs: 300, miss_cooldown_secs: 120, max_calls_per_hour: 20 },
          },
        },
      },
      party: { specialize: true, max_window: 1024 },
    },
  });
  check(
    'POST /connections folds max_completion_tokens and stores strict scroll/party',
    connFolded.status === 200 &&
      connFolded.body.connection.options.max_tokens === 250 &&
      !('max_completion_tokens' in connFolded.body.connection.options) &&
      connFolded.body.connection.party.specialize === true &&
      connFolded.body.connection.scroll.cache.ttl_secs === 60 &&
      connFolded.body.connection.scroll.cache.billing_mode === 'subscription' &&
      connFolded.body.connection.scroll.cache.keepalive === 'off' &&
      connFolded.body.connection.scroll.cache.override.profile === 'deepseek-disk' &&
      connFolded.body.connection.scroll.cache.override.bands[0].from_secs === 0 &&
      connFolded.body.connection.scroll.cache.override.bands[0].until_secs === 240 &&
      connFolded.body.connection.scroll.cache.override.bands[0].action === 'none' &&
      connFolded.body.connection.scroll.cache.override.capabilities.probe === true &&
      connFolded.body.connection.scroll.cache.override.pricing.input_cost_per_token === 0.000001 &&
      connFolded.body.connection.scroll.cache.override.economics.min_interval_secs === 300,
  );
  assertSchema('ConnectionResponseSchema', connFolded.body, 'folded');
  const connFoldedId = connFolded.body.connection.id;
  const badOptions = await request('POST', '/connections', {
    body: { name: 'Bad Options', type: 'chat', api_id: 'api1', model: 'm', context_size: 4096, max_concurrency: 1, options: { cache_hints: true } },
  });
  expectError('POST /connections unknown/cache_hints option -> 400', badOptions, 400, 'validation');
  const badScroll = await request('POST', '/connections', {
    body: { name: 'Bad Scroll', type: 'chat', api_id: 'api1', model: 'm', context_size: 4096, max_concurrency: 1, scroll: { budget: { bogus: 1 } } },
  });
  expectError('POST /connections unknown scroll key -> 400', badScroll, 400, 'validation');
  const badCacheBilling = await request('POST', '/connections', {
    body: { name: 'Bad Cache Billing', type: 'chat', api_id: 'api1', model: 'm', context_size: 4096, max_concurrency: 1, scroll: { cache: { billing_mode: 'nope' } } },
  });
  expectError('POST /connections unknown scroll.cache.billing_mode -> 400', badCacheBilling, 400, 'validation');
  const badCacheKeepalive = await request('POST', '/connections', {
    body: { name: 'Bad Cache Keepalive', type: 'chat', api_id: 'api1', model: 'm', context_size: 4096, max_concurrency: 1, scroll: { cache: { keepalive: 'nope' } } },
  });
  expectError('POST /connections unknown scroll.cache.keepalive -> 400', badCacheKeepalive, 400, 'validation');
  const badCacheOverride = await request('POST', '/connections', {
    body: { name: 'Bad Cache Override', type: 'chat', api_id: 'api1', model: 'm', context_size: 4096, max_concurrency: 1, scroll: { cache: { override: { bogus: 1 } } } },
  });
  expectError('POST /connections unknown scroll.cache.override key -> 400', badCacheOverride, 400, 'validation');
  const badParty = await request('POST', '/connections', {
    body: { name: 'Bad Party', type: 'chat', api_id: 'api1', model: 'm', context_size: 4096, max_concurrency: 1, party: { nope: true } },
  });
  expectError('POST /connections unknown party field -> 400', badParty, 400, 'validation');
  const badTypeSwitch = await request('PATCH', `/connections/${connFoldedId}`, { body: { expected_revision: 1, type: 'image' } });
  expectError('PATCH /connections type change without options -> 400', badTypeSwitch, 400, 'validation');
  const connPatchStale = await request('PATCH', `/connections/${connId}`, { body: { expected_revision: 9, context_size: 8192 } });
  expectError('PATCH /connections/{id} stale -> 409', connPatchStale, 409, 'conflict');
  const connPatch = await request('PATCH', `/connections/${connId}`, { body: { expected_revision: 1, context_size: 8192 } });
  check('PATCH /connections/{id} updates revision', connPatch.status === 200 && connPatch.body.connection.revision === 2 && connPatch.body.connection.context_size === 8192);
  const picturesToday = await request('GET', `/connections/${connId}/made-today`);
  check('GET /connections/{id}/made-today counts', picturesToday.status === 200 && picturesToday.body.count === 0);
  assertSchema('ConnectionMadeTodayResponseSchema', picturesToday.body);
  const connUses = await request('GET', `/connections/${connId}/uses`);
  check(
    'GET /connections/{id}/uses is empty for an unused one',
    connUses.status === 200 && connUses.body.defaults.length === 0 && connUses.body.chats.length === 0,
  );
  assertSchema('ConnectionUsesResponseSchema', connUses.body);
  const connReplaceSelf = await request('POST', `/connections/${connId}/replace`, { body: { with: connId } });
  expectError('POST /connections/{id}/replace with itself -> 400', connReplaceSelf, 400, 'validation');
  const connReplace = await request('POST', `/connections/${connId}/replace`, { body: { with: 'conn1' } });
  check('POST /connections/{id}/replace', connReplace.status === 200 && connReplace.body.chats.length === 0);
  const connDelStale = await request('DELETE', `/connections/${connId}`, { body: { expected_revision: 1 } });
  expectError('DELETE /connections/{id} stale -> 409', connDelStale, 409, 'conflict');
  const connDel = await request('DELETE', `/connections/${connId}`, { body: { expected_revision: 2 } });
  check('DELETE /connections/{id} ok', connDel.status === 200);
  const connFoldedDel = await request('DELETE', `/connections/${connFoldedId}`, { body: { expected_revision: 1 } });
  check('DELETE folded connection ok', connFoldedDel.status === 200);
  const connDelRef = await request('DELETE', '/connections/conn1', { body: { expected_revision: 1 } });
  expectError('DELETE referenced connection -> 409', connDelRef, 409, 'conflict');
  const connTest = await request('POST', '/connections/conn1/test', { body: {} });
  check('POST /connections/{id}/test returns ok + latency', connTest.status === 200 && connTest.body.ok === true && Number.isInteger(connTest.body.latency_ms));
  assertSchema('TestConnectionResponseSchema', connTest.body);
  // The provider's own maximum goes before the catalog's, larger or smaller.
  const listedModels = await request('GET', '/apis/api1/models?type=chat');
  const listedModel = listedModels.body.models.find((m) => m.id === 'gpt-4.1-mini');
  check('GET /apis/{id}/models names the listed maximum', listedModel.listed_context === 1047576 && listedModel.context_window === 1047576);
  const sized = (model, listed, size) => ({
    name: '', type: 'chat', api_id: 'api1', model, context_size: size, max_concurrency: 0,
    ...(listed === null ? {} : { listed_context: listed }),
  });
  const heldSize = async (method, path, body) => (await request(method, path, { body })).body.connection;
  const listedLarge = await heldSize('POST', '/connections', sized('gpt-4.1-mini', 1047576, 1040000));
  check('listed maximum above the catalog accepts the size', listedLarge.context_size === 1040000 && listedLarge.model_context_window === 1047576);
  const listedSmall = await heldSize('PATCH', `/connections/${listedLarge.id}`, { expected_revision: 1, listed_context: 64000 });
  check('listed maximum below the catalog lowers the size', listedSmall.context_size === 64000);
  const listedGone = await heldSize('PATCH', `/connections/${listedLarge.id}`, { expected_revision: 2, model: 'gpt-4o', context_size: 900000 });
  check('model change drops the listed maximum', listedGone.context_size === 128000 && listedGone.listed_context === undefined);
  await request('DELETE', `/connections/${listedLarge.id}`, { body: { expected_revision: 3 } });
  const lookup = await request('GET', '/models/lookup?provider=openai&model=gpt-4o-mini');
  check('GET /models/lookup found', lookup.status === 200 && lookup.body.found === true && lookup.body.entry.model === 'gpt-4o-mini');
  assertSchema('LookupResponseSchema', lookup.body);
  const online = await request('GET', '/online');
  check('GET /online', online.status === 200 && online.body.models.some((m) => m.for.includes('reword')));

  const lookupMiss = await request('GET', '/models/lookup?provider=openai&model=nope');
  check('GET /models/lookup missing', lookupMiss.status === 200 && lookupMiss.body.found === false && lookupMiss.body.entry === undefined);
  const delSecret = await request('DELETE', '/secrets/smoke-key', { body: {} });
  check('DELETE unreferenced secret ok', delSecret.status === 200);

  // 3b. Mock parity: secrets, APIs, connections, profile config ----
  const p5Snapshot = {
    secrets: JSON.parse(JSON.stringify(mockState.secrets)),
    apis: JSON.parse(JSON.stringify(mockState.apis)),
    connections: JSON.parse(JSON.stringify(mockState.connections)),
    profile: JSON.parse(JSON.stringify(mockState.profile)),
  };
  const p5SubmittedSecretValues = [];

  // Secrets: metadata-only responses, account normalization/overwrite, guards.
  const p5Secrets0 = await request('GET', '/secrets');
  check(
    'p5 secrets list metadata-only raw hides seeded value',
    p5Secrets0.status === 200 &&
      !p5Secrets0.text.includes('sk-mock-secret-value-0000') &&
      p5Secrets0.body.secrets.every((s) => !('value' in s)),
  );
  const p5SecretPut1 = await request('PUT', '/secrets/p5-secret', {
    body: { value: 'p5-secret-one', account: '  WorkAcct  ' },
  });
  p5SubmittedSecretValues.push('p5-secret-one');
  check(
    'p5 secret put normalizes account and returns metadata only',
    p5SecretPut1.status === 200 &&
      p5SecretPut1.body.secret.name === 'p5-secret' &&
      p5SecretPut1.body.secret.account === 'workacct' &&
      p5SecretPut1.body.secret.revision === 1 &&
      !('value' in p5SecretPut1.body.secret) &&
      !p5SecretPut1.text.includes('p5-secret-one'),
  );
  assertSchema('SecretResponseSchema', p5SecretPut1.body, 'p5 put');
  const p5SecretPut2 = await request('PUT', '/secrets/p5-secret', {
    body: { value: 'p5-secret-two' },
  });
  p5SubmittedSecretValues.push('p5-secret-two');
  check(
    'p5 secret put omitted account overwrites prior account and rotates value',
    p5SecretPut2.status === 200 &&
      p5SecretPut2.body.secret.account === '' &&
      p5SecretPut2.body.secret.revision === 2 &&
      p5SecretPut2.body.secret.updated_at > p5SecretPut1.body.secret.updated_at &&
      !p5SecretPut2.text.includes('p5-secret-two') &&
      !p5SecretPut2.text.includes('p5-secret-one'),
  );
  assertSchema('SecretResponseSchema', p5SecretPut2.body, 'p5 put update');
  const p5SecretPut3 = await request('PUT', '/secrets/p5-secret', {
    body: { value: 'p5-secret-three', account: '   ' },
  });
  p5SubmittedSecretValues.push('p5-secret-three');
  check(
    'p5 secret put blank account normalizes empty and bumps revision',
    p5SecretPut3.status === 200 &&
      p5SecretPut3.body.secret.account === '' &&
      p5SecretPut3.body.secret.revision === 3 &&
      !p5SecretPut3.text.includes('p5-secret-three'),
  );
  const p5SecretBadAccount = await request('PUT', '/secrets/p5-secret', {
    body: { value: 'p5-secret-bad', account: 'Bad-Acct' },
  });
  p5SubmittedSecretValues.push('p5-secret-bad');
  expectError('p5 secret put invalid account -> 400 validation', p5SecretBadAccount, 400, 'validation');
  check(
    'p5 secret put invalid account error names account',
    String(p5SecretBadAccount.body.detail ?? '').includes('account'),
  );
  const p5SecretTrim = await request('PUT', '/secrets/%20p5-trimmed%20', {
    body: { value: 'p5-trimmed-value' },
  });
  p5SubmittedSecretValues.push('p5-trimmed-value');
  check(
    'p5 secret put trims stored name',
    p5SecretTrim.status === 200 &&
      p5SecretTrim.body.secret.name === 'p5-trimmed' &&
      p5SecretTrim.body.secret.account === '' &&
      !p5SecretTrim.text.includes('p5-trimmed-value'),
  );
  const p5SecretBlankName = await request('PUT', '/secrets/%20%20', { body: { value: 'x' } });
  expectError('p5 secret put blank name -> 400 validation', p5SecretBlankName, 400, 'validation');
  const p5SecretList = await request('GET', '/secrets');
  check(
    'p5 secrets list hides every submitted value and shows metadata',
    p5SecretList.status === 200 &&
      p5SecretList.body.secrets.some(
        (s) => s.name === 'p5-secret' && s.account === '' && s.revision === 3,
      ) &&
      p5SecretList.body.secrets.some((s) => s.name === 'p5-trimmed') &&
      !p5SubmittedSecretValues.some((v) => p5SecretList.text.includes(v)) &&
      !('value' in p5SecretList.body.secrets.find((s) => s.name === 'p5-secret')),
  );
  assertSchema('SecretsResponseSchema', p5SecretList.body, 'p5 list');
  const p5SecretGuard = await request('DELETE', '/secrets/openai-key', { body: {} });
  expectError('p5 secret delete referenced -> 409 conflict', p5SecretGuard, 409, 'conflict');
  check(
    'p5 secret delete guard message matches server',
    p5SecretGuard.body.error === 'secret is referenced by an API configuration',
  );
  const p5SecretDel = await request('DELETE', '/secrets/p5-secret', { body: {} });
  check(
    'p5 secret delete unreferenced returns empty',
    p5SecretDel.status === 200 && Object.keys(p5SecretDel.body).length === 0,
  );
  const p5SecretTrimDel = await request('DELETE', '/secrets/p5-trimmed', { body: {} });
  check('p5 trimmed secret delete ok', p5SecretTrimDel.status === 200);
  const p5SecretMissingDel = await request('DELETE', '/secrets/p5-missing', { body: {} });
  expectError('p5 secret delete missing -> 404 not_found', p5SecretMissingDel, 404, 'not_found');

  // APIs: full payload, "" clears, CAS current shape, guards, probe.
  const p5ApiBadHeaders = await request('POST', '/apis', {
    body: {
      name: 'P5 Bad Headers API',
      protocol: 'openai',
      base_url: 'https://example.test/v1',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      max_concurrency: 1,
      extra_headers: { Host: 'example.test' },
    },
  });
  expectError('p5 API forbidden extra_headers -> 400 validation', p5ApiBadHeaders, 400, 'validation');
  const p5ApiTwice = await request('POST', '/apis', {
    body: {
      name: 'P5 Twice API',
      protocol: 'openai',
      base_url: 'https://example.test/v1',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      max_concurrency: 1,
      extra_headers: { 'X-Title': 'a', 'x-title': 'b' },
    },
  });
  expectError('p5 API one header in two spellings -> 400 validation', p5ApiTwice, 400, 'validation');
  const p5ApiCreate = await request('POST', '/apis', {
    body: {
      name: 'P5 API',
      protocol: 'openai',
      base_url: 'http://127.0.0.1:8080/v1',
      endpoint_mode: 'fixed',
      fixed_host: '127.0.0.1',
      fixed_port: 8080,
      auth_mode: 'header',
      auth_header: 'X-Auth',
      secret_name: 'openai-key',
      extra_headers: { 'x-API': 'a' },
      max_concurrency: 3,
    },
  });
  check(
    'p5 API create full payload',
    p5ApiCreate.status === 200 &&
      p5ApiCreate.body.api.name === 'P5 API' &&
      p5ApiCreate.body.api.protocol === 'openai' &&
      p5ApiCreate.body.api.base_url === 'http://127.0.0.1:8080/v1' &&
      p5ApiCreate.body.api.endpoint_mode === 'fixed' &&
      p5ApiCreate.body.api.fixed_host === '127.0.0.1' &&
      p5ApiCreate.body.api.fixed_port === 8080 &&
      p5ApiCreate.body.api.auth_mode === 'header' &&
      p5ApiCreate.body.api.auth_header === 'X-Auth' &&
      p5ApiCreate.body.api.secret_name === 'openai-key' &&
      p5ApiCreate.body.api.extra_headers['X-Api'] === 'a' &&
      p5ApiCreate.body.api.max_concurrency === 3 &&
      p5ApiCreate.body.api.revision === 1,
  );
  assertSchema('APIResponseSchema', p5ApiCreate.body, 'p5 create');
  const p5ApiId = p5ApiCreate.body.api.id;
  const p5ApiStale = await request('PATCH', `/apis/${p5ApiId}`, {
    body: { expected_revision: 99, max_concurrency: 9 },
  });
  expectError('p5 API patch stale -> 409 conflict', p5ApiStale, 409, 'conflict');
  check(
    'p5 API conflict carries current APIDTO',
    p5ApiStale.body.current?.id === p5ApiId &&
      p5ApiStale.body.current?.revision === 1 &&
      p5ApiStale.body.current?.name === 'P5 API' &&
      p5ApiStale.body.current?.fixed_host === '127.0.0.1',
  );
  const p5ApiUpdate = await request('PATCH', `/apis/${p5ApiId}`, {
    body: {
      expected_revision: 1,
      name: 'P5 API Updated',
      protocol: 'openai',
      base_url: 'https://api.example.test/v1',
      endpoint_mode: 'api',
      fixed_host: '',
      fixed_port: 0,
      auth_mode: 'bearer',
      auth_header: '',
      secret_name: '',
      extra_headers: {},
      max_concurrency: 6,
    },
  });
  check(
    'p5 API full update clears optional strings and extra_headers with ""/{}',
    p5ApiUpdate.status === 200 &&
      p5ApiUpdate.body.api.revision === 2 &&
      p5ApiUpdate.body.api.name === 'P5 API Updated' &&
      p5ApiUpdate.body.api.base_url === 'https://api.example.test/v1' &&
      p5ApiUpdate.body.api.endpoint_mode === 'api' &&
      p5ApiUpdate.body.api.fixed_host === '' &&
      p5ApiUpdate.body.api.fixed_port === 0 &&
      p5ApiUpdate.body.api.auth_mode === 'bearer' &&
      p5ApiUpdate.body.api.auth_header === '' &&
      p5ApiUpdate.body.api.secret_name === '' &&
      Object.keys(p5ApiUpdate.body.api.extra_headers).length === 0 &&
      p5ApiUpdate.body.api.max_concurrency === 6,
  );
  assertSchema('APIResponseSchema', p5ApiUpdate.body, 'p5 full update');
  const p5ApiNullPatch = await request('PATCH', `/apis/${p5ApiId}`, {
    body: {
      expected_revision: 2,
      name: null,
      auth_header: null,
      secret_name: null,
      fixed_host: null,
      fixed_port: null,
      max_concurrency: null,
    },
  });
  check(
    'p5 API patch null scalars preserve stored values',
    p5ApiNullPatch.status === 200 &&
      p5ApiNullPatch.body.api.revision === 3 &&
      p5ApiNullPatch.body.api.name === 'P5 API Updated' &&
      p5ApiNullPatch.body.api.base_url === 'https://api.example.test/v1' &&
      p5ApiNullPatch.body.api.fixed_host === '' &&
      p5ApiNullPatch.body.api.max_concurrency === 6,
  );
  const p5ApiExtraSet = await request('PATCH', `/apis/${p5ApiId}`, {
    body: { expected_revision: 3, extra_headers: { 'X-One': '1' } },
  });
  check(
    'p5 API patch sets extra_headers',
    p5ApiExtraSet.status === 200 &&
      p5ApiExtraSet.body.api.revision === 4 &&
      p5ApiExtraSet.body.api.extra_headers['X-One'] === '1',
  );
  const p5ApiExtraPreserve = await request('PATCH', `/apis/${p5ApiId}`, {
    body: { expected_revision: 4, max_concurrency: 7 },
  });
  check(
    'p5 API patch absent extra_headers preserves map',
    p5ApiExtraPreserve.status === 200 &&
      p5ApiExtraPreserve.body.api.revision === 5 &&
      p5ApiExtraPreserve.body.api.max_concurrency === 7 &&
      p5ApiExtraPreserve.body.api.extra_headers['X-One'] === '1',
  );
  const p5ApiExtraClear = await request('PATCH', `/apis/${p5ApiId}`, {
    body: { expected_revision: 5, extra_headers: {} },
  });
  check(
    'p5 API patch {} clears extra_headers',
    p5ApiExtraClear.status === 200 &&
      p5ApiExtraClear.body.api.revision === 6 &&
      Object.keys(p5ApiExtraClear.body.api.extra_headers).length === 0,
  );
  const p5ApiTest = await request('POST', `/apis/${p5ApiId}/test`, { body: {} });
  check(
    'p5 API test route ok + latency',
    p5ApiTest.status === 200 &&
      p5ApiTest.body.ok === true &&
      Number.isInteger(p5ApiTest.body.latency_ms),
  );
  assertSchema('TestConnectionResponseSchema', p5ApiTest.body, 'p5 api test');
  const p5ApiTestMissing = await request('POST', '/apis/p5-missing/test', { body: {} });
  expectError('p5 API test missing id -> 404 not_found', p5ApiTestMissing, 404, 'not_found');
  const p5ApiGuard = await request('DELETE', '/apis/api1', { body: { expected_revision: 1 } });
  expectError('p5 API delete referenced -> 409 conflict', p5ApiGuard, 409, 'conflict');
  check(
    'p5 API delete guard message matches server',
    p5ApiGuard.body.error === 'api is referenced by connections',
  );
  const p5ApiDel = await request('DELETE', `/apis/${p5ApiId}`, { body: { expected_revision: 6 } });
  check(
    'p5 temp API delete ok',
    p5ApiDel.status === 200 && Object.keys(p5ApiDel.body).length === 0,
  );
  const p5ApisAfterDelete = await request('GET', '/apis');
  check(
    'p5 APIs after temp cleanup list seed API only',
    p5ApisAfterDelete.status === 200 &&
      p5ApisAfterDelete.body.apis.length === 1 &&
      p5ApisAfterDelete.body.apis[0].id === 'api1',
  );

  // API/connection probe configuration failures: 200 {ok:false,error}.
  mockState.apis.push({
    id: 'p5-api-gone-secret',
    name: 'P5 Missing Secret API',
    protocol: 'openai',
    base_url: 'https://example.test/v1',
    endpoint_mode: 'api',
    fixed_host: '',
    fixed_port: 0,
    auth_mode: 'bearer',
    auth_header: '',
    secret_name: 'p5-gone-secret',
    extra_headers: {},
    max_concurrency: 1,
    created_at: Date.now(),
    updated_at: Date.now(),
    revision: 1,
  });
  const p5ProbeApi = await request('POST', '/apis/p5-api-gone-secret/test', { body: {} });
  check(
    'p5 API test missing secret -> 200 ok false with server-style error',
    p5ProbeApi.status === 200 &&
      p5ProbeApi.body.ok === false &&
      p5ProbeApi.body.latency_ms === 0 &&
      p5ProbeApi.body.error === 'not_configured: secret "p5-gone-secret" is not configured',
  );
  assertSchema('TestConnectionResponseSchema', p5ProbeApi.body, 'p5 missing secret api');
  const p5UnresolvedConn = await request('POST', '/connections', {
    body: {
      name: 'P5 Unresolved Connection',
      type: 'chat',
      api_id: 'p5-api-gone-secret',
      model: 'p5-model',
      tokenizer: '',
      context_size: 4096,
      max_concurrency: 1,
      options: {},
    },
  });
  check(
    'p5 unresolved connection omits cache_identity',
    p5UnresolvedConn.status === 200 &&
      p5UnresolvedConn.body.connection.id &&
      !('cache_identity' in p5UnresolvedConn.body.connection),
  );
  assertSchema('ConnectionResponseSchema', p5UnresolvedConn.body, 'p5 unresolved');
  const p5UnresolvedConnId = p5UnresolvedConn.body.connection.id;
  const p5ProbeConn = await request('POST', `/connections/${p5UnresolvedConnId}/test`, { body: {} });
  check(
    'p5 connection test missing secret -> 200 ok false with server-style error',
    p5ProbeConn.status === 200 &&
      p5ProbeConn.body.ok === false &&
      p5ProbeConn.body.latency_ms === 0 &&
      p5ProbeConn.body.error === 'not_configured: secret "p5-gone-secret" is not configured',
  );
  assertSchema('TestConnectionResponseSchema', p5ProbeConn.body, 'p5 missing secret conn');
  const p5ConnTestUnknown = await request('POST', '/connections/p5-missing/test', { body: {} });
  expectError('p5 connection test missing id -> 404 not_found', p5ConnTestUnknown, 404, 'not_found');
  const p5UnresolvedDel = await request('DELETE', `/connections/${p5UnresolvedConnId}`, {
    body: { expected_revision: 1 },
  });
  check('p5 unresolved temp connection delete ok', p5UnresolvedDel.status === 200);
  mockState.apis = mockState.apis.filter((api) => api.id !== 'p5-api-gone-secret');

  // Connections: full payload, raw null clearing, cache identity semantics.
  const p5ConnCreate = await request('POST', '/connections', {
    body: {
      name: 'P5 Full Connection',
      type: 'chat',
      api_id: 'api1',
      model: 'gpt-4o-mini',
      tokenizer: 'cl100k_base',
      context_size: 8192,
      options: {
        temperature: 0.6,
        top_p: 0.9,
        reasoning: 'high',
        reasoning_effort: 'medium',
        thinking: true,
        include_reasoning: true,
        extra_params: { verbosity: 'low' },
      },
      provider_config: {
        allow: ['OpenAI', 'openai'],
        order: ['openai'],
        fallback: ['anthropic'],
        allow_fallbacks: false,
        sticky: true,
      },
      extra_headers: { 'X-Conn': 'one' },
      max_concurrency: 3,
      scroll: { budget: { mode: 'simple', preset: 'traditional', rebuild_turns: 2 }, cache: { ttl_secs: 30, billing_mode: 'payg', keepalive: 'auto', override: { profile: 'deepseek-disk' } } },
      party: { specialize: true, max_window: 2048 },
    },
  });
  check(
    'p5 connection create full payload with canonical provider_config',
    p5ConnCreate.status === 200 &&
      p5ConnCreate.body.connection.revision === 1 &&
      p5ConnCreate.body.connection.tokenizer === 'cl100k_base' &&
      p5ConnCreate.body.connection.provider_config.allow.join(',') === 'OpenAI' &&
      p5ConnCreate.body.connection.provider_config.order.join(',') === 'openai' &&
      p5ConnCreate.body.connection.provider_config.fallback.join(',') === 'anthropic' &&
      p5ConnCreate.body.connection.provider_config.allow_fallbacks === false &&
      p5ConnCreate.body.connection.provider_config.sticky === true &&
      /^[a-f0-9]{64}$/.test(String(p5ConnCreate.body.connection.cache_identity ?? '')) &&
      p5ConnCreate.body.connection.scroll.cache.ttl_secs === 30 &&
      p5ConnCreate.body.connection.scroll.cache.billing_mode === 'payg' &&
      p5ConnCreate.body.connection.scroll.cache.keepalive === 'auto' &&
      p5ConnCreate.body.connection.scroll.cache.override.profile === 'deepseek-disk' &&
      p5ConnCreate.body.connection.party.specialize === true &&
      p5ConnCreate.body.connection.party.max_window === undefined,
  );
  assertSchema('ConnectionResponseSchema', p5ConnCreate.body, 'p5 create');
  const p5ConnId = p5ConnCreate.body.connection.id;
  const p5ConnIdentity0 = p5ConnCreate.body.connection.cache_identity;
  const p5ConnUpdate = await request('PATCH', `/connections/${p5ConnId}`, {
    body: {
      expected_revision: 1,
      name: 'P5 Full Connection Renamed',
      type: 'chat',
      api_id: 'api1',
      model: 'gpt-4o-mini',
      tokenizer: '',
      context_size: 4096,
      options: {
        temperature: 0.7,
        top_p: 0.9,
        reasoning: 'high',
        reasoning_effort: 'medium',
        thinking: true,
        include_reasoning: true,
        extra_params: { verbosity: 'low' },
      },
      provider_config: {
        allow: ['OpenAI'],
        order: ['openai'],
        fallback: ['anthropic'],
        allow_fallbacks: false,
        sticky: true,
      },
      extra_headers: { 'X-Updated': 'two' },
      max_concurrency: 5,
      scroll: { budget: { mode: 'simple', preset: 'traditional', rebuild_turns: 4 }, cache: { ttl_secs: 60, billing_mode: 'subscription', keepalive: 'off', override: { profile: 'mimo-hybrid' } } },
      party: { specialize: false, max_window: 1024 },
    },
  });
  check(
    'p5 connection full update clears tokenizer and keeps cache identity for non-cache fields',
    p5ConnUpdate.status === 200 &&
      p5ConnUpdate.body.connection.revision === 2 &&
      p5ConnUpdate.body.connection.name === 'P5 Full Connection Renamed' &&
      p5ConnUpdate.body.connection.tokenizer === '' &&
      p5ConnUpdate.body.connection.context_size === 4096 &&
      p5ConnUpdate.body.connection.max_concurrency === 5 &&
      p5ConnUpdate.body.connection.options.temperature === 0.7 &&
      p5ConnUpdate.body.connection.extra_headers['X-Updated'] === 'two' &&
      p5ConnUpdate.body.connection.scroll.budget.rebuild_turns === 4 &&
      p5ConnUpdate.body.connection.scroll.cache.ttl_secs === 60 &&
      p5ConnUpdate.body.connection.scroll.cache.billing_mode === 'subscription' &&
      p5ConnUpdate.body.connection.scroll.cache.keepalive === 'off' &&
      p5ConnUpdate.body.connection.scroll.cache.override.profile === 'mimo-hybrid' &&
      p5ConnUpdate.body.connection.party.max_window === undefined &&
      !('specialize' in p5ConnUpdate.body.connection.party) &&
      p5ConnUpdate.body.connection.cache_identity === p5ConnIdentity0,
  );
  const p5ConnReason = await request('PATCH', `/connections/${p5ConnId}`, {
    body: {
      expected_revision: 2,
      options: {
        temperature: 0.7,
        top_p: 0.9,
        reasoning: 'low',
        reasoning_effort: 'medium',
        thinking: true,
        include_reasoning: true,
        extra_params: { verbosity: 'low' },
      },
    },
  });
  const p5ConnIdentity1 = p5ConnReason.body.connection?.cache_identity;
  check(
    'p5 connection cache identity changes on cache-affecting options.reasoning',
    p5ConnReason.status === 200 &&
      p5ConnReason.body.connection.revision === 3 &&
      /^[a-f0-9]{64}$/.test(String(p5ConnIdentity1 ?? '')) &&
      p5ConnIdentity1 !== p5ConnIdentity0,
  );
  const p5ConnRouting = await request('PATCH', `/connections/${p5ConnId}`, {
    body: {
      expected_revision: 3,
      provider_config: {
        allow: ['OpenAI'],
        order: ['openai', 'anthropic'],
        fallback: ['anthropic'],
        allow_fallbacks: false,
        sticky: true,
      },
    },
  });
  const p5ConnIdentity2 = p5ConnRouting.body.connection?.cache_identity;
  check(
    'p5 connection cache identity changes on provider_config routing',
    p5ConnRouting.status === 200 &&
      p5ConnRouting.body.connection.revision === 4 &&
      p5ConnRouting.body.connection.provider_config.order.join(',') === 'openai,anthropic' &&
      /^[a-f0-9]{64}$/.test(String(p5ConnIdentity2 ?? '')) &&
      p5ConnIdentity2 !== p5ConnIdentity1,
  );
  const p5ConnNulls = await request('PATCH', `/connections/${p5ConnId}`, {
    body: {
      expected_revision: 4,
      options: null,
      provider_config: null,
      scroll: null,
      party: null,
    },
  });
  const p5ConnIdentity3 = p5ConnNulls.body.connection?.cache_identity;
  check(
    'p5 connection raw null blocks clear to {} and change cache identity',
    p5ConnNulls.status === 200 &&
      p5ConnNulls.body.connection.revision === 5 &&
      Object.keys(p5ConnNulls.body.connection.options).length === 0 &&
      Object.keys(p5ConnNulls.body.connection.provider_config).length === 0 &&
      Object.keys(p5ConnNulls.body.connection.scroll).length === 0 &&
      Object.keys(p5ConnNulls.body.connection.party).length === 0 &&
      p5ConnNulls.body.connection.tokenizer === '' &&
      p5ConnNulls.body.connection.model === 'gpt-4o-mini' &&
      p5ConnNulls.body.connection.max_concurrency === 5 &&
      p5ConnNulls.body.connection.extra_headers['X-Updated'] === 'two' &&
      /^[a-f0-9]{64}$/.test(String(p5ConnIdentity3 ?? '')) &&
      p5ConnIdentity3 !== p5ConnIdentity2,
  );
  assertSchema('ConnectionResponseSchema', p5ConnNulls.body, 'p5 raw null');
  const p5ConnBadOptions = await request('PATCH', `/connections/${p5ConnId}`, {
    body: { expected_revision: 5, options: { bogus_option: true } },
  });
  expectError('p5 connection non-null invalid options rejected -> 400', p5ConnBadOptions, 400, 'validation');
  const p5ConnTypeNull = await request('PATCH', `/connections/${p5ConnId}`, {
    body: { expected_revision: 5, type: 'image', options: null, model: 'mock-image' },
  });
  const p5ConnIdentity4 = p5ConnTypeNull.body.connection?.cache_identity;
  check(
    'p5 connection type change accepts explicit null options',
    p5ConnTypeNull.status === 200 &&
      p5ConnTypeNull.body.connection.revision === 6 &&
      p5ConnTypeNull.body.connection.type === 'image' &&
      p5ConnTypeNull.body.connection.model === 'mock-image' &&
      Object.keys(p5ConnTypeNull.body.connection.options).length === 0 &&
      /^[a-f0-9]{64}$/.test(String(p5ConnIdentity4 ?? '')) &&
      p5ConnIdentity4 !== p5ConnIdentity3,
  );
  assertSchema('ConnectionResponseSchema', p5ConnTypeNull.body, 'p5 type null');
  const p5ConnTest = await request('POST', `/connections/${p5ConnId}/test`, { body: {} });
  check(
    'p5 connection test ok + latency',
    p5ConnTest.status === 200 &&
      p5ConnTest.body.ok === true &&
      Number.isInteger(p5ConnTest.body.latency_ms),
  );
  assertSchema('TestConnectionResponseSchema', p5ConnTest.body, 'p5 conn test');
  const p5ConnDel = await request('DELETE', `/connections/${p5ConnId}`, {
    body: { expected_revision: 6 },
  });
  check(
    'p5 temp connection delete ok',
    p5ConnDel.status === 200 && Object.keys(p5ConnDel.body).length === 0,
  );
  const p5ConnGuard = await request('DELETE', '/connections/conn1', { body: { expected_revision: 1 } });
  expectError('p5 connection delete referenced -> 409 conflict', p5ConnGuard, 409, 'conflict');
  check(
    'p5 connection delete guard message matches server',
    p5ConnGuard.body.error === 'connection is referenced',
  );

  // Profile config: mixed patch+clear, CAS current shape, validation matrix.
  const p5Profile0 = await request('GET', '/profile/config');
  const p5ProfileRev0 = p5Profile0.body.revision;
  const p5Effective0 = await request('GET', '/profile/effective');
  check(
    'p5 seeded role defaults intact before profile checks',
    p5Effective0.status === 200 &&
      p5Effective0.body.values.chat.connection_id === 'conn1' &&
      p5Effective0.body.values.image.connection_id === 'conn3' &&
      p5Effective0.body.values.guided.connection_id === 'conn2',
  );
  const p5Mixed = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p5ProfileRev0,
      patch: {
        generation: { api_slots: 7 },
        image: { width: 777 },
        prompting: { promptbook: ['pb-p5-a', 'pb-p5-b'], lorebook: ['lb-p5'] },
      },
      clear: ['generation.api_slots', 'image.width'],
    },
  });
  check(
    'p5 profile mixed patch+clear: clear wins over patched same paths',
    p5Mixed.status === 200 &&
      p5Mixed.body.revision === p5ProfileRev0 + 1 &&
      p5Mixed.body.values.generation.api_slots === undefined &&
      p5Mixed.body.values.image.width === undefined &&
      p5Mixed.body.values.prompting.promptbook.join(',') === 'pb-p5-a,pb-p5-b' &&
      p5Mixed.body.values.prompting.lorebook.join(',') === 'lb-p5',
  );
  assertSchema('ProfileConfigResponseSchema', p5Mixed.body, 'p5 mixed');
  let p5Rev = p5Mixed.body.revision;
  const p5EffectiveMix = await request('GET', '/profile/effective');
  check(
    'p5 effective restores shipped defaults after clear',
    p5EffectiveMix.status === 200 &&
      p5EffectiveMix.body.values.generation.api_slots === defaultsSnapshot.profile_values.generation.api_slots &&
      p5EffectiveMix.body.values.image.width === defaultsSnapshot.profile_values.image.width &&
      p5EffectiveMix.body.values.prompting.promptbook.join(',') === 'pb-p5-a,pb-p5-b' &&
      p5EffectiveMix.body.values.prompting.lorebook.join(',') === 'lb-p5',
  );
  const p5ProfileStale = await request('PATCH', '/profile/config', {
    body: { expected_revision: p5ProfileRev0, patch: { image: { height: 900 } } },
  });
  expectError('p5 profile stale expected_revision -> 409 conflict', p5ProfileStale, 409, 'conflict');
  check(
    'p5 profile conflict current carries values/revision/updated_at',
    p5ProfileStale.body.current &&
      p5ProfileStale.body.current.revision === p5Rev &&
      typeof p5ProfileStale.body.current.updated_at === 'number' &&
      JSON.stringify(p5ProfileStale.body.current.values) === JSON.stringify(p5Mixed.body.values),
  );
  const p5StaleInvalid = await request('PATCH', '/profile/config', {
    body: { expected_revision: p5ProfileRev0, patch: { generation: { bogus_p5: 1 } } },
  });
  expectError('p5 profile invalid patch beats stale revision -> 400 validation', p5StaleInvalid, 400, 'validation');
  const p5ExpectInvalid = async (name, payload, detailIncludes = '') => {
    const res = await request('PATCH', '/profile/config', {
      body: { expected_revision: p5Rev, ...payload },
    });
    expectError(name, res, 400, 'validation');
    if (detailIncludes) {
      check(
        `${name}: detail names ${detailIncludes}`,
        String(res.body.detail ?? '').includes(detailIncludes),
        `detail=${JSON.stringify(res.body.detail)}`,
      );
    }
    return res;
  };
  await p5ExpectInvalid('p5 profile unknown leaf -> 400', { patch: { party: { bogus: 1 } } });
  await p5ExpectInvalid('p5 profile wrong type -> 400', { patch: { generation: { api_slots: 'six' } } });
  await p5ExpectInvalid('p5 profile generation int min -> 400', { patch: { generation: { connection_slots: -1 } } });
  await p5ExpectInvalid('p5 profile adaptive bool type -> 400', { patch: { generation: { adaptive: { enabled: 'yes' } } } });
  await p5ExpectInvalid('p5 profile image int min -> 400', { patch: { image: { max_tokens: 0 } } });
  await p5ExpectInvalid('p5 profile image cfg exclusive min -> 400', { patch: { image: { cfg: 0 } } });
  await p5ExpectInvalid('p5 profile focus enum -> 400', { patch: { prompting: { image: { focus: 'nope' } } } });
  await p5ExpectInvalid('p5 profile scene limit enum -> 400', { patch: { party: { world_advance: 'far' } } });
  await p5ExpectInvalid('p5 profile scene limit text type -> 400', { patch: { prompting: { advance: { beat: 1 } } } });
  await p5ExpectInvalid('p5 profile promptbook array type -> 400', { patch: { prompting: { promptbook: 'pb' } } });
  await p5ExpectInvalid('p5 profile lorebook array item type -> 400', { patch: { prompting: { lorebook: ['ok', 2] } } });
  await p5ExpectInvalid('p5 profile user_character_id type -> 400', { patch: { party: { user_character_id: 42 } } });
  await p5ExpectInvalid('p5 profile clear unknown path -> 400', { clear: ['prompting.unknown'] });
  await p5ExpectInvalid('p5 profile conflicting patch keys -> 400', {
    patch: { generation: { api_slots: 3 }, 'generation.api_slots': 4 },
  });
  await p5ExpectInvalid(
    'p5 profile chat connection missing ref -> 400',
    { patch: { chat: { connection_id: 'p5-missing-conn' } } },
    'chat.connection_id',
  );
  await p5ExpectInvalid(
    'p5 profile image role wrong connection type -> 400',
    { patch: { image: { connection_id: 'conn1' } } },
    'must reference an image connection',
  );
  await p5ExpectInvalid(
    'p5 profile image text role wrong connection type -> 400',
    { patch: { image: { text_connection_id: 'conn3' } } },
    'must reference a chat connection',
  );
  await p5ExpectInvalid(
    'p5 profile guided role wrong connection type -> 400',
    { patch: { guided: { connection_id: 'conn3' } } },
    'guided.connection_id',
  );
  await p5ExpectInvalid(
    'p5 profile party pair nested half -> 400',
    { patch: { party: { role: { response_connection_id: 'conn1' } } } },
    'must be set together',
  );
  await p5ExpectInvalid(
    'p5 profile party pair dotted half -> 400',
    { patch: { 'party.role.generation_connection_id': 'conn2' } },
    'must be set together',
  );
  await p5ExpectInvalid(
    'p5 profile guided invalid template -> 400',
    { patch: { guided: { universe: { template: '{{NOPE}} {{BRIEF}}' } } } },
    'guided.universe.template',
  );
  await p5ExpectInvalid(
    'p5 profile guided invalid schema keyword -> 400',
    { patch: { guided: { scenario: { schema: '{"type":"object","bad":1}' } } } },
    'guided.scenario.schema',
  );
  await p5ExpectInvalid(
    'p5 profile guided invalid schema JSON -> 400',
    { patch: { guided: { character: { schema: '{bad json' } } } },
    'guided.character.schema',
  );
  const p5ProfileStill = await request('GET', '/profile/config');
  check(
    'p5 profile validation failures leave state unchanged',
    p5ProfileStill.body.revision === p5Rev &&
      JSON.stringify(p5ProfileStill.body.values) === JSON.stringify(p5Mixed.body.values),
  );
  const p5Pair = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p5Rev,
      patch: {
        'party.role.response_connection_id': 'conn1',
        'party.role.generation_connection_id': 'conn2',
      },
    },
  });
  check(
    'p5 profile dotted party pair expands and stores both refs',
    p5Pair.status === 200 &&
      p5Pair.body.revision === p5Rev + 1 &&
      p5Pair.body.values.party.role.response_connection_id === 'conn1' &&
      p5Pair.body.values.party.role.generation_connection_id === 'conn2',
  );
  p5Rev = p5Pair.body.revision;
  const p5PairHalfClear = await request('PATCH', '/profile/config', {
    body: { expected_revision: p5Rev, clear: ['party.role.response_connection_id'] },
  });
  expectError('p5 profile clearing one party pair half -> 400', p5PairHalfClear, 400, 'validation');
  check(
    'p5 profile pair half clear error names pair',
    String(p5PairHalfClear.body.detail ?? '').includes('must be set together'),
  );
  const p5PairClear = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p5Rev,
      clear: ['party.role.response_connection_id', 'party.role.generation_connection_id'],
    },
  });
  check(
    'p5 profile clearing both party pair halves ok',
    p5PairClear.status === 200 &&
      p5PairClear.body.revision === p5Rev + 1 &&
      p5PairClear.body.values.party.role?.response_connection_id === undefined &&
      p5PairClear.body.values.party.role?.generation_connection_id === undefined,
  );
  p5Rev = p5PairClear.body.revision;
  const p5ValidPatch = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p5Rev,
      patch: {
        generation: {
          max_chat_jobs: 12,
          connection_slots: 2,
          max_global_jobs: 16,
          adaptive: {
            enabled: false,
            min_concurrency: 2,
            pool_max: 4,
            increment_timer_secs: 30,
            initial_cooldown_secs: 0,
            max_cooldown_secs: 120,
            max_retry_wait_secs: 10,
            max_attempts: 3,
          },
        },
        image: { max_tokens: 2048, max_turns: 4, width: 512, height: 512, steps: 12, cfg: 7.5 },
        prompting: {
          image: {
            focus: 'npc',
            focus_instructions: { npc: 'Focus on the active NPC.' },
            style: 'ink',
            textgen_pre: 'pre',
            textgen_post: 'post',
          },
          advance: { beat: 'one beat' },
          scene: { final_role: 'assistant' },
          promptbook: ['pb-keep'],
          lorebook: ['lb-keep'],
        },
        party: { user_character_id: 'ch1', world_advance: 'beat' },
        guided: {
          universe: {
            template: '{{CONTEXT}}{{BRIEF}}',
            schema: '{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}',
          },
        },
      },
    },
  });
  check(
    'p5 profile valid queue/image/focus/prompt/guided schema patch accepted',
    p5ValidPatch.status === 200 &&
      p5ValidPatch.body.revision === p5Rev + 1 &&
      p5ValidPatch.body.values.generation.adaptive.enabled === false &&
      p5ValidPatch.body.values.generation.adaptive.initial_cooldown_secs === 0 &&
      p5ValidPatch.body.values.generation.max_chat_jobs === 12 &&
      p5ValidPatch.body.values.image.cfg === 7.5 &&
      p5ValidPatch.body.values.image.max_tokens === 2048 &&
      p5ValidPatch.body.values.prompting.image.focus === 'npc' &&
      p5ValidPatch.body.values.prompting.image.focus_instructions.npc === 'Focus on the active NPC.' &&
      p5ValidPatch.body.values.prompting.image.style === 'ink' &&
      p5ValidPatch.body.values.prompting.image.textgen_pre === 'pre' &&
      p5ValidPatch.body.values.prompting.image.textgen_post === 'post' &&
      p5ValidPatch.body.values.prompting.advance.beat === 'one beat' &&
      p5ValidPatch.body.values.party.world_advance === 'beat' &&
      p5ValidPatch.body.values.prompting.scene.final_role === 'assistant' &&
      p5ValidPatch.body.values.prompting.promptbook.join(',') === 'pb-keep' &&
      p5ValidPatch.body.values.prompting.lorebook.join(',') === 'lb-keep' &&
      p5ValidPatch.body.values.party.user_character_id === 'ch1' &&
      p5ValidPatch.body.values.guided.universe.template === '{{CONTEXT}}{{BRIEF}}',
  );
  assertSchema('ProfileConfigResponseSchema', p5ValidPatch.body, 'p5 valid schema');
  p5Rev = p5ValidPatch.body.revision;
  const p5EffectiveValid = await request('GET', '/profile/effective');
  check(
    'p5 effective reflects valid queue/image/focus/prompt/guided patch',
    p5EffectiveValid.status === 200 &&
      p5EffectiveValid.body.values.generation.adaptive.enabled === false &&
      p5EffectiveValid.body.values.image.cfg === 7.5 &&
      p5EffectiveValid.body.values.prompting.image.focus === 'npc' &&
      p5EffectiveValid.body.values.prompting.promptbook.join(',') === 'pb-keep' &&
      p5EffectiveValid.body.values.prompting.lorebook.join(',') === 'lb-keep' &&
      p5EffectiveValid.body.values.party.user_character_id === 'ch1' &&
      p5EffectiveValid.body.values.guided.universe.template === '{{CONTEXT}}{{BRIEF}}',
  );
  const p5ClearMix = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p5Rev,
      patch: { image: { width: 600 } },
      clear: ['image.cfg', 'prompting.image.focus', 'prompting.promptbook'],
    },
  });
  check(
    'p5 profile clear+patch clears stored leaves while applying patch',
    p5ClearMix.status === 200 &&
      p5ClearMix.body.revision === p5Rev + 1 &&
      p5ClearMix.body.values.image.width === 600 &&
      p5ClearMix.body.values.image.cfg === undefined &&
      p5ClearMix.body.values.prompting.image.focus === undefined &&
      p5ClearMix.body.values.prompting.promptbook === undefined,
  );
  p5Rev = p5ClearMix.body.revision;
  const p5EffectiveClear = await request('GET', '/profile/effective');
  check(
    'p5 effective restores shipped defaults for cleared queue/image/focus leaves',
    p5EffectiveClear.status === 200 &&
      p5EffectiveClear.body.values.image.cfg === defaultsSnapshot.profile_values.image.cfg &&
      p5EffectiveClear.body.values.prompting.image.focus === defaultsSnapshot.profile_values.prompting.image.focus &&
      JSON.stringify(p5EffectiveClear.body.values.prompting.promptbook) ===
        JSON.stringify(defaultsSnapshot.profile_values.prompting.promptbook),
  );

  // Restore seeded provider + profile rows for later smoke sections.
  mockState.secrets = p5Snapshot.secrets;
  mockState.apis = p5Snapshot.apis;
  mockState.connections = p5Snapshot.connections;
  mockState.profile = p5Snapshot.profile;
  const p5RestoredProfile = await request('GET', '/profile/config');
  check(
    'p5 state restored for later sections',
    p5RestoredProfile.status === 200 &&
      p5RestoredProfile.body.revision === p5ProfileRev0 &&
      mockState.secrets.some((s) => s.name === 'openai-key') &&
      mockState.apis.length === 1 &&
      mockState.apis[0].id === 'api1' &&
      mockState.connections.length === 3 &&
      mockState.connections.map((c) => c.id).join(',') === 'conn1,conn2,conn3',
  );
  const p5RestoredEffective = await request('GET', '/profile/effective');
  check(
    'p5 restored seeded role defaults for later sections',
    p5RestoredEffective.status === 200 &&
      p5RestoredEffective.body.values.chat.connection_id === 'conn1' &&
      p5RestoredEffective.body.values.image.connection_id === 'conn3' &&
      p5RestoredEffective.body.values.guided.connection_id === 'conn2',
  );

  // 4. Universes / characters / lorebooks / promptbook / quick replies -------
  const universes = await request('GET', '/universes');
  check('GET /universes includes seeded cards', universes.status === 200 && universes.body.universes.length === 2 && universes.body.universes.some((u) => u.id === 'u1'));
  assertSchema('UniversesResponseSchema', universes.body);
  const seedUniverse = universes.body.universes.find((u) => u.id === 'u1');
  check(
    'seeded universe exposes canonical name + derived created_date',
    /^[0-9A-Z@]{3,4}_.+/.test(seedUniverse.name) &&
      seedUniverse.name.endsWith('_' + seedUniverse.display_name) &&
      seedUniverse.display_name === 'The Ember Tavern' &&
      /^\d{4}-\d{2}-\d{2}$/.test(seedUniverse.created_date),
  );
  const universeGet = await request('GET', '/universes/u1');
  check(
    'GET /universes/u1 includes created_date',
    universeGet.status === 200 &&
      universeGet.body.universe.id === 'u1' &&
      universeGet.body.universe.created_date === seedUniverse.created_date,
  );
  const uCreate = await request('POST', '/universes', {
    body: {
      name: 'smoke-universe',
      created_date: '2024-02-29',
      data: {
        instructions: [{ name: 'Setting', instructions: 'A quiet harbor at dawn.', scope: ['user', 'party', 'universe'] }],
        post_instructions: [],
        scenarios: [{ name: 'Morning', instruction: 'Gulls cry above the pier.', greetings: ['The harbor wakes slowly.'] }],
        characters: [
          {
            key: 'harbor-master',
            name: 'The Harbor Master',
            data: {
              description: { description: 'A weathered man with a ledger.' },
            },
          },
        ],
        lorebook: [{ key: 'The Pier', position: 0, spec: { description: 'Old timber pier stretching into the fog.' } }],
        regex: { request: [], response: [] },
      },
      tags: ['smoke'],
    },
  });
  check(
    'POST /universes creates canonical dated card',
    uCreate.status === 200 &&
      uCreate.body.universe.name === '6TO_smoke-universe' &&
      uCreate.body.universe.display_name === 'smoke-universe' &&
      uCreate.body.universe.created_date === '2024-02-29' &&
      uCreate.body.universe.revision === 1,
  );
  assertSchema('UniverseResponseSchema', uCreate.body);
  const uId = uCreate.body.universe.id;
  const uBadRegex = await request('POST', '/universes', {
    body: {
      name: 'bad-regex-card',
      data: {
        regex: { response: [{ name: 'bad', find: 'x', targets: ['to_party_generation'], flags: 'g' }] },
      },
    },
  });
  expectError('POST /universes invalid card regex -> 400', uBadRegex, 400, 'validation');
  const uBadExt = await request('POST', '/universes', {
    body: {
      name: 'bad-ext-card',
      data: {
        extensions: [
          {
            ext_uid: 'demo.bad',
            namespaces: [{ name: 'stats', fields: [{ name: 'hp', type: 'number' }] }],
            displays: [{ name: 'stats', data: 'stats', fields: ['undeclared'] }],
          },
        ],
      },
    },
  });
  expectError('POST /universes invalid extension definition -> 400', uBadExt, 400, 'validation');
  const uBadScenarioScope = await request('POST', '/universes', {
    body: {
      name: 'bad-scope-card',
      data: {
        scenarios: [{ name: 'Scoped', instruction: 'x', scope: ['user'], greetings: [] }],
      },
    },
  });
  expectError('POST /universes scenario scope field rejected -> 400', uBadScenarioScope, 400, 'validation');
  const uOldCast = await request('POST', '/universes', {
    body: { name: 'old-cast-card', data: { cast: [{ key: 'k', name: 'N' }] } },
  });
  expectError('POST /universes with the removed cast field -> 400', uOldCast, 400, 'validation');
  const uBadKey = await request('POST', '/universes', {
    body: {
      name: 'bad-key-card',
      data: { characters: [{ key: 'Not A Key', name: 'N', data: { description: { description: '' } } }] },
    },
  });
  expectError('POST /universes invalid character key -> 400', uBadKey, 400, 'validation');
  const uBadDate = await request('POST', '/universes', {
    body: { name: 'bad-date-card', created_date: '2024-02-30', data: { instructions: [] } },
  });
  expectError('POST /universes invalid created_date -> 400', uBadDate, 400, 'validation');
  const uBadDateRange = await request('POST', '/universes', {
    body: { name: 'bad-range-card', created_date: '1999-12-31', data: { instructions: [] } },
  });
  expectError('POST /universes out-of-range created_date -> 400', uBadDateRange, 400, 'validation');
  const uBadNamePrefix = await request('POST', '/universes', {
    body: { name: '6TO_Prefixed', data: { instructions: [] } },
  });
  expectError('POST /universes reserved prefix name -> 400', uBadNamePrefix, 400, 'validation');
  const uSlot = await request('POST', '/universes', {
    body: { name: 'smoke-universe', created_date: '2024-02-29', data: { instructions: [] } },
  });
  check(
    'POST /universes duplicate display allocates identity slot',
    uSlot.status === 200 &&
      uSlot.body.universe.name === '6TO0_smoke-universe' &&
      uSlot.body.universe.display_name === 'smoke-universe' &&
      uSlot.body.universe.created_date === '2024-02-29',
  );
  const uSlotId = uSlot.body.universe.id;
  const uSlotDel = await request('DELETE', `/universes/${uSlotId}`, { body: { expected_revision: 1 } });
  check('DELETE identity-slot card ok', uSlotDel.status === 200);
  const uPatchStale = await request('PUT', `/universes/${uId}`, { body: { expected_revision: 9, name: 'smoke-universe', data: { instructions: [] } } });
  expectError('PUT /universes/{id} stale -> 409', uPatchStale, 409, 'conflict');
  const sceneCard = await request('POST', '/universes', { body: { name: 'scene-card', data: { scenarios: [{ name: 'Night' }, { name: 'Day' }] } } });
  const sceneId = sceneCard.body.universe.id;
  const sceneChat = await request('POST', '/chats', { body: { name: 'Scene', universe_id: sceneId, scenario: 'Night', connection_id: 'conn1', promptbook_refs: [] } });
  const sceneRenamed = await request('PUT', `/universes/${sceneId}`, {
    body: { expected_revision: 1, name: 'scene-card', data: { scenarios: [{ name: 'Midnight' }, { name: 'Day' }] }, renamed_scenarios: { Night: 'Midnight' } },
  });
  const sceneState = await request('GET', `/chats/${sceneChat.body.chat?.id}/state`);
  check(
    'PUT /universes/{id} renames a scenario in its chats and not in the card data',
    sceneRenamed.status === 200 &&
      !('renamed_scenarios' in sceneRenamed.body.universe) &&
      sceneState.body.settings?.values.scenario === 'Midnight',
  );
  const sceneWrong = await request('PUT', `/universes/${sceneId}`, {
    body: { expected_revision: 2, name: 'scene-card', data: { scenarios: [{ name: 'Day' }] }, renamed_scenarios: { Midnight: 'Dusk' } },
  });
  expectError('PUT /universes/{id} rename to a scenario that is not there -> 400', sceneWrong, 400, 'validation');
  await request('DELETE', `/chats/${sceneChat.body.chat?.id}`, { body: { expected_revision: 1 } });
  await request('DELETE', `/universes/${sceneId}`, { body: { expected_revision: 2 } });
  const uUpdate = await request('PUT', `/universes/${uId}`, {
    body: { expected_revision: 1, name: 'smoke-universe-2', data: { instructions: [{ name: 'Setting', instructions: 'A lively harbor at noon.' }] }, tags: ['smoke', 'updated'] },
  });
  check(
    'PUT /universes/{id} keeps code/created_date and updates display name',
    uUpdate.status === 200 &&
      uUpdate.body.universe.revision === 2 &&
      uUpdate.body.universe.name === '6TO_smoke-universe-2' &&
      uUpdate.body.universe.display_name === 'smoke-universe-2' &&
      uUpdate.body.universe.created_date === '2024-02-29',
  );
  const uRecode = await request('PUT', `/universes/${uId}`, {
    body: { expected_revision: 2, name: 'smoke-universe-2', created_date: '2025-01-02', data: { instructions: [{ name: 'Setting', instructions: 'A harbor at dusk.' }] } },
  });
  check(
    'PUT /universes/{id} created_date recomputes code and preserves display',
    uRecode.status === 200 &&
      uRecode.body.universe.revision === 3 &&
      uRecode.body.universe.name === '728_smoke-universe-2' &&
      uRecode.body.universe.display_name === 'smoke-universe-2' &&
      uRecode.body.universe.created_date === '2025-01-02',
  );
  const uBadDateUpdate = await request('PUT', `/universes/${uId}`, {
    body: { expected_revision: 3, name: 'smoke-universe-2', created_date: '2024-13-01', data: { instructions: [] } },
  });
  expectError('PUT /universes/{id} invalid created_date -> 400', uBadDateUpdate, 400, 'validation');
  const uPutExtra = await request('PUT', `/universes/${uId}`, {
    body: { expected_revision: 3, name: 'smoke-universe-2', data: { instructions: [] }, bogus: true },
  });
  expectError('PUT /universes/{id} unknown body field -> 400', uPutExtra, 400, 'validation');
  const uPutMissingData = await request('PUT', `/universes/${uId}`, {
    body: { expected_revision: 3, name: 'smoke-universe-2' },
  });
  check(
    'PUT /universes/{id} missing data decodes Go zero CardData -> 200',
    uPutMissingData.status === 200 &&
      uPutMissingData.body.universe.revision === 4 &&
      Object.keys(uPutMissingData.body.universe.data ?? {}).length === 0,
  );
  const uConflictOther = await request('POST', '/universes', {
    body: { name: 'smoke-other', created_date: '2025-01-02', data: { instructions: [] } },
  });
  check('POST /universes other card at same code', uConflictOther.status === 200 && uConflictOther.body.universe.name === '728_smoke-other');
  const uConflictOtherId = uConflictOther.body.universe.id;
  const uRenameConflict = await request('PUT', `/universes/${uId}`, {
    body: { expected_revision: 4, name: 'smoke-other', created_date: '2025-01-02', data: { instructions: [] } },
  });
  expectError('PUT /universes rename onto occupied canonical -> 409', uRenameConflict, 409, 'conflict');
  const uConflictOtherDel = await request('DELETE', `/universes/${uConflictOtherId}`, { body: { expected_revision: 1 } });
  check('DELETE conflicting card ok', uConflictOtherDel.status === 200);
  const uDelStale = await request('DELETE', `/universes/${uId}`, { body: { expected_revision: 1 } });
  expectError('DELETE /universes/{id} stale -> 409', uDelStale, 409, 'conflict');
  const uDel = await request('DELETE', `/universes/${uId}`, { body: { expected_revision: 4 } });
  check('DELETE /universes/{id} ok', uDel.status === 200);

  const characters = await request('GET', '/characters');
  check('GET /characters includes seeded sheets', characters.status === 200 && characters.body.characters.length === 2);
  assertSchema('CharactersResponseSchema', characters.body);
  const seedCharacter = characters.body.characters.find((c) => c.id === 'ch1');
  check(
    'seeded character exposes canonical name + derived created_date',
    /^[0-9A-Z@]{3,4}_.+/.test(seedCharacter.name) &&
      seedCharacter.name.endsWith('_' + seedCharacter.display_name) &&
      seedCharacter.display_name === 'Mara Vell' &&
      /^\d{4}-\d{2}-\d{2}$/.test(seedCharacter.created_date),
  );
  const charGet = await request('GET', '/characters/ch1');
  check(
    'GET /characters/ch1 includes created_date',
    charGet.status === 200 &&
      charGet.body.character.id === 'ch1' &&
      charGet.body.character.created_date === seedCharacter.created_date,
  );
  const chCreate = await request('POST', '/characters', {
    body: {
      name: 'Smoke Hero',
      created_date: '2024-02-29',
      data: {
        description: { description: 'A traveler looking for work.' },
        entries: [{ key: 'Hero Lore', position: 0, spec: { description: 'Hero lore text.' } }],
      },
    },
  });
  check(
    'POST /characters creates canonical dated sheet',
    chCreate.status === 200 &&
      chCreate.body.character.name === '6TO_Smoke Hero' &&
      chCreate.body.character.display_name === 'Smoke Hero' &&
      chCreate.body.character.created_date === '2024-02-29',
  );
  assertSchema('CharacterResponseSchema', chCreate.body);
  const chId = chCreate.body.character.id;
  const chBadDate = await request('POST', '/characters', {
    body: { name: 'Bad Date Hero', created_date: '2024-02-30', data: { description: { description: 'x' } } },
  });
  expectError('POST /characters invalid created_date -> 400', chBadDate, 400, 'validation');
  const chUpdStale = await request('PUT', `/characters/${chId}`, {
    body: { expected_revision: 4, name: 'Smoke Hero', data: { description: { description: 'x' } } },
  });
  expectError('PUT /characters/{id} stale -> 409', chUpdStale, 409, 'conflict');
  const chPutExtra = await request('PUT', `/characters/${chId}`, {
    body: { expected_revision: 1, name: 'Smoke Hero', data: { description: { description: 'x' } }, extra: 1 },
  });
  expectError('PUT /characters/{id} unknown body field -> 400', chPutExtra, 400, 'validation');
  const chPutBadData = await request('PUT', `/characters/${chId}`, {
    body: { expected_revision: 1, name: 'Smoke Hero', data: { description: { content: 'legacy' } } },
  });
  expectError('PUT /characters/{id} wrong data shape -> 400', chPutBadData, 400, 'validation');
  const chUpdate = await request('PUT', `/characters/${chId}`, {
    body: { expected_revision: 1, name: 'Smoke Hero', data: { description: { description: 'Updated description.' } } },
  });
  check(
    'PUT /characters/{id} updates sheet and preserves identity',
    chUpdate.status === 200 &&
      chUpdate.body.character.revision === 2 &&
      chUpdate.body.character.name === '6TO_Smoke Hero' &&
      chUpdate.body.character.display_name === 'Smoke Hero' &&
      chUpdate.body.character.created_date === '2024-02-29',
  );
  const chRecode = await request('PUT', `/characters/${chId}`, {
    body: { expected_revision: 2, name: 'Smoke Hero', created_date: '2025-01-02', data: { description: { description: 'Updated description.' } } },
  });
  check(
    'PUT /characters/{id} created_date recomputes code',
    chRecode.status === 200 &&
      chRecode.body.character.revision === 3 &&
      chRecode.body.character.name === '728_Smoke Hero' &&
      chRecode.body.character.display_name === 'Smoke Hero' &&
      chRecode.body.character.created_date === '2025-01-02',
  );
  const chBadEntry = await request('POST', '/characters', {
    body: { name: 'Bad Entry Hero', data: { description: { description: 'x' }, entries: [{ key: 'E', position: 0, spec: { description: 'x', bogus: 1 } }] } },
  });
  expectError('POST /characters unknown lore spec field -> 400', chBadEntry, 400, 'validation');
  const chDelStale = await request('DELETE', `/characters/${chId}`, { body: { expected_revision: 1 } });
  expectError('DELETE /characters/{id} stale -> 409', chDelStale, 409, 'conflict');
  const chDel = await request('DELETE', `/characters/${chId}`, { body: { expected_revision: 3 } });
  check('DELETE /characters/{id} ok', chDel.status === 200);

  const lorebooks = await request('GET', '/lorebooks');
  check('GET /lorebooks lists user books', lorebooks.status === 200 && lorebooks.body.lorebooks.length === 2);
  assertSchema('LorebooksResponseSchema', lorebooks.body);
  const seedBook = lorebooks.body.lorebooks.find((b) => b.id === 'lb1');
  check(
    'seeded lorebook exposes canonical name + derived created_date',
    /^[0-9A-Z@]{3,4}_.+/.test(seedBook.name) &&
      seedBook.name.endsWith('_' + seedBook.display_name) &&
      seedBook.display_name === 'Ember Tavern Lore' &&
      /^\d{4}-\d{2}-\d{2}$/.test(seedBook.created_date),
  );
  const lbDetail = await request('GET', '/lorebooks/lb1');
  check(
    'GET /lorebooks/lb1 includes entries + created_date',
    lbDetail.status === 200 &&
      lbDetail.body.lorebook.id === 'lb1' &&
      lbDetail.body.lorebook.created_date === seedBook.created_date &&
      lbDetail.body.entries.length === 2,
  );
  assertSchema('LorebookDetailResponseSchema', lbDetail.body);
  const lbCreate = await request('POST', '/lorebooks', {
    body: { name: 'smoke-lore', created_date: '2024-02-29', tags: ['smoke'] },
  });
  check(
    'POST /lorebooks creates canonical dated book',
    lbCreate.status === 200 &&
      lbCreate.body.lorebook.id &&
      lbCreate.body.lorebook.name === '6TO_smoke-lore' &&
      lbCreate.body.lorebook.display_name === 'smoke-lore' &&
      lbCreate.body.lorebook.created_date === '2024-02-29' &&
      lbCreate.body.lorebook.revision === 1,
  );
  assertSchema('LorebookResponseSchema', lbCreate.body);
  const lbId = lbCreate.body.lorebook.id;
  const lbBadDate = await request('POST', '/lorebooks', { body: { name: 'bad-lore', created_date: '2024-02-30' } });
  expectError('POST /lorebooks invalid created_date -> 400', lbBadDate, 400, 'validation');
  const lbSlot = await request('POST', '/lorebooks', { body: { name: 'smoke-lore', created_date: '2024-02-29' } });
  check(
    'POST /lorebooks duplicate display allocates slot',
    lbSlot.status === 200 && lbSlot.body.lorebook.name === '6TO0_smoke-lore' && lbSlot.body.lorebook.created_date === '2024-02-29',
  );
  const lbSlotDel = await request('DELETE', `/lorebooks/${lbSlot.body.lorebook.id}`, { body: { expected_revision: 1 } });
  check('DELETE identity-slot lorebook ok', lbSlotDel.status === 200);
  const lbEntryCreate = await request('POST', `/lorebooks/${lbId}/entries`, {
    body: { key: 'Entry One', position: 0, spec: { description: 'Smoke entry text.' } },
  });
  check('POST /lorebooks/{id}/entries creates entry', lbEntryCreate.status === 200 && lbEntryCreate.body.entry.key === 'Entry One' && lbEntryCreate.body.entry.position === 0);
  assertSchema('LorebookEntryResponseSchema', lbEntryCreate.body);
  const lbEntryId = lbEntryCreate.body.entry.id;
  const lbEntry2Create = await request('POST', `/lorebooks/${lbId}/entries`, {
    body: { key: 'Entry Two', position: 1, spec: { description: 'Second smoke entry.' } },
  });
  check('POST /lorebooks/{id}/entries creates second entry', lbEntry2Create.status === 200 && lbEntry2Create.body.entry.key === 'Entry Two');
  const lbEntry2Id = lbEntry2Create.body.entry.id;
  const lbEntryDup = await request('POST', `/lorebooks/${lbId}/entries`, {
    body: { key: 'Entry One', position: 9, spec: { description: 'Duplicate key.' } },
  });
  expectError('POST lorebook entry duplicate key -> 409 with current', lbEntryDup, 409, 'conflict');
  check(
    'duplicate lorebook entry conflict carries current entry',
    lbEntryDup.body.current?.id === lbEntryId && lbEntryDup.body.current?.revision === 1,
  );
  const lbEntries = await request('GET', `/lorebooks/${lbId}/entries`);
  check(
    'GET /lorebooks/{id}/entries lists entries in position order',
    lbEntries.status === 200 &&
      lbEntries.body.entries.length === 2 &&
      lbEntries.body.entries.map((e) => e.id).join(',') === `${lbEntryId},${lbEntry2Id}`,
  );
  assertSchema('LorebookEntriesResponseSchema', lbEntries.body);
  const lbReorderMissing = await request('POST', `/lorebooks/${lbId}/entries/reorder`, {
    body: { expected_revision: 1, entry_ids: [lbEntryId] },
  });
  expectError('POST reorder incomplete entry_ids -> 400', lbReorderMissing, 400, 'validation');
  const lbReorderUnknown = await request('POST', `/lorebooks/${lbId}/entries/reorder`, {
    body: { expected_revision: 1, entry_ids: [lbEntryId, 'missing-entry'] },
  });
  expectError('POST reorder unknown entry id -> 400', lbReorderUnknown, 400, 'validation');
  const lbReorderDup = await request('POST', `/lorebooks/${lbId}/entries/reorder`, {
    body: { expected_revision: 1, entry_ids: [lbEntryId, lbEntryId] },
  });
  expectError('POST reorder duplicate entry id -> 400', lbReorderDup, 400, 'validation');
  const lbReorder = await request('POST', `/lorebooks/${lbId}/entries/reorder`, {
    body: { expected_revision: 1, entry_ids: [lbEntry2Id, lbEntryId] },
  });
  check(
    'POST /lorebooks/{id}/entries/reorder reorders + bumps revisions',
    lbReorder.status === 200 &&
      lbReorder.body.entries.map((e) => e.id).join(',') === `${lbEntry2Id},${lbEntryId}` &&
      lbReorder.body.entries[0].position === 0 &&
      lbReorder.body.entries[0].revision === 2 &&
      lbReorder.body.entries[1].position === 1 &&
      lbReorder.body.entries[1].revision === 2,
  );
  assertSchema('LorebookEntriesResponseSchema', lbReorder.body, 'reorder');
  const lbAfterReorder = await request('GET', `/lorebooks/${lbId}`);
  check(
    'reorder bumps book revision and preserves created_date',
    lbAfterReorder.status === 200 &&
      lbAfterReorder.body.lorebook.revision === 2 &&
      lbAfterReorder.body.lorebook.created_date === '2024-02-29' &&
      lbAfterReorder.body.entries.map((e) => e.id).join(',') === `${lbEntry2Id},${lbEntryId}`,
  );
  const lbReorderStale = await request('POST', `/lorebooks/${lbId}/entries/reorder`, {
    body: { expected_revision: 1, entry_ids: [lbEntryId, lbEntry2Id] },
  });
  expectError('POST reorder stale book revision -> 409', lbReorderStale, 409, 'conflict');
  const lbReorderSame = await request('POST', `/lorebooks/${lbId}/entries/reorder`, {
    body: { expected_revision: 2, entry_ids: [lbEntry2Id, lbEntryId] },
  });
  check(
    'POST reorder same order is a no-op',
    lbReorderSame.status === 200 &&
      lbReorderSame.body.entries[0].revision === 2 &&
      lbReorderSame.body.entries[1].revision === 2,
  );
  const lbEntryUpdStale = await request('PUT', `/lorebooks/${lbId}/entries/${lbEntryId}`, {
    body: { expected_revision: 1, key: 'Entry One', spec: { description: 'Stale smoke entry.' } },
  });
  expectError('PUT lorebook entry stale -> 409 with current', lbEntryUpdStale, 409, 'conflict');
  check('lorebook entry update conflict carries current revision', lbEntryUpdStale.body.current?.revision === 2);
  const lbEntryUpd = await request('PUT', `/lorebooks/${lbId}/entries/${lbEntryId}`, {
    body: { expected_revision: 2, key: 'Entry One', spec: { description: 'Updated smoke entry.' } },
  });
  check('PUT lorebook entry updates revision', lbEntryUpd.status === 200 && lbEntryUpd.body.entry.revision === 3);
  const lbEntryDelStale = await request('DELETE', `/lorebooks/${lbId}/entries/${lbEntry2Id}`, { body: { expected_revision: 1 } });
  expectError('DELETE lorebook entry stale -> 409', lbEntryDelStale, 409, 'conflict');
  const lbEntryDel = await request('DELETE', `/lorebooks/${lbId}/entries/${lbEntry2Id}`, { body: { expected_revision: 2 } });
  check('DELETE lorebook entry ok', lbEntryDel.status === 200);
  const lbUpdate = await request('PUT', `/lorebooks/${lbId}`, { body: { expected_revision: 2, name: 'smoke-lore-2', tags: ['smoke'] } });
  check(
    'PUT /lorebooks/{id} keeps code/created_date and updates display name',
    lbUpdate.status === 200 &&
      lbUpdate.body.lorebook.revision === 3 &&
      lbUpdate.body.lorebook.name === '6TO_smoke-lore-2' &&
      lbUpdate.body.lorebook.display_name === 'smoke-lore-2' &&
      lbUpdate.body.lorebook.created_date === '2024-02-29',
  );
  const lbRecode = await request('PUT', `/lorebooks/${lbId}`, {
    body: { expected_revision: 3, name: 'smoke-lore-2', created_date: '2025-01-02', tags: ['smoke'] },
  });
  check(
    'PUT /lorebooks/{id} created_date recomputes code',
    lbRecode.status === 200 &&
      lbRecode.body.lorebook.revision === 4 &&
      lbRecode.body.lorebook.name === '728_smoke-lore-2' &&
      lbRecode.body.lorebook.display_name === 'smoke-lore-2' &&
      lbRecode.body.lorebook.created_date === '2025-01-02',
  );
  const lbBadDateUpdate = await request('PUT', `/lorebooks/${lbId}`, {
    body: { expected_revision: 4, name: 'smoke-lore-2', created_date: '2024-02-30' },
  });
  expectError('PUT /lorebooks/{id} invalid created_date -> 400', lbBadDateUpdate, 400, 'validation');
  const lbDelStale = await request('DELETE', `/lorebooks/${lbId}`, { body: { expected_revision: 3 } });
  expectError('DELETE /lorebooks/{id} stale -> 409', lbDelStale, 409, 'conflict');
  const lbDel = await request('DELETE', `/lorebooks/${lbId}`, { body: { expected_revision: 4 } });
  check('DELETE /lorebooks/{id} ok', lbDel.status === 200);
  const lbMissing = await request('GET', `/lorebooks/${lbId}`);
  expectError('GET missing lorebook -> 404', lbMissing, 404, 'not_found');

  const pbList = await request('GET', '/promptbook');
  check('GET /promptbook lists entries', pbList.status === 200 && pbList.body.entries.length === 2);
  assertSchema('PromptbookEntriesResponseSchema', pbList.body);
  const pbCreate = await request('POST', '/promptbook', { body: { name: 'smoke-prompt', placement: 'instruction', text: 'Smoke prompt text.' } });
  check('POST /promptbook creates entry', pbCreate.status === 200 && pbCreate.body.entry.name === 'smoke-prompt');
  assertSchema('PromptbookEntryResponseSchema', pbCreate.body);
  const pbId = pbCreate.body.entry.id;
  const pbUpdStale = await request('PUT', `/promptbook/${pbId}`, { body: { expected_revision: 9, name: 'smoke-prompt', placement: 'post', text: 'x' } });
  expectError('PUT /promptbook/{id} stale -> 409', pbUpdStale, 409, 'conflict');
  const pbUpdate = await request('PUT', `/promptbook/${pbId}`, { body: { expected_revision: 1, name: 'smoke-prompt', placement: 'post', text: 'Updated prompt text.' } });
  check('PUT /promptbook/{id} updates entry', pbUpdate.status === 200 && pbUpdate.body.entry.revision === 2 && pbUpdate.body.entry.placement === 'post');
  const pbScopeUpdate = await request('PUT', `/promptbook/${pbId}`, {
    body: {
      expected_revision: 2,
      name: 'smoke-prompt',
      placement: 'post',
      text: 'Updated prompt text.',
      scope: [' universe ', 'user', 'universe'],
    },
  });
  check(
    'PUT /promptbook/{id} normalizes scope canonically',
    pbScopeUpdate.status === 200 &&
      pbScopeUpdate.body.entry.revision === 3 &&
      pbScopeUpdate.body.entry.scope.join(',') === 'user,universe',
  );
  assertSchema('PromptbookEntryResponseSchema', pbScopeUpdate.body, 'scope');
  const pbScopeEmpty = await request('PUT', `/promptbook/${pbId}`, {
    body: { expected_revision: 3, name: 'smoke-prompt', placement: 'post', text: 'Updated prompt text.', scope: [] },
  });
  check(
    'PUT /promptbook/{id} empty scope means all surfaces',
    pbScopeEmpty.status === 200 &&
      pbScopeEmpty.body.entry.revision === 4 &&
      pbScopeEmpty.body.entry.scope.join(',') === 'user,party,universe',
  );
  const pbScopeBad = await request('PUT', `/promptbook/${pbId}`, {
    body: { expected_revision: 4, name: 'smoke-prompt', placement: 'post', text: 'x', scope: ['nope'] },
  });
  expectError('PUT /promptbook/{id} invalid scope -> 400', pbScopeBad, 400, 'validation');
  const pbGet = await request('GET', `/promptbook/${pbId}`);
  check('GET /promptbook/{id}', pbGet.status === 200 && pbGet.body.entry.id === pbId && pbGet.body.entry.revision === 4);
  const pbDelStale = await request('DELETE', `/promptbook/${pbId}`, { body: { expected_revision: 1 } });
  expectError('DELETE /promptbook/{id} stale -> 409', pbDelStale, 409, 'conflict');
  const pbDel = await request('DELETE', `/promptbook/${pbId}`, { body: { expected_revision: 4 } });
  check('DELETE /promptbook/{id} ok', pbDel.status === 200);

  const qrList = await request('GET', '/quick-replies');
  check('GET /quick-replies lists entries', qrList.status === 200 && qrList.body.entries.length === 4);
  assertSchema('QuickRepliesResponseSchema', qrList.body);
  const qrCreate = await request('POST', '/quick-replies', { body: { name: 'Smoke Reply', shortcut: ' Smoke ', text: 'Smoke reply text.' } });
  check('POST /quick-replies normalizes shortcut to /smoke', qrCreate.status === 200 && qrCreate.body.entry.shortcut === '/smoke');
  assertSchema('QuickReplyResponseSchema', qrCreate.body);
  const qrId = qrCreate.body.entry.id;
  const qrDup = await request('POST', '/quick-replies', { body: { name: 'Other', shortcut: '/smoke', text: 'dup' } });
  expectError('POST /quick-replies duplicate shortcut -> 409', qrDup, 409, 'conflict');
  const qrReserved = await request('POST', '/quick-replies', { body: { name: 'Roll', shortcut: 'ROLL', text: 'nope' } });
  expectError('POST /quick-replies reserved shortcut normalized lowercase -> 400', qrReserved, 400, 'validation');
  const qrReorder = await request('POST', '/quick-replies/reorder', { body: { ids: [qrId] } });
  check('POST /quick-replies/reorder reorders', qrReorder.status === 200 && qrReorder.body.entries[0].id === qrId && qrReorder.body.entries[0].position === 0);
  assertSchema('QuickRepliesResponseSchema', qrReorder.body, 'reorder');
  const qrUpdate = await request('PUT', `/quick-replies/${qrId}`, {
    body: { expected_revision: 2, name: 'Smoke Reply', shortcut: '/smoke2', text: 'Updated smoke reply.', category: 'smoke' },
  });
  check('PUT /quick-replies/{id} updates', qrUpdate.status === 200 && qrUpdate.body.entry.shortcut === '/smoke2' && qrUpdate.body.entry.revision === 3);
  const qrUpdateReserved = await request('PUT', `/quick-replies/${qrId}`, {
    body: { expected_revision: 3, name: 'Smoke Reply', shortcut: '/DB', text: 'Updated smoke reply.' },
  });
  expectError('PUT /quick-replies/{id} reserved shortcut -> 400', qrUpdateReserved, 400, 'validation');
  const qrUpdateDupShortcut = await request('PUT', `/quick-replies/${qrId}`, {
    body: { expected_revision: 3, name: 'Smoke Reply', shortcut: 'GREET', text: 'Updated smoke reply.' },
  });
  expectError('PUT /quick-replies/{id} case-insensitive duplicate shortcut -> 409', qrUpdateDupShortcut, 409, 'conflict');
  check('quick reply shortcut conflict carries existing entry', qrUpdateDupShortcut.body.current?.shortcut === '/greet');
  const qrDel = await request('DELETE', `/quick-replies/${qrId}`, { body: { expected_revision: 3 } });
  check('DELETE /quick-replies/{id} ok', qrDel.status === 200);
  const qrReorderPermutation = await request('POST', '/quick-replies/reorder', {
    body: { ids: ['qr3', 'unknown-id', 'qr2', 'qr3'] },
  });
  check(
    'POST /quick-replies/reorder lenient permutation lists ids then appends omitted',
    qrReorderPermutation.status === 200 &&
      qrReorderPermutation.body.entries.map((e) => e.id).join(',') === 'qr3,qr2,qr1,qr4' &&
      qrReorderPermutation.body.entries.every((e, index) => e.position === index),
  );
  assertSchema('QuickRepliesResponseSchema', qrReorderPermutation.body, 'permutation');

  // 5. Shared files / templates / bundles ------------------------------------
  const shared = await request('GET', '/shared-files');
  check('GET /shared-files public lists file', shared.status === 200 && shared.body.files.length === 1 && shared.body.files[0].name === 'starter-universe.json' && shared.body.files[0].size > 0);
  assertSchema('SharedFilesResponseSchema', shared.body);
  const sharedProfile = await request('GET', '/shared-files?root=profile');
  check('GET /shared-files?root=profile lists file', sharedProfile.status === 200 && sharedProfile.body.files.some((f) => f.name === 'my-quick-replies.json'));
  const sharedDl = await request('GET', '/shared-files/starter-universe.json');
  check(
    'GET /shared-files/{name} returns private no-store bytes',
    sharedDl.status === 200 &&
      String(sharedDl.headers.get('content-type') ?? '').includes('application/json') &&
      String(sharedDl.headers.get('cache-control') ?? '').includes('no-store') &&
      sharedDl.text.startsWith('{'),
  );
  const sharedBadRoot = await request('GET', '/shared-files?root=secret');
  expectError('GET /shared-files invalid root -> 400', sharedBadRoot, 400, 'validation');
  const sharedBadName = await request('GET', '/shared-files/bad.exe');
  expectError('GET /shared-files disallowed extension -> 400', sharedBadName, 400, 'validation');

  const templates = await request('GET', '/library/templates');
  check(
    'GET /library/templates lists generated shipped templates',
    templates.status === 200 &&
      templates.body.universes.length >= 5 &&
      templates.body.characters.length >= 5 &&
      templates.body.lorebooks.length >= 1 &&
      templates.body.lorebooks.every((t) => t.entries.length === t.lore && t.entries.every((e) => e.name && e.note)) &&
      templates.body.warnings.length === 0 &&
      templates.body.universes.every((t) => t.name && t.display_name && typeof t.imported === 'boolean'),
  );
  assertSchema('TemplatesResponseSchema', templates.body);
  const tplUniverse = templates.body.universes[0].name;
  const tplCharacter = templates.body.characters[0].name;
  const templatesImport = await request('POST', '/library/templates/import', {
    body: { universes: [tplUniverse], characters: [tplCharacter], mode: 'copy' },
  });
  check(
    'POST /library/templates/import imports selected',
    templatesImport.status === 200 &&
      templatesImport.body.tally.added >= 2 &&
      Array.isArray(templatesImport.body.unresolved),
  );
  assertSchema('TemplatesImportResponseSchema', templatesImport.body);
  const templatesAfter = await request('GET', '/library/templates');
  check(
    'template list reflects imported state',
    templatesAfter.body.universes.some((u) => u.name === tplUniverse && u.imported === true) &&
      templatesAfter.body.characters.some((c) => c.name === tplCharacter && c.imported === true),
  );
  const tplLorebook = templates.body.lorebooks[0];
  const tplLorebookImport = await request('POST', '/library/templates/import', {
    body: { universes: [], characters: [], lorebooks: [tplLorebook.name], mode: 'skip' },
  });
  const tplBook = (await request('GET', '/lorebooks')).body.lorebooks.find((b) => b.name === tplLorebook.name);
  check(
    'POST /library/templates/import adds a shipped lorebook with its entries',
    tplLorebookImport.status === 200 && tplLorebookImport.body.tally.added === 1 && tplBook?.size.entries === tplLorebook.lore,
  );
  const templatesBad = await request('POST', '/library/templates/import', { body: { universes: ['missing'], characters: [], mode: 'skip' } });
  expectError('POST /library/templates/import unknown template -> 400', templatesBad, 400, 'validation');
  const tplImportSkipDup = await request('POST', '/library/templates/import', {
    body: { universes: [tplUniverse], characters: [tplCharacter], mode: 'skip' },
  });
  const tplImportOverwriteDup = await request('POST', '/library/templates/import', {
    body: { universes: [tplUniverse], characters: [tplCharacter], mode: 'overwrite' },
  });
  const tplImportCopyDup = await request('POST', '/library/templates/import', {
    body: { universes: [tplUniverse], characters: [tplCharacter], mode: 'copy' },
  });
  check(
    'templates identical re-import is duplicate under skip/overwrite/copy',
    tplImportSkipDup.status === 200 &&
      tplImportSkipDup.body.tally.duplicate === 2 &&
      tplImportOverwriteDup.status === 200 &&
      tplImportOverwriteDup.body.tally.duplicate === 2 &&
      tplImportCopyDup.status === 200 &&
      tplImportCopyDup.body.tally.duplicate === 2,
  );
  const tplUniverse2 = templates.body.universes.find((t) => t.name !== tplUniverse).name;
  const tplSelect = await request('POST', '/library/templates/import', {
    body: { universes: [tplUniverse2], characters: [], mode: 'skip' },
  });
  check(
    'templates import only selected kind/name + empty unresolved',
    tplSelect.status === 200 &&
      tplSelect.body.tally.added === 1 &&
      tplSelect.body.unresolved.length === 0 &&
      tplSelect.body.warnings.length === 0,
  );
  assertSchema('TemplatesImportResponseSchema', tplSelect.body, 'selected');
  const templatesAfterSelect = await request('GET', '/library/templates');
  check(
    'template list marks newly imported entry and leaves others unimported',
    templatesAfterSelect.status === 200 &&
      templatesAfterSelect.body.universes.find((u) => u.name === tplUniverse2)?.imported === true &&
      templatesAfterSelect.body.characters.some((c) => c.imported === false),
  );
  const templatesBadMode = await request('POST', '/library/templates/import', {
    body: { universes: [], characters: [], mode: 'bogus' },
  });
  expectError('POST /library/templates/import invalid mode -> 400', templatesBadMode, 400, 'validation');

  const bundle = await request('GET', '/bundles/export/universe/u1');
  check(
    'GET /bundles/export returns JSON bundle',
    bundle.status === 200 &&
      bundle.body.format === 'chronicles-decree' &&
      bundle.body.version === 1 &&
      bundle.body.kind === 'universe' &&
      bundle.body.items.length === 1,
  );
  assertSchema('JSONBundleSchema', bundle.body);
  const bundleItem = { ...bundle.body.items[0], name: 'ember-tavern-copy' };
  const importCopy = await request('POST', '/bundles/import', {
    body: { mode: 'copy', bundle: { format: 'chronicles-decree', version: 1, kind: 'universe', items: [bundleItem] } },
  });
  check(
    'POST /bundles/import adds new entity',
    importCopy.status === 200 &&
      importCopy.body.tally.added === 1 &&
      importCopy.body.results.length === 1 &&
      importCopy.body.results[0].action === 'added' &&
      typeof importCopy.body.results[0].id === 'string',
  );
  assertSchema('BundleImportResponseSchema', importCopy.body);
  const importDup = await request('POST', '/bundles/import', {
    body: { mode: 'skip', bundle: { format: 'chronicles-decree', version: 1, kind: 'universe', items: [bundleItem] } },
  });
  check(
    'POST /bundles/import duplicate detection',
    importDup.status === 200 && importDup.body.tally.duplicate === 1 && importDup.body.results[0].action === 'duplicate',
  );

  // Where a record came from, and the way back to it.
  const sourceItem = { ...bundleItem, name: 'ember-tavern-source' };
  const sourceImport = await request('POST', '/bundles/import', {
    body: {
      mode: 'skip',
      file: 'ember.json',
      bundle: { format: 'chronicles-decree', version: 1, kind: 'universe', items: [sourceItem] },
    },
  });
  const sourceId = sourceImport.body.results[0].id;
  const sourceFresh = await request('GET', `/library/sources/universe/${sourceId}`);
  check(
    'an imported card names its file and has nothing to reset',
    sourceFresh.status === 200 &&
      sourceFresh.body.source.origin === 'file' &&
      sourceFresh.body.source.name === 'ember.json' &&
      sourceFresh.body.source.edited === false &&
      sourceFresh.body.source.resettable === true,
  );
  assertSchema('EntitySourceResponseSchema', sourceFresh.body);
  const sourceCard = await request('GET', `/universes/${sourceId}`);
  const sourceEdited = await request('PUT', `/universes/${sourceId}`, {
    body: {
      expected_revision: sourceCard.body.universe.revision,
      name: 'ember-tavern-source',
      version: '9.9',
      data: { instructions: [] },
    },
  });
  const sourceStale = await request('POST', `/library/sources/universe/${sourceId}/reset`, {
    body: { expected_revision: sourceCard.body.universe.revision },
  });
  expectError('POST /library/sources reset with an old revision -> 409', sourceStale, 409, 'conflict');
  const sourceReset = await request('POST', `/library/sources/universe/${sourceId}/reset`, {
    body: { expected_revision: sourceEdited.body.universe.revision },
  });
  const sourceBack = await request('GET', `/universes/${sourceId}`);
  check(
    'reset brings the imported card back',
    sourceReset.status === 200 &&
      sourceReset.body.source.edited === false &&
      sourceBack.body.universe.version === sourceCard.body.universe.version,
  );
  const sourceNone = await request('GET', '/library/sources/universe/u1');
  check('a card made here has no source', sourceNone.body.source.origin === '');

  const linkBad = await request('POST', '/library/links/import', { body: { url: 'file:///c:/a.json', mode: 'skip' } });
  expectError('POST /library/links/import takes web addresses only -> 400', linkBad, 400, 'validation');
  const linkImport = await request('POST', '/library/links/import', {
    body: { url: 'https://cards.example/new/tavern.json', mode: 'skip' },
  });
  check('POST /library/links/import adds the card', linkImport.status === 200 && linkImport.body.tally.added === 1);
  assertSchema('SillyTavernImportResponseSchema', linkImport.body);
  const linkId = linkImport.body.results[0].id;
  const linkCheck = await request('POST', `/library/sources/universe/${linkId}/check`, { body: {} });
  check(
    'a check of the link reports a new version',
    linkCheck.body.source.origin === 'link' && linkCheck.body.source.newer === true,
  );
  const linkUpdate = await request('POST', `/library/sources/universe/${linkId}/update`, {
    body: { expected_revision: 1 },
  });
  const linkAgain = await request('POST', `/library/sources/universe/${linkId}/check`, { body: {} });
  check(
    'an update takes it, and the next check finds nothing',
    linkUpdate.status === 200 && linkUpdate.body.source.edited === false && linkAgain.body.source.newer === false,
  );
  const linkNone = await request('POST', '/library/sources/universe/u1/check', { body: {} });
  expectError('check of a card made here -> 409', linkNone, 409, 'conflict');

  // Bundle decision precedence: skipped/overwritten/renamed/updated + cleanup
  const bCreate = await request('POST', '/universes', {
    body: {
      name: 'bundle-temp',
      created_by: 'bundle-tester',
      version: '1.0',
      data: { instructions: [{ name: 'Setting', instructions: 'Bundle base.' }] },
      tags: ['bundle'],
    },
  });
  const bCreatedId = bCreate.body.universe.id;
  const bExport = await request('GET', `/bundles/export/universe/${bCreatedId}`);
  const bItem = bExport.body.items[0];
  check(
    'bundle export of temp universe carries created_by/version',
    bExport.status === 200 && bItem.created_by === 'bundle-tester' && bItem.version === '1.0',
  );
  const bBundle = (overrides) => ({
    format: 'chronicles-decree',
    version: 1,
    kind: 'universe',
    items: [{ ...bItem, ...overrides }],
  });
  const bSkip = await request('POST', '/bundles/import', {
    body: { mode: 'skip', bundle: bBundle({ data: { instructions: [{ name: 'Setting', instructions: 'Bundle changed skip.' }] } }) },
  });
  check(
    'bundle import non-identical skip -> skipped with existing id',
    bSkip.status === 200 &&
      bSkip.body.tally.skipped === 1 &&
      bSkip.body.results[0].action === 'skipped' &&
      bSkip.body.results[0].id === bCreatedId,
  );
  const bOverwrite = await request('POST', '/bundles/import', {
    body: { mode: 'overwrite', bundle: bBundle({ data: { instructions: [{ name: 'Setting', instructions: 'Bundle overwritten.' }] } }) },
  });
  check(
    'bundle import overwrite replaces same id',
    bOverwrite.status === 200 &&
      bOverwrite.body.tally.overwritten === 1 &&
      bOverwrite.body.results[0].action === 'overwritten' &&
      bOverwrite.body.results[0].id === bCreatedId,
  );
  const bAfterOverwrite = await request('GET', `/universes/${bCreatedId}`);
  check(
    'bundle overwrite persisted data + revision bump',
    bAfterOverwrite.status === 200 &&
      bAfterOverwrite.body.universe.revision === 2 &&
      bAfterOverwrite.body.universe.data.instructions[0].instructions === 'Bundle overwritten.',
  );
  const bCopy = await request('POST', '/bundles/import', {
    body: { mode: 'copy', bundle: bBundle({ data: { instructions: [{ name: 'Setting', instructions: 'Bundle copied variant.' }] } }) },
  });
  check(
    'bundle import copy -> renamed new entity',
    bCopy.status === 200 &&
      bCopy.body.tally.renamed === 1 &&
      bCopy.body.results[0].action === 'renamed' &&
      bCopy.body.results[0].id !== bCreatedId &&
      bCopy.body.results[0].name !== bItem.name,
  );
  const bUpdated = await request('POST', '/bundles/import', {
    body: {
      mode: 'overwrite',
      bundle: bBundle({ version: '2.0', data: { instructions: [{ name: 'Setting', instructions: 'Bundle upgraded.' }] } }),
    },
  });
  check(
    'bundle import overwrites with a higher version',
    bUpdated.status === 200 &&
      bUpdated.body.tally.overwritten === 1 &&
      bUpdated.body.results[0].action === 'overwritten' &&
      bUpdated.body.results[0].id === bCreatedId,
  );
  const bAfterUpdate = await request('GET', `/universes/${bCreatedId}`);
  check(
    'bundle update persisted version + data',
    bAfterUpdate.status === 200 &&
      bAfterUpdate.body.universe.version === '2.0' &&
      bAfterUpdate.body.universe.revision === 3,
  );
  assertSchema('BundleImportResponseSchema', bUpdated.body, 'updated');
  const bCopyGet = await request('GET', `/universes/${bCopy.body.results[0].id}`);
  const bDelOrig = await request('DELETE', `/universes/${bCreatedId}`, {
    body: { expected_revision: bAfterUpdate.body.universe.revision },
  });
  const bDelCopy = await request('DELETE', `/universes/${bCopy.body.results[0].id}`, {
    body: { expected_revision: bCopyGet.body.universe.revision },
  });
  check('bundle test entities cleaned up', bDelOrig.status === 200 && bDelCopy.status === 200);

  const archive = await request('GET', '/bundles/archive/universe/u1');
  check(
    'GET /bundles/archive returns binary archive headers',
    archive.status === 200 &&
      String(archive.headers.get('content-type') ?? '').includes('zip') &&
      String(archive.headers.get('content-disposition') ?? '').includes('attachment'),
  );
  const archiveRes = await fetch(`${base}/bundles/archive/universe/u1`, { headers: { Cookie: cookieHeader(cookieJar) } });
  const archiveBytes = Buffer.from(await archiveRes.arrayBuffer());
  check('archive bytes are non-empty', archiveBytes.length > 0);
  const importArchive = await request('POST', '/bundles/import-archive?mode=copy', {
    rawBody: archiveBytes,
    contentType: 'application/zip',
  });
  check(
    'POST /bundles/import-archive imports archive',
    importArchive.status === 200 && importArchive.body.results.length === 1 && importArchive.body.tally.renamed >= 1,
  );
  assertSchema('BundleImportResponseSchema', importArchive.body, 'archive');
  const archiveImported = await request('GET', `/universes/${importArchive.body.results[0].id}`);
  check(
    'archive import persisted renamed entity + empty unresolved',
    archiveImported.status === 200 &&
      archiveImported.body.universe.name === importArchive.body.results[0].name &&
      importArchive.body.unresolved.length === 0,
  );
  const importArchiveBadCt = await request('POST', '/bundles/import-archive', {
    rawBody: archiveBytes,
    contentType: 'text/plain',
  });
  expectError('POST /bundles/import-archive wrong content-type -> 415', importArchiveBadCt, 415, 'validation');
  const importArchiveBad = await request('POST', '/bundles/import-archive', {
    rawBody: Buffer.from('not-an-archive'),
    contentType: 'application/octet-stream',
  });
  expectError('POST /bundles/import-archive invalid archive -> 400', importArchiveBad, 400, 'validation');

  // 5b. SillyTavern card / world-info import ----------------------------------
  const stPng = makeSillyTavernPng(SILLYTAVERN_CARD_FIXTURE);
  const cardsBeforeStPreview = await request('GET', '/universes');
  const stPreviewPng = await request('POST', '/library/sillytavern/preview?mode=skip', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  check(
    'POST /library/sillytavern/preview PNG card preview',
    stPreviewPng.status === 200 &&
      stPreviewPng.body.source.format === 'png' &&
      stPreviewPng.body.source.spec === 'v2' &&
      stPreviewPng.body.source.kind === 'character_card' &&
      stPreviewPng.body.display_name === 'Mira' &&
      stPreviewPng.body.canonical_name.endsWith('_Mira') &&
      stPreviewPng.body.universe &&
      stPreviewPng.body.universe.data.instructions?.length === 2 &&
      stPreviewPng.body.universe.data.scenarios?.[0]?.greetings?.length === 2 &&
      stPreviewPng.body.universe.data.lorebook?.length === 2 &&
      stPreviewPng.body.lorebook === null &&
      Array.isArray(stPreviewPng.body.existing) &&
      stPreviewPng.body.existing.length === 0 &&
      Array.isArray(stPreviewPng.body.warnings) &&
      Array.isArray(stPreviewPng.body.unresolved) &&
      stPreviewPng.body.unresolved.length === 0,
    `status=${stPreviewPng.status} body=${stPreviewPng.text.slice(0, 300)}`,
  );
  assertSchema('SillyTavernPreviewResponseSchema', stPreviewPng.body, 'png preview');
  const cardsAfterStPreview = await request('GET', '/universes');
  check(
    'SillyTavern preview is read-only',
    cardsAfterStPreview.body.universes.length === cardsBeforeStPreview.body.universes.length,
  );
  const importPngResult = await request('POST', '/library/sillytavern/import', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  check(
    'POST /library/sillytavern/import PNG card adds one universe',
    importPngResult.status === 200 &&
      importPngResult.body.tally.added === 1 &&
      importPngResult.body.results.length === 1 &&
      importPngResult.body.results[0].index === 0 &&
      importPngResult.body.results[0].action === 'added' &&
      importPngResult.body.results[0].name === stPreviewPng.body.canonical_name &&
      Array.isArray(importPngResult.body.warnings) &&
      Array.isArray(importPngResult.body.unresolved),
    `status=${importPngResult.status} body=${importPngResult.text.slice(0, 300)}`,
  );
  assertSchema('SillyTavernImportResponseSchema', importPngResult.body, 'png import');
  const cardsAfterStImport = await request('GET', '/universes');
  check(
    'SillyTavern import adds to universe list',
    cardsAfterStImport.body.universes.length === cardsBeforeStPreview.body.universes.length + 1 &&
      cardsAfterStImport.body.universes.some((u) => u.name === stPreviewPng.body.canonical_name),
  );
  const stRePreview = await request('POST', '/library/sillytavern/preview?mode=overwrite', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  check(
    'SillyTavern preview reports existing duplicate collision',
    stRePreview.status === 200 &&
      stRePreview.body.existing.length === 1 &&
      stRePreview.body.existing[0].kind === 'universe' &&
      stRePreview.body.existing[0].action === 'duplicate' &&
      stRePreview.body.existing[0].id === importPngResult.body.results[0].id &&
      stRePreview.body.existing[0].name === stPreviewPng.body.canonical_name,
    JSON.stringify(stRePreview.body?.existing),
  );
  assertSchema('SillyTavernPreviewResponseSchema', stRePreview.body, 'existing preview');
  const stImportDup = await request('POST', '/library/sillytavern/import?mode=copy', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  check(
    'SillyTavern identical re-import is duplicate under every mode',
    stImportDup.status === 200 &&
      stImportDup.body.tally.duplicate === 1 &&
      stImportDup.body.results.length === 1 &&
      stImportDup.body.results[0].action === 'duplicate',
  );

  const stUserPreview = await request('POST', '/library/sillytavern/preview?lorebook=user', {
    rawBody: stPng,
    contentType: 'application/octet-stream',
  });
  check(
    'SillyTavern card lorebook=user previews a user lorebook',
    stUserPreview.status === 200 &&
      stUserPreview.body.universe &&
      stUserPreview.body.lorebook &&
      stUserPreview.body.lorebook.name.endsWith('_Mira Lore') &&
      stUserPreview.body.lorebook.entries?.length === 2,
  );
  assertSchema('SillyTavernPreviewResponseSchema', stUserPreview.body, 'user target preview');
  const stUserImport = await request('POST', '/library/sillytavern/import?lorebook=user&mode=overwrite', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  check(
    'SillyTavern lorebook=user import returns ordered universe + lorebook results',
    stUserImport.status === 200 &&
      stUserImport.body.results.length === 2 &&
      stUserImport.body.results[0].index === 0 &&
      stUserImport.body.results[0].action === 'overwritten' &&
      stUserImport.body.results[0].id === importPngResult.body.results[0].id &&
      stUserImport.body.results[1].index === 1 &&
      stUserImport.body.results[1].action === 'added' &&
      stUserImport.body.results[1].name === stUserPreview.body.lorebook.name &&
      stUserImport.body.tally.added === 1 &&
      stUserImport.body.tally.overwritten === 1,
    `status=${stUserImport.status} body=${stUserImport.text.slice(0, 300)}`,
  );
  assertSchema('SillyTavernImportResponseSchema', stUserImport.body, 'user target import');
  const stNonePreview = await request('POST', '/library/sillytavern/preview?lorebook=none', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  check(
    'SillyTavern lorebook=none drops the book with a warning',
    stNonePreview.status === 200 &&
      stNonePreview.body.lorebook === null &&
      stNonePreview.body.universe &&
      !stNonePreview.body.universe.data.lorebook &&
      stNonePreview.body.warnings.some((warning) => warning.includes('none')),
  );
  const stNoneImport = await request('POST', '/library/sillytavern/import?lorebook=none&mode=copy', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  check(
    'SillyTavern lorebook=none import drops book with warning + duplicates stripped universe',
    stNoneImport.status === 200 &&
      stNoneImport.body.results.length === 1 &&
      stNoneImport.body.results[0].index === 0 &&
      stNoneImport.body.results[0].action === 'duplicate' &&
      stNoneImport.body.tally.duplicate === 1 &&
      stNoneImport.body.tally.added === 0 &&
      stNoneImport.body.warnings.some((warning) => warning.includes('none')),
  );
  assertSchema('SillyTavernImportResponseSchema', stNoneImport.body, 'none target import');

  const stJsonCard = {
    name: 'Json Card',
    description: 'JSON card desc.',
    creator: 'Bob',
    character_version: '1.0',
    tags: ['json'],
    character_book: {
      entries: [{ comment: 'Entry', keys: ['key'], content: 'Body' }],
    },
  };
  const stJsonCardRaw = Buffer.from(JSON.stringify(stJsonCard), 'utf8');
  const stJsonCardPreview = await request('POST', '/library/sillytavern/preview?lorebook=user', {
    rawBody: stJsonCardRaw,
    contentType: 'application/json',
  });
  check(
    'SillyTavern V1 JSON card preview maps card + user lorebook',
    stJsonCardPreview.status === 200 &&
      stJsonCardPreview.body.source.format === 'json' &&
      stJsonCardPreview.body.source.spec === 'v1' &&
      stJsonCardPreview.body.source.kind === 'character_card' &&
      stJsonCardPreview.body.canonical_name.endsWith('_Json Card') &&
      stJsonCardPreview.body.universe &&
      stJsonCardPreview.body.lorebook?.name.endsWith('_Json Card Lorebook') &&
      stJsonCardPreview.body.lorebook.entries?.length === 1,
  );
  assertSchema('SillyTavernPreviewResponseSchema', stJsonCardPreview.body, 'json card preview');

  const stWorldRaw = Buffer.from(JSON.stringify(SILLYTAVERN_WORLDINFO_FIXTURE), 'utf8');
  const stWorldPreview = await request('POST', '/library/sillytavern/preview?lorebook=embedded', {
    rawBody: stWorldRaw,
    contentType: 'application/json',
  });
  check(
    'SillyTavern world-info preview always targets a user lorebook',
    stWorldPreview.status === 200 &&
      stWorldPreview.body.source.spec === 'world_info' &&
      stWorldPreview.body.source.kind === 'world_info' &&
      stWorldPreview.body.universe === null &&
      stWorldPreview.body.canonical_name.endsWith('_WInfo') &&
      stWorldPreview.body.lorebook?.entries?.length === 2 &&
      stWorldPreview.body.lorebook.entries[0].key === 'Pier' &&
      stWorldPreview.body.lorebook.entries[1].key === 'North Gate',
    `status=${stWorldPreview.status} body=${stWorldPreview.text.slice(0, 300)}`,
  );
  assertSchema('SillyTavernPreviewResponseSchema', stWorldPreview.body, 'world preview');
  const stWorldImport = await request('POST', '/library/sillytavern/import', {
    rawBody: stWorldRaw,
  });
  check(
    'POST /library/sillytavern/import world-info adds a user lorebook',
    stWorldImport.status === 200 &&
      stWorldImport.body.tally.added === 1 &&
      stWorldImport.body.results.length === 1 &&
      stWorldImport.body.results[0].action === 'added' &&
      stWorldImport.body.results[0].name === stWorldPreview.body.canonical_name,
    `status=${stWorldImport.status} body=${stWorldImport.text.slice(0, 300)}`,
  );
  assertSchema('SillyTavernImportResponseSchema', stWorldImport.body, 'world import');
  const lbAfterStWorld = await request('GET', '/lorebooks');
  check(
    'SillyTavern world-info import refreshes lorebook list',
    lbAfterStWorld.status === 200 &&
      lbAfterStWorld.body.lorebooks.some((b) => b.name === stWorldImport.body.results[0].name),
  );
  const stWorldRePreview = await request('POST', '/library/sillytavern/preview', {
    rawBody: stWorldRaw,
    contentType: 'application/json',
  });
  check(
    'SillyTavern world-info duplicate preview reports existing lorebook',
    stWorldRePreview.status === 200 &&
      stWorldRePreview.body.existing.length === 1 &&
      stWorldRePreview.body.existing[0].kind === 'lorebook' &&
      stWorldRePreview.body.existing[0].action === 'duplicate' &&
      stWorldRePreview.body.existing[0].id === stWorldImport.body.results[0].id,
  );
  const stWorldChanged = Buffer.from(
    JSON.stringify({
      name: 'WInfo',
      entries: { 0: { comment: 'North Gate', key: ['gate'], content: 'Changed lore.' } },
    }),
    'utf8',
  );
  const stWorldSkipPreview = await request('POST', '/library/sillytavern/preview?mode=skip', {
    rawBody: stWorldChanged,
    contentType: 'application/json',
  });
  check(
    'SillyTavern changed world-info preview follows mode skip',
    stWorldSkipPreview.status === 200 &&
      stWorldSkipPreview.body.existing.length === 1 &&
      stWorldSkipPreview.body.existing[0].action === 'skipped',
  );
  const stWorldCopyPreview = await request('POST', '/library/sillytavern/preview?mode=copy', {
    rawBody: stWorldChanged,
    contentType: 'application/json',
  });
  check(
    'SillyTavern changed world-info preview follows mode copy',
    stWorldCopyPreview.status === 200 &&
      stWorldCopyPreview.body.existing.length === 1 &&
      stWorldCopyPreview.body.existing[0].action === 'renamed',
  );
  const stWorldSkipImport = await request('POST', '/library/sillytavern/import?mode=skip', {
    rawBody: stWorldChanged,
    contentType: 'application/json',
  });
  check(
    'SillyTavern skip import leaves existing lorebook untouched',
    stWorldSkipImport.status === 200 &&
      stWorldSkipImport.body.tally.skipped === 1 &&
      stWorldSkipImport.body.results[0].action === 'skipped' &&
      stWorldSkipImport.body.results[0].id === stWorldImport.body.results[0].id,
  );
  const stWorldOverwriteImport = await request(
    'POST',
    '/library/sillytavern/import?mode=overwrite',
    { rawBody: stWorldChanged, contentType: 'application/json' },
  );
  check(
    'SillyTavern overwrite import updates existing lorebook in place',
    stWorldOverwriteImport.status === 200 &&
      stWorldOverwriteImport.body.tally.overwritten === 1 &&
      stWorldOverwriteImport.body.results[0].action === 'overwritten' &&
      stWorldOverwriteImport.body.results[0].id === stWorldImport.body.results[0].id,
  );
  const stNamedFallback = Buffer.from(
    JSON.stringify({ entries: { 0: { comment: 'Only', key: ['x'], content: 'Fallback body' } } }),
    'utf8',
  );
  const stNamedPreview = await request('POST', '/library/sillytavern/preview?name=QueryBook', {
    rawBody: stNamedFallback,
    contentType: 'application/json',
  });
  check(
    'SillyTavern world-info name falls back to ?name=',
    stNamedPreview.status === 200 &&
      stNamedPreview.body.display_name === 'QueryBook' &&
      stNamedPreview.body.canonical_name.endsWith('_QueryBook') &&
      stNamedPreview.body.lorebook?.name.endsWith('_QueryBook'),
    `status=${stNamedPreview.status} body=${stNamedPreview.text.slice(0, 300)}`,
  );

  const stBadCt = await request('POST', '/library/sillytavern/preview', {
    rawBody: stPng,
    contentType: 'text/plain',
  });
  expectError('POST /library/sillytavern/preview wrong content-type -> 415', stBadCt, 415, 'validation');
  const stBadMode = await request('POST', '/library/sillytavern/preview?mode=bogus', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  expectError('POST /library/sillytavern/preview invalid mode -> 400', stBadMode, 400, 'validation');
  const stBadTarget = await request('POST', '/library/sillytavern/import?lorebook=bogus', {
    rawBody: stPng,
    contentType: 'image/png',
  });
  expectError('POST /library/sillytavern/import invalid lorebook target -> 400', stBadTarget, 400, 'validation');
  const stBadJson = await request('POST', '/library/sillytavern/import', {
    rawBody: Buffer.from('not json'),
    contentType: 'application/json',
  });
  expectError('POST /library/sillytavern/import invalid JSON -> 400', stBadJson, 400, 'validation');
  const stBadPng = await request('POST', '/library/sillytavern/import', {
    rawBody: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]),
    contentType: 'image/png',
  });
  expectError('POST /library/sillytavern/import truncated PNG -> 400', stBadPng, 400, 'validation');
  const stEmpty = await request('POST', '/library/sillytavern/preview', {
    rawBody: Buffer.alloc(0),
    contentType: 'application/json',
  });
  expectError('POST /library/sillytavern/preview empty body -> 400', stEmpty, 400, 'validation');

  // 6. Chats CRUD / state / search / settings / party / extensions / media ---
  const chats0 = await request('GET', '/chats');
  check(
    'GET /chats lists seeded chats',
    chats0.status === 200 &&
      chats0.body.chats.length === 3 &&
      chats0.body.chats.some((c) => c.id === 'c1') &&
      chats0.body.chats.some((c) => c.id === 'c2') &&
      chats0.body.chats.some((c) => c.id === 'c3' && c.name === 'The Long Archive'),
  );
  assertSchema('ChatListResponseSchema', chats0.body);
  const c3State = await request('GET', '/chats/c3/state');
  check(
    'GET /chats/c3/state seeds 62-turn virtualized history snapshot',
    c3State.status === 200 &&
      c3State.body.chat.id === 'c3' &&
      c3State.body.has_more_rows === false &&
      c3State.body.rows.length === 123 &&
      c3State.body.rows.filter((r) => r.role === 'user').length === 61 &&
      c3State.body.jobs.length === 0,
  );
  assertSchema('ChatStateResponseSchema', c3State.body);
  const c1 = await request('GET', '/chats/c1');
  check('GET /chats/c1', c1.status === 200 && c1.body.chat.name === 'The Tavern Meeting');
  assertSchema('ChatResponseSchema', c1.body);
  const c1State = await request('GET', '/chats/c1/state');
  check(
    'GET /chats/c1/state snapshot',
    c1State.status === 200 &&
      c1State.body.chat.id === 'c1' &&
      c1State.body.rows.length === 8 &&
      c1State.body.images.length === 1 &&
      c1State.body.actions.length === 0 &&
      c1State.body.jobs.length === 0 &&
      c1State.body.has_more_rows === false &&
      c1State.body.rows.some((r) => r.id === 'r4' && r.origin === 'party' && r.member_id === 'pm1') &&
      c1State.body.rows.some((r) => r.id === 'r7' && r.origin === 'universe') &&
      c1State.body.settings.values.universe_id === 'u1',
  );
  assertSchema('ChatStateResponseSchema', c1State.body);
  const c1Rows = await request('GET', '/chats/c1/rows?limit=3');
  check(
    'GET /chats/c1/rows pages newest ascending',
    c1Rows.status === 200 &&
      c1Rows.body.rows.length === 3 &&
      c1Rows.body.has_more === true &&
      c1Rows.body.rows.map((r) => r.id).join(',') === 'r6,r7,r8',
  );
  assertSchema('ChatRowsResponseSchema', c1Rows.body);
  const c1RowsBefore = await request('GET', '/chats/c1/rows?before_position=5000&limit=2');
  check(
    'GET /chats/c1/rows before_position',
    c1RowsBefore.status === 200 && c1RowsBefore.body.rows.map((r) => r.id).join(',') === 'r4,r5' && c1RowsBefore.body.has_more === true,
  );
  const c1Images = await request('GET', '/chats/c1/images');
  check(
    'GET /chats/c1/images lists image row',
    c1Images.status === 200 && c1Images.body.images.length === 1 && c1Images.body.images[0].id === 'img1' && c1Images.body.has_more === false,
  );
  assertSchema('ChatImagesResponseSchema', c1Images.body);
  const c1ImgBytes = await request('GET', '/chats/c1/images/img1/bytes');
  check(
    'GET /chats/c1/images/img1/bytes serves private PNG',
    c1ImgBytes.status === 200 &&
      String(c1ImgBytes.headers.get('content-type') ?? '').startsWith('image/png') &&
      String(c1ImgBytes.headers.get('cache-control') ?? '').includes('private') &&
      c1ImgBytes.text.length >= 8,
  );
  const contextRes = await request('GET', '/chats/c1/context');
  check(
    'GET /chats/c1/context returns effective prompt preview',
    contextRes.status === 200 &&
      contextRes.body.chat_id === 'c1' &&
      contextRes.body.blocks.length > 0 &&
      Array.isArray(contextRes.body.main) &&
      contextRes.body.token_estimate > 0 &&
      typeof contextRes.body.prefix_hash === 'string' &&
      typeof contextRes.body.prompt_cache_key === 'string' &&
      contextRes.body.party_prompts &&
      typeof contextRes.body.party_prompts === 'object',
  );
  assertSchema('PromptContextResponseSchema', contextRes.body);
  check(
    'GET /chats/c1/context includes budget/lore activation/previous response/warnings',
    contextRes.body.budget &&
      typeof contextRes.body.budget.mcw === 'number' &&
      typeof contextRes.body.budget.available === 'number' &&
      contextRes.body.lore_activation &&
      Array.isArray(contextRes.body.lore_activation.appends) &&
      Array.isArray(contextRes.body.lore_activation.baked) &&
      typeof contextRes.body.previous_response_id === 'string' &&
      Array.isArray(contextRes.body.warnings),
  );
  const payloadRes = await request('POST', '/chats/c1/payload', {
    body: {
      profile: 'scene',
      surface: 'user',
      grouping: 'full_round',
      scope_id: 'main',
      conn_id: 'conn2',
      main: { kind: 'text', text: 'What happens next?' },
    },
  });
  check(
    'POST /chats/c1/payload returns prompt payload preview',
    payloadRes.status === 200 &&
      payloadRes.body.chat_id === 'c1' &&
      payloadRes.body.profile === 'scene' &&
      payloadRes.body.surface === 'user' &&
      payloadRes.body.grouping === 'full_round' &&
      payloadRes.body.scope_id === 'main' &&
      payloadRes.body.context_size === 32768 &&
      payloadRes.body.blocks.length > 0 &&
      payloadRes.body.main.length === 1 &&
      payloadRes.body.main[0].text === 'What happens next?' &&
      payloadRes.body.cached === false,
  );
  assertSchema('PromptPayloadResponseSchema', payloadRes.body);
  check(
    'POST /chats/c1/payload preview exposes cache/rebuild metadata',
    typeof payloadRes.body.main_key === 'string' &&
      payloadRes.body.main_key.length > 0 &&
      payloadRes.body.total_tokens === payloadRes.body.token_estimate &&
      payloadRes.body.rebuild_turns === 8 &&
      payloadRes.body.turns_since_rebuild === 0 &&
      payloadRes.body.rebuilt === false &&
      Array.isArray(payloadRes.body.warnings) &&
      typeof payloadRes.body.previous_response_id === 'string' &&
      payloadRes.body.prefix_hash.length > 0 &&
      payloadRes.body.prompt_cache_key.length > 0,
  );
  const payloadPartyContinue = await request('POST', '/chats/c1/payload', {
    body: {
      surface: 'party',
      grouping: 'party_rows',
      scope_id: 'party:pm1',
      conn_id: 'conn2',
      main: { kind: 'continue' },
    },
  });
  check(
    'POST /chats/c1/payload party surface + continue main kind',
    payloadPartyContinue.status === 200 &&
      payloadPartyContinue.body.surface === 'party' &&
      payloadPartyContinue.body.grouping === 'party_rows' &&
      payloadPartyContinue.body.scope_id === 'party:pm1' &&
      payloadPartyContinue.body.context_size === 32768 &&
      payloadPartyContinue.body.budget &&
      payloadPartyContinue.body.budget.mcw === 32768 &&
      payloadPartyContinue.body.main.length === 1 &&
      typeof payloadPartyContinue.body.main[0].text === 'string' &&
      payloadPartyContinue.body.main[0].text.length > 0,
  );
  assertSchema('PromptPayloadResponseSchema', payloadPartyContinue.body, 'party continue');
  const payloadTurnRefs = await request('POST', '/chats/c1/payload', {
    body: {
      surface: 'user',
      grouping: 'full_round',
      scope_id: 'main',
      main: { kind: 'turn_refs', turn_ids: ['r5'] },
    },
  });
  check(
    'POST /chats/c1/payload turn_refs main resolves row text',
    payloadTurnRefs.status === 200 &&
      payloadTurnRefs.body.main.length === 1 &&
      payloadTurnRefs.body.main[0].text === 'I ask Dorn what he knows about the key and the cellar door.' &&
      typeof payloadTurnRefs.body.main_key === 'string' &&
      payloadTurnRefs.body.main_key.length > 0,
  );
  assertSchema('PromptPayloadResponseSchema', payloadTurnRefs.body, 'turn refs');
  const payloadBadKind = await request('POST', '/chats/c1/payload', { body: { main: { kind: 'bogus' } } });
  expectError('POST /chats/c1/payload invalid main kind -> 400', payloadBadKind, 400, 'validation');
  const payloadBadTurnRefs = await request('POST', '/chats/c1/payload', {
    body: { main: { kind: 'turn_refs', turn_ids: 'r5' } },
  });
  expectError('POST /chats/c1/payload turn_refs non-array -> 400', payloadBadTurnRefs, 400, 'validation');
  const payloadMissingTurn = await request('POST', '/chats/c1/payload', {
    body: { main: { kind: 'turn_refs', turn_ids: ['missing-row'] } },
  });
  expectError('POST /chats/c1/payload turn_refs unknown turn -> 404', payloadMissingTurn, 404, 'not_found');
  const payloadUnknownConn = await request('POST', '/chats/c1/payload', { body: { conn_id: 'conn-missing' } });
  expectError('POST /chats/c1/payload unknown conn -> 404', payloadUnknownConn, 404, 'not_found');
  const payloadBadSurface = await request('POST', '/chats/c1/payload', { body: { surface: 'narrator' } });
  expectError('POST /chats/c1/payload invalid surface -> 400', payloadBadSurface, 400, 'validation');
  const chatSearch = await request('GET', '/chats/c1/search?q=silver%20key');
  check(
    'GET /chats/c1/search finds committed rows',
    chatSearch.status === 200 && chatSearch.body.hits.length > 0 && chatSearch.body.hits[0].chat_id === 'c1' && chatSearch.body.hits[0].row.id,
  );
  assertSchema('ChatSearchResponseSchema', chatSearch.body);
  const globalSearch = await request('GET', '/search?q=tavern');
  check('GET /search returns hits', globalSearch.status === 200 && globalSearch.body.hits.length > 0);
  const searchEmpty = await request('GET', '/chats/c1/search?q=');
  check('GET chat search empty q browses newest first', searchEmpty.status === 200 && searchEmpty.body.hits.length > 0);

  const profForMaterialize = await request('GET', '/profile/config');
  const materializePatch = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: profForMaterialize.body.revision,
      patch: { prompting: { promptbook: ['pb2'], lorebook: ['lb1'] } },
    },
  });
  check(
    'PATCH profile default promptbook + lorebook attachment lists',
    materializePatch.status === 200 &&
      materializePatch.body.values.prompting.promptbook.join(',') === 'pb2' &&
      materializePatch.body.values.prompting.lorebook.join(',') === 'lb1',
  );
  const chatCreate = await request('POST', '/chats', {
    body: {
      name: 'Smoke Chat',
      universe_id: 'u1',
      scenario: 'A Rainy Evening',
      connection_id: 'conn1',
      promptbook_refs: ['pb1'],
      lorebook_refs: ['lb1'],
      greeting_index: 0,
    },
  });
  check(
    'POST /chats creates chat with snapshot settings + greeting row',
    chatCreate.status === 200 &&
      chatCreate.body.chat.name === 'Smoke Chat' &&
      chatCreate.body.chat.revision === 1,
  );
  assertSchema('ChatResponseSchema', chatCreate.body);
  const smokeChatId = chatCreate.body.chat.id;
  const smokeChatState = await request('GET', `/chats/${smokeChatId}/state`);
  check(
    'created chat materializes profile defaults + caller refs into snapshots',
    smokeChatState.status === 200 &&
      smokeChatState.body.rows.length === 1 &&
      smokeChatState.body.rows[0].origin === 'greeting' &&
      smokeChatState.body.settings.values.scenario === 'A Rainy Evening' &&
      smokeChatState.body.settings.values['promptbook.refs'].join(',') === 'pb2,pb1' &&
      smokeChatState.body.settings.values['lorebook.refs'].join(',') === 'lb1' &&
      smokeChatState.body.settings.values.connection_id === 'conn1',
  );
  const clearDefaults = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: materializePatch.body.revision,
      clear: ['prompting.promptbook', 'prompting.lorebook'],
    },
  });
  check('profile default attachment lists clear', clearDefaults.status === 200);
  const smokeChatParty = await request('GET', `/chats/${smokeChatId}/party`);
  check(
    'a new chat adds no universe characters and uses the universe lorebook by default',
    smokeChatParty.status === 200 &&
      smokeChatParty.body.party.members.length === 0 &&
      smokeChatParty.body.party.user.name === '' &&
      smokeChatState.body.settings.values['toggles.lorebook'].universe === true,
  );
  const addOnce = await request('POST', '/universes/u1/characters/add', { body: { keys: ['mara'] } });
  assertSchema('BundleImportResponseSchema', addOnce.body);
  const addTwice = await request('POST', '/universes/u1/characters/add', { body: { keys: ['mara'] } });
  check(
    'POST /universes/{id}/characters/add reuses the character it added',
    addOnce.status === 200 && addTwice.status === 200 && addOnce.body.results[0].id === addTwice.body.results[0].id,
  );
  const addUnknown = await request('POST', '/universes/u1/characters/add', { body: { keys: ['ghost'] } });
  expectError('POST /universes/{id}/characters/add unknown key -> 400', addUnknown, 400, 'validation');
  const pickedChat = await request('POST', '/chats', {
    body: {
      name: 'Picked Chat',
      universe_id: 'u1',
      party_character_ids: ['ch1'],
      universe_characters: ['dorn', 'mara'],
      universe_lorebook: false,
    },
  });
  const pickedState = await request('GET', `/chats/${pickedChat.body.chat.id}/state`);
  const pickedParty = await request('GET', `/chats/${pickedChat.body.chat.id}/party`);
  check(
    'POST /chats adds the picked characters and keeps the lorebook choice',
    pickedParty.body.party.members.length === 3 &&
      pickedParty.body.party.members[0].character_id === 'ch1' &&
      pickedParty.body.party.members[1].name === 'Dorn the Wanderer' &&
      pickedParty.body.party.members[2].character_id === addOnce.body.results[0].id &&
      pickedState.body.settings.values['toggles.lorebook'].universe === false,
  );
  await request('DELETE', `/chats/${pickedChat.body.chat.id}`, { body: { expected_revision: 1 } });
  const chatRename = await request('PUT', `/chats/${smokeChatId}`, { body: { expected_revision: 1, name: 'Smoke Chat Renamed' } });
  check('PUT /chats/{id} renames chat', chatRename.status === 200 && chatRename.body.chat.revision === 2 && chatRename.body.chat.name === 'Smoke Chat Renamed');
  const chatRenameStale = await request('PUT', `/chats/${smokeChatId}`, { body: { expected_revision: 1, name: 'Stale' } });
  expectError('PUT /chats/{id} stale -> 409', chatRenameStale, 409, 'conflict');
  const cacheIntent = await request('POST', `/chats/${smokeChatId}/cache/intent`, {
    body: { window_id: 'win-smoke', visible: true, interaction: 'typing' },
  });
  check('POST /chats/{id}/cache/intent answers 204 with no body', cacheIntent.status === 204 && cacheIntent.text === '');
  const cacheIntentUnknown = await request('POST', '/chats/missing-chat/cache/intent', {
    body: { window_id: 'win-smoke', visible: true, interaction: 'typing' },
  });
  expectError('POST /chats/{id}/cache/intent unknown chat -> 404', cacheIntentUnknown, 404, 'not_found');

  const settings0 = await request('GET', '/chats/c1/settings');
  check('GET /chats/c1/settings', settings0.status === 200 && settings0.body.settings.revision === 1);
  assertSchema('ChatSettingsResponseSchema', settings0.body);
  const settingsPatch = await request('PATCH', '/chats/c1/settings', {
    body: {
      expected_revision: 1,
      patch: { 'context.settings.max_tokens': 1024, 'toggles.promptbook': { pb2: true } },
    },
  });
  check(
    'PATCH /chats/c1/settings updates values',
    settingsPatch.status === 200 &&
      settingsPatch.body.settings.revision === 2 &&
      settingsPatch.body.settings.values['context.settings.max_tokens'] === 1024 &&
      settingsPatch.body.settings.values['toggles.promptbook'].pb2 === true,
  );
  const settingsStale = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 1, patch: { 'context.settings.max_tokens': 2048 } },
  });
  expectError('PATCH chat settings stale -> 409', settingsStale, 409, 'conflict');
  const settingsClear = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 2, clear: ['toggles.promptbook'] },
  });
  check(
    'PATCH chat settings clear removes key',
    settingsClear.status === 200 && settingsClear.body.settings.revision === 3 && !('toggles.promptbook' in settingsClear.body.settings.values),
  );
  const settingsBadKey = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 3, patch: { 'bogus.key': true } },
  });
  expectError('PATCH chat settings unknown key -> 400', settingsBadKey, 400, 'validation');
  const settingsBadParty = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 3, patch: { 'party.bogus': true } },
  });
  expectError('PATCH chat settings unknown party key -> 400', settingsBadParty, 400, 'validation');
  const settingsBadType = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 3, patch: { 'image.width': 0 } },
  });
  expectError('PATCH chat settings invalid int bound -> 400', settingsBadType, 400, 'validation');
  const settingsBadRef = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 3, patch: { 'image.text_connection_id': 'conn3' } },
  });
  expectError('PATCH chat settings image text role wrong connection type -> 400', settingsBadRef, 400, 'validation');
  const settingsRefOk = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 3, patch: { 'image.style': 'ink wash', 'image.text_connection_id': 'conn2' } },
  });
  check(
    'PATCH chat settings accepts strict image overrides',
    settingsRefOk.status === 200 &&
      settingsRefOk.body.settings.values['image.style'] === 'ink wash' &&
      settingsRefOk.body.settings.values['image.text_connection_id'] === 'conn2',
  );
  const settingsScenario = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 4, patch: { universe_id: 'u1', scenario: 'The Cellar Door' } },
  });
  check(
    'PATCH chat settings scenario switch resolves new greetings',
    settingsScenario.status === 200 &&
      settingsScenario.body.settings.values.scenario === 'The Cellar Door' &&
      settingsScenario.body.settings.values.greetings.length === 1 &&
      settingsScenario.body.settings.values.greeting_index === 0,
  );
  const c1AfterScenario = await request('GET', '/chats/c1/state');
  const c1ScenarioTail = c1AfterScenario.body.rows[c1AfterScenario.body.rows.length - 1];
  check(
    'scenario switch on started story appends opener as new boundary/turn',
    c1AfterScenario.status === 200 &&
      c1ScenarioTail.origin === 'greeting' &&
      c1ScenarioTail.text.includes('cold draft') &&
      c1AfterScenario.body.rows.length === 9,
  );
  const settingsScenarioBack = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 5, patch: { scenario: 'A Rainy Evening' } },
  });
  check('PATCH chat settings returns to seeded scenario', settingsScenarioBack.status === 200);
  const c1AfterScenarioBack = await request('GET', '/chats/c1/state');
  const c1BackTail = c1AfterScenarioBack.body.rows[c1AfterScenarioBack.body.rows.length - 1];
  check(
    'scenario switch back appends fresh opener without stacking on tail',
    c1BackTail.origin === 'greeting' && c1BackTail.text.includes('Rain drums'),
  );
  const settingsNullReject = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 6, patch: { 'history.main_turns': null } },
  });
  expectError('PATCH chat settings null value -> 400', settingsNullReject, 400, 'validation');
  const settingsTypeReject = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 6, patch: { 'image.width': '512' } },
  });
  expectError('PATCH chat settings wrong type -> 400', settingsTypeReject, 400, 'validation');
  const settingsCfgReject = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 6, patch: { 'image.cfg': 0 } },
  });
  expectError('PATCH chat settings non-positive cfg -> 400', settingsCfgReject, 400, 'validation');
  const settingsRegexReject = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 6, patch: { 'regex.disabled': 'rule-a' } },
  });
  expectError('PATCH chat settings regex.disabled must be string array -> 400', settingsRegexReject, 400, 'validation');
  const settingsHistoryImage = await request('PATCH', '/chats/c1/settings', {
    body: {
      expected_revision: 6,
      patch: {
        'history.main_turns': 12,
        'history.older_turns': 6,
        'history.main_images': 4,
        'history.older_images': 2,
        'image.connection_id': 'conn3',
        'image.text_connection_id': 'conn1',
        'image.style': 'watercolor',
        'image.width': 512,
        'image.height': 384,
        'image.steps': 24,
        'image.cfg': 6.5,
        'image.max_tokens': 300,
        'image.max_turns': 5,
        'regex.disabled': ['rule-a', 'rule-b'],
      },
    },
  });
  const historyImageValues = settingsHistoryImage.body?.settings?.values ?? {};
  check(
    'PATCH chat settings history/image/regex keys persist',
    settingsHistoryImage.status === 200 &&
      settingsHistoryImage.body.settings.revision === 7 &&
      historyImageValues['history.main_turns'] === 12 &&
      historyImageValues['history.older_turns'] === 6 &&
      historyImageValues['history.main_images'] === 4 &&
      historyImageValues['history.older_images'] === 2 &&
      historyImageValues['image.connection_id'] === 'conn3' &&
      historyImageValues['image.text_connection_id'] === 'conn1' &&
      historyImageValues['image.style'] === 'watercolor' &&
      historyImageValues['image.width'] === 512 &&
      historyImageValues['image.height'] === 384 &&
      historyImageValues['image.steps'] === 24 &&
      historyImageValues['image.cfg'] === 6.5 &&
      historyImageValues['image.max_tokens'] === 300 &&
      historyImageValues['image.max_turns'] === 5 &&
      historyImageValues['regex.disabled'].join(',') === 'rule-a,rule-b',
  );
  assertSchema('ChatSettingsResponseSchema', settingsHistoryImage.body, 'history/image patch');
  const settingsClearStale = await request('PATCH', '/chats/c1/settings', {
    body: { expected_revision: 6, clear: ['regex.disabled'] },
  });
  expectError('PATCH chat settings clear stale -> 409', settingsClearStale, 409, 'conflict');
  const settingsHistoryClear = await request('PATCH', '/chats/c1/settings', {
    body: {
      expected_revision: 7,
      clear: ['history.main_turns', 'image.width', 'image.connection_id', 'regex.disabled'],
    },
  });
  const clearedValues = settingsHistoryClear.body?.settings?.values ?? {};
  const profileNow = (await request('GET', '/profile/effective')).body.values;
  check(
    'PATCH chat settings clear removes history/regex keys and takes the default of copied ones',
    settingsHistoryClear.status === 200 &&
      settingsHistoryClear.body.settings.revision === 8 &&
      !('history.main_turns' in clearedValues) &&
      clearedValues['image.width'] === profileNow.image.width &&
      clearedValues['image.connection_id'] === profileNow.image.connection_id &&
      !('regex.disabled' in clearedValues) &&
      clearedValues['history.older_turns'] === 6 &&
      clearedValues['image.height'] === 384,
  );
  const settingsHistoryResume = await request('PATCH', '/chats/c1/settings', {
    body: {
      expected_revision: 8,
      patch: {
        'history.main_turns': 20,
        'image.width': 768,
        'image.connection_id': 'conn1',
        'regex.disabled': ['rule-c'],
      },
    },
  });
  const resumedValues = settingsHistoryResume.body?.settings?.values ?? {};
  check(
    'PATCH chat settings resumes cleared keys + image.connection_id accepts chat conn',
    settingsHistoryResume.status === 200 &&
      settingsHistoryResume.body.settings.revision === 9 &&
      resumedValues['history.main_turns'] === 20 &&
      resumedValues['image.width'] === 768 &&
      resumedValues['image.connection_id'] === 'conn1' &&
      resumedValues['regex.disabled'].join(',') === 'rule-c',
  );
  assertSchema('ChatSettingsResponseSchema', settingsHistoryResume.body, 'history resume');
  const freshScenarioChat = await request('POST', '/chats', {
    body: {
      name: 'Fresh Scenario Chat',
      universe_id: 'u1',
      scenario: 'A Rainy Evening',
      connection_id: '',
      promptbook_refs: [],
      greeting_index: 0,
    },
  });
  const freshId = freshScenarioChat.body.chat.id;
  const freshSwitch = await request('PATCH', `/chats/${freshId}/settings`, {
    body: { expected_revision: 1, patch: { scenario: 'The Cellar Door' } },
  });
  const freshState = await request('GET', `/chats/${freshId}/state`);
  check(
    'scenario switch on empty story replaces opening greeting (no stack)',
    freshSwitch.status === 200 &&
      freshState.body.rows.length === 1 &&
      freshState.body.rows[0].origin === 'greeting' &&
      freshState.body.rows[0].text.includes('cold draft'),
  );

  const party0 = await request('GET', '/chats/c1/party');
  check('GET /chats/c1/party lists roster', party0.status === 200 && party0.body.party.members.length === 2 && party0.body.party.user.name === 'The Traveller');
  assertSchema('PartyResponseSchema', party0.body);
  const partyInput = {
    expected_revision: party0.body.party.revision,
    user: party0.body.party.user,
    members: party0.body.party.members.map((m) => ({
      id: m.id,
      name: m.name,
      character_id: m.character_id,
      enabled: m.enabled,
      present: m.present,
      trigger_mode: m.trigger_mode,
      triggers: m.triggers,
      connection_id: m.connection_id,
      overrides: m.overrides,
    })),
    fallback: party0.body.party.fallback,
    order: party0.body.party.order,
    response_mode: party0.body.party.response_mode,
    universe_reaction: 'off',
  };
  const partyPut = await request('PUT', '/chats/c1/party', { body: partyInput });
  check('PUT /chats/c1/party replaces roster', partyPut.status === 200 && partyPut.body.party.revision === 2 && partyPut.body.party.universe_reaction === 'off');
  assertSchema('PartyResponseSchema', partyPut.body, 'put');
  const partyStale = await request('PUT', '/chats/c1/party', { body: { ...partyInput, expected_revision: 1 } });
  expectError('PUT chat party stale -> 409', partyStale, 409, 'conflict');
  const partyBadMode = await request('PUT', '/chats/c1/party', {
    body: { ...partyInput, expected_revision: 2, response_mode: 'bogus' },
  });
  expectError('PUT chat party invalid response_mode -> 400', partyBadMode, 400, 'validation');
  const partyBadTrigger = await request('PUT', '/chats/c1/party', {
    body: {
      ...partyInput,
      expected_revision: 2,
      members: partyInput.members.map((m, i) => (i === 0 ? { ...m, triggers: ['turn:bad:2'] } : m)),
    },
  });
  expectError('PUT chat party malformed trigger -> 400', partyBadTrigger, 400, 'validation');
  const partyBadOverride = await request('PUT', '/chats/c1/party', {
    body: {
      ...partyInput,
      expected_revision: 2,
      members: partyInput.members.map((m, i) => (i === 0 ? { ...m, overrides: { bogus: 'x' } } : m)),
    },
  });
  expectError('PUT chat party unknown override -> 400', partyBadOverride, 400, 'validation');
  const partyBadConn = await request('PUT', '/chats/c1/party', {
    body: {
      ...partyInput,
      expected_revision: 2,
      members: partyInput.members.map((m, i) => (i === 0 ? { ...m, connection_id: 'conn3' } : m)),
    },
  });
  expectError('PUT chat party image connection ref -> 400', partyBadConn, 400, 'validation');
  const partyKeyword = await request('PUT', '/chats/c1/party', {
    body: {
      ...partyInput,
      expected_revision: 2,
      members: partyInput.members.map((m, i) =>
        i === 0 ? { ...m, triggers: ['keyword:cellar'] } : m,
      ),
    },
  });
  check(
    'PUT chat party accepts a keyword trigger',
    partyKeyword.status === 200 &&
      partyKeyword.body.party.members[0].triggers[0] === 'keyword:cellar',
  );
  check(
    'PUT chat party stale conflict carries current roster',
    partyStale.body.current &&
      partyStale.body.current.revision === 2 &&
      partyStale.body.current.members.length === 2 &&
      partyStale.body.current.universe_reaction === 'off',
  );
  const partyFull = await request('PUT', '/chats/c1/party', {
    body: {
      expected_revision: 3,
      user: { name: '', character_id: 'ch1' },
      members: [
        {
          id: 'pm1',
          name: 'Mara Vell',
          character_id: 'ch1',
          enabled: true,
          present: true,
          trigger_mode: 'sticky',
          triggers: ['keyword:lantern,key', 'turn:round:2', 'probability:0.5'],
          connection_id: 'conn1',
          overrides: {
            response_connection_id: 'conn2',
            generation_connection_id: 'conn1',
            instruction_append: 'Speak with a river accent.',
          },
        },
        {
          id: '',
          name: '',
          character_id: 'ch2',
          enabled: true,
          present: false,
          trigger_mode: 'normal',
          triggers: ['probability:1'],
          match_turns: 1,
          fuzzy: true,
          word_order: 'any_order',
          cooldown: 0,
          connection_id: '',
          overrides: {},
        },
      ],
      fallback: 'longest_waiting',
      order: 'random',
      response_mode: 'grouped',
      universe_reaction: 'individual',
    },
  });
  check(
    'PUT chat party full roster persists triggers/overrides/modes',
    partyFull.status === 200 &&
      partyFull.body.party.revision === 4 &&
      partyFull.body.party.fallback === 'longest_waiting' &&
      partyFull.body.party.order === 'random' &&
      partyFull.body.party.response_mode === 'grouped' &&
      partyFull.body.party.universe_reaction === 'individual' &&
      partyFull.body.party.members.length === 2 &&
      partyFull.body.party.members[0].id === 'pm1' &&
      partyFull.body.party.members[0].trigger_mode === 'sticky' &&
      partyFull.body.party.members[0].triggers.join('|') ===
        'keyword:lantern,key|turn:round:2|probability:0.5' &&
      partyFull.body.party.members[0].overrides.response_connection_id === 'conn2' &&
      partyFull.body.party.members[0].overrides.generation_connection_id === 'conn1' &&
      partyFull.body.party.members[0].overrides.instruction_append === 'Speak with a river accent.' &&
      partyFull.body.party.members[0].connection_id === 'conn1',
  );
  const partyNewMember = partyFull.body?.party?.members?.[1];
  check(
    'PUT chat party allocates blank member id + removes omitted member',
    partyFull.status === 200 &&
      !partyFull.body.party.members.some((m) => m.id === 'pm2') &&
      partyNewMember &&
      typeof partyNewMember.id === 'string' &&
      partyNewMember.id.length > 0 &&
      partyNewMember.id !== 'pm1' &&
      partyNewMember.id !== 'pm2' &&
      partyNewMember.character_id === 'ch2' &&
      partyNewMember.name === 'Dorn the Wanderer' &&
      partyNewMember.trigger_mode === 'normal' &&
      partyNewMember.triggers.join(',') === 'probability:1' &&
      partyFull.body.party.user.character_id === 'ch1' &&
      partyFull.body.party.user.name === 'Mara Vell',
  );
  const partyFullBase = (expectedRevision) => ({
    expected_revision: expectedRevision,
    user: partyFull.body.party.user,
    members: partyFull.body.party.members.map((m) => ({
      id: m.id,
      name: m.name,
      character_id: m.character_id,
      enabled: m.enabled,
      present: m.present,
      trigger_mode: m.trigger_mode,
      triggers: m.triggers,
      connection_id: m.connection_id,
      overrides: m.overrides,
    })),
    fallback: partyFull.body.party.fallback,
    order: partyFull.body.party.order,
    response_mode: partyFull.body.party.response_mode,
    universe_reaction: partyFull.body.party.universe_reaction,
  });
  const partyWithMember = (revision, index, changes) => {
    const base = partyFullBase(revision);
    base.members = base.members.map((m, i) => (i === index ? { ...m, ...changes } : m));
    return base;
  };
  const partyUnknownTrigger = await request('PUT', '/chats/c1/party', {
    body: partyWithMember(4, 0, { triggers: ['always'] }),
  });
  expectError('PUT chat party unknown trigger -> 400', partyUnknownTrigger, 400, 'validation');
  const partyBadProbability = await request('PUT', '/chats/c1/party', {
    body: partyWithMember(4, 0, { triggers: ['probability:1.5'] }),
  });
  expectError('PUT chat party probability trigger out of range -> 400', partyBadProbability, 400, 'validation');
  const partyBadOverrideConn = await request('PUT', '/chats/c1/party', {
    body: partyWithMember(4, 0, {
      overrides: { ...partyFull.body.party.members[0].overrides, response_connection_id: 'conn3' },
    }),
  });
  expectError('PUT chat party override image connection -> 400', partyBadOverrideConn, 400, 'validation');
  const partyBadTriggerMode = await request('PUT', '/chats/c1/party', {
    body: partyWithMember(4, 0, { trigger_mode: 'sometimes' }),
  });
  expectError('PUT chat party invalid trigger_mode -> 400', partyBadTriggerMode, 400, 'validation');
  const partyUnknownMember = await request('PUT', '/chats/c1/party', {
    body: partyWithMember(4, 0, { id: 'pm-missing' }),
  });
  expectError('PUT chat party unknown member id -> 400', partyUnknownMember, 400, 'validation');
  const partyDuplicateMember = await request('PUT', '/chats/c1/party', {
    body: partyWithMember(4, 1, { id: 'pm1' }),
  });
  expectError('PUT chat party duplicate member id -> 400', partyDuplicateMember, 400, 'validation');
  const partyBadUserCharacter = await request('PUT', '/chats/c1/party', {
    body: { ...partyFullBase(4), user: { name: 'Nobody', character_id: 'missing-character' } },
  });
  expectError('PUT chat party unknown user character -> 400', partyBadUserCharacter, 400, 'validation');
  const partyStaleAfterFull = await request('PUT', '/chats/c1/party', { body: partyFullBase(3) });
  expectError('PUT chat party stale revision after full roster -> 409', partyStaleAfterFull, 409, 'conflict');
  check(
    'stale party conflict carries current roster revision + members',
    partyStaleAfterFull.body.current &&
      partyStaleAfterFull.body.current.revision === 4 &&
      partyStaleAfterFull.body.current.members.length === 2 &&
      partyStaleAfterFull.body.current.order === 'random',
  );

  const extList = await request('GET', '/chats/c1/extensions');
  check(
    'GET /chats/c1/extensions returns definitions + records',
    extList.status === 200 &&
      extList.body.definitions.length === 1 &&
      extList.body.definitions[0].ext_uid === 'demo.stats' &&
      extList.body.records.length === 1 &&
      extList.body.records[0].value.hp === 12,
  );
  assertSchema('ChatExtensionsResponseSchema', extList.body);

  const extPreview = await request('POST', '/extensions/preview', {
    body: { definition: { ext_uid: 'x', namespaces: [{ name: 'a' }], init: { a: { one: { hp: 3 } } } } },
  });
  check(
    'POST /extensions/preview lists the starting values',
    extPreview.status === 200 && extPreview.body.records.length === 1 && extPreview.body.records[0].value.hp === 3,
  );
  assertSchema('ChatExtensionsResponseSchema', extPreview.body);
  const extPreviewBad = await request('POST', '/extensions/preview', { body: { definition: { ext_uid: '' } } });
  expectError('POST /extensions/preview refused definition -> 400', extPreviewBad, 400, 'validation');

  // Entity media reads + uploads
  const uMedia = await request('GET', '/universes/u1/media');
  check('GET /universes/u1/media lists assets', uMedia.status === 200 && uMedia.body.assets.length === 1 && uMedia.body.assets[0].id === 'ga1');
  assertSchema('EntityMediaListResponseSchema', uMedia.body);
  const uMediaBytes = await request('GET', '/universes/u1/media/ga1/bytes');
  check(
    'GET entity media bytes private PNG',
    uMediaBytes.status === 200 &&
      String(uMediaBytes.headers.get('content-type') ?? '').startsWith('image/png') &&
      String(uMediaBytes.headers.get('cache-control') ?? '').includes('private'),
  );
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const boundary = `----smoke${Date.now()}`;
  const multipart = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="tags"\r\n\r\nsmoke,hero\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nSmoke note\r\n`),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="smoke.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    pngBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const mediaUpload = await request('POST', '/characters/ch1/media', {
    rawBody: multipart,
    contentType: `multipart/form-data; boundary=${boundary}`,
  });
  check(
    'POST /characters/ch1/media multipart upload',
    mediaUpload.status === 200 &&
      mediaUpload.body.id &&
      mediaUpload.body.mime === 'image/png' &&
      mediaUpload.body.size_bytes === pngBytes.length &&
      mediaUpload.body.tags.join(',') === 'smoke,hero' &&
      mediaUpload.body.note === 'Smoke note',
  );
  assertSchema('EntityMediaAssetResponseSchema', mediaUpload.body);
  const mediaId = mediaUpload.body.id;
  const mediaUpdStale = await request('PUT', `/characters/ch1/media/${mediaId}`, {
    body: { expected_revision: 9, tags: ['updated'], note: 'Updated note' },
  });
  expectError('PUT entity media stale -> 409', mediaUpdStale, 409, 'conflict');
  const mediaUpdate = await request('PUT', `/characters/ch1/media/${mediaId}`, {
    body: { expected_revision: 1, tags: ['updated'], note: 'Updated note' },
  });
  check('PUT entity media updates revision', mediaUpdate.status === 200 && mediaUpdate.body.revision === 2 && mediaUpdate.body.tags[0] === 'updated');
  assertSchema('EntityMediaAssetResponseSchema', mediaUpdate.body, 'update');
  const mediaRaw = await request('POST', '/universes/u1/media?tags=raw,test&note=Raw+note', {
    rawBody: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
    contentType: 'image/jpeg',
  });
  check(
    'POST /universes/u1/media raw upload',
    mediaRaw.status === 200 &&
      mediaRaw.body.mime === 'image/jpeg' &&
      mediaRaw.body.tags.join(',') === 'raw,test' &&
      mediaRaw.body.note === 'Raw note',
  );
  assertSchema('EntityMediaAssetResponseSchema', mediaRaw.body, 'raw');
  const mediaBadCt = await request('POST', '/universes/u1/media', {
    rawBody: pngBytes,
    contentType: 'text/plain',
  });
  expectError('POST entity media unsupported content-type -> 415', mediaBadCt, 415, 'validation');
  const mediaBadBytes = await request('POST', '/universes/u1/media', {
    rawBody: Buffer.from('not an image'),
    contentType: 'image/png',
  });
  expectError('POST entity media invalid image -> 400', mediaBadBytes, 400, 'validation');
  const mediaDelStale = await request('DELETE', `/characters/ch1/media/${mediaId}`, { body: { expected_revision: 1 } });
  expectError('DELETE entity media stale -> 409', mediaDelStale, 409, 'conflict');
  check(
    'entity media CAS conflicts carry current asset snapshot',
    mediaUpdStale.body.current?.id === mediaId &&
      mediaUpdStale.body.current?.revision === 1 &&
      mediaDelStale.body.current?.id === mediaId &&
      mediaDelStale.body.current?.revision === 2,
  );
  const mediaMissingEntity = await request('POST', '/universes/missing/media', {
    rawBody: pngBytes,
    contentType: 'image/png',
  });
  expectError('POST entity media missing entity -> 404', mediaMissingEntity, 404, 'not_found');
  const mediaRawDel = await request('DELETE', `/universes/u1/media/${mediaRaw.body.id}`, {
    body: { expected_revision: 1 },
  });
  check('DELETE entity media raw asset ok', mediaRawDel.status === 200);
  const mediaRawAfter = await request('GET', '/universes/u1/media');
  check(
    'entity media raw delete removes asset',
    mediaRawAfter.status === 200 && !mediaRawAfter.body.assets.some((a) => a.id === mediaRaw.body.id),
  );
  const mediaDel = await request('DELETE', `/characters/ch1/media/${mediaId}`, { body: { expected_revision: 2 } });
  check('DELETE entity media ok', mediaDel.status === 200);
  const mediaAfter = await request('GET', '/characters/ch1/media');
  check('entity media delete removes asset', mediaAfter.status === 200 && !mediaAfter.body.assets.some((a) => a.id === mediaId));

  // 7. Chat lorebook / starred on c2 ------------------------------------------
  const cbEmpty = await request('GET', '/chats/c2/lorebook');
  check('GET chat lorebook is there while empty', cbEmpty.status === 200 && cbEmpty.body.entries.length === 0);
  const cbEntryCreate = await request('POST', '/chats/c2/lorebook/entries', {
    body: { key: 'Alpha', position: 0, spec: { description: 'Alpha text.', enabled: true } },
  });
  check('POST chat lorebook entry creates entry', cbEntryCreate.status === 200 && cbEntryCreate.body.entry.key === 'Alpha');
  assertSchema('ChatLorebookEntryResponseSchema', cbEntryCreate.body);
  const cbEntryId = cbEntryCreate.body.entry.id;
  const cbEntryDup = await request('POST', '/chats/c2/lorebook/entries', {
    body: { key: 'Alpha', position: 1, spec: { description: 'Dup.' } },
  });
  expectError('POST chat lorebook duplicate key -> 409', cbEntryDup, 409, 'conflict');
  const cbEntryUpdate = await request('PUT', `/chats/c2/lorebook/entries/${cbEntryId}`, {
    body: { expected_revision: 1, key: 'Alpha 2', position: 0, spec: { description: 'Alpha updated.' } },
  });
  check(
    'PUT chat lorebook entry updates',
    cbEntryUpdate.status === 200 && cbEntryUpdate.body.entry.revision === 2 && cbEntryUpdate.body.entry.key === 'Alpha 2',
  );
  const cbGet = await request('GET', '/chats/c2/lorebook');
  check('GET chat lorebook returns entries and size', cbGet.status === 200 && cbGet.body.entries.length === 1 && cbGet.body.size.entries === 1);
  assertSchema('ChatLorebookResponseSchema', cbGet.body);
  const cbEntryDel = await request('DELETE', `/chats/c2/lorebook/entries/${cbEntryId}`, { body: { expected_revision: 2 } });
  check('DELETE chat lorebook entry ok', cbEntryDel.status === 200);

  const star0 = await request('GET', '/chats/c2/starred');
  check('GET chat starred initially empty', star0.status === 200 && star0.body.notes.length === 0);
  assertSchema('StarredListResponseSchema', star0.body);
  const starCreate = await request('POST', '/chats/c2/starred', {
    body: {
      book_scope: 'chat',
      entry_id: '',
      lorebook_id: '',
      title: 'Quick Note',
      text: 'Remember the lantern.',
      comment: 'note comment',
      enabled: true,
    },
  });
  check(
    'POST chat starred quick note',
    starCreate.status === 200 &&
      starCreate.body.note.book_scope === 'chat' &&
      starCreate.body.note.title === 'Quick Note' &&
      starCreate.body.note.text === 'Remember the lantern.',
  );
  assertSchema('StarredResponseSchema', starCreate.body);
  const starNoteId = starCreate.body.note.id;
  const starRef = await request('POST', '/chats/c2/starred', {
    body: {
      book_scope: 'profile',
      entry_id: 'le1',
      lorebook_id: 'lb1',
      title: '',
      text: '',
      comment: 'profile ref',
    },
  });
  check(
    'POST chat starred profile reference derives title/text',
    starRef.status === 200 && starRef.body.note.title === 'The Ember Tavern' && starRef.body.note.book_scope === 'profile',
  );
  const starRefId = starRef.body.note.id;
  const starRefDup = await request('POST', '/chats/c2/starred', {
    body: { book_scope: 'profile', entry_id: 'le1', lorebook_id: 'lb1', title: '', text: '', comment: '' },
  });
  expectError('POST chat starred duplicate ref -> 409', starRefDup, 409, 'conflict');
  const starPatchProfileTitle = await request('PATCH', `/chats/c2/starred/${starRefId}`, {
    body: { expected_revision: 1, title: 'Nope' },
  });
  expectError('PATCH profile starred title -> 400', starPatchProfileTitle, 400, 'validation');
  const starPatchProfileText = await request('PATCH', `/chats/c2/starred/${starRefId}`, {
    body: { expected_revision: 1, text: 'Nope' },
  });
  expectError('PATCH profile starred text -> 400', starPatchProfileText, 400, 'validation');
  const starPatch = await request('PATCH', `/chats/c2/starred/${starNoteId}`, {
    body: { expected_revision: 1, comment: 'updated comment', position: 5 },
  });
  check('PATCH chat starred updates comment/position', starPatch.status === 200 && starPatch.body.note.revision === 2 && starPatch.body.note.position === 5);
  const starPatchStale = await request('PATCH', `/chats/c2/starred/${starNoteId}`, {
    body: { expected_revision: 1, comment: 'stale' },
  });
  expectError('PATCH chat starred stale -> 409', starPatchStale, 409, 'conflict');
  const starReorder = await request('POST', '/chats/c2/starred/reorder', { body: { ids: [starNoteId, starRefId] } });
  check('POST chat starred reorder', starReorder.status === 200 && starReorder.body.notes[0].id === starNoteId && starReorder.body.notes[0].position === 0);
  assertSchema('StarredListResponseSchema', starReorder.body, 'reorder');
  const starDelStale = await request('DELETE', `/chats/c2/starred/${starRefId}`, { body: { expected_revision: 99 } });
  expectError('DELETE chat starred stale -> 409', starDelStale, 409, 'conflict');
  const starDel = await request('DELETE', `/chats/c2/starred/${starRefId}`, { body: { expected_revision: 1 } });
  check('DELETE chat starred ok', starDel.status === 200);
  // Dangling pin: delete underlying chat entry then list reports missing (remove-only).
  const danglingEntry = await request('POST', '/chats/c2/lorebook/entries', {
    body: { key: 'Dangling', position: 5, spec: { description: 'Will be deleted.' } },
  });
  const danglingNote = await request('POST', '/chats/c2/starred', {
    body: { book_scope: 'chat', entry_id: danglingEntry.body.entry.id, lorebook_id: '', title: '', text: '', comment: '' },
  });
  await request('DELETE', `/chats/c2/lorebook/entries/${danglingEntry.body.entry.id}`, {
    body: { expected_revision: 1 },
  });
  const starListDangling = await request('GET', '/chats/c2/starred');
  const dangling = starListDangling.body.notes.find((n) => n.id === danglingNote.body.note.id);
  check('dangling starred pin resolves missing', dangling && dangling.missing === true && dangling.title === '' && dangling.text === '');
  const starPatchMissing = await request('PATCH', `/chats/c2/starred/${danglingNote.body.note.id}`, {
    body: { expected_revision: 1, comment: 'nope' },
  });
  expectError('PATCH missing starred entry -> 400 remove-only', starPatchMissing, 400, 'validation');
  const starDelMissing = await request('DELETE', `/chats/c2/starred/${danglingNote.body.note.id}`, {
    body: { expected_revision: 1 },
  });
  check('DELETE missing starred entry ok', starDelMissing.status === 200);

  const lsChat = await newFixtureChat('Lore Starred Sync Chat');
  const lsChatId = lsChat.id;
  const lsEntry = await request('POST', `/chats/${lsChatId}/lorebook/entries`, {
    body: { key: 'Sync Entry', position: 0, spec: { description: 'Initial text.', enabled: true } },
  });
  const lsEntryId = lsEntry.body.entry.id;
  const lsEntryStale = await request('PUT', `/chats/${lsChatId}/lorebook/entries/${lsEntryId}`, {
    body: { expected_revision: 9, key: 'Sync Entry', position: 0, spec: { description: 'Stale text.' } },
  });
  expectError('PUT chat lorebook entry stale revision -> 409', lsEntryStale, 409, 'conflict');
  check(
    'stale chat lorebook entry conflict carries current entry',
    lsEntryStale.body.current &&
      lsEntryStale.body.current.id === lsEntryId &&
      lsEntryStale.body.current.revision === 1 &&
      lsEntryStale.body.current.spec.description === 'Initial text.',
  );
  const lsStarRef = await request('POST', `/chats/${lsChatId}/starred`, {
    body: { book_scope: 'chat', entry_id: lsEntryId, lorebook_id: '', title: '', text: '', comment: 'sync ref' },
  });
  const lsStarNoteId = lsStarRef.body.note.id;
  const lsEntryDisable = await request('PUT', `/chats/${lsChatId}/lorebook/entries/${lsEntryId}`, {
    body: { expected_revision: 1, key: 'Sync Entry', position: 0, spec: { description: 'Initial text.', enabled: false } },
  });
  const lsStarAfterDisable = await request('GET', `/chats/${lsChatId}/starred`);
  const lsStarNoteDisabled = lsStarAfterDisable.body.notes.find((n) => n.id === lsStarNoteId);
  check(
    'PUT chat lorebook entry enabled toggle syncs chat-scope starred entry',
    lsEntryDisable.status === 200 &&
      lsEntryDisable.body.entry.revision === 2 &&
      lsEntryDisable.body.entry.spec.enabled === false &&
      lsStarNoteDisabled &&
      lsStarNoteDisabled.enabled === false &&
      lsStarNoteDisabled.revision === 2,
  );
  const lsStarText = await request('PATCH', `/chats/${lsChatId}/starred/${lsStarNoteId}`, {
    body: { expected_revision: 2, title: 'Renamed Note', text: 'Updated note body.', comment: 'keep' },
  });
  const lsBookAfterStar = await request('GET', `/chats/${lsChatId}/lorebook`);
  const lsEntryAfterStar = lsBookAfterStar.body.entries.find((e) => e.id === lsEntryId);
  check(
    'PATCH chat-scope starred title/text mutates underlying entry',
    lsStarText.status === 200 &&
      lsStarText.body.note.title === 'Renamed Note' &&
      lsStarText.body.note.text === 'Updated note body.' &&
      lsStarText.body.note.comment === 'keep' &&
      lsStarText.body.note.revision === 3 &&
      lsBookAfterStar.status === 200 &&
      lsEntryAfterStar &&
      lsEntryAfterStar.key === 'Renamed Note' &&
      lsEntryAfterStar.spec.description === 'Updated note body.' &&
      lsEntryAfterStar.spec.enabled === false &&
      lsEntryAfterStar.revision === 3,
  );
  const lsQuick = await request('POST', `/chats/${lsChatId}/starred`, {
    body: {
      book_scope: 'chat',
      entry_id: '',
      lorebook_id: '',
      title: 'Quick Sync',
      text: 'Quick body.',
      comment: 'quick',
      enabled: true,
    },
  });
  const lsNotesBookGet = await request('GET', `/chats/${lsChatId}/lorebook`);
  const lsQuickEntry = lsNotesBookGet.body.entries.find((e) => e.key === 'Quick Sync');
  check(
    'POST starred quick note creates an entry of the chat with transient + ignore_budget',
    lsQuick.status === 200 &&
      lsQuick.body.note.book_scope === 'chat' &&
      lsQuick.body.note.title === 'Quick Sync' &&
      lsQuick.body.note.text === 'Quick body.' &&
      lsNotesBookGet.status === 200 &&
      lsQuickEntry &&
      lsQuickEntry.spec.description === 'Quick body.' &&
      lsQuickEntry.spec.transient === true &&
      lsQuickEntry.spec.ignore_budget === true,
  );
  const lsQuick2 = await request('POST', `/chats/${lsChatId}/starred`, {
    body: {
      book_scope: 'chat',
      entry_id: '',
      lorebook_id: '',
      title: 'Quick Sync 2',
      text: 'Second body.',
      comment: '',
      enabled: true,
    },
  });
  const lsNotesBook2Get = await request('GET', `/chats/${lsChatId}/lorebook`);
  check(
    'POST starred quick note adds a second entry',
    lsQuick2.status === 200 &&
      lsNotesBook2Get.status === 200 &&
      lsNotesBook2Get.body.entries.length === 3 &&
      lsNotesBook2Get.body.entries.some(
        (e) => e.key === 'Quick Sync 2' && e.spec.transient === true && e.spec.ignore_budget === true,
      ),
  );
  const lsReorder = await request('POST', `/chats/${lsChatId}/starred/reorder`, {
    body: { ids: [lsQuick2.body.note.id, lsQuick.body.note.id] },
  });
  check(
    'POST starred reorder lists ids first and appends unlisted in order',
    lsReorder.status === 200 &&
      lsReorder.body.notes.map((n) => n.id).join(',') ===
        `${lsQuick2.body.note.id},${lsQuick.body.note.id},${lsStarNoteId}` &&
      lsReorder.body.notes.map((n) => n.position).join(',') === '0,1,2',
  );
  assertSchema('StarredListResponseSchema', lsReorder.body, 'fresh reorder');

  // 8. Commands ---------------------------------------------------------------
  const speakers = await request('GET', '/chats/c1/expressions');
  check('GET /chats/{id}/expressions lists speakers', speakers.status === 200 && Array.isArray(speakers.body.speakers));
  const unknownExpression = await request('POST', '/chats/c1/commands', { body: { text: '/expression nosuch' } });
  check('/expression refuses a feeling without a picture', unknownExpression.status === 400);
  const clearedExpression = await request('POST', '/chats/c1/commands', { body: { text: '/expression none' } });
  check('/expression none answers row_change', clearedExpression.status === 200 && clearedExpression.body.kind === 'row_change');
  const unknownBackground = await request('POST', '/chats/c1/commands', { body: { text: '/background nosuch' } });
  check('/background refuses tags no picture has', unknownBackground.status === 400);
  const clearedBackground = await request('POST', '/chats/c1/commands', { body: { text: '/background none' } });
  check('/background none answers row_change', clearedBackground.status === 200 && clearedBackground.body.kind === 'row_change');
  const setChoices = await request('POST', '/chats/c1/commands', { body: { text: '/choices Sit | Leave' } });
  check('/choices answers row_change', setChoices.status === 200 && setChoices.body.data.choices.length === 2);
  await request('POST', '/chats/c1/commands', { body: { text: '/choices none' } });
  const storeGet = await request('POST', '/chats/c1/commands', { body: { text: '/store demo.stats stats hero get' } });
  check(
    '/store get returns seeded record',
    storeGet.status === 200 && storeGet.body.kind === 'toast' && storeGet.body.data.ext_uid === 'demo.stats' && storeGet.body.data.value.hp === 12,
  );
  assertSchema('CommandsResultSchema', storeGet.body);
  const storeSet = await request('POST', '/chats/c1/commands', { body: { text: '/store demo.stats stats hero set {"hp":9,"mood":"calm"}' } });
  check('/store set writes revision 2', storeSet.status === 200 && storeSet.body.kind === 'toast' && storeSet.body.data.revision === 2 && storeSet.body.data.value.hp === 9);
  const storeBad = await request('POST', '/chats/c1/commands', { body: { text: '/store demo.stats stats hero set {"hp":"bad"}' } });
  expectError('/store invalid schema -> 400 validation', storeBad, 400, 'validation');
  const storeNewBad = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats ghost set {"hp":"bad"}' },
  });
  expectError('/store invalid schema on new entry -> 400 validation', storeNewBad, 400, 'validation');
  const storeNoGhost = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats ghost get' },
  });
  expectError('/store rejected set leaves no partial record -> 404', storeNoGhost, 404, 'not_found');
  const storeAfterBad = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats hero get' },
  });
  check(
    '/store rejected schema leaves existing record unchanged',
    storeAfterBad.status === 200 &&
      storeAfterBad.body.kind === 'toast' &&
      storeAfterBad.body.data.revision === 2 &&
      storeAfterBad.body.data.value.hp === 9 &&
      storeAfterBad.body.data.value.mood === 'calm',
  );
  const storeSetCas = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats hero set --rev 2 {"hp":7,"mood":"alert"}' },
  });
  check(
    '/store set --rev matches current revision',
    storeSetCas.status === 200 &&
      storeSetCas.body.kind === 'toast' &&
      storeSetCas.body.data.revision === 3 &&
      storeSetCas.body.data.value.hp === 7,
  );
  const storeSetStale = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats hero set --rev 2 {"hp":5,"mood":"stale"}' },
  });
  expectError('/store set --rev stale -> 409 conflict', storeSetStale, 409, 'conflict');
  check(
    '/store stale set conflict carries current record',
    storeSetStale.body.current &&
      storeSetStale.body.current.revision === 3 &&
      storeSetStale.body.current.value.hp === 7,
  );
  const storeAlpha = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats alpha set {"hp":3,"mood":"calm"}' },
  });
  const storeZeta = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats zeta set --rev 0 {"hp":4,"mood":"wary"}' },
  });
  check(
    '/store set creates records with implicit + --rev 0 revisions',
    storeAlpha.status === 200 &&
      storeAlpha.body.data.revision === 1 &&
      storeZeta.status === 200 &&
      storeZeta.body.data.revision === 1,
  );
  const extOrdered = await request('GET', '/chats/c1/extensions');
  check(
    'GET /chats/c1/extensions orders records by ext_uid/namespace/entry with metadata',
    extOrdered.status === 200 &&
      extOrdered.body.definitions.length === 1 &&
      extOrdered.body.definitions[0].ext_uid === 'demo.stats' &&
      extOrdered.body.definitions[0].namespaces[0].name === 'stats' &&
      extOrdered.body.records.map((r) => `${r.ext_uid}/${r.namespace}/${r.entry}`).join(',') ===
        'demo.stats/stats/alpha,demo.stats/stats/hero,demo.stats/stats/zeta' &&
      extOrdered.body.records.every(
        (r) =>
          r.value &&
          typeof r.value === 'object' &&
          typeof r.revision === 'number' &&
          typeof r.created_at === 'number' &&
          r.created_at > 0 &&
          typeof r.updated_at === 'number' &&
          r.updated_at > 0,
      ),
  );
  assertSchema('ChatExtensionsResponseSchema', extOrdered.body, 'ordered records');
  const storeDeleteStale = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats alpha delete --rev 2' },
  });
  expectError('/store delete --rev stale -> 409 conflict', storeDeleteStale, 409, 'conflict');
  check(
    '/store stale delete conflict carries current record',
    storeDeleteStale.body.current &&
      storeDeleteStale.body.current.entry === 'alpha' &&
      storeDeleteStale.body.current.revision === 1,
  );
  const storeDelete = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats alpha delete --rev 1' },
  });
  check(
    '/store delete --rev removes record',
    storeDelete.status === 200 &&
      storeDelete.body.kind === 'toast' &&
      storeDelete.body.data.entry === 'alpha' &&
      storeDelete.body.data.revision === 1,
  );
  const storeAlphaGone = await request('POST', '/chats/c1/commands', {
    body: { text: '/store demo.stats stats alpha get' },
  });
  expectError('/store get deleted record -> 404', storeAlphaGone, 404, 'not_found');
  const dbSummary = await request('POST', '/chats/c1/commands', { body: { text: '/db chat turn r2 summary Updated summary text' } });
  check(
    '/db summary writes committed row summary',
    dbSummary.status === 200 && dbSummary.body.kind === 'summary_write' && dbSummary.body.data.row_id === 'r2' && dbSummary.body.data.field === 'summary',
  );
  const dbNoField = await request('POST', '/chats/c1/commands', { body: { text: '/db chat turn r2 hello' } });
  expectError('/db missing field -> 400 validation', dbNoField, 400, 'validation');
  const cmdUnknown = await request('POST', '/chats/c1/commands', { body: { text: '/nope' } });
  expectError('unknown command -> 400 validation', cmdUnknown, 400, 'validation');
  const cmdNot = await request('POST', '/chats/c1/commands', { body: { text: 'hello' } });
  expectError('non-command text -> 400 validation', cmdNot, 400, 'validation');
  const cmdUi = await request('POST', '/chats/c1/commands', { body: { text: '/search tavern' } });
  check('/search command is ui_only', cmdUi.status === 200 && cmdUi.body.kind === 'ui_only');
  const cmdLastreply = await request('POST', '/chats/c1/commands', { body: { text: '/lastreply universe text' } });
  expectError('/lastreply composer -> 403 forbidden', cmdLastreply, 403, 'forbidden');
  const compressCmd = await request('POST', '/chats/c1/commands', { body: { text: '/compress r2 First compressed' } });
  check(
    '/compress writes committed row compressed text',
    compressCmd.status === 200 &&
      compressCmd.body.kind === 'row_change' &&
      compressCmd.body.data.row_id === 'r2' &&
      compressCmd.body.data.field === 'compressed_text' &&
      compressCmd.body.data.written === true,
  );
  assertSchema('CommandsResultSchema', compressCmd.body);
  const compressAgain = await request('POST', '/chats/c1/commands', { body: { text: '/compress r2 Another compressed' } });
  check(
    '/compress on already compressed row is toast not written',
    compressAgain.status === 200 &&
      compressAgain.body.kind === 'toast' &&
      compressAgain.body.data.written === false,
  );
  assertSchema('CommandsResultSchema', compressAgain.body);

  // 9. Actions / jobs / SSE --------------------------------------------------
  const missingKey = await request('POST', '/chats/c1/actions', { body: { type: 'send', payload: { text: 'no key' } } });
  expectError('POST action missing Idempotency-Key -> 400', missingKey, 400, 'validation');
  const badPayload = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-bad-payload' },
    body: { type: 'send', payload: { text: 'hi', bogus: 1 } },
  });
  expectError('POST action unknown payload field -> 400', badPayload, 400, 'validation');
  const cancelPayloadBad = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-bad-cancel' },
    body: { type: 'cancel', payload: { extra: true } },
  });
  expectError('POST action cancel payload extra field -> 400', cancelPayloadBad, 400, 'validation');
  const cancelUnknown = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-cancel-unknown' },
    body: { type: 'cancel', payload: { action_id: 'no-such-action' } },
  });
  check('cancel naming an unknown action is a no-op', cancelUnknown.body?.outcome?.noop === true);

  const sendText = 'Smoke test: tell me about the silver key.';
  const sendKey = 'smoke-send-1';
  const sendBody = { type: 'send', payload: { text: sendText } };
  const sendStart = await fetchSse('/chats/c1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': sendKey },
    body: sendBody,
  });
  check(
    'POST /chats/c1/actions SSE headers',
    sendStart.response.status === 200 &&
      String(sendStart.response.headers.get('content-type') ?? '').startsWith('text/event-stream') &&
      sendStart.response.headers.get('cache-control') === 'no-cache' &&
      sendStart.response.headers.get('x-accel-buffering') === 'no' &&
      Boolean(sendStart.response.headers.get('x-request-id')) &&
      sendStart.reader,
  );
  const sendFrames = await sendStart.reader.all(12000);
  assertEventSequence('send stream', sendFrames);
  const startFrame = sendFrames[0];
  check(
    'send start event payload',
    startFrame.event === 'start' &&
      startFrame.data.operation === 'send' &&
      startFrame.data.chat_id === 'c1' &&
      startFrame.data.stages.length === 1 &&
      startFrame.data.stages[0].stage === 'main' &&
      startFrame.data.stages[0].kind === 'primary' &&
      startFrame.data.stages[0].role === 'assistant' &&
      typeof startFrame.data.primary_position === 'number' &&
      startFrame.data.boundary_id === sendFrames[1].data.rows[0].id &&
      startFrame.data.boundary_position === sendFrames[1].data.rows[0].position &&
      startFrame.data.tail_row_id === sendFrames[1].data.rows[0].id &&
      startFrame.data.reserved.length === 1 &&
      startFrame.data.reserved[0].stage === 'main',
  );
  const sendJobId = startFrame.data.job_id;
  const sendActionId = startFrame.data.action_id;
  const firstSendDeltaIndex = sendFrames.findIndex((f) => f.event === 'delta');
  check('send frames ordering start -> commit user -> stage start -> reasoning -> deltas -> commit assistant -> stage done -> job_done',
    sendFrames[1].event === 'commit' &&
      sendFrames[1].data.rows[0].role === 'user' &&
      sendFrames[1].data.rows[0].text === sendText &&
      sendFrames[2].event === 'stage' &&
      sendFrames[2].data.state === 'start' &&
      sendFrames[3].event === 'reasoning' &&
      sendFrames[3].data.sequence === 1 &&
      firstSendDeltaIndex > 3 &&
      sendFrames[firstSendDeltaIndex].event === 'delta' &&
      sendFrames[firstSendDeltaIndex].data.sequence === 1 &&
      sendFrames[sendFrames.length - 1].event === 'job_done',
  );
  const sendReasoningFrames = sendFrames.filter((f) => f.event === 'reasoning');
  const lastSendReasoningIndex = sendFrames.reduce(
    (last, f, i) => (f.event === 'reasoning' ? i : last),
    -1,
  );
  const sendReasoningText = sendReasoningFrames.map((f) => f.data.text).join('');
  check(
    'send emits reasoning increments before deltas (per-stage sequence, no event discriminator)',
    sendReasoningFrames.length > 0 &&
      lastSendReasoningIndex < firstSendDeltaIndex &&
      sendReasoningFrames.every(
        (f, i) =>
          f.data.stage === 'main' &&
          f.data.sequence === i + 1 &&
          typeof f.data.text === 'string' &&
          f.data.text.length > 0 &&
          !('event' in f.data),
      ),
  );
  const userCommit = sendFrames[1].data.rows[0];
  const assistantCommitFrames = sendFrames.filter((f) => f.event === 'commit' && f.data.rows.some((r) => r.role === 'assistant'));
  check(
    'send commits assistant row after user row',
    assistantCommitFrames.length === 1 &&
      assistantCommitFrames[0].data.stage === 'main' &&
      assistantCommitFrames[0].data.rows[0].position === userCommit.position + 1000 &&
      assistantCommitFrames[0].data.rows[0].meta.phase === 'reply' &&
      assistantCommitFrames[0].data.rows[0].meta.job_id === sendJobId,
  );
  const deltaFrames = sendFrames.filter((f) => f.event === 'delta');
  check(
    'send deltas are ordered and carry no event discriminator',
    deltaFrames.length > 0 &&
      deltaFrames.every((f, i) => f.data.stage === 'main' && f.data.sequence === i + 1 && typeof f.data.text === 'string' && !('event' in f.data)),
  );
  check(
    'reasoning never enters committed rows',
    assistantCommitFrames[0].data.rows[0].text.length > 0 &&
      !assistantCommitFrames[0].data.rows[0].text.includes(sendReasoningText),
  );
  const stageDone = sendFrames.filter((f) => f.event === 'stage' && f.data.state === 'done');
  check('send emits stage done', stageDone.length === 1 && stageDone[0].data.stage === 'main');
  check(
    'send terminal job_done has outcome',
    sendFrames[sendFrames.length - 1].data.job_id === sendJobId &&
      sendFrames[sendFrames.length - 1].data.outcome.row_id === assistantCommitFrames[0].data.rows[0].id,
  );
  const jobGet = await request('GET', `/jobs/${sendJobId}`);
  check(
    'GET /jobs/{id} returns JobResponse',
    jobGet.status === 200 &&
      jobGet.body.id === sendJobId &&
      jobGet.body.kind === 'reply' &&
      jobGet.body.state === 'done' &&
      jobGet.body.action_id === sendActionId &&
      jobGet.body.chat_id === 'c1' &&
      jobGet.body.owner.kind === 'chat',
  );
  assertSchema('JobResponseSchema', jobGet.body);

  // Duplicate idempotency key replay (same body) -> snapshot + terminal
  const dupSend = await fetchSse('/chats/c1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': sendKey },
    body: sendBody,
  });
  check('duplicate send stream status 200', dupSend.response.status === 200 && dupSend.reader);
  const dupFrames = await dupSend.reader.all(8000);
  check(
    'duplicate send replays terminal snapshot + job_done',
    dupFrames.length === 2 &&
      dupFrames[0].event === 'snapshot' &&
      dupFrames[0].data.state === 'done' &&
      dupFrames[0].data.committed_rows.length === 2 &&
      dupFrames[0].data.reasoning === undefined &&
      dupFrames[1].event === 'job_done' &&
      dupFrames[1].data.job_id === sendJobId &&
      dupFrames[0].id === dupFrames[1].id,
  );
  const dupJson = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': sendKey },
    body: sendBody,
  });
  check(
    'duplicate send JSON replays same action',
    dupJson.status === 202 && dupJson.body.id === sendActionId && dupJson.body.state === 'done' && dupJson.body.job_id === sendJobId,
  );
  assertSchema('ActionResponseSchema', dupJson.body, 'duplicate json');
  const idemConflict = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': sendKey },
    body: { type: 'send', payload: { text: 'Different body same key' } },
  });
  expectError('same key different body -> 409 idempotency_conflict', idemConflict, 409, 'idempotency_conflict');
  check('idempotency conflict names existing action', idemConflict.body.action_id === sendActionId);
  const stateAfterDup = await request('GET', '/chats/c1/state');
  check(
    'duplicate send created no second user row',
    stateAfterDup.body.rows.filter((r) => r.role === 'user' && r.text === sendText).length === 1,
  );

  // Busy guard while a streamed send is running
  const busyStart = await fetchSse('/chats/c1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-send-2' },
    body: { type: 'send', payload: { text: 'Busy probe message.' } },
  });
  const busyFirst = await busyStart.reader.next(5000);
  check('busy probe stream starts with start event', busyFirst && busyFirst.event === 'start');
  let busyReasoningFrame = null;
  while (!busyReasoningFrame) {
    const frame = await busyStart.reader.next(5000);
    if (!frame) throw new Error('busy probe stream ended before a reasoning event');
    if (frame.event === 'reasoning') busyReasoningFrame = frame;
  }
  check(
    'running chat job emits reasoning event before visible deltas',
    busyReasoningFrame.data.stage === 'main' &&
      busyReasoningFrame.data.sequence === 1 &&
      typeof busyReasoningFrame.data.text === 'string' &&
      busyReasoningFrame.data.text.length > 0 &&
      !('event' in busyReasoningFrame.data),
  );
  const busyGap = await fetchSse(`/jobs/${busyFirst.data.job_id}/events`, {
    headers: { 'Last-Event-ID': '999999' },
  });
  check('gap attach on running job opens SSE', busyGap.response.status === 200 && Boolean(busyGap.reader));
  const busySnap = busyGap.reader ? await busyGap.reader.next(4000) : null;
  check(
    'running job gap snapshot carries reasoning map parity',
    busySnap &&
      busySnap.event === 'snapshot' &&
      busySnap.data.state === 'running' &&
      busySnap.data.reasoning &&
      typeof busySnap.data.reasoning.main === 'string' &&
      busySnap.data.reasoning.main.startsWith(busyReasoningFrame.data.text),
  );
  if (busyGap.reader) busyGap.reader.cancel();
  const busyReject = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-send-3' },
    body: { type: 'send', payload: { text: 'Should be rejected while busy.' } },
  });
  expectError('second generation action while live -> 409 conflict', busyReject, 409, 'conflict');
  check(
    'busy conflict names live action/job',
    busyReject.body.action_id === busyFirst.data.action_id &&
      busyReject.body.job_id === busyFirst.data.job_id &&
      busyReject.body.kind === 'send',
  );
  const queuedImageStart = await fetchSse('/chats/c1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-queued-image' },
    body: { type: 'image', payload: { mode: 'raw', prompt: 'Queued lantern', width: 128, height: 128 } },
  });
  check('queued image action SSE opens stream while owner busy', queuedImageStart.response.status === 200 && queuedImageStart.reader);
  const queuedJson = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-send-4' },
    body: { type: 'send', payload: { text: 'Should be rejected while busy.' } },
  });
  expectError('text send still refused while busy job runs', queuedJson, 409, 'conflict');
  const busyRest = await busyStart.reader.all(12000);
  check('busy probe job finishes with job_done', busyRest.length > 0 && busyRest[busyRest.length - 1].event === 'job_done');
  const queuedImageFrames = await queuedImageStart.reader.all(12000);
  check(
    'queued image action runs after active job settles',
    queuedImageFrames.length > 0 &&
      queuedImageFrames[0].event === 'start' &&
      queuedImageFrames[0].data.operation === 'image' &&
      queuedImageFrames[queuedImageFrames.length - 1].event === 'job_done',
  );

  // Cancel while streaming
  const cancelText = 'Cancel probe message: the reply should be cut short.';
  const cancelStart = await fetchSse('/chats/c1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-cancel-send-1' },
    body: { type: 'send', payload: { text: cancelText } },
  });
  const cancelRead = [];
  let cancelFirstDelta = null;
  while (!cancelFirstDelta) {
    const frame = await cancelStart.reader.next(6000);
    if (!frame) throw new Error('cancel probe stream ended before first delta');
    cancelRead.push(frame);
    if (frame.event === 'delta' && frame.data.text.length > 0) cancelFirstDelta = frame;
  }
  const cancelStartFrame = cancelRead.find((f) => f.event === 'start');
  const cancelJobId = cancelStartFrame.data.job_id;
  const cancelActionId = cancelStartFrame.data.action_id;
  const cancelRes = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-cancel-action-1' },
    body: { type: 'cancel', payload: {} },
  });
  check(
    'cancel action returns 202 bare ActionResponse done',
    cancelRes.status === 202 &&
      cancelRes.body.id &&
      cancelRes.body.type === 'cancel' &&
      cancelRes.body.state === 'done' &&
      cancelRes.body.job_id === '' &&
      cancelRes.body.owner.kind === 'chat' &&
      cancelRes.body.outcome.action_id === cancelActionId &&
      cancelRes.body.outcome.job_id === cancelJobId &&
      cancelRes.body.outcome.cancel_requested === true,
  );
  assertSchema('ActionResponseSchema', cancelRes.body, 'cancel');
  const cancelTail = await cancelStart.reader.all(8000);
  const allCancelFrames = [...cancelRead, ...cancelTail];
  check(
    'cancel stream ends with cancelled terminal',
    allCancelFrames.length > 0 &&
      allCancelFrames[allCancelFrames.length - 1].event === 'cancelled' &&
      allCancelFrames[allCancelFrames.length - 1].data.job_id === cancelJobId &&
      !allCancelFrames.some((f) => f.event === 'job_done'),
  );
  const partialCommit = allCancelFrames.find(
    (f) => f.event === 'commit' && f.data.rows.some((r) => r.role === 'assistant' && r.meta.job_id === cancelJobId),
  );
  check(
    'cancel commits partial assistant text and stage done',
    Boolean(partialCommit) &&
      allCancelFrames.some((f) => f.event === 'stage' && f.data.stage === 'main' && f.data.state === 'done'),
  );
  const cancelledJob = await request('GET', `/jobs/${cancelJobId}`);
  check('cancelled job view state cancelled', cancelledJob.status === 200 && cancelledJob.body.state === 'cancelled');
  const stateAfterCancel = await request('GET', '/chats/c1/state');
  const cancelUserRow = stateAfterCancel.body.rows.find((r) => r.role === 'user' && r.text === cancelText);
  const cancelAssistantRow = stateAfterCancel.body.rows.find((r) => r.role === 'assistant' && r.meta.job_id === cancelJobId);
  check(
    'cancel keeps committed user row and partial assistant row',
    Boolean(cancelUserRow) &&
      Boolean(cancelAssistantRow) &&
      cancelAssistantRow.position === cancelUserRow.position + 1000,
  );
  const cancelPartialFrameRow = partialCommit?.data.rows.find(
    (r) => r.role === 'assistant' && r.meta.job_id === cancelJobId,
  );
  const cancelWrittenDeltas = allCancelFrames
    .filter((f) => f.event === 'delta' && f.data.stage === 'main')
    .map((f) => f.data.text)
    .join('');
  check(
    'cancel partial row matches written deltas with no stop marker',
    Boolean(cancelPartialFrameRow) &&
      cancelWrittenDeltas.length > 0 &&
      cancelPartialFrameRow.text === cancelWrittenDeltas &&
      cancelAssistantRow.text === cancelPartialFrameRow.text,
  );
  const cancelNoop = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-cancel-noop' },
    body: { type: 'cancel', payload: {} },
  });
  check('cancel with no live action is no-op success', cancelNoop.status === 202 && cancelNoop.body.state === 'done' && cancelNoop.body.outcome.noop === true);
  assertSchema('ActionResponseSchema', cancelNoop.body, 'cancel noop');

  // Job events terminal replay + lost jobs
  const jobEvents = await fetchSse(`/jobs/${sendJobId}/events`, { headers: { 'Last-Event-ID': '3' } });
  check('GET /jobs/{id}/events SSE headers', jobEvents.response.status === 200 && jobEvents.reader);
  const jobEventFrames = await jobEvents.reader.all(6000);
  check(
    'terminal job events replay snapshot + terminal at terminal seq',
    jobEventFrames.length === 2 &&
      jobEventFrames[0].event === 'snapshot' &&
      jobEventFrames[0].data.state === 'done' &&
      jobEventFrames[0].data.committed_rows.length === 2 &&
      jobEventFrames[0].data.reasoning === undefined &&
      jobEventFrames[1].event === 'job_done' &&
      jobEventFrames[0].id === jobEventFrames[1].id,
  );
  const jobEventsBadCursor = await fetchSse(`/jobs/${sendJobId}/events`, { headers: { 'Last-Event-ID': 'abc' } });
  check('invalid Last-Event-ID -> 400 JSON', jobEventsBadCursor.response.status === 400);
  const jobEventsBadCursorBody = await jobEventsBadCursor.response.json();
  check('invalid Last-Event-ID validation envelope', jobEventsBadCursorBody.code === 'validation');
  const lostJob = await request('GET', '/jobs/does-not-exist');
  expectError('GET unknown job -> 410 job_lost', lostJob, 410, 'job_lost');
  const lostEvents = await fetchSse('/jobs/does-not-exist/events');
  check('GET unknown job events -> 410 JSON before headers', lostEvents.response.status === 410 && !(String(lostEvents.response.headers.get('content-type') ?? '').includes('text/event-stream')));
  const lostEventsBody = await lostEvents.response.json();
  check('job lost events JSON code job_lost', lostEventsBody.code === 'job_lost');

  // Live send: abort connection mid-stream + resume via job events cursor
  const reconnectChat = await newFixtureChat('Reconnect Smoke Chat');
  const reconnectChatId = reconnectChat.id;
  const reconnectText = 'Reconnect probe message: stream survives a dropped connection.';
  const reconnectAbort = new AbortController();
  const reconnectSend = await fetchSse(`/chats/${reconnectChatId}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-live-reconnect-send' },
    body: { type: 'send', payload: { text: reconnectText } },
    signal: reconnectAbort.signal,
  });
  check(
    'live send SSE accepted with Accept stream + Idempotency-Key',
    reconnectSend.response.status === 200 &&
      String(reconnectSend.response.headers.get('content-type') ?? '').startsWith('text/event-stream') &&
      Boolean(reconnectSend.reader),
  );
  const reconnectInitial = [];
  while (
    !reconnectInitial.some((f) => f.event === 'stage' && f.data.stage === 'main' && f.data.state === 'start') ||
    !reconnectInitial.some((f) => f.event === 'reasoning' && f.data.stage === 'main')
  ) {
    const frame = await reconnectSend.reader.next(6000);
    if (!frame) throw new Error('live reconnect stream ended before initial frames');
    reconnectInitial.push(frame);
  }
  const reconnectStartFrame = reconnectInitial.find((f) => f.event === 'start');
  const reconnectJobId = reconnectStartFrame.data.job_id;
  const reconnectUserCommitRow = reconnectInitial
    .find((f) => f.event === 'commit' && f.data.rows.some((r) => r.role === 'user' && r.text === reconnectText))
    ?.data.rows.find((r) => r.role === 'user' && r.text === reconnectText);
  const initialReasoningText = reconnectInitial
    .filter((f) => f.event === 'reasoning')
    .map((f) => f.data.text)
    .join('');
  const reconnectCursor = reconnectInitial[reconnectInitial.length - 1].id;
  check(
    'live send initial frames cover start, user commit, stage start, reasoning',
    reconnectStartFrame.event === 'start' &&
      reconnectStartFrame.data.operation === 'send' &&
      reconnectStartFrame.data.chat_id === reconnectChatId &&
      Boolean(reconnectUserCommitRow) &&
      reconnectInitial.some((f) => f.event === 'stage' && f.data.stage === 'main' && f.data.state === 'start') &&
      initialReasoningText.length > 0,
  );
  reconnectAbort.abort();
  const reconnectStillRunning = await request('GET', `/jobs/${reconnectJobId}`);
  check(
    'transport abort does not cancel live job',
    reconnectStillRunning.status === 200 && reconnectStillRunning.body.state === 'running',
    `status=${reconnectStillRunning.status} state=${reconnectStillRunning.body?.state}`,
  );
  const reconnectAttach = await fetchSse(`/jobs/${reconnectJobId}/events`, {
    headers: { 'Last-Event-ID': reconnectCursor },
  });
  check(
    'reattach GET /jobs/{id}/events with Last-Event-ID cursor',
    reconnectAttach.response.status === 200 &&
      String(reconnectAttach.response.headers.get('content-type') ?? '').startsWith('text/event-stream') &&
      Boolean(reconnectAttach.reader),
  );
  const reconnectRemainder = await reconnectAttach.reader.all(12000);
  assertEventSequence('live reconnect resumed stream', reconnectRemainder);
  check(
    'resumed stream replays only frames after cursor and ends job_done',
    reconnectRemainder.length > 0 &&
      reconnectRemainder.every((f) => Number.parseInt(f.id, 10) > Number.parseInt(reconnectCursor, 10)) &&
      reconnectRemainder[reconnectRemainder.length - 1].event === 'job_done' &&
      reconnectRemainder[reconnectRemainder.length - 1].data.job_id === reconnectJobId &&
      !reconnectRemainder.some((f) => f.event === 'cancelled' || f.event === 'error'),
  );
  const reconnectAllFrames = [...reconnectInitial, ...reconnectRemainder];
  const reconnectSnapshot = reconnectRemainder.find((f) => f.event === 'snapshot');
  const reconnectAssistantCommitFrames = reconnectAllFrames.filter(
    (f) => f.event === 'commit' && f.data.rows.some((r) => r.role === 'assistant' && r.meta.job_id === reconnectJobId),
  );
  const reconnectAssistantRow =
    reconnectAssistantCommitFrames[0]?.data.rows.find(
      (r) => r.role === 'assistant' && r.meta.job_id === reconnectJobId,
    ) ??
    reconnectSnapshot?.data.committed_rows?.find(
      (r) => r.role === 'assistant' && r.meta.job_id === reconnectJobId,
    ) ??
    null;
  const reconnectUserCommitFrames = reconnectAllFrames.filter(
    (f) => f.event === 'commit' && f.data.rows.some((r) => r.role === 'user' && r.text === reconnectText),
  );
  check(
    'resumed reply commits once without duplicate canonical rows',
    Boolean(reconnectAssistantRow) &&
      reconnectAssistantRow.text.length > 0 &&
      reconnectUserCommitFrames.length === 1 &&
      reconnectAssistantCommitFrames.length <= 1 &&
      !('reasoning' in reconnectAssistantRow),
  );
  check(
    'resume clears reasoning from terminal snapshot and committed rows',
    !reconnectAssistantRow.text.includes(initialReasoningText) &&
      (!reconnectSnapshot || reconnectSnapshot.data.reasoning === undefined),
  );
  const reconnectState = await request('GET', `/chats/${reconnectChatId}/state`);
  const reconnectStateUserRows = reconnectState.body.rows.filter(
    (r) => r.role === 'user' && r.text === reconnectText,
  );
  const reconnectStateAssistantRows = reconnectState.body.rows.filter(
    (r) => r.role === 'assistant' && r.meta.job_id === reconnectJobId,
  );
  check(
    'resume final state rows committed once with reasoning cleared',
    reconnectState.status === 200 &&
      reconnectStateUserRows.length === 1 &&
      reconnectStateAssistantRows.length === 1 &&
      reconnectStateUserRows[0].position === reconnectUserCommitRow.position &&
      reconnectStateAssistantRows[0].position === reconnectStateUserRows[0].position + 1000 &&
      reconnectStateAssistantRows[0].text === reconnectAssistantRow.text &&
      reconnectState.body.rows.every((r) => typeof r.text === 'string' && !r.text.includes(initialReasoningText)),
  );

  // Stop & Send: immediate cancel + successor send queued behind settlement
  const stopSendChat = await newFixtureChat('Stop and Send Smoke Chat');
  const stopSendChatId = stopSendChat.id;
  const stopSendFirstText = 'Stop and Send first message: reply should settle cancelled.';
  const stopSendFirst = await fetchSse(`/chats/${stopSendChatId}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-stop-send-first' },
    body: { type: 'send', payload: { text: stopSendFirstText } },
  });
  check('Stop & Send first send SSE accepted', stopSendFirst.response.status === 200 && Boolean(stopSendFirst.reader));
  const stopFirstInitial = [];
  let stopFirstDelta = null;
  while (!stopFirstDelta) {
    const frame = await stopSendFirst.reader.next(6000);
    if (!frame) throw new Error('Stop & Send first stream ended before first delta');
    stopFirstInitial.push(frame);
    if (frame.event === 'delta' && frame.data.stage === 'main' && frame.data.text.length > 0) stopFirstDelta = frame;
  }
  const stopFirstStart = stopFirstInitial.find((f) => f.event === 'start');
  const stopFirstJobId = stopFirstStart.data.job_id;
  const stopFirstActionId = stopFirstStart.data.action_id;
  const stopFirstCancel = await request('POST', `/chats/${stopSendChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-stop-send-cancel' },
    body: { type: 'cancel', payload: {} },
  });
  check(
    'Stop & Send cancel applies immediately (202 done, cancel_requested)',
    stopFirstCancel.status === 202 &&
      stopFirstCancel.body.type === 'cancel' &&
      stopFirstCancel.body.state === 'done' &&
      stopFirstCancel.body.job_id === '' &&
      stopFirstCancel.body.outcome.action_id === stopFirstActionId &&
      stopFirstCancel.body.outcome.job_id === stopFirstJobId &&
      stopFirstCancel.body.outcome.cancel_requested === true &&
      stopFirstCancel.body.seq > (mockState.actions[stopFirstActionId]?.seq ?? -1),
  );
  assertSchema('ActionResponseSchema', stopFirstCancel.body, 'stop & send cancel');
  const stopSendSuccessorText = 'Successor message queued behind cancel.';
  const stopSendSuccessor = await fetchSse(`/chats/${stopSendChatId}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-stop-send-successor' },
    body: { type: 'send', payload: { text: stopSendSuccessorText } },
  });
  check(
    'Stop & Send successor send accepted behind settled cancel (not 409 busy)',
    stopSendSuccessor.response.status === 200 &&
      String(stopSendSuccessor.response.headers.get('content-type') ?? '').startsWith('text/event-stream') &&
      Boolean(stopSendSuccessor.reader),
  );
  const stopSendAdmitState = await request('GET', `/chats/${stopSendChatId}/state`);
  const stopSuccessorAction = stopSendAdmitState.body.actions.find(
    (a) => a.idempotency_key === 'smoke-stop-send-successor',
  );
  const stopFirstJobLiveAtAdmit = stopSendAdmitState.body.jobs.some((j) => j.id === stopFirstJobId);
  check(
    'Stop & Send successor queued behind active cancel settlement',
    stopSendAdmitState.status === 200 &&
      Boolean(stopSuccessorAction) &&
      stopSuccessorAction.type === 'send' &&
      ['queued', 'running'].includes(stopSuccessorAction.state) &&
      stopSuccessorAction.seq > stopFirstCancel.body.seq &&
      (!stopFirstJobLiveAtAdmit || stopSuccessorAction.state === 'queued'),
  );
  const stopFirstTail = await stopSendFirst.reader.all(8000);
  const stopFirstFrames = [...stopFirstInitial, ...stopFirstTail];
  const stopFirstPartialRow = stopFirstFrames
    .find((f) => f.event === 'commit' && f.data.rows.some((r) => r.role === 'assistant' && r.meta.job_id === stopFirstJobId))
    ?.data.rows.find((r) => r.role === 'assistant' && r.meta.job_id === stopFirstJobId);
  const stopFirstWrittenDeltas = stopFirstFrames
    .filter((f) => f.event === 'delta' && f.data.stage === 'main')
    .map((f) => f.data.text)
    .join('');
  check(
    'Stop & Send cancelled stream settles cancelled with partial commit (no stop marker)',
    stopFirstFrames[stopFirstFrames.length - 1].event === 'cancelled' &&
      stopFirstFrames[stopFirstFrames.length - 1].data.job_id === stopFirstJobId &&
      !stopFirstFrames.some((f) => f.event === 'job_done') &&
      Boolean(stopFirstPartialRow) &&
      stopFirstWrittenDeltas.length > 0 &&
      stopFirstPartialRow.text === stopFirstWrittenDeltas,
  );
  const stopSuccessorFrames = await stopSendSuccessor.reader.all(12000);
  assertEventSequence('Stop & Send successor stream', stopSuccessorFrames);
  const stopSuccessorStart = stopSuccessorFrames.find((f) => f.event === 'start');
  const stopSuccessorJobId = stopSuccessorStart.data.job_id;
  const stopSuccessorActionId = stopSuccessorStart.data.action_id;
  const stopSuccessorCommitRow = stopSuccessorFrames
    .find((f) => f.event === 'commit' && f.data.rows.some((r) => r.role === 'assistant' && r.meta.job_id === stopSuccessorJobId))
    ?.data.rows.find((r) => r.role === 'assistant' && r.meta.job_id === stopSuccessorJobId);
  const stopSuccessorDone = stopSuccessorFrames[stopSuccessorFrames.length - 1];
  check(
    'Stop & Send successor runs after cancel and commits outcome',
    stopSuccessorStart.data.operation === 'send' &&
      stopSuccessorJobId !== stopFirstJobId &&
      stopSuccessorDone.event === 'job_done' &&
      typeof stopSuccessorDone.data.outcome.row_id === 'string' &&
      Boolean(stopSuccessorCommitRow) &&
      stopSuccessorDone.data.outcome.row_id === stopSuccessorCommitRow.id,
  );
  const stopFirstJobView = await request('GET', `/jobs/${stopFirstJobId}`);
  const stopSuccessorJobView = await request('GET', `/jobs/${stopSuccessorJobId}`);
  check(
    'Stop & Send job views: first cancelled, successor done, started after cancellation settled',
    stopFirstJobView.status === 200 &&
      stopFirstJobView.body.state === 'cancelled' &&
      stopSuccessorJobView.status === 200 &&
      stopSuccessorJobView.body.state === 'done' &&
      typeof stopFirstJobView.body.finished_at === 'number' &&
      typeof stopSuccessorJobView.body.started_at === 'number' &&
      stopSuccessorJobView.body.started_at >= stopFirstJobView.body.finished_at,
  );
  check(
    'Stop & Send action sequence order: first send < immediate cancel < successor send',
    mockState.actions[stopFirstActionId]?.state === 'cancelled' &&
      mockState.actions[stopSuccessorActionId]?.state === 'done' &&
      mockState.actions[stopFirstActionId].seq < stopFirstCancel.body.seq &&
      stopFirstCancel.body.seq < mockState.actions[stopSuccessorActionId].seq,
  );
  const stopSendState = await request('GET', `/chats/${stopSendChatId}/state`);
  const stopFirstStateUser = stopSendState.body.rows.find(
    (r) => r.role === 'user' && r.text === stopSendFirstText,
  );
  const stopFirstStateAssistant = stopSendState.body.rows.find(
    (r) => r.role === 'assistant' && r.meta.job_id === stopFirstJobId,
  );
  const stopSuccessorStateUser = stopSendState.body.rows.find(
    (r) => r.role === 'user' && r.text === stopSendSuccessorText,
  );
  const stopSuccessorStateAssistant = stopSendState.body.rows.find(
    (r) => r.role === 'assistant' && r.meta.job_id === stopSuccessorJobId,
  );
  check(
    'Stop & Send successor rows commit after cancelled partial',
    stopSendState.status === 200 &&
      Boolean(stopFirstStateUser) &&
      Boolean(stopFirstStateAssistant) &&
      Boolean(stopSuccessorStateUser) &&
      Boolean(stopSuccessorStateAssistant) &&
      stopFirstStateAssistant.id === stopFirstPartialRow?.id &&
      stopFirstStateAssistant.position === stopFirstStateUser.position + 1000 &&
      stopSuccessorStateUser.position > stopFirstStateAssistant.position &&
      stopSuccessorStateAssistant.position === stopSuccessorStateUser.position + 1000 &&
      stopSendState.body.rows.filter((r) => r.role === 'user' && r.text === stopSendFirstText).length === 1 &&
      stopSendState.body.rows.filter((r) => r.role === 'assistant' && r.meta.job_id === stopFirstJobId).length === 1 &&
      stopSendState.body.rows.filter((r) => r.role === 'assistant' && r.meta.job_id === stopSuccessorJobId).length === 1,
  );

  // Error job (continue on boundary-ended c2)
  const errStart = await fetchSse('/chats/c2/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-error-continue' },
    body: { type: 'continue', payload: {} },
  });
  check('continue error action SSE status 200', errStart.response.status === 200 && errStart.reader);
  const errFrames = await errStart.reader.all(6000);
  check(
    'continue on boundary-ended chat emits terminal error',
    errFrames.length >= 1 &&
      errFrames[errFrames.length - 1].event === 'error' &&
      errFrames[errFrames.length - 1].data.code === 'generate_required' &&
      typeof errFrames[errFrames.length - 1].data.error === 'string',
  );

  // Mock streaming parity: throttled/retract scripts, transport failure,
  // lost running-action fixed replay, replay-before-owner-checks, and terminal
  // snapshot provisional clearing.
  const throttleChat = await newFixtureChat('Throttle Script Chat');
  const throttleCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { script: { throttled: { attempt: 1, retry_after: 2, network: true } } },
  });
  check(
    'POST /__mock/stream configures throttled script',
    throttleCtl.status === 200 &&
      throttleCtl.body?.ok === true &&
      throttleCtl.body?.script?.throttled?.attempt === 1 &&
      throttleCtl.body?.script?.throttled?.retry_after === 2 &&
      throttleCtl.body?.script?.throttled?.network === true,
  );
  const throttledStream = await fetchSse(`/chats/${throttleChat.id}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-throttled-script' },
    body: { type: 'send', payload: { text: 'Throttled script probe.' } },
  });
  const throttledFrames = await throttledStream.reader.all(12000);
  assertEventSequence('throttled script stream', throttledFrames);
  const throttleFrame = throttledFrames.find((f) => f.event === 'throttled');
  const throttleIndex = throttledFrames.findIndex((f) => f.event === 'throttled');
  const throttleProgressIndex = throttledFrames.findIndex(
    (f) => f.event === 'reasoning' || f.event === 'delta',
  );
  check(
    'mock emits throttled event payload before reasoning/deltas',
    throttleFrame &&
      throttleIndex >= 0 &&
      throttleIndex < throttleProgressIndex &&
      throttleFrame.data.attempt === 1 &&
      throttleFrame.data.retry_after === 2 &&
      throttleFrame.data.network === true &&
      Object.keys(throttleFrame.data).sort().join(',') === 'attempt,network,retry_after',
  );
  const throttleJobId = throttledFrames.find((f) => f.event === 'start')?.data?.job_id ?? '';
  const throttleJobView = await request('GET', `/jobs/${throttleJobId}`);
  check(
    'throttled event records job retry fields',
    throttleJobView.status === 200 &&
      throttleJobView.body.retry_attempt === 1 &&
      throttleJobView.body.retry_after === 2 &&
      throttleJobView.body.state === 'done',
  );
  const throttleTerminal = await fetchSse(`/jobs/${throttleJobId}/events`, {
    headers: { 'Last-Event-ID': '99999' },
  });
  const throttleTerminalSnap = await throttleTerminal.reader.next(3000);
  throttleTerminal.reader.cancel();
  check(
    'terminal snapshot has done stage and no provisional/reasoning maps',
    throttleTerminalSnap &&
      throttleTerminalSnap.event === 'snapshot' &&
      Array.isArray(throttleTerminalSnap.data.stages) &&
      throttleTerminalSnap.data.stages.length === 1 &&
      throttleTerminalSnap.data.stages[0].stage === 'main' &&
      throttleTerminalSnap.data.stages[0].state === 'done' &&
      !('provisional' in throttleTerminalSnap.data) &&
      !('reasoning' in throttleTerminalSnap.data),
  );
  await request('DELETE', `/chats/${throttleChat.id}`, { body: { expected_revision: 1 } });

  const retractChat = await newFixtureChat('Retract Script Chat');
  const retractCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { hold: true, afterChunks: 1, script: { retract: { afterChunks: 1, runes: 9999 } } },
  });
  check(
    'POST /__mock/stream configures retract script with hold',
    retractCtl.status === 200 &&
      retractCtl.body?.hold === true &&
      retractCtl.body?.afterChunks === 1 &&
      retractCtl.body?.script?.retract?.afterChunks === 1 &&
      retractCtl.body?.script?.retract?.runes === 9999,
  );
  const retractStream = await fetchSse(`/chats/${retractChat.id}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-retract-script' },
    body: { type: 'send', payload: { text: 'Retract script probe.' } },
  });
  const retractHead = [];
  let retractFrame = null;
  for (let i = 0; i < 20; i += 1) {
    const frame = await retractStream.reader.next(5000);
    if (!frame) break;
    retractHead.push(frame);
    if (frame.event === 'retract') {
      retractFrame = frame;
      break;
    }
  }
  const retractStartFrame = retractHead.find((f) => f.event === 'start');
  const retractJobId = retractStartFrame?.data?.job_id ?? '';
  const retractDelta = retractHead.find((f) => f.event === 'delta');
  check(
    'retract event follows delta with clamped rune count and monotonic id',
    retractFrame &&
      retractDelta &&
      retractFrame.data.stage === 'main' &&
      retractFrame.data.runes === Array.from(retractDelta.data.text).length &&
      retractHead.indexOf(retractFrame) > retractHead.indexOf(retractDelta) &&
      Number(retractFrame.id) > Number(retractDelta.id),
  );
  const retractState = await request('GET', '/__mock/state', { sendAuth: false });
  const retractJobDiag = retractState.body?.jobs?.find((job) => job.id === retractJobId);
  check(
    'retract trims provisional diagnostics and parks held stream',
    retractJobDiag &&
      retractJobDiag.state === 'running' &&
      retractJobDiag.provisional === '' &&
      Array.isArray(retractState.body.parkedJobs) &&
      retractState.body.parkedJobs.includes(retractJobId),
  );
  const retractGap = await fetchSse(`/jobs/${retractJobId}/events`, {
    headers: { 'Last-Event-ID': '99999' },
  });
  const retractGapFrame = await retractGap.reader.next(3000);
  retractGap.reader.cancel();
  check(
    'running gap snapshot omits retracted provisional and keeps stage state start',
    retractGapFrame &&
      retractGapFrame.event === 'snapshot' &&
      retractGapFrame.data.state === 'running' &&
      Array.isArray(retractGapFrame.data.stages) &&
      retractGapFrame.data.stages.length === 1 &&
      retractGapFrame.data.stages[0].state === 'start' &&
      !('provisional' in retractGapFrame.data),
  );
  const retractReleaseCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { release: true },
  });
  check('release control clears retract hold', retractReleaseCtl.status === 200 && retractReleaseCtl.body?.hold === false);
  const retractTail = await retractStream.reader.all(12000);
  const retractAll = [...retractHead, ...retractTail];
  assertEventSequence('retract script released stream', retractAll);
  const retractDeltas = retractAll.filter((f) => f.event === 'delta');
  check(
    'retract stream continues monotonic delta sequences and commits full row',
    retractDeltas.length >= 2 &&
      retractDeltas.every((f, index) => f.data.sequence === index + 1) &&
      retractAll.some(
        (f) => f.event === 'commit' && (f.data.rows ?? []).some((r) => r.role === 'assistant'),
      ) &&
      retractAll[retractAll.length - 1].event === 'job_done',
  );
  await request('DELETE', `/chats/${retractChat.id}`, { body: { expected_revision: 1 } });

  const transportChat = await newFixtureChat('Transport Failure Script Chat');
  const transportCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { script: { transportFailure: { afterChunks: 2 } } },
  });
  check(
    'POST /__mock/stream configures transport failure script',
    transportCtl.status === 200 &&
      transportCtl.body?.ok === true &&
      transportCtl.body?.script?.transportFailure?.afterChunks === 2,
  );
  const transportStream = await fetchSse(`/chats/${transportChat.id}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-transport-failure-script' },
    body: { type: 'send', payload: { text: 'Transport failure probe.' } },
  });
  const transportFrames = await transportStream.reader.all(12000);
  const transportJobId = transportFrames.find((f) => f.event === 'start')?.data?.job_id ?? '';
  const transportErrors = transportFrames.filter((f) => f.event === 'error');
  const transportErrorIndex = transportFrames.findIndex((f) => f.event === 'error');
  const transportPrev = transportErrorIndex > 0 ? transportFrames[transportErrorIndex - 1] : null;
  check(
    'transport failure emits two monotonic error frames then ends stream',
    transportErrors.length === 2 &&
      transportErrorIndex === transportFrames.length - 2 &&
      transportErrors[0].data.error === 'event stream failed' &&
      transportErrors[0].data.code === 'internal' &&
      transportErrors[1].data.error === 'event stream failed' &&
      transportErrors[1].data.code === 'internal' &&
      Number(transportErrors[0].id) === Number(transportErrors[1].id) - 1 &&
      transportPrev &&
      Number(transportErrors[0].id) === Number(transportPrev.id) + 1 &&
      !transportFrames.some((f) => f.event === 'job_done' || f.event === 'cancelled'),
  );
  const transportJob = await waitForJob(transportJobId, 12000);
  const transportState = await request('GET', `/chats/${transportChat.id}/state`);
  check(
    'job continues after transport failure and commits row',
    transportJob.state === 'done' &&
      transportState.status === 200 &&
      transportState.body.rows.some(
        (r) => r.role === 'assistant' && r.meta && r.meta.job_id === transportJobId,
      ),
  );
  await request('DELETE', `/chats/${transportChat.id}`, { body: { expected_revision: 1 } });

  const replayChat = await newFixtureChat('Replay Owner Gone Chat');
  const replayKey = 'smoke-replay-owner-gone';
  const replayBody = { type: 'send', payload: { text: 'Replay after owner deletion.' } };
  const replayFirst = await request('POST', `/chats/${replayChat.id}/actions`, {
    headers: { 'Idempotency-Key': replayKey },
    body: replayBody,
  });
  check('replay setup action accepted', replayFirst.status === 202 && typeof replayFirst.body?.id === 'string');
  await waitForJob(replayFirst.body.job_id);
  delete mockState.chats[replayChat.id];
  const replayOwnerGone = await request('POST', `/chats/${replayChat.id}/actions`, {
    headers: { 'Idempotency-Key': replayKey },
    body: replayBody,
  });
  check(
    'idempotency replay resolves before owner existence checks',
    replayOwnerGone.status === 202 && replayOwnerGone.body?.id === replayFirst.body.id,
  );
  delete mockState.actions[replayFirst.body.id];
  delete mockState.idempotency[`chat\0${replayChat.id}\0${replayKey}`];
  delete mockState.jobs[replayFirst.body.job_id];

  const lostChat = await newFixtureChat('Lost Action Chat');
  const lostKey = 'smoke-lost-running-job';
  const lostBody = { type: 'send', payload: { text: 'Lost running action probe.' } };
  const lostSubmit = await request('POST', `/chats/${lostChat.id}/actions`, {
    headers: { 'Idempotency-Key': lostKey },
    body: lostBody,
  });
  check(
    'lost action setup accepted running',
    lostSubmit.status === 202 && typeof lostSubmit.body?.job_id === 'string',
  );
  const lostActionId = lostSubmit.body.id;
  const lostJobId = lostSubmit.body.job_id;
  const lostRunningJob = mockState.jobs[lostJobId];
  check(
    'lost action setup has running job',
    Boolean(lostRunningJob) && lostRunningJob.state === 'running',
  );
  if (lostRunningJob) {
    for (const timer of lostRunningJob.timers) clearTimeout(timer);
    lostRunningJob.timers.clear();
    if (lostRunningJob.cancelTimer) clearTimeout(lostRunningJob.cancelTimer);
  }
  delete mockState.jobs[lostJobId];
  const lostStream = await fetchSse(`/chats/${lostChat.id}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': lostKey },
    body: lostBody,
  });
  const lostFrames = await lostStream.reader.all(5000);
  check(
    'running action with missing job replays snapshot + job_lost instead of parking',
    lostFrames.length === 2 &&
      lostFrames[0].event === 'snapshot' &&
      Number(lostFrames[0].id) === 1 &&
      lostFrames[0].data.job_id === lostJobId &&
      lostFrames[0].data.state === 'error' &&
      lostFrames[0].data.last_seq === 1 &&
      Array.isArray(lostFrames[0].data.stages) &&
      lostFrames[0].data.stages.length === 0 &&
      lostFrames[0].data.outcome?.code === 'job_lost' &&
      lostFrames[0].data.error === 'job lost' &&
      lostFrames[0].data.code === 'job_lost' &&
      lostFrames[1].event === 'error' &&
      Number(lostFrames[1].id) === 1 &&
      lostFrames[1].data.error === 'job lost' &&
      lostFrames[1].data.code === 'job_lost',
  );
  delete mockState.actions[lostActionId];
  delete mockState.idempotency[`chat\0${lostChat.id}\0${lostKey}`];
  await request('DELETE', `/chats/${lostChat.id}`, { body: { expected_revision: 1 } });

  // Guided card action SSE
  const guidedStart = await fetchSse('/guided/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-guided-1' },
    body: { type: 'card', payload: { kind: 'character', brief: 'A wandering cartographer' } },
  });
  check('POST /guided/actions SSE status 200', guidedStart.response.status === 200 && guidedStart.reader);
  const guidedFrames = await guidedStart.reader.all(8000);
  assertEventSequence('guided stream', guidedFrames);
  check(
    'guided stream start -> artifact -> job_done',
    guidedFrames[0].event === 'start' &&
      guidedFrames[0].data.operation === 'guided' &&
      guidedFrames.some((f) => f.event === 'artifact' && f.data.kind === 'guided' && f.data.row.kind === 'character') &&
      guidedFrames[guidedFrames.length - 1].event === 'job_done',
  );
  const guidedJob = await request('GET', `/jobs/${guidedFrames[0].data.job_id}`);
  check('guided job view done kind guided', guidedJob.status === 200 && guidedJob.body.kind === 'guided' && guidedJob.body.state === 'done');
  check(
    'guided job view carries owner/action/target_lock + artifact completed',
    guidedJob.body.owner.kind === 'guided' &&
      guidedJob.body.owner.id === '' &&
      guidedJob.body.action_id === guidedFrames[0].data.action_id &&
      guidedJob.body.target_lock?.type === 'guided' &&
      guidedJob.body.error === undefined &&
      guidedFrames.some(
        (f) =>
          f.event === 'artifact' &&
          f.data.row.kind === 'character' &&
          typeof f.data.row.artifact?.name === 'string' &&
          Array.isArray(f.data.row.artifact?.tags),
      ),
  );

  // Guided card idempotency: replay, conflict, malformed key ordering, preflight
  const guidedReplay = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-1' },
    body: { type: 'card', payload: { kind: 'character', brief: 'A wandering cartographer' } },
  });
  check(
    'guided card idempotent replay returns same action + outcome',
    guidedReplay.status === 202 &&
      guidedReplay.body.id === guidedFrames[0].data.action_id &&
      guidedReplay.body.job_id === guidedJob.body.id &&
      guidedReplay.body.state === 'done' &&
      guidedReplay.body.outcome?.kind === 'character' &&
      guidedReplay.body.outcome?.response_id === `resp_${guidedJob.body.id}` &&
      guidedReplay.body.outcome?.finish_reason === 'stop',
  );
  const guidedKeyConflict = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-1' },
    body: { type: 'card', payload: { kind: 'character', brief: 'Different brief' } },
  });
  expectError('guided card same idempotency key different body -> 409', guidedKeyConflict, 409, 'idempotency_conflict');
  check('guided idempotency conflict names existing action', guidedKeyConflict.body.action_id === guidedReplay.body.id);
  const guidedBlankKey = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': '   ' },
    body: { type: 'card', payload: { kind: 'universe', brief: 'x', extra: 1 } },
  });
  expectError('guided card malformed idempotency key wins over payload validation', guidedBlankKey, 400, 'validation');
  check(
    'malformed idempotency key error names key',
    guidedBlankKey.body.error === 'invalid idempotency key' &&
      guidedBlankKey.body.detail === 'Idempotency-Key is required',
  );

  const guidedActionBaseline = Object.values(mockState.actions).filter((a) => a.owner?.kind === 'guided').length;
  const guidedBlankBrief = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-reuse-1' },
    body: { type: 'card', payload: { kind: 'universe', brief: '   ' } },
  });
  expectError('guided card blank brief preflight -> 400 validation', guidedBlankBrief, 400, 'validation');
  check(
    'guided card preflight error names invalid action payload',
    guidedBlankBrief.body.error === 'invalid action payload' && guidedBlankBrief.body.detail === 'brief is required',
  );
  const guidedUnknownField = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-shape-1' },
    body: { type: 'card', payload: { kind: 'universe', brief: 'x', extra: 1 } },
  });
  expectError('guided card unknown payload field preflight -> 400 validation', guidedUnknownField, 400, 'validation');
  check(
    'guided card unknown field detail',
    guidedUnknownField.body.error === 'invalid action payload' &&
      String(guidedUnknownField.body.detail ?? '').includes('unknown field'),
  );
  const guidedUnknownKind = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-kind-1' },
    body: { type: 'card', payload: { kind: 'nope', brief: 'x' } },
  });
  expectError('guided card unknown kind preflight -> 400 validation', guidedUnknownKind, 400, 'validation');
  const guidedActionsAfterFailedPreflight = Object.values(mockState.actions).filter((a) => a.owner?.kind === 'guided');
  check(
    'failed guided preflights created no action row',
    guidedActionsAfterFailedPreflight.length === guidedActionBaseline,
    `got=${guidedActionsAfterFailedPreflight.length} baseline=${guidedActionBaseline}`,
  );
  const guidedReuseStart = await fetchSse('/guided/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-guided-reuse-1' },
    body: { type: 'card', payload: { kind: 'greeting', brief: 'Reusable key after preflight failure' } },
  });
  check(
    'same idempotency key reusable with valid body after preflight failure',
    guidedReuseStart.response.status === 200 && guidedReuseStart.reader,
  );
  const guidedReuseFrames = await guidedReuseStart.reader.all(8000);
  assertEventSequence('guided reused-key stream', guidedReuseFrames);
  check(
    'reused-key guided card completes with artifact',
    guidedReuseFrames[0].event === 'start' &&
      guidedReuseFrames.some((f) => f.event === 'artifact' && f.data.row.kind === 'greeting') &&
      guidedReuseFrames[guidedReuseFrames.length - 1].event === 'job_done',
  );

  const guidedFitFail = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-fit-1' },
    body: {
      type: 'card',
      payload: { kind: 'universe', brief: 'y'.repeat(40000), template: '{{BRIEF}}', connection_id: 'conn1' },
    },
  });
  expectError('guided card fit overflow preflight -> 400 validation', guidedFitFail, 400, 'validation');
  check(
    'guided card fit overflow carries envelope extras + message',
    guidedFitFail.body.prompt_tokens > 10000 &&
      guidedFitFail.body.output_cap === 0 &&
      guidedFitFail.body.context_size === 8192 &&
      guidedFitFail.body.error === `guided prompt does not fit: prompt tokens ${guidedFitFail.body.prompt_tokens} exceed context size 8192`,
  );
  const guidedActionCountAfterFitFail = Object.values(mockState.actions).filter((a) => a.owner?.kind === 'guided').length;
  check(
    'guided fit preflight left no action row',
    guidedActionCountAfterFitFail === guidedActionsAfterFailedPreflight.length + 1,
  );
  const guidedFitReuse = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-fit-1' },
    body: { type: 'card', payload: { kind: 'greeting', brief: 'Fit key reuse' } },
  });
  check(
    'fit-failed idempotency key reusable with valid card',
    guidedFitReuse.status === 202 && typeof guidedFitReuse.body.job_id === 'string' && guidedFitReuse.body.job_id.length > 0,
  );
  const guidedFitReuseJob = await waitForJob(guidedFitReuse.body.job_id);
  check('fit-reused guided card job done', guidedFitReuseJob.state === 'done' && guidedFitReuseJob.kind === 'guided');

  // Guided artifact / provider diagnostics via fixture brief triggers
  const invMalformedStart = await fetchSse('/guided/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-guided-invalid-1' },
    body: { type: 'card', payload: { kind: 'greeting', brief: '__guided_invalid_malformed__' } },
  });
  check(
    'guided malformed card SSE status 200',
    invMalformedStart.response.status === 200 && invMalformedStart.reader,
  );
  const invMalformedFrames = await invMalformedStart.reader.all(8000);
  assertEventSequence('guided malformed stream', invMalformedFrames);
  const invMalformed = invMalformedFrames[invMalformedFrames.length - 1];
  check(
    'guided malformed output emits guided_invalid diagnostics',
    invMalformedFrames[0].event === 'start' &&
      invMalformedFrames[0].data.operation === 'guided' &&
      invMalformedFrames.every((f) => f.event !== 'artifact') &&
      invMalformed.event === 'error' &&
      invMalformed.data.code === 'guided_invalid' &&
      invMalformed.data.error === 'guided output is invalid' &&
      invMalformed.data.details?.kind === 'greeting' &&
      invMalformed.data.details.reason === 'malformed' &&
      invMalformed.data.details.truncated === false &&
      invMalformed.data.details.raw_tail === 'this is not valid JSON' &&
      invMalformed.data.details.finish_reason === 'stop' &&
      invMalformed.data.details.response_id === `resp_${invMalformedFrames[0].data.job_id}` &&
      typeof invMalformed.data.details.message === 'string' &&
      invMalformed.data.details.message.length > 0 &&
      !('truncation_cause' in invMalformed.data.details) &&
      !('validation_errors' in invMalformed.data.details),
  );
  const invMalformedJob = await request('GET', `/jobs/${invMalformedFrames[0].data.job_id}`);
  check(
    'guided malformed job view carries error code',
    invMalformedJob.status === 200 &&
      invMalformedJob.body.state === 'error' &&
      invMalformedJob.body.code === 'guided_invalid' &&
      invMalformedJob.body.error === 'guided output is invalid',
  );
  const invEventsStream = await fetchSse(`/jobs/${invMalformedFrames[0].data.job_id}/events`);
  check('terminal guided job events stream status 200', invEventsStream.response.status === 200 && invEventsStream.reader);
  const invEventsFrames = await invEventsStream.reader.all(8000);
  check(
    'terminal guided job events replay error with details',
    invEventsFrames.length >= 2 &&
      invEventsFrames[invEventsFrames.length - 1].event === 'error' &&
      invEventsFrames[invEventsFrames.length - 1].data.code === 'guided_invalid' &&
      invEventsFrames[invEventsFrames.length - 1].data.details?.reason === 'malformed' &&
      invEventsFrames[invEventsFrames.length - 1].data.details?.raw_tail === 'this is not valid JSON',
  );

  const invTruncStart = await fetchSse('/guided/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-guided-invalid-2' },
    body: { type: 'card', payload: { kind: 'greeting', brief: '__guided_invalid_truncated__' } },
  });
  check('guided truncated card SSE status 200', invTruncStart.response.status === 200 && invTruncStart.reader);
  const invTruncFrames = await invTruncStart.reader.all(8000);
  assertEventSequence('guided truncated stream', invTruncFrames);
  const invTrunc = invTruncFrames[invTruncFrames.length - 1];
  check(
    'guided output-cap truncation emits guided_invalid truncation diagnostics',
    invTruncFrames[0].event === 'start' &&
      invTruncFrames.every((f) => f.event !== 'artifact') &&
      invTrunc.event === 'error' &&
      invTrunc.data.code === 'guided_invalid' &&
      invTrunc.data.error === 'guided output is invalid' &&
      invTrunc.data.details?.kind === 'greeting' &&
      invTrunc.data.details.reason === 'truncated' &&
      invTrunc.data.details.truncated === true &&
      invTrunc.data.details.truncation_cause === 'output_cap' &&
      invTrunc.data.details.finish_reason === 'length' &&
      invTrunc.data.details.raw_tail === '{"name": "Partial' &&
      invTrunc.data.details.response_id === `resp_${invTruncFrames[0].data.job_id}` &&
      !('validation_errors' in invTrunc.data.details),
  );

  const invValidateStart = await fetchSse('/guided/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-guided-invalid-3' },
    body: { type: 'card', payload: { kind: 'universe', brief: '__guided_invalid_validation__' } },
  });
  check('guided validation card SSE status 200', invValidateStart.response.status === 200 && invValidateStart.reader);
  const invValidateFrames = await invValidateStart.reader.all(8000);
  assertEventSequence('guided validation stream', invValidateFrames);
  const invValidate = invValidateFrames[invValidateFrames.length - 1];
  check(
    'guided validation failure emits guided_invalid field errors',
    invValidateFrames[0].event === 'start' &&
      invValidateFrames.every((f) => f.event !== 'artifact') &&
      invValidate.event === 'error' &&
      invValidate.data.code === 'guided_invalid' &&
      invValidate.data.details?.kind === 'universe' &&
      invValidate.data.details.reason === 'validation_failed' &&
      invValidate.data.details.truncated === false &&
      invValidate.data.details.raw_tail === '{}' &&
      invValidate.data.details.finish_reason === 'stop' &&
      invValidate.data.details.response_id === `resp_${invValidateFrames[0].data.job_id}` &&
      !('truncation_cause' in invValidate.data.details) &&
      Array.isArray(invValidate.data.details.validation_errors) &&
      invValidate.data.details.validation_errors.length > 0 &&
      invValidate.data.details.validation_errors.every(
        (e) => typeof e.path === 'string' && typeof e.message === 'string' && e.message.length > 0,
      ) &&
      invValidate.data.details.validation_errors.some((e) => e.path === 'name'),
  );

  const invUpstreamStart = await fetchSse('/guided/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-guided-upstream-1' },
    body: { type: 'card', payload: { kind: 'greeting', brief: '__guided_provider_error__' } },
  });
  check('guided provider-error card SSE status 200', invUpstreamStart.response.status === 200 && invUpstreamStart.reader);
  const invUpstreamFrames = await invUpstreamStart.reader.all(8000);
  assertEventSequence('guided upstream stream', invUpstreamFrames);
  const invUpstream = invUpstreamFrames[invUpstreamFrames.length - 1];
  check(
    'guided provider failure emits upstream terminal error',
    invUpstreamFrames[0].event === 'start' &&
      invUpstreamFrames.every((f) => f.event !== 'artifact') &&
      invUpstream.event === 'error' &&
      invUpstream.data.code === 'upstream' &&
      typeof invUpstream.data.error === 'string' &&
      invUpstream.data.error.length > 0,
  );
  const invUpstreamJob = await request('GET', `/jobs/${invUpstreamFrames[0].data.job_id}`);
  check(
    'guided provider failure job view code upstream',
    invUpstreamJob.status === 200 && invUpstreamJob.body.state === 'error' && invUpstreamJob.body.code === 'upstream',
  );

  // Guided slow card: live conflict, cancel, cancel replay/noop
  const guidedSlowStart = await fetchSse('/guided/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-guided-slow-1' },
    body: { type: 'card', payload: { kind: 'greeting', brief: '__guided_slow__' } },
  });
  check('slow guided card SSE status 200', guidedSlowStart.response.status === 200 && guidedSlowStart.reader);
  const guidedSlowFirst = await guidedSlowStart.reader.next(4000);
  check(
    'slow guided card starts streaming',
    Boolean(guidedSlowFirst) &&
      guidedSlowFirst.event === 'start' &&
      guidedSlowFirst.data.operation === 'guided' &&
      typeof guidedSlowFirst.data.job_id === 'string' &&
      typeof guidedSlowFirst.data.action_id === 'string',
  );
  const slowJobId = guidedSlowFirst?.data?.job_id;
  const slowActionId = guidedSlowFirst?.data?.action_id;
  const guidedSecondLive = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-second-live' },
    body: { type: 'card', payload: { kind: 'greeting', brief: 'Second live card' } },
  });
  expectError('second live guided card -> 409 conflict', guidedSecondLive, 409, 'conflict');
  check(
    'guided live conflict names running action/job',
    guidedSecondLive.body.action_id === slowActionId &&
      guidedSecondLive.body.job_id === slowJobId &&
      guidedSecondLive.body.kind === 'card',
  );
  const guidedCancel = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-cancel-1' },
    body: { type: 'cancel', payload: {} },
  });
  check(
    'guided cancel action accepts running card',
    guidedCancel.status === 202 &&
      guidedCancel.body.type === 'cancel' &&
      guidedCancel.body.state === 'done' &&
      guidedCancel.body.outcome?.action_id === slowActionId &&
      guidedCancel.body.outcome?.job_id === slowJobId &&
      guidedCancel.body.outcome?.cancel_requested === true,
  );
  const guidedSlowRest = await guidedSlowStart.reader.all(4000);
  const guidedSlowFrames = [guidedSlowFirst, ...guidedSlowRest];
  assertEventSequence('guided cancelled stream', guidedSlowFrames);
  check(
    'cancelled guided stream emits cancelled terminal without artifact',
    guidedSlowFrames.every((f) => f.event !== 'artifact') &&
      guidedSlowFrames[guidedSlowFrames.length - 1].event === 'cancelled',
  );
  const slowJob = await request('GET', `/jobs/${slowJobId}`);
  check(
    'cancelled guided job view cancelled',
    slowJob.status === 200 && slowJob.body.state === 'cancelled' && !slowJob.body.error,
  );
  const guidedCancelReplay = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-cancel-1' },
    body: { type: 'cancel', payload: {} },
  });
  check(
    'guided cancel replay same key idempotent',
    guidedCancelReplay.status === 202 && guidedCancelReplay.body.id === guidedCancel.body.id,
  );
  const guidedCancelNoop = await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-guided-cancel-2' },
    body: { type: 'cancel', payload: {} },
  });
  check(
    'idle guided cancel is a noop',
    guidedCancelNoop.status === 202 && guidedCancelNoop.body.outcome?.noop === true,
  );

  // Chat image action SSE + image bytes
  const imageStart = await fetchSse('/chats/c1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-image-1' },
    body: {
      type: 'image',
      payload: { mode: 'raw', prompt: 'A lantern in the rain', width: 256, height: 256, seed: 7, steps: 4, cfg: 5 },
    },
  });
  const imageFrames = await imageStart.reader.all(10000);
  assertEventSequence('image stream', imageFrames);
  const imageArtifacts = imageFrames.filter((f) => f.event === 'artifact' && f.data.kind === 'image');
  check(
    'image stream emits artifacts queued/generating/ready',
    imageFrames[0].event === 'start' &&
      imageFrames[0].data.operation === 'image' &&
      imageArtifacts.length >= 3 &&
      imageArtifacts[imageArtifacts.length - 1].data.row.status === 'ready',
  );
  const newImageId = imageFrames[imageFrames.length - 1].data.outcome.image_id;
  check('image job outcome carries image_id', typeof newImageId === 'string' && imageArtifacts.some((f) => f.data.row.id === newImageId));
  const newImageBytes = await request('GET', `/chats/c1/images/${newImageId}/bytes`);
  check('new chat image bytes ready', newImageBytes.status === 200 && String(newImageBytes.headers.get('content-type') ?? '').startsWith('image/png'));
  const imageBad = await request('POST', '/chats/c1/actions', {
    headers: { 'Idempotency-Key': 'smoke-image-bad' },
    body: { type: 'image', payload: { mode: 'raw' } },
  });
  expectError('image raw mode missing prompt -> 400', imageBad, 400, 'validation');

  const charImageStart = await fetchSse('/characters/ch1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-char-image-1' },
    body: { type: 'image.generate', payload: { prompt: 'A portrait of Mara Vell', width: 128, height: 128 } },
  });
  check('POST /characters/ch1/actions SSE status 200', charImageStart.response.status === 200 && charImageStart.reader);
  const charImageFrames = await charImageStart.reader.all(8000);
  assertEventSequence('character image stream', charImageFrames);
  const charArtifact = charImageFrames.find((f) => f.event === 'artifact' && f.data.kind === 'entity_image');
  check(
    'character image stream emits entity_image artifact + job_done',
    charImageFrames[0].event === 'start' &&
      charImageFrames[0].data.operation === 'entity_image' &&
      Boolean(charArtifact) &&
      charArtifact.data.row.mime === 'image/png' &&
      charImageFrames[charImageFrames.length - 1].event === 'job_done' &&
      typeof charImageFrames[charImageFrames.length - 1].data.outcome.asset_id === 'string',
  );
  const charMediaAfter = await request('GET', '/characters/ch1/media');
  check(
    'entity image job adds character media asset',
    charMediaAfter.status === 200 && charMediaAfter.body.assets.some((a) => a.id === charImageFrames[charImageFrames.length - 1].data.outcome.asset_id),
  );

  const avatars = await request('GET', '/media/avatars');
  check(
    'GET /media/avatars lists the first picture of a gallery',
    avatars.status === 200 &&
      avatars.body.avatars.some(
        (a) => a.entity_kind === 'character' && a.entity_id === 'ch1' && a.asset_id === charMediaAfter.body.assets[0].id,
      ),
  );
  const picturePrompt = await request('POST', '/media/picture-prompt', {
    body: { character: { name: 'Ada', data: { description: { description: 'A baker.' } } } },
  });
  check(
    'POST /media/picture-prompt describes an unsaved card',
    picturePrompt.status === 200 && picturePrompt.body.prompt === 'Portrait of Ada\nA baker.' && picturePrompt.body.width > 0,
  );
  const pictureAvatars = await request('POST', '/media/picture-avatars', { body: { entity_kind: 'character', entity_id: 'ch1', prompt: 'a smile' } });
  check('POST /media/picture-avatars is empty while no connection sends them', pictureAvatars.status === 200 && pictureAvatars.body.avatars.length === 0);
  expectError('POST /media/picture-prompt without a card -> 400', await request('POST', '/media/picture-prompt', { body: {} }), 400, 'validation');

  // Universe owner actions SSE + gallery asset (Part A)
  const universeMissingAction = await request('POST', '/universes/missing/actions', {
    headers: { 'Idempotency-Key': 'smoke-universe-missing' },
    body: { type: 'image.generate', payload: { prompt: 'x' } },
  });
  expectError('POST universe action missing universe -> 404', universeMissingAction, 404, 'not_found');
  const universeBogusAction = await request('POST', '/universes/u1/actions', {
    headers: { 'Idempotency-Key': 'smoke-universe-bogus' },
    body: { type: 'bogus', payload: {} },
  });
  expectError('POST universe action unknown type -> 400', universeBogusAction, 400, 'validation');
  const universeImageStart = await fetchSse('/universes/u1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-universe-image-1' },
    body: { type: 'image.generate', payload: { width: 128, height: 128 } },
  });
  check('POST /universes/u1/actions SSE status 200', universeImageStart.response.status === 200 && universeImageStart.reader);
  const universeImageFrames = await universeImageStart.reader.all(8000);
  assertEventSequence('universe image stream', universeImageFrames);
  const universeArtifact = universeImageFrames.find((f) => f.event === 'artifact' && f.data.kind === 'entity_image');
  const universeDone = universeImageFrames[universeImageFrames.length - 1];
  check(
    'universe image stream emits entity_image artifact + universe job outcome',
    universeImageFrames[0].event === 'start' &&
      universeImageFrames[0].data.operation === 'entity_image' &&
      Boolean(universeArtifact) &&
      universeArtifact.data.row.mime === 'image/png' &&
      universeDone.event === 'job_done' &&
      universeDone.data.outcome.entity_kind === 'universe' &&
      universeDone.data.outcome.entity_id === 'u1' &&
      universeDone.data.outcome.prompt.startsWith('Illustration of The Ember Tavern: ') &&
      !universeDone.data.outcome.prompt.includes('Seed demo universe') &&
      typeof universeDone.data.outcome.asset_id === 'string',
  );
  const universeMediaAfter = await request('GET', '/universes/u1/media');
  check(
    'universe image job adds universe media asset',
    universeMediaAfter.status === 200 &&
      universeMediaAfter.body.assets.some((a) => a.id === universeDone.data.outcome.asset_id),
  );
  const universeJob = await request('GET', `/jobs/${universeDone.data.job_id}`);
  check(
    'universe image job view kind entity_image owner universe',
    universeJob.status === 200 &&
      universeJob.body.kind === 'entity_image' &&
      universeJob.body.state === 'done' &&
      universeJob.body.owner.kind === 'universe' &&
      universeJob.body.owner.id === 'u1',
  );
  assertSchema('JobResponseSchema', universeJob.body, 'universe entity image');
  const universeCancel = await request('POST', '/universes/u1/actions', {
    headers: { 'Idempotency-Key': 'smoke-universe-cancel-1' },
    body: { type: 'cancel', payload: {} },
  });
  check(
    'universe cancel noop returns 202 ActionResponse',
    universeCancel.status === 202 &&
      universeCancel.body.type === 'cancel' &&
      universeCancel.body.owner.kind === 'universe' &&
      universeCancel.body.state === 'done' &&
      universeCancel.body.outcome.noop === true,
  );
  assertSchema('ActionResponseSchema', universeCancel.body, 'universe cancel');

  // JSON 202 action submission + branching + row ops + chat delete
  const rowChat = await request('POST', '/chats', {
    body: {
      name: 'Row Ops Chat',
      universe_id: 'u1',
      scenario: 'A Rainy Evening',
      connection_id: 'conn1',
      promptbook_refs: [],
      greeting_index: 0,
    },
  });
  const rowChatId = rowChat.body.chat.id;
  const rowSend = await request('POST', `/chats/${rowChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-rows-send' },
    body: { type: 'send', payload: { text: 'Row ops baseline message.' } },
  });
  check('JSON action submit -> 202 bare ActionResponse', rowSend.status === 202 && rowSend.body.id && rowSend.body.owner.kind === 'chat' && rowSend.body.chat_id === undefined);
  assertSchema('ActionResponseSchema', rowSend.body, 'json 202');
  check('202 new action has job_id and state running/queued', typeof rowSend.body.job_id === 'string' && rowSend.body.job_id.length > 0 && ['queued', 'running'].includes(rowSend.body.state));
  const rowJob = await waitForJob(rowSend.body.job_id);
  check('JSON submitted job settles done', rowJob.state === 'done');
  const rowState = await request('GET', `/chats/${rowChatId}/state`);
  const rows = rowState.body.rows;
  check('row ops chat has greeting + user + assistant rows', rows.length === 3 && rows[0].origin === 'greeting' && rows[1].role === 'user' && rows[2].role === 'assistant');
  const greetingRow = rows[0];
  const userRow = rows[1];
  const assistantRow = rows[2];
  const rowEdit = await request('PUT', `/chats/${rowChatId}/rows/${userRow.id}`, {
    body: { expected_revision: userRow.revision, text: 'Row ops edited message.' },
  });
  check('PUT chat row edits text + revision', rowEdit.status === 200 && rowEdit.body.row.text === 'Row ops edited message.' && rowEdit.body.row.revision === userRow.revision + 1);
  assertSchema('ChatRowResponseSchema', rowEdit.body);
  const rowEditStale = await request('DELETE', `/chats/${rowChatId}/rows/${userRow.id}`, { body: { expected_revision: userRow.revision } });
  expectError('DELETE chat row stale -> 409', rowEditStale, 409, 'conflict');
  const rowMove = await request('POST', `/chats/${rowChatId}/rows/${userRow.id}/move`, {
    body: { before_row_id: greetingRow.id, after_row_id: assistantRow.id },
  });
  check('POST chat row move ok', rowMove.status === 200 && rowMove.body.row.id === userRow.id && rowMove.body.row.revision === userRow.revision + 2);
  assertSchema('ChatRowResponseSchema', rowMove.body, 'move');
  const rowMoveBad = await request('POST', `/chats/${rowChatId}/rows/${userRow.id}/move`, {
    body: { before_row_id: '', after_row_id: '' },
  });
  expectError('POST chat row move missing neighbors -> 400', rowMoveBad, 400, 'validation');
  const rowRangeOpen = await request('POST', `/chats/${rowChatId}/rows/delete-range`, {
    body: { start_row_id: greetingRow.id, end_row_id: userRow.id },
  });
  expectError('POST chat row delete-range over turns before the end -> 400', rowRangeOpen, 400, 'validation');
  const rowRange = await request('POST', `/chats/${rowChatId}/rows/delete-range`, {
    body: { start_row_id: userRow.id, end_row_id: assistantRow.id },
  });
  check('POST chat row delete-range deletes turn', rowRange.status === 200);
  const rowState2 = await request('GET', `/chats/${rowChatId}/state`);
  check('row delete-range removed user+assistant rows', rowState2.body.rows.length === 1 && rowState2.body.rows[0].id === greetingRow.id);
  const rowDel = await request('DELETE', `/chats/${rowChatId}/rows/${greetingRow.id}`, {
    body: { expected_revision: rowState2.body.rows[0].revision },
  });
  check('DELETE chat row removes greeting boundary turn', rowDel.status === 200);
  const rowState3 = await request('GET', `/chats/${rowChatId}/state`);
  check('row delete left empty row list', rowState3.body.rows.length === 0);

  // Chat image row routes: update/anchor/move/delete/group-delete
  const imgChat = await newFixtureChat('Image Row Ops Chat');
  const imgChatId = imgChat.id;
  const imgRowR0 = addChatRow(imgChat, { position: 500, role: 'user', author: 'Traveller', text: 'r0 boundary' });
  const imgRowR1 = addChatRow(imgChat, { position: 1500, role: 'user', author: 'Traveller', text: 'r1 boundary' });
  const imgRowA2 = addChatRow(imgChat, { position: 2500, role: 'assistant', author: 'Assistant', text: 'a2 non-boundary' });
  const imgRowTop = addChatRow(imgChat, { position: 10000, role: 'assistant', author: 'Assistant', text: 'rTop' });
  const imgRoot = pushFixtureImage(imgChat, 'img-root', 3500, pngBytes);
  const imgRootAnchor = imgRoot.anchor_turn_id;
  const imgOther = pushFixtureImage(imgChat, 'img-other', 4500, pngBytes);
  const imgVariant = pushFixtureImage(imgChat, 'img-variant', 5500, pngBytes, { variant_of: 'img-root' });
  const imgPath = (id) => `/chats/${imgChatId}/images/${id}`;

  const imgUpdate = await request('PUT', imgPath('img-root'), {
    body: { expected_revision: 1, prompt: '  new prompt  ', negative: ' new neg ', focus: ' new focus ', short_id: 'Old Tavern', tags: ['tavern', 'night'] },
  });
  check(
    'PUT chat image replaces trimmed metadata + bumps revision',
    imgUpdate.status === 200 &&
      imgUpdate.body.id === 'img-root' &&
      imgUpdate.body.prompt === 'new prompt' &&
      imgUpdate.body.negative === 'new neg' &&
      imgUpdate.body.focus === 'new focus' &&
      imgUpdate.body.short_id === 'old-tavern' &&
      imgUpdate.body.tags.join() === 'tavern,night' &&
      imgUpdate.body.revision === 2 &&
      imgUpdate.body.position === 3500 &&
      imgUpdate.body.anchor_turn_id === imgRootAnchor,
  );
  assertSchema('ChatImageResponseSchema', imgUpdate.body, 'image update');
  const imgSaved = await request('POST', `${imgPath('img-root')}/gallery`, { body: { entity_kind: 'universe', entity_id: 'u1' } });
  assertSchema('EntityMediaAssetResponseSchema', imgSaved.body, 'image save to gallery');
  check('POST chat image gallery copies tags and how it was made',
    imgSaved.status === 200 && imgSaved.body.tags.join() === 'tavern,night' && imgSaved.body.made?.prompt === 'new prompt');
  const imgUpdateStale = await request('PUT', imgPath('img-root'), {
    body: { expected_revision: 1, prompt: 'stale', negative: '', focus: '' },
  });
  expectError('PUT chat image stale -> 409 conflict', imgUpdateStale, 409, 'conflict');
  check(
    'stale chat image update carries current row',
    imgUpdateStale.body.current &&
      imgUpdateStale.body.current.id === 'img-root' &&
      imgUpdateStale.body.current.revision === 2 &&
      imgUpdateStale.body.current.prompt === 'new prompt',
  );
  const imgUpdateUnknown = await request('PUT', imgPath('img-root'), {
    body: { expected_revision: 2, prompt: 'x', negative: '', focus: '', width: 512 },
  });
  expectError('PUT chat image immutable/unknown field -> 400', imgUpdateUnknown, 400, 'validation');
  const imgUpdateMissing = await request('PUT', imgPath('missing'), {
    body: { expected_revision: 1, prompt: 'x', negative: '', focus: '' },
  });
  expectError('PUT missing chat image -> 404', imgUpdateMissing, 404, 'not_found');
  const imgUpdateMissingChat = await request('PUT', '/chats/missing/images/img-root', {
    body: { expected_revision: 2, prompt: 'x', negative: '', focus: '' },
  });
  expectError('PUT chat image missing chat -> 404', imgUpdateMissingChat, 404, 'not_found');

  const imgAnchorPath = `${imgPath('img-root')}/anchor`;
  const imgAnchorNonBoundary = await request('PUT', imgAnchorPath, {
    body: { expected_revision: 2, anchor_turn_id: imgRowA2.id },
  });
  expectError('PUT chat image non-boundary anchor -> 400', imgAnchorNonBoundary, 400, 'validation');
  const imgAnchorMissingRow = await request('PUT', imgAnchorPath, {
    body: { expected_revision: 2, anchor_turn_id: 'missing-row' },
  });
  expectError('PUT chat image missing anchor row -> 404', imgAnchorMissingRow, 404, 'not_found');
  const imgAnchorEmpty = await request('PUT', imgAnchorPath, {
    body: { expected_revision: 2, anchor_turn_id: '   ' },
  });
  expectError('PUT chat image empty anchor -> 400', imgAnchorEmpty, 400, 'validation');
  const imgAnchorUnknown = await request('PUT', imgAnchorPath, {
    body: { expected_revision: 2, anchor_turn_id: imgRowR0.id, extra: true },
  });
  expectError('PUT chat image anchor unknown field -> 400', imgAnchorUnknown, 400, 'validation');
  const imgAnchorDetach = await request('PUT', imgAnchorPath, {
    body: { expected_revision: 2, anchor_turn_id: null },
  });
  check(
    'PUT chat image detach anchor writes null + bumps revision',
    imgAnchorDetach.status === 200 &&
      imgAnchorDetach.body.anchor_turn_id === null &&
      imgAnchorDetach.body.revision === 3,
  );
  assertSchema('ChatImageResponseSchema', imgAnchorDetach.body, 'image anchor detach');
  const imgAnchorSet = await request('PUT', imgAnchorPath, {
    body: { expected_revision: 3, anchor_turn_id: imgRowR1.id },
  });
  check(
    'PUT chat image re-anchor to boundary row',
    imgAnchorSet.status === 200 &&
      imgAnchorSet.body.anchor_turn_id === imgRowR1.id &&
      imgAnchorSet.body.revision === 4,
  );
  const imgAnchorStale = await request('PUT', imgAnchorPath, {
    body: { expected_revision: 3, anchor_turn_id: imgRowR0.id },
  });
  expectError('PUT chat image anchor stale -> 409', imgAnchorStale, 409, 'conflict');
  check(
    'stale anchor conflict carries current row',
    imgAnchorStale.body.current &&
      imgAnchorStale.body.current.revision === 4 &&
      imgAnchorStale.body.current.anchor_turn_id === imgRowR1.id,
  );

  const imgMovePath = `${imgPath('img-root')}/move`;
  const imgMoveNoNeighbor = await request('POST', imgMovePath, { body: { expected_revision: 4 } });
  expectError('POST chat image move missing neighbors -> 400', imgMoveNoNeighbor, 400, 'validation');
  const imgMoveSelf = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'image', id: 'img-root' } },
  });
  expectError('POST chat image move self neighbor -> 400', imgMoveSelf, 400, 'validation');
  const imgMoveSame = await request('POST', imgMovePath, {
    body: {
      expected_revision: 4,
      before: { kind: 'row', id: imgRowR0.id },
      after: { kind: 'row', id: imgRowR0.id },
    },
  });
  expectError('POST chat image move same neighbors -> 400', imgMoveSame, 400, 'validation');
  const imgMoveBogusKind = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'bogus', id: imgRowR0.id } },
  });
  expectError('POST chat image move bogus kind -> 400', imgMoveBogusKind, 400, 'validation');
  const imgMoveBlankId = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'row', id: '   ' } },
  });
  expectError('POST chat image move blank neighbor id -> 400', imgMoveBlankId, 400, 'validation');
  const imgMoveUnknown = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'row', id: imgRowR0.id, extra: 1 } },
  });
  expectError('POST chat image move unknown field -> 400', imgMoveUnknown, 400, 'validation');
  const imgMoveMissingRow = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'row', id: 'missing-row' } },
  });
  expectError('POST chat image move missing row neighbor -> 404', imgMoveMissingRow, 404, 'not_found');
  const imgMoveMissingImage = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'image', id: 'missing-image' } },
  });
  expectError('POST chat image move missing image neighbor -> 404', imgMoveMissingImage, 404, 'not_found');
  const imgMoveMissingTarget = await request('POST', imgPath('missing') + '/move', {
    body: { expected_revision: 1, before: { kind: 'row', id: imgRowR0.id } },
  });
  expectError('POST chat image move missing target -> 404', imgMoveMissingTarget, 404, 'not_found');
  const imgMoveStale = await request('POST', imgMovePath, {
    body: { expected_revision: 3, before: { kind: 'row', id: imgRowTop.id } },
  });
  expectError('POST chat image move stale -> 409', imgMoveStale, 409, 'conflict');
  check(
    'stale move conflict carries current row',
    imgMoveStale.body.current &&
      imgMoveStale.body.current.revision === 4 &&
      imgMoveStale.body.current.position === 3500,
  );
  const imgMoveRowCollision = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'row', id: imgRowR1.id } },
  });
  expectError('POST chat image move chat-row collision -> 409', imgMoveRowCollision, 409, 'conflict');
  check(
    'chat-row collision exposes position + existing_row only',
    imgMoveRowCollision.body.position === 2500 &&
      imgMoveRowCollision.body.existing_row === imgRowA2.id &&
      !('existing_source' in imgMoveRowCollision.body) &&
      !('current' in imgMoveRowCollision.body),
  );
  const imgMoveImageCollision = await request('POST', imgMovePath, {
    body: { expected_revision: 4, after: { kind: 'image', id: 'img-variant' } },
  });
  expectError('POST chat image move image collision -> 409', imgMoveImageCollision, 409, 'conflict');
  check(
    'image collision exposes position + existing_source chat_image only',
    imgMoveImageCollision.body.position === 4500 &&
      imgMoveImageCollision.body.existing_source === 'chat_image' &&
      !('existing_row' in imgMoveImageCollision.body) &&
      !('current' in imgMoveImageCollision.body),
  );
  const imgMoveNegative = await request('POST', imgMovePath, {
    body: { expected_revision: 4, after: { kind: 'row', id: imgRowR0.id } },
  });
  expectError('POST chat image move negative computed position -> 400', imgMoveNegative, 400, 'validation');
  const imgMoveOrder = await request('POST', imgMovePath, {
    body: {
      expected_revision: 4,
      before: { kind: 'image', id: 'img-variant' },
      after: { kind: 'row', id: imgRowA2.id },
    },
  });
  expectError('POST chat image move unordered neighbors -> 400', imgMoveOrder, 400, 'validation');
  const imgRowGapA = addChatRow(imgChat, { position: 20000, role: 'assistant', author: 'Assistant', text: 'gap A' });
  const imgRowGapB = addChatRow(imgChat, { position: 20001, role: 'assistant', author: 'Assistant', text: 'gap B' });
  const imgMoveGap = await request('POST', imgMovePath, {
    body: {
      expected_revision: 4,
      before: { kind: 'row', id: imgRowGapA.id },
      after: { kind: 'row', id: imgRowGapB.id },
    },
  });
  expectError('POST chat image move gap <= 1 -> 400', imgMoveGap, 400, 'validation');
  const imgMoveEqualCurrent = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'row', id: imgRowA2.id } },
  });
  expectError('POST chat image move equal to current -> 400', imgMoveEqualCurrent, 400, 'validation');

  const imgMoveBefore = await request('POST', imgMovePath, {
    body: { expected_revision: 4, before: { kind: 'row', id: imgRowTop.id } },
  });
  check(
    'POST chat image move before neighbor sets +1000 position',
    imgMoveBefore.status === 200 &&
      imgMoveBefore.body.position === 11000 &&
      imgMoveBefore.body.revision === 5 &&
      imgMoveBefore.body.anchor_turn_id === imgRowR1.id,
  );
  assertSchema('ChatImageResponseSchema', imgMoveBefore.body, 'image move before');
  const imgMoveAfter = await request('POST', imgMovePath, {
    body: { expected_revision: 5, after: { kind: 'row', id: imgRowTop.id } },
  });
  check(
    'POST chat image move after neighbor sets -1000 position',
    imgMoveAfter.status === 200 && imgMoveAfter.body.position === 9000 && imgMoveAfter.body.revision === 6,
  );
  const imgMoveMidpoint = await request('POST', imgMovePath, {
    body: {
      expected_revision: 6,
      before: { kind: 'row', id: imgRowA2.id },
      after: { kind: 'image', id: 'img-other' },
    },
  });
  check(
    'POST chat image move both neighbors uses mixed midpoint',
    imgMoveMidpoint.status === 200 &&
      imgMoveMidpoint.body.position === 3500 &&
      imgMoveMidpoint.body.revision === 7 &&
      imgMoveMidpoint.body.anchor_turn_id === imgRowR1.id,
  );
  assertSchema('ChatImageResponseSchema', imgMoveMidpoint.body, 'image move midpoint');
  const imgMovedBytes = await request('GET', imgPath('img-root') + '/bytes');
  check(
    'chat image move keeps bytes served',
    imgMovedBytes.status === 200 && String(imgMovedBytes.headers.get('content-type') ?? '').startsWith('image/png'),
  );
  check(
    'chat image move leaves neighbors untouched',
    imgOther.position === 4500 && imgOther.revision === 1 && imgVariant.position === 5500 && imgVariant.revision === 1,
  );
  const imgPage1 = await request('GET', `/chats/${imgChatId}/images?limit=1`);
  check(
    'GET chat images paging returns newest page + next_before_position',
    imgPage1.status === 200 &&
      imgPage1.body.images.length === 1 &&
      imgPage1.body.images[0].id === 'img-variant' &&
      imgPage1.body.has_more === true &&
      imgPage1.body.next_before_position === 5500,
  );
  assertSchema('ChatImagesResponseSchema', imgPage1.body, 'page 1');
  const imgPage2 = await request('GET', `/chats/${imgChatId}/images?limit=1&before_position=5500`);
  check(
    'GET chat images paging before_position walks older rows',
    imgPage2.status === 200 &&
      imgPage2.body.images.length === 1 &&
      imgPage2.body.images[0].id === 'img-other' &&
      imgPage2.body.has_more === true &&
      imgPage2.body.next_before_position === 4500,
  );
  const imgPage3 = await request('GET', `/chats/${imgChatId}/images?limit=2&before_position=4500`);
  check(
    'GET chat images paging final page has_more false',
    imgPage3.status === 200 &&
      imgPage3.body.images.length === 1 &&
      imgPage3.body.images[0].id === 'img-root' &&
      imgPage3.body.has_more === false,
  );
  assertSchema('ChatImagesResponseSchema', imgPage3.body, 'page 3');

  const regenChat = await newFixtureChat('Image Regenerate Chat');
  const regenChatId = regenChat.id;
  const regenBoundary = addChatRow(regenChat, { position: 500, role: 'user', author: 'Traveller', text: 'regen boundary' });
  const regenNonBoundary = addChatRow(regenChat, {
    position: 1500,
    role: 'assistant',
    author: 'Assistant',
    text: 'regen non-boundary',
  });
  pushFixtureImage(regenChat, 'regen-root', 1000, pngBytes, { anchor_turn_id: regenBoundary.id });
  pushFixtureImage(regenChat, 'regen-child', 2000, pngBytes, {
    variant_of: 'regen-root',
    anchor_turn_id: regenBoundary.id,
    prompt: 'child prompt',
    negative: 'child neg',
    focus: 'child focus',
    width: 256,
    height: 256,
    seed: 5,
    steps: 8,
    cfg: 4,
  });
  const regenMissing = await request('POST', `/chats/${regenChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-regen-missing' },
    body: { type: 'image.regenerate', payload: { image_id: 'missing', overrides: { connection_id: 'conn3' } } },
  });
  expectError('POST image.regenerate unknown image -> 404', regenMissing, 404, 'not_found');
  const regenBadAnchor = await request('POST', `/chats/${regenChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-regen-bad-anchor' },
    body: {
      type: 'image.regenerate',
      payload: {
        image_id: 'regen-child',
        overrides: { connection_id: 'conn3', anchor_turn_id: regenNonBoundary.id },
      },
    },
  });
  expectError('POST image.regenerate non-boundary anchor override -> 400', regenBadAnchor, 400, 'validation');
  const regenStart = await fetchSse(`/chats/${regenChatId}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-image-regenerate-1' },
    body: {
      type: 'image.regenerate',
      payload: {
        image_id: 'regen-child',
        overrides: {
          prompt: 'variant prompt',
          anchor_turn_id: null,
          connection_id: 'conn3',
          width: 384,
          cfg: 6,
        },
      },
    },
  });
  check('POST image.regenerate SSE status 200', regenStart.response.status === 200 && regenStart.reader);
  const regenFrames = await regenStart.reader.all(10000);
  assertEventSequence('image regenerate stream', regenFrames);
  const regenArtifacts = regenFrames.filter((f) => f.event === 'artifact' && f.data.kind === 'image');
  const regenReady = regenArtifacts[regenArtifacts.length - 1];
  const regenOutcome = regenFrames[regenFrames.length - 1].data.outcome;
  const regenJob = await request('GET', `/jobs/${regenFrames[regenFrames.length - 1].data.job_id}`);
  check(
    'image.regenerate creates ready variant row under root with anchor override',
    regenFrames[0].event === 'start' &&
      regenFrames[0].data.operation === 'image' &&
      regenArtifacts.length >= 3 &&
      regenReady &&
      regenReady.data.row.status === 'ready' &&
      regenReady.data.row.id === regenOutcome.image_id &&
      regenReady.data.row.variant_of === 'regen-root' &&
      regenReady.data.row.anchor_turn_id === null &&
      regenReady.data.row.prompt === 'variant prompt' &&
      regenReady.data.row.negative === 'child neg' &&
      regenReady.data.row.focus === 'child focus' &&
      regenReady.data.row.width === 384 &&
      regenReady.data.row.height === 256 &&
      regenReady.data.row.seed === 5 &&
      regenReady.data.row.steps === 8 &&
      regenReady.data.row.cfg === 6 &&
      regenOutcome.status === 'ready' &&
      regenJob.status === 200 &&
      regenJob.body.kind === 'image' &&
      regenJob.body.state === 'done' &&
      regenJob.body.image_id === regenOutcome.image_id,
  );
  assertSchema('ChatImageResponseSchema', regenReady.data.row, 'regenerate artifact');
  assertSchema('JobResponseSchema', regenJob.body, 'regenerate job');

  // Speech: one job announces its parts; each part has bytes; a repeat reuses them.
  const draftChat = await newFixtureChat('Draft Chat');
  const hideRow = draftChat.rows[0];
  const hiddenPath = `/chats/${draftChat.id}/rows/${hideRow.id}/hidden`;
  const hiddenRes = await request('PUT', hiddenPath, { body: { expected_revision: hideRow.revision, hidden: true } });
  assertSchema('ChatRowResponseSchema', hiddenRes.body, 'hide row');
  check('PUT row hidden marks the row', hiddenRes.status === 200 && hiddenRes.body.row.meta.hidden === true);
  expectError('PUT row hidden stale revision -> 409', await request('PUT', hiddenPath, {
    body: { expected_revision: hiddenRes.body.row.revision - 1, hidden: false },
  }), 409, 'conflict');
  const shownRes = await request('PUT', hiddenPath, { body: { expected_revision: hiddenRes.body.row.revision, hidden: false } });
  check('PUT row hidden false shows it again', shownRes.status === 200 && !shownRes.body.row.meta?.hidden);
  const compressedPath = `/chats/${draftChat.id}/rows/${hideRow.id}/compressed`;
  const compressedSet = await request('PUT', compressedPath, { body: { text: 'Hi.' } });
  assertSchema('ChatRowCompressedResponseSchema', compressedSet.body, 'compressed text');
  check('compressed text is kept until cleared',
    (await request('GET', compressedPath)).body.text === 'Hi.' &&
      (await request('PUT', compressedPath, { body: { text: '' } })).body.text === '');
  const draftRows = draftChat.rows.length;
  const draftSse = await fetchSse(`/chats/${draftChat.id}/actions`, {
    method: 'POST', headers: { 'Idempotency-Key': 'smoke-draft-1' }, body: { type: 'draft', payload: { text: 'hello' } },
  });
  const draftArtifact = (await draftSse.reader.all(10000)).find((frame) => frame.event === 'artifact')?.data;
  check('draft announces the text and writes no row',
    draftArtifact?.kind === 'draft' && draftArtifact.row.text.includes('hello') && draftChat.rows.length === draftRows);

  draftChat.party = { members: [{ id: 'a1', name: 'Ann', enabled: false }, { id: 'b1', name: 'Ben', enabled: false }] };
  const askedSse = await fetchSse(`/chats/${draftChat.id}/actions`, {
    method: 'POST', headers: { 'Idempotency-Key': 'smoke-asked-1' }, body: { type: 'party', payload: { member_ids: ['b1', 'a1'] } },
  });
  await askedSse.reader.all(10000);
  check('asked party members reply after the rows that are there',
    draftChat.rows.slice(draftRows).map((row) => row.member_id).join() === 'b1,a1' &&
      draftChat.rows.slice(draftRows).every((row) => row.meta.asked === true));
  const rewritten = draftChat.rows.at(-2);
  const rowsBefore = draftChat.rows.map((row) => row.id).join();
  const firstText = rewritten.text;
  const rewriteSse = await fetchSse(`/chats/${draftChat.id}/actions`, {
    method: 'POST', headers: { 'Idempotency-Key': 'smoke-rewrite-1' }, body: { type: 'regenerate', payload: { row_id: rewritten.id } },
  });
  const rewriteFrames = await rewriteSse.reader.all(10000);
  check('a new version of one member reply is written into its row',
    rewriteFrames.find((frame) => frame.event === 'start')?.data.rewrite_row_id === rewritten.id &&
      draftChat.rows.map((row) => row.id).join() === rowsBefore &&
      rewritten.variants.length === 2 && rewritten.variants[0] === firstText && rewritten.variant_index === 1);
  expectError('regenerate row_id with stages -> 400', await request('POST', `/chats/${draftChat.id}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-rewrite-bad' }, body: { type: 'regenerate', payload: { row_id: rewritten.id, stages: [] } },
  }), 400, 'validation');
  await request('POST', '/__mock/stream', { sendAuth: false, body: { script: { silent: true } } });
  const silentRows = draftChat.rows.length;
  const silentSse = await fetchSse(`/chats/${draftChat.id}/actions`, {
    method: 'POST', headers: { 'Idempotency-Key': 'smoke-asked-silent' }, body: { type: 'party', payload: { member_ids: ['b1'] } },
  });
  const silentFrames = await silentSse.reader.all(10000);
  check('an asked member who stays silent writes no row and is named in the outcome',
    draftChat.rows.length === silentRows &&
      silentFrames.find((frame) => frame.event === 'job_done')?.data.outcome?.silent?.join() === 'b1');
  for (const ids of [[], ['nobody'], ['a1', 'a1']]) {
    expectError(`party member_ids ${JSON.stringify(ids)} -> 400`, await request('POST', `/chats/${draftChat.id}/actions`, {
      headers: { 'Idempotency-Key': `smoke-asked-bad-${ids.length}-${ids[0]}` }, body: { type: 'party', payload: { member_ids: ids } },
    }), 400, 'validation');
  }

  const speechChat = await newFixtureChat('Speech Chat');
  const speechRow = speechChat.rows[0];
  const speak = async (key, rowId = speechRow.id) => {
    const res = await fetchSse(`/chats/${speechChat.id}/actions`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: { type: 'speech', payload: { row_id: rowId } },
    });
    const frames = await res.reader.all(10000);
    return { frames, parts: frames.filter((f) => f.event === 'artifact').map((f) => f.data) };
  };
  const speechUnset = await request('POST', `/chats/${speechChat.id}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-speech-unset' },
    body: { type: 'speech', payload: { row_id: speechRow.id } },
  });
  expectError('POST speech without a connection -> 400', speechUnset, 400, 'not_configured');
  const speechConn = await request('POST', '/connections', {
    body: {
      name: 'Voices', type: 'tts', api_id: mockState.apis[0].id, model: 'kokoro', tokenizer: '',
      context_size: 4096, options: { voice: 'af_sky', speed: 1.2 }, max_concurrency: 0,
    },
  });
  check('POST /connections creates a tts connection', speechConn.status === 200 && speechConn.body.connection.options.voice === 'af_sky');
  speechChat.settings.values['speech.connection_id'] = speechConn.body.connection.id;
  const spoken = await speak('smoke-speech-1');
  const spokenAgain = await speak('smoke-speech-2');
  check(
    'speech announces its parts in order and reuses them',
    spoken.parts.length > 0 &&
      spoken.parts.every((p, i) => p.kind === 'audio' && p.row.part === i && p.row.parts === spoken.parts.length && p.row.row_id === speechRow.id) &&
      spoken.parts[0].row.id === spokenAgain.parts[0].row.id &&
      spoken.frames[spoken.frames.length - 1].event === 'job_done',
  );
  const speechBytes = await request('GET', `/chats/${speechChat.id}/audio/${spoken.parts[0].row.id}/bytes`);
  check('GET audio bytes serves WAV', speechBytes.status === 200 && String(speechBytes.headers.get('content-type')).startsWith('audio/wav'));
  // Music: made for a chat, then moved to the user's own.
  const makeMusic = (key, payload) =>
    fetchSse(`/chats/${speechChat.id}/actions`, { method: 'POST', headers: { 'Idempotency-Key': key }, body: { type: 'music', payload } });
  const musicUnset = await request('POST', `/chats/${speechChat.id}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-music-unset' },
    body: { type: 'music', payload: { moods: ['calm'] } },
  });
  expectError('POST music without a connection -> 400', musicUnset, 400, 'not_configured');
  const musicConn = await request('POST', '/connections', {
    body: {
      name: 'Band', type: 'music', api_id: mockState.apis[0].id, model: 'mock-music', tokenizer: '',
      options: { seconds: 60, during_chat: true }, extra_headers: {}, provider_config: {}, context_size: 8192, max_concurrency: 0,
    },
  });
  check('POST /connections creates a music connection', musicConn.status === 200 && musicConn.body.connection.options.seconds === 60);
  speechChat.settings.values['music.connection_id'] = musicConn.body.connection.id;
  speechChat.settings.values['music.mode'] = 'create';
  await (await makeMusic('smoke-music-1', { moods: ['smoky'], name: 'Smoke' })).reader.all(10000);
  const chatMusic = await request('GET', `/chats/${speechChat.id}/music`);
  assertSchema('MusicStateSchema', chatMusic.body);
  const madeTrack = chatMusic.body.tracks.find((one) => one.name === 'Smoke');
  check('a track made for a chat is one of its tracks', madeTrack?.entity_kind === 'chat' && madeTrack.moods.includes('smoky'));
  const keptTrack = await request('POST', `/chats/${speechChat.id}/music/${madeTrack.id}/keep`, { body: { categories: ['Smoke tests'] } });
  assertSchema('EntityMediaAssetResponseSchema', keptTrack.body);
  const musicAfter = (await request('GET', `/chats/${speechChat.id}/music`)).body.tracks.filter((one) => one.name === 'Smoke');
  check(
    'POST keep moves the track to the own music with its category',
    musicAfter.length === 1 && musicAfter[0].entity_kind === 'profile' && musicAfter[0].categories.includes('Smoke tests'),
  );
  delete speechChat.settings.values['music.connection_id'];
  const musicConnGone = await request('DELETE', `/connections/${musicConn.body.connection.id}`, {
    body: { expected_revision: musicConn.body.connection.revision },
  });
  check('DELETE the music connection', musicConnGone.status === 200);
  const musicPrompt = await request('POST', '/music/prompt', { body: { mood: 'calm', words: 'lute' } });
  check('POST /music/prompt puts a prompt together', musicPrompt.status === 200 && musicPrompt.body.prompt.includes('lute'));
  const speechMissing = await request('GET', `/chats/${speechChat.id}/audio/nope/bytes`);
  expectError('GET unknown audio -> 404', speechMissing, 404, 'not_found');
  const speechModels = await request('GET', `/apis/${mockState.apis[0].id}/models?type=tts`);
  check('GET api models by type lists speech models', speechModels.status === 200 && speechModels.body.models.every((m) => m.mode === 'audio_speech') && speechModels.body.models.length > 0);
  expectError('GET api models of an unknown type -> 400', await request('GET', `/apis/${mockState.apis[0].id}/models?type=video`), 400, 'validation');
  const voiceList = await request('GET', `/apis/${mockState.apis[0].id}/voices?model=kokoro`);
  check('GET api voices lists ids', voiceList.status === 200 && voiceList.body.voices.length > 0 && typeof voiceList.body.voices[0].id === 'string');
  const imageChoices = await request('GET', `/apis/${mockState.apis[0].id}/image-choices?model=m`);
  check('GET api image-choices lists arrays', imageChoices.status === 200 && Array.isArray(imageChoices.body.samplers) && Array.isArray(imageChoices.body.schedulers));
  const speakPreview = async (key, payload) => {
    const res = await fetchSse('/guided/actions', { method: 'POST', headers: { 'Idempotency-Key': key }, body: { type: 'speech.preview', payload } });
    return (await res.reader.all(10000)).find((f) => f.event === 'artifact')?.data;
  };
  const voicePreview = await speakPreview('smoke-preview-1', { connection_id: speechConn.body.connection.id, voice: 'af_bella' });
  check('speech.preview announces one sound', voicePreview?.kind === 'audio_preview' && voicePreview.row.voice === 'af_bella' && voicePreview.row.text.length > 0);
  const previewBytes = await request('GET', `/speech/previews/${voicePreview.row.id}/bytes`);
  check('GET preview bytes serves WAV', previewBytes.status === 200 && String(previewBytes.headers.get('content-type')).startsWith('audio/wav'));
  expectError('GET unknown preview -> 404', await request('GET', '/speech/previews/nope/bytes'), 404, 'not_found');
  expectError('speech.preview without a connection -> 400', await request('POST', '/guided/actions', {
    headers: { 'Idempotency-Key': 'smoke-preview-2' }, body: { type: 'speech.preview', payload: {} },
  }), 400, 'validation');
  delete speechChat.settings.values['speech.connection_id'];
  const speechConnGone = await request('DELETE', `/connections/${speechConn.body.connection.id}`, {
    body: { expected_revision: speechConn.body.connection.revision },
  });
  check('DELETE the tts connection', speechConnGone.status === 200);

  const linkChat = await newFixtureChat('Public Link Chat');
  pushFixtureImage(linkChat, 'link-img', 1000, pngBytes);
  const linkBody = { kind: 'chat', owner_id: linkChat.id, media_id: 'link-img' };
  const linkOff = await request('POST', '/public-links', { body: linkBody });
  expectError('POST /public-links while switched off -> 403', linkOff, 403, 'forbidden');
  mockState.systemConfig.values = { ...mockState.systemConfig.values, sharing: { public_links: true } };
  const linkMade = await request('POST', '/public-links', { body: linkBody });
  check('POST /public-links returns the address', linkMade.status === 200 && linkMade.body.path.startsWith('/public/media/'));
  const linkList = await request('GET', '/public-links');
  check('GET /public-links lists it', linkList.body.allowed === true && linkList.body.links[0]?.id === linkMade.body.link.id);
  const linkShown = await request('GET', linkMade.body.path);
  check('GET public media serves the picture', linkShown.status === 200 && String(linkShown.headers.get('content-type')).startsWith('image/'));
  const linkRevoked = await request('DELETE', `/public-links/${linkMade.body.link.id}`);
  check('DELETE /public-links/{id} revokes', linkRevoked.status === 200);
  const linkGone = await request('GET', linkMade.body.path);
  expectError('GET a revoked link -> 404', linkGone, 404, 'not_found');
  delete mockState.systemConfig.values.sharing;

  const delChat = await newFixtureChat('Image Delete Ops Chat');
  const delChatId = delChat.id;
  const delPath = (id) => `/chats/${delChatId}/images/${id}`;
  const delRoot = pushFixtureImage(delChat, 'del-root', 1000, pngBytes);
  const delV1 = pushFixtureImage(delChat, 'del-v1', 2000, pngBytes, { variant_of: 'del-root' });
  const delV2 = pushFixtureImage(delChat, 'del-v2', 3000, pngBytes, { variant_of: 'del-root' });
  const delOther = pushFixtureImage(delChat, 'del-other', 4000, pngBytes);

  delOther.status = 'generating';
  const activeUpdate = await request('PUT', delPath('del-other'), {
    body: { expected_revision: 1, prompt: 'x', negative: '', focus: '' },
  });
  expectError('PUT active chat image -> 409', activeUpdate, 409, 'conflict');
  check(
    'active update conflict carries current generating row',
    activeUpdate.body.current &&
      activeUpdate.body.current.id === 'del-other' &&
      activeUpdate.body.current.status === 'generating',
  );
  const activeDelete = await request('DELETE', delPath('del-other'), { body: { expected_revision: 1 } });
  expectError('DELETE active chat image -> 409', activeDelete, 409, 'conflict');
  check('active delete conflict carries current row', activeDelete.body.current && activeDelete.body.current.id === 'del-other');
  const activeAnchor = await request('PUT', delPath('del-other') + '/anchor', {
    body: { expected_revision: 1, anchor_turn_id: null },
  });
  expectError('PUT active chat image anchor -> 409', activeAnchor, 409, 'conflict');
  const activeMove = await request('POST', delPath('del-other') + '/move', {
    body: { expected_revision: 1, before: { kind: 'row', id: delChat.rows[0].id } },
  });
  expectError('POST active chat image move -> 409', activeMove, 409, 'conflict');
  const activeBytes = await request('GET', delPath('del-other') + '/bytes');
  expectError('GET active chat image bytes -> 409', activeBytes, 409, 'conflict');
  delRoot.status = 'queued';
  const activeGroup = await request('POST', delPath('del-v1') + '/group-delete', {
    body: { expected_revision: 1 },
  });
  expectError('POST group-delete with active member -> 409', activeGroup, 409, 'conflict');
  check(
    'active group-delete conflict carries the active member row',
    activeGroup.body.current && activeGroup.body.current.id === 'del-root' && activeGroup.body.current.status === 'queued',
  );
  delRoot.status = 'ready';
  delOther.status = 'ready';

  const rootWithVariants = await request('DELETE', delPath('del-root'), {
    body: { expected_revision: 1 },
  });
  expectError('DELETE root with variants -> 409', rootWithVariants, 409, 'conflict');
  check(
    'root-with-variants conflict carries current root',
    rootWithVariants.body.current &&
      rootWithVariants.body.current.id === 'del-root' &&
      rootWithVariants.body.current.revision === 1,
  );
  const delStale = await request('DELETE', delPath('del-other'), { body: { expected_revision: 99 } });
  expectError('DELETE chat image stale -> 409', delStale, 409, 'conflict');
  check(
    'stale delete conflict carries current row',
    delStale.body.current && delStale.body.current.id === 'del-other' && delStale.body.current.revision === 1,
  );
  const delUnknown = await request('DELETE', delPath('del-other'), {
    body: { expected_revision: 1, extra: true },
  });
  expectError('DELETE chat image unknown field -> 400', delUnknown, 400, 'validation');
  const delNoBody = await request('DELETE', delPath('del-other'));
  expectError('DELETE chat image missing body -> 400', delNoBody, 400, 'validation');
  const delMissing = await request('DELETE', delPath('missing'), { body: { expected_revision: 1 } });
  expectError('DELETE missing chat image -> 404', delMissing, 404, 'not_found');
  const delMissingChat = await request('DELETE', '/chats/missing/images/del-other', {
    body: { expected_revision: 1 },
  });
  expectError('DELETE chat image missing chat -> 404', delMissingChat, 404, 'not_found');

  const delVariantOk = await request('DELETE', delPath('del-v1'), { body: { expected_revision: 1 } });
  check('DELETE variant child image ok', delVariantOk.status === 200);
  const delVariantBytes = await request('GET', delPath('del-v1') + '/bytes');
  expectError('deleted chat image child bytes gone -> 404', delVariantBytes, 404, 'not_found');
  const delRootBytes = await request('GET', delPath('del-root') + '/bytes');
  check('variant child delete keeps root bytes', delRootBytes.status === 200);

  const groupStale = await request('POST', delPath('del-other') + '/group-delete', {
    body: { expected_revision: 99 },
  });
  expectError('POST group-delete stale target -> 409', groupStale, 409, 'conflict');
  check(
    'stale group-delete conflict carries target current row',
    groupStale.body.current && groupStale.body.current.id === 'del-other' && groupStale.body.current.revision === 1,
  );
  const groupUnknown = await request('POST', delPath('del-other') + '/group-delete', {
    body: { expected_revision: 1, extra: true },
  });
  expectError('POST group-delete unknown field -> 400', groupUnknown, 400, 'validation');
  const groupMissing = await request('POST', delPath('missing') + '/group-delete', {
    body: { expected_revision: 1 },
  });
  expectError('POST group-delete missing target -> 404', groupMissing, 404, 'not_found');
  const groupMissingChat = await request('POST', '/chats/missing/images/del-v2/group-delete', {
    body: { expected_revision: 1 },
  });
  expectError('POST group-delete missing chat -> 404', groupMissingChat, 404, 'not_found');
  const groupOk = await request('POST', delPath('del-v2') + '/group-delete', {
    body: { expected_revision: 1 },
  });
  check(
    'POST group-delete returns deterministic deleted_ids order',
    groupOk.status === 200 &&
      Array.isArray(groupOk.body.deleted_ids) &&
      groupOk.body.deleted_ids.join(',') === 'del-root,del-v2',
  );
  assertSchema('ChatImageGroupDeleteResponseSchema', groupOk.body, 'group delete');
  const groupRootBytes = await request('GET', delPath('del-root') + '/bytes');
  expectError('group-deleted root bytes gone -> 404', groupRootBytes, 404, 'not_found');
  const groupV2Bytes = await request('GET', delPath('del-v2') + '/bytes');
  expectError('group-deleted variant bytes gone -> 404', groupV2Bytes, 404, 'not_found');
  const delOtherBytes = await request('GET', delPath('del-other') + '/bytes');
  check('group-delete keeps unrelated image bytes', delOtherBytes.status === 200);
  const delRemaining = await request('GET', `/chats/${delChatId}/images`);
  check(
    'group-delete leaves only unrelated image row',
    delRemaining.status === 200 &&
      delRemaining.body.images.length === 1 &&
      delRemaining.body.images[0].id === 'del-other',
  );

  const branch = await request('POST', '/chats/c1/branch', { body: { through_row_id: 'r5', name: 'Smoke Branch' } });
  check('POST /chats/c1/branch creates branch chat', branch.status === 200 && branch.body.chat.id && branch.body.chat.name === 'Smoke Branch' && branch.body.chat.revision === 1);
  assertSchema('ChatResponseSchema', branch.body);
  const branchState = await request('GET', `/chats/${branch.body.chat.id}/state`);
  const branchRowIds = branchState.body.rows.map((r) => r.id);
  check('branch copies prefix rows through row', branchState.status === 200 && branchRowIds.join(',') === 'r1,r2,r3,r4,r5');
  const branchDel = await request('DELETE', `/chats/${branch.body.chat.id}`, { body: { expected_revision: 1 } });
  check('DELETE branch chat ok', branchDel.status === 200);
  const rowChatDelStale = await request('DELETE', `/chats/${rowChatId}`, { body: { expected_revision: 99 } });
  expectError('DELETE chat stale -> 409', rowChatDelStale, 409, 'conflict');
  const rowChatDel = await request('DELETE', `/chats/${rowChatId}`, { body: { expected_revision: 1 } });
  check('DELETE chat ok', rowChatDel.status === 200);
  const deletedChatGet = await request('GET', `/chats/${rowChatId}`);
  expectError('GET deleted chat -> 404', deletedChatGet, 404, 'not_found');

  // Mock chat-delete parity: always emits scope_removed (incl. zero rows),
  // removes chat scope rows across all UIs, rejects registered live actions,
  // and stops remaining chat jobs/streams while cleaning actions/idempotency.
  const zeroScopeChat = await newFixtureChat('Zero Scope Delete Chat');
  const zeroScopeBase = mockState.uiState.seq;
  const zeroScopeFeed = await fetchSse(`/ui-state/events?after=${zeroScopeBase}`);
  const zeroScopeDel = await request('DELETE', `/chats/${zeroScopeChat.id}`, { body: { expected_revision: 1 } });
  check('DELETE chat with zero scope rows ok', zeroScopeDel.status === 200);
  const zeroScopeFrame = await zeroScopeFeed.reader.next(3000);
  check(
    'DELETE chat emits scope_removed even with zero rows',
    zeroScopeFrame &&
      zeroScopeFrame.event === undefined &&
      zeroScopeFrame.data.op === 'scope_removed' &&
      zeroScopeFrame.data.ui === '' &&
      zeroScopeFrame.data.namespace === '' &&
      zeroScopeFrame.data.key === '' &&
      zeroScopeFrame.data.scope === `chat:${zeroScopeChat.id}` &&
      zeroScopeFrame.data.revision === 0 &&
      zeroScopeFrame.data.seq === zeroScopeBase + 1,
  );
  assertSchema('UIStateEventResponseSchema', zeroScopeFrame.data, 'scope_removed zero rows');
  zeroScopeFeed.reader.cancel();

  const multiUiScopeChat = await newFixtureChat('Multi UI Scope Delete Chat');
  const multiUiScope = `chat:${multiUiScopeChat.id}`;
  const multiScopeA = await request('PUT', `/ui-state/nuxtui/nuxtest/scopeA?scope=${encodeURIComponent(multiUiScope)}`, {
    body: { revision: 0, value: { a: 1 } },
  });
  const multiScopeB = await request('PUT', `/ui-state/otherui/nuxtest/scopeB?scope=${encodeURIComponent(multiUiScope)}`, {
    body: { revision: 0, value: { b: 2 } },
  });
  const multiScopeKeep = await request('PUT', '/ui-state/nuxtui/nuxtest/keep?scope=ui', {
    body: { revision: 0, value: { keep: true } },
  });
  check(
    'chat-scope rows created for delete cleanup',
    multiScopeA.status === 200 && multiScopeB.status === 200 && multiScopeKeep.status === 200,
  );
  const multiScopeFeedBase = mockState.uiState.seq;
  const multiScopeFeed = await fetchSse(`/ui-state/events?after=${multiScopeFeedBase}`);
  const multiScopeDel = await request('DELETE', `/chats/${multiUiScopeChat.id}`, { body: { expected_revision: 1 } });
  const multiScopeFrame = await multiScopeFeed.reader.next(3000);
  check(
    'DELETE chat removes scope rows across UIs and emits one scope_removed',
    multiScopeDel.status === 200 &&
      multiScopeFrame &&
      multiScopeFrame.event === undefined &&
      multiScopeFrame.data.op === 'scope_removed' &&
      multiScopeFrame.data.scope === multiUiScope &&
      multiScopeFrame.data.ui === '' &&
      multiScopeFrame.data.seq === multiScopeFeedBase + 1,
  );
  assertSchema('UIStateEventResponseSchema', multiScopeFrame.data, 'scope_removed multi UI');
  multiScopeFeed.reader.cancel();
  const multiScopeGoneA = await request(
    'GET',
    `/ui-state/nuxtui/nuxtest/scopeA?scope=${encodeURIComponent(multiUiScope)}`,
  );
  const multiScopeGoneB = await request(
    'GET',
    `/ui-state/otherui/nuxtest/scopeB?scope=${encodeURIComponent(multiUiScope)}`,
  );
  const multiScopeKeepGet = await request('GET', '/ui-state/nuxtui/nuxtest/keep?scope=ui');
  check(
    'chat delete clears all-UI scope rows and keeps unrelated scope row',
    multiScopeGoneA.status === 404 && multiScopeGoneB.status === 404 && multiScopeKeepGet.status === 200,
  );
  await request('DELETE', '/ui-state/nuxtui/nuxtest/keep?scope=ui', { body: {} });

  const liveDeleteChat = await newFixtureChat('Live Guard Delete Chat');
  const liveHoldCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { hold: true, afterChunks: 1 },
  });
  check('live guard setup holds text stream', liveHoldCtl.status === 200 && liveHoldCtl.body?.hold === true);
  const liveDeleteStart = await fetchSse(`/chats/${liveDeleteChat.id}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-chat-delete-live' },
    body: { type: 'send', payload: { text: 'Live guard delete probe.' } },
  });
  const liveDeleteFrames = [];
  for (;;) {
    const frame = await liveDeleteStart.reader.next(5000);
    if (!frame) throw new Error('live delete stream ended before delta');
    liveDeleteFrames.push(frame);
    if (frame.event === 'delta') break;
  }
  const liveDeleteStartFrame = liveDeleteFrames.find((f) => f.event === 'start');
  const liveDeleteActionId = liveDeleteStartFrame?.data?.action_id ?? '';
  const liveDeleteJobId = liveDeleteStartFrame?.data?.job_id ?? '';
  const liveDeleteBlocked = await request('DELETE', `/chats/${liveDeleteChat.id}`, {
    body: { expected_revision: 1 },
  });
  check(
    'DELETE chat rejects registered live text action with 409 naming action/job',
    liveDeleteBlocked.status === 409 &&
      liveDeleteBlocked.body?.code === 'conflict' &&
      liveDeleteBlocked.body?.action_id === liveDeleteActionId &&
      liveDeleteBlocked.body?.job_id === liveDeleteJobId &&
      liveDeleteBlocked.body?.kind === 'reply' &&
      String(liveDeleteBlocked.body?.error ?? '').includes(`(job "${liveDeleteJobId}")`),
  );
  assertSchema('ErrorEnvelopeSchema', liveDeleteBlocked.body, 'live delete guard');
  const liveReleaseCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { release: true },
  });
  check('live guard release control ok', liveReleaseCtl.status === 200 && liveReleaseCtl.body?.hold === false);
  const liveRestFrames = await liveDeleteStart.reader.all(12000);
  const liveAllFrames = [...liveDeleteFrames, ...liveRestFrames];
  assertEventSequence('live guard stream released', liveAllFrames);
  check(
    'live guard held job completes after release',
    liveAllFrames[liveAllFrames.length - 1].event === 'job_done',
  );
  const liveDeleteNow = await request('DELETE', `/chats/${liveDeleteChat.id}`, {
    body: { expected_revision: 1 },
  });
  check(
    'DELETE chat after job terminal removes chat action and idempotency records',
    liveDeleteNow.status === 200 &&
      mockState.actions[liveDeleteActionId] === undefined &&
      !(`chat\0${liveDeleteChat.id}\0smoke-chat-delete-live` in mockState.idempotency),
  );

  const stopWorkChat = await newFixtureChat('Stop Chat Work Delete Chat');
  const stopImageStart = await fetchSse(`/chats/${stopWorkChat.id}/actions`, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-chat-delete-image-job' },
    body: { type: 'image', payload: { mode: 'raw', prompt: 'Stop work lantern', width: 128, height: 128 } },
  });
  let stopImageStartFrame = null;
  for (;;) {
    const frame = await stopImageStart.reader.next(5000);
    if (!frame) throw new Error('stop-work image stream ended before start');
    if (frame.event === 'start') {
      stopImageStartFrame = frame;
      break;
    }
  }
  const stopImageJobId = stopImageStartFrame.data.job_id;
  const stopImageActionId = stopImageStartFrame.data.action_id;
  const stopImageJob = mockState.jobs[stopImageJobId];
  if (stopImageJob) {
    for (const timer of stopImageJob.timers) clearTimeout(timer);
    stopImageJob.timers.clear();
  }
  const stopWorkDel = await request('DELETE', `/chats/${stopWorkChat.id}`, { body: { expected_revision: 1 } });
  const stopImageRest = await stopImageStart.reader.all(5000);
  const stopImageLast = stopImageRest[stopImageRest.length - 1];
  const stopImageJobView = await request('GET', `/jobs/${stopImageJobId}`);
  check(
    'DELETE chat stops non-text chat job/stream and cleans action record',
    stopWorkDel.status === 200 &&
      stopImageLast &&
      stopImageLast.event === 'cancelled' &&
      stopImageJobView.status === 200 &&
      stopImageJobView.body.state === 'cancelled' &&
      mockState.actions[stopImageActionId] === undefined &&
      !(`chat\0${stopWorkChat.id}\0smoke-chat-delete-image-job` in mockState.idempotency),
  );
  assertSchema('JobResponseSchema', stopImageJobView.body, 'cancelled stop-work job');

  // Reply variants (persisted on the row; select/remove by row revision)
  const variantChat = await request('POST', '/chats', {
    body: {
      name: 'Variant Chat',
      universe_id: 'u1',
      scenario: 'A Rainy Evening',
      connection_id: 'conn1',
      promptbook_refs: [],
      greeting_index: 0,
    },
  });
  const variantChatId = variantChat.body.chat.id;
  const variantReply = async () => {
    const res = await request('GET', `/chats/${variantChatId}/state`);
    return res.body.rows[res.body.rows.length - 1];
  };
  const variantSend = await request('POST', `/chats/${variantChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-variant-send' },
    body: { type: 'send', payload: { text: 'Variant baseline message.' } },
  });
  await waitForJob(variantSend.body.job_id);
  const reply0 = await variantReply();
  check(
    'a first reply has no alternatives',
    reply0.role === 'assistant' && reply0.variants.length === 0 && reply0.variant_index === 0,
  );
  const variantRegen = await request('POST', `/chats/${variantChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-variant-regen' },
    body: { type: 'regenerate', payload: { keepThrough: reply0.parent } },
  });
  check('POST regenerate action accepted for variants', variantRegen.status === 202);
  await waitForJob(variantRegen.body.job_id);
  const reply1 = await variantReply();
  check(
    'regenerate keeps the replaced text as a variant and selects the new one',
    reply1.variants.length === 2 &&
      reply1.variant_index === 1 &&
      reply1.variants[0] === reply0.text &&
      reply1.variants[1] === reply1.text,
  );
  const variantPath = `/chats/${variantChatId}/rows/${reply1.id}/variants`;
  const variantSelect = await request('POST', `${variantPath}/select`, {
    body: { expected_revision: reply1.revision, index: 0 },
  });
  check(
    'POST variants/select makes the variant the row text',
    variantSelect.status === 200 &&
      variantSelect.body.row.text === reply0.text &&
      variantSelect.body.row.variant_index === 0,
  );
  assertSchema('ChatRowResponseSchema', variantSelect.body, 'variant select');
  const variantStale = await request('POST', `${variantPath}/select`, {
    body: { expected_revision: reply1.revision, index: 1 },
  });
  expectError('POST variants/select stale revision -> 409', variantStale, 409, 'conflict');
  const variantRevision = variantSelect.body.row.revision;
  const variantBad = await request('POST', `${variantPath}/select`, {
    body: { expected_revision: variantRevision, index: 9 },
  });
  expectError('POST variants/select out of range -> 400', variantBad, 400, 'validation');
  const variantRemove = await request('POST', `${variantPath}/remove`, {
    body: { expected_revision: variantRevision, index: 0 },
  });
  check(
    'POST variants/remove drops the variant and selects the remaining text',
    variantRemove.status === 200 &&
      variantRemove.body.row.text === reply1.text &&
      variantRemove.body.row.variants.length === 0,
  );
  const variantMissing = await request('POST', `/chats/${variantChatId}/rows/nope/variants/select`, {
    body: { expected_revision: 1, index: 0 },
  });
  expectError('POST variants/select unknown row -> 404', variantMissing, 404, 'not_found');

  // 10. UI-state datastore + feed ------------------------------------------
  const uiFeedBase = mockState.uiState.seq;
  const feed = await fetchSse(`/ui-state/events?after=${uiFeedBase}`);
  check(
    'ui-state feed SSE headers',
    feed.response.status === 200 &&
      String(feed.response.headers.get('content-type') ?? '').startsWith('text/event-stream') &&
      feed.response.headers.get('cache-control') === 'no-cache' &&
      feed.response.headers.get('x-accel-buffering') === 'no' &&
      feed.reader,
  );
  const uiBase = '/ui-state/nuxtui/ui.prefs/theme?scope=ui';
  const putCreate = await request('PUT', uiBase, { body: { revision: 0, schema_version: 1, value: { mode: 'dark' } } });
  check(
    'PUT ui-state create rev 1',
    putCreate.status === 200 &&
      putCreate.body.namespace === 'ui.prefs' &&
      putCreate.body.key === 'theme' &&
      putCreate.body.scope === 'ui' &&
      putCreate.body.revision === 1 &&
      putCreate.body.schema_version === 1 &&
      putCreate.body.value.mode === 'dark' &&
      putCreate.body.ui === undefined,
  );
  assertSchema('UIStateRowSchema', putCreate.body);
  const getRow = await request('GET', uiBase);
  check('GET ui-state row', getRow.status === 200 && getRow.body.revision === 1 && getRow.body.value.mode === 'dark');
  const createConflict = await request('PUT', uiBase, { body: { revision: 0, schema_version: 1, value: { mode: 'light' } } });
  expectError('PUT ui-state create conflict -> 409 ui_state_conflict', createConflict, 409, 'ui_state_conflict');
  check('ui-state conflict carries current row', createConflict.body.current && createConflict.body.current.revision === 1 && createConflict.body.current.value.mode === 'dark');
  const patchRow = await request('PUT', uiBase, { body: { revision: 1, schema_version: 1, patch: { layout: 'wide' } } });
  check(
    'PUT ui-state patch merges RFC 7396',
    patchRow.status === 200 && patchRow.body.revision === 2 && patchRow.body.value.mode === 'dark' && patchRow.body.value.layout === 'wide',
  );
  const stalePatch = await request('PUT', uiBase, { body: { revision: 1, schema_version: 1, patch: { layout: 'narrow' } } });
  expectError('PUT ui-state stale revision -> 409', stalePatch, 409, 'ui_state_conflict');
  check('stale ui-state conflict current rev 2', stalePatch.body.current.revision === 2);
  const invalidWrite = await request('PUT', uiBase, { body: { revision: 2, value: 1, patch: {}, schema_version: 1 } });
  expectError('PUT ui-state both value and patch -> 400', invalidWrite, 400, 'validation');
  const overwriteRow = await request('PUT', uiBase, { body: { revision: 0, overwrite: true, value: { mode: 'fresh' }, schema_version: 1 } });
  check('PUT ui-state overwrite bypasses revision compare', overwriteRow.status === 200 && overwriteRow.body.revision === 3 && overwriteRow.body.value.mode === 'fresh');
  const hugeValue = 'x'.repeat(1024 * 1024 + 50);
  const tooLarge = await request('PUT', '/ui-state/nuxtui/ui.prefs/huge?scope=ui', {
    body: { revision: 0, schema_version: 1, value: hugeValue },
  });
  expectError('PUT ui-state oversized row -> 413 ui_state_too_large', tooLarge, 413, 'ui_state_too_large');
  check('ui-state too large carries bytes + cap', typeof tooLarge.body.bytes === 'number' && typeof tooLarge.body.cap === 'number' && tooLarge.body.bytes > tooLarge.body.cap);

  const feedFrames = [];
  for (let i = 0; i < 3; i += 1) {
    const frame = await feed.reader.next(4000);
    feedFrames.push(frame);
  }
  check(
    'ui-state feed emits data-only put frames without value',
    feedFrames.every((frame, index) =>
      frame &&
      frame.event === undefined &&
      frame.data.op === 'put' &&
      frame.data.ui === 'nuxtui' &&
      frame.data.namespace === 'ui.prefs' &&
      frame.data.key === 'theme' &&
      frame.data.scope === 'ui' &&
      frame.data.seq === uiFeedBase + index + 1 &&
      frame.data.revision === index + 1 &&
      !('value' in frame.data),
    ),
  );
  for (const frame of feedFrames) assertSchema('UIStateEventResponseSchema', frame.data, 'feed put');
  feed.reader.cancel();

  const readBatch = await request('POST', '/ui-state/read', {
    body: { ui: 'nuxtui', scopes: ['ui'], select: { 'ui.prefs': ['theme'] } },
  });
  check(
    'POST ui-state/read returns rows + limits',
    readBatch.status === 200 &&
      readBatch.body.ui === 'nuxtui' &&
      readBatch.body.rows.length === 1 &&
      readBatch.body.rows[0].key === 'theme' &&
      readBatch.body.rows[0].revision === 3 &&
      readBatch.body.limits.rows_per_ui === 65536 &&
      readBatch.body.limits.bytes_per_ui === 8388608 &&
      readBatch.body.limits.bytes_per_profile === 67108864 &&
      readBatch.body.limits.row_bytes === 1048576,
  );
  assertSchema('UIStateReadResponseSchema', readBatch.body);
  const readEmptySelect = await request('POST', '/ui-state/read', { body: { ui: 'nuxtui', select: {} } });
  expectError('POST ui-state/read empty select -> 400', readEmptySelect, 400, 'validation');
  const resetFeed = await fetchSse('/ui-state/events?after=99999');
  const resetFrame = await resetFeed.reader.next(3000);
  check(
    'ui-state feed stale cursor emits data-only reset',
    resetFrame &&
      resetFrame.event === undefined &&
      resetFrame.data.op === 'reset' &&
      resetFrame.data.ui === '' &&
      resetFrame.data.revision === 0,
  );
  assertSchema('UIStateEventResponseSchema', resetFrame.data, 'reset');
  resetFeed.reader.cancel();
  const missingRow = await request('GET', '/ui-state/nuxtui/ui.prefs/missing?scope=ui');
  expectError('GET missing ui-state row -> 404', missingRow, 404, 'not_found');
  const deleteRow = await request('DELETE', uiBase, { body: {} });
  check('DELETE ui-state row ok', deleteRow.status === 200 && deleteRow.body && Object.keys(deleteRow.body).length === 0);
  await request('PUT', '/ui-state/nuxtui/ui.prefs/second?scope=ui', { body: { revision: 0, value: { a: 1 } } });
  const deleteNs = await request('DELETE', '/ui-state/nuxtui/ui.prefs?scope=ui', { body: {} });
  check('DELETE ui-state namespace returns deleted count', deleteNs.status === 200 && deleteNs.body.deleted === 1);
  assertSchema('UIStateDeleteNamespaceResponseSchema', deleteNs.body);
  const invalidNs = await request('PUT', '/ui-state/nuxtui/Bad.Name/key?scope=ui', { body: { revision: 0, value: 1 } });
  expectError('ui-state invalid namespace -> 400', invalidNs, 400, 'validation');

  // UI-state int64 revision decode + lexical float rejection
  const missingRev = await request('PUT', '/ui-state/nuxtui/nuxtest/rev-value?scope=ui', {
    rawBody: '{ "value": { "ok": true }, "schema_version": 1 }',
    contentType: 'application/json',
  });
  check(
    'PUT ui-state missing revision decodes zero-value create',
    missingRev.status === 200 &&
      missingRev.body.revision === 1 &&
      missingRev.body.schema_version === 1 &&
      missingRev.body.value.ok === true,
  );
  assertSchema('UIStateRowSchema', missingRev.body, 'missing revision');
  const nullRev = await request('PUT', '/ui-state/nuxtui/nuxtest/rev-null?scope=ui', {
    rawBody: '{"revision":null,"value":{"a":1}}',
    contentType: 'application/json',
  });
  check(
    'PUT ui-state null revision decodes zero-value create',
    nullRev.status === 200 && nullRev.body.revision === 1,
  );
  const floatRevision = await request('PUT', '/ui-state/nuxtui/nuxtest/rev-float?scope=ui', {
    rawBody: '{"revision":1.0,"value":{"a":1}}',
    contentType: 'application/json',
  });
  check(
    'PUT ui-state lexical float revision -> 400 invalid request body',
    floatRevision.status === 400 &&
      floatRevision.body?.code === 'validation' &&
      floatRevision.body?.error === 'invalid request body' &&
      String(floatRevision.body?.detail ?? '').includes('1.0'),
  );
  const stringRevision = await request('PUT', '/ui-state/nuxtui/nuxtest/rev-string?scope=ui', {
    rawBody: '{"revision":"1","value":{"a":1}}',
    contentType: 'application/json',
  });
  expectError(
    'PUT ui-state string revision -> 400 invalid request body',
    stringRevision,
    400,
    'validation',
  );
  const negativeRevision = await request('PUT', '/ui-state/nuxtui/nuxtest/rev-negative?scope=ui', {
    body: { revision: -1, value: { a: 1 } },
  });
  check(
    'PUT ui-state negative revision -> 400 manager validation detail',
    negativeRevision.status === 400 &&
      negativeRevision.body?.code === 'validation' &&
      negativeRevision.body?.error === 'invalid ui-state write' &&
      negativeRevision.body?.detail === 'revision must not be negative',
  );
  const floatSchemaVersion = await request(
    'PUT',
    '/ui-state/nuxtui/nuxtest/rev-schema-float?scope=ui',
    {
      rawBody: '{"revision":0,"schema_version":1.0,"value":{"a":1}}',
      contentType: 'application/json',
    },
  );
  check(
    'PUT ui-state lexical float schema_version -> 400 invalid request body',
    floatSchemaVersion.status === 400 &&
      floatSchemaVersion.body?.error === 'invalid request body' &&
      String(floatSchemaVersion.body?.detail ?? '').includes('schema_version'),
  );

  // UI-state Go byte serializer parity (<>& escaping, sorted keys, raw numbers)
  const serializedValueRaw =
    '{ "revision": 0, "schema_version": 1, "value": { "b": 1.0, "a": "<&>", "s": "x", "n": 2.0 } }';
  const serializedValueStored = '{"b":1.0,"a":"<&>","s":"x","n":2.0}';
  const serializedValueResponse =
    '{"b":1.0,"a":"\\u003c\\u0026\\u003e","s":"x","n":2.0}';
  const serializedCreate = await request(
    'PUT',
    '/ui-state/nuxtui/nuxtest/serialized?scope=ui',
    {
      rawBody: serializedValueRaw,
      contentType: 'application/json',
    },
  );
  check(
    'ui-state value PUT computes bytes from compact raw JSON lexemes',
    serializedCreate.status === 200 &&
      serializedCreate.body.bytes === Buffer.byteLength(serializedValueStored) &&
      serializedCreate.body.value.b === 1 &&
      serializedCreate.body.value.a === '<&>' &&
      serializedCreate.body.value.n === 2,
  );
  check(
    'ui-state response HTML-escapes raw value, preserves lexemes/order',
    serializedCreate.text.includes(`"value":${serializedValueResponse}`),
  );
  const serializedGet = await request('GET', '/ui-state/nuxtui/nuxtest/serialized?scope=ui');
  check(
    'GET ui-state row uses Go raw response serialization',
    serializedGet.status === 200 &&
      serializedGet.text.includes(`"value":${serializedValueResponse}`),
  );
  const serializedPatchStored = '{"a":1e3,"n":2.0,"s":"x","z":"\\u003c"}';
  const serializedPatch = await request(
    'PUT',
    '/ui-state/nuxtui/nuxtest/serialized?scope=ui',
    {
      rawBody: '{ "revision": 1, "schema_version": 1, "patch": { "z": "<", "a": 1e3, "b": null } }',
      contentType: 'application/json',
    },
  );
  check(
    'ui-state patch marshal sorts keys, escapes HTML, preserves number lexemes',
    serializedPatch.status === 200 &&
      serializedPatch.body.revision === 2 &&
      serializedPatch.body.bytes === Buffer.byteLength(serializedPatchStored) &&
      serializedPatch.body.value.a === 1000 &&
      serializedPatch.body.value.n === 2 &&
      serializedPatch.body.value.s === 'x' &&
      serializedPatch.body.value.z === '<' &&
      !('b' in serializedPatch.body.value) &&
      serializedPatch.text.includes(`"value":${serializedPatchStored}`),
  );

  // DeleteScope parity: normalize/validate scope, delete across all UIs, always
  // emit scope_removed (incl. zero rows).
  const normA = await request('PUT', '/ui-state/nuxtui/nuxtest/norm-a?scope=ui', {
    body: { revision: 0, value: { a: 1 } },
  });
  const normB = await request('PUT', '/ui-state/otherui/nuxtest/norm-b?scope=ui', {
    body: { revision: 0, value: { b: 2 } },
  });
  check('DeleteScope setup rows across UIs', normA.status === 200 && normB.status === 200);
  const beforeNormSeq = mockState.uiState.seq;
  const removedUiScope = removeUiScope('');
  const normEvent = mockState.uiState.feed[mockState.uiState.feed.length - 1];
  check(
    'DeleteScope empty scope normalizes to ui and always emits scope_removed',
    removedUiScope >= 2 &&
      mockState.uiState.seq === beforeNormSeq + 1 &&
      normEvent &&
      normEvent.op === 'scope_removed' &&
      normEvent.ui === '' &&
      normEvent.namespace === '' &&
      normEvent.key === '' &&
      normEvent.scope === 'ui' &&
      normEvent.revision === 0,
  );
  const normAGet = await request('GET', '/ui-state/nuxtui/nuxtest/norm-a?scope=ui');
  const normBGet = await request('GET', '/ui-state/otherui/nuxtest/norm-b?scope=ui');
  check('DeleteScope removes scope rows across all UIs', normAGet.status === 404 && normBGet.status === 404);
  const beforeZeroScopeSeq = mockState.uiState.seq;
  const zeroRowsRemoved = removeUiScope('chat:missing');
  const zeroRowsEvent = mockState.uiState.feed[mockState.uiState.feed.length - 1];
  check(
    'DeleteScope zero-row case advances feed and emits scope_removed',
    zeroRowsRemoved === 0 &&
      mockState.uiState.seq === beforeZeroScopeSeq + 1 &&
      zeroRowsEvent &&
      zeroRowsEvent.op === 'scope_removed' &&
      zeroRowsEvent.scope === 'chat:missing' &&
      zeroRowsEvent.ui === '' &&
      zeroRowsEvent.revision === 0,
  );
  let invalidScopeErr = null;
  try {
    removeUiScope('Chat:7');
  } catch (error) {
    invalidScopeErr = error;
  }
  check(
    'DeleteScope rejects invalid scope grammar',
    invalidScopeErr &&
      invalidScopeErr.status === 400 &&
      invalidScopeErr.code === 'validation' &&
      invalidScopeErr.extras?.detail === 'invalid scope "Chat:7"',
  );

  // 11. Admin ----------------------------------------------------------------
  const adminAccounts = await request('GET', '/admin/accounts');
  check('GET /admin/accounts lists accounts', adminAccounts.status === 200 && adminAccounts.body.accounts.length === 2);
  assertSchema('AccountsResponseSchema', adminAccounts.body);
  const accNoPass = await request('POST', '/admin/accounts', { body: { username: 'no-pass', is_admin: false } });
  expectError('POST /admin/accounts active account without password -> 400', accNoPass, 400, 'validation');
  const accActorPw = await request('POST', '/admin/accounts', {
    body: { username: 'smoke-user', is_admin: false, password: 'smokepass1', actor_password: 'unexpected1' },
  });
  expectError('POST /admin/accounts actor_password rejected when actor has password -> 400', accActorPw, 400, 'validation');
  const accCreate = await request('POST', '/admin/accounts', {
    body: { username: 'smoke-user', is_admin: false, password: 'smokepass1' },
  });
  check(
    'POST /admin/accounts creates active passworded account',
    accCreate.status === 200 &&
      accCreate.body.account.username === 'smoke-user' &&
      accCreate.body.account.active === true &&
      accCreate.body.account.has_password === true &&
      accCreate.body.account.revision === 1,
  );
  assertSchema('AccountResponseSchema', accCreate.body);
  const newAccId = accCreate.body.account.id;
  const accInvitePw = await request('POST', '/admin/accounts', {
    body: { username: 'invite-pw', is_admin: false, invite: true, password: 'notallowed1' },
  });
  expectError('POST /admin/accounts invite with password -> 400', accInvitePw, 400, 'validation');
  const accInvite = await request('POST', '/admin/accounts', {
    body: { username: 'smoke-invite', is_admin: false, invite: true },
  });
  check(
    'POST /admin/accounts invite creates inactive passwordless account',
    accInvite.status === 200 &&
      accInvite.body.account.username === 'smoke-invite' &&
      accInvite.body.account.active === false &&
      accInvite.body.account.has_password === false &&
      accInvite.body.account.revision === 1,
  );
  assertSchema('AccountResponseSchema', accInvite.body, 'invite');
  const inviteAccId = accInvite.body.account.id;
  const accPatchStale = await request('PATCH', `/admin/accounts/${newAccId}`, { body: { expected_revision: 9, active: true } });
  expectError('PATCH /admin/accounts stale -> 409 conflict', accPatchStale, 409, 'conflict');
  const accPatch = await request('PATCH', `/admin/accounts/${newAccId}`, { body: { expected_revision: 1, username: 'smoke-user-2' } });
  check('PATCH /admin/accounts updates username', accPatch.status === 200 && accPatch.body.account.username === 'smoke-user-2' && accPatch.body.account.revision === 2);
  const inviteForActive = await request('POST', `/admin/accounts/${newAccId}/invitations`, { body: {} });
  expectError('POST invitation for active account -> 409', inviteForActive, 409, 'conflict');
  const inviteCreate = await request('POST', `/admin/accounts/${inviteAccId}/invitations`, { body: {} });
  check(
    'POST invitation for inactive account -> 200 token',
    inviteCreate.status === 200 && typeof inviteCreate.body.token === 'string' && inviteCreate.body.expires_at > Date.now(),
  );
  assertSchema('InvitationResponseSchema', inviteCreate.body);
  const inviteAccept = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: inviteCreate.body.token, password: 'invitepass1' },
  });
  check(
    'POST /invitations/accept activates invited account',
    inviteAccept.status === 200 &&
      inviteAccept.body.account.id === inviteAccId &&
      inviteAccept.body.account.active === true &&
      inviteAccept.body.account.has_password === true &&
      inviteAccept.body.account.revision === 2,
  );
  assertSchema('SessionResponseSchema', inviteAccept.body, 'accept');
  const inviteAcceptAgain = await request('POST', '/invitations/accept', {
    body: { token: inviteCreate.body.token, password: 'otherpass1' },
  });
  expectError('POST /invitations/accept used token -> 401', inviteAcceptAgain, 401, 'unauthorized');
  const selfDemote = await request('PATCH', '/admin/accounts/u1', { body: { expected_revision: 1, is_admin: false } });
  expectError('PATCH own is_admin -> 409 conflict', selfDemote, 409, 'conflict');
  const selfDeactivate = await request('PATCH', '/admin/accounts/u1', { body: { expected_revision: 1, active: false } });
  expectError('PATCH own active -> 409 conflict', selfDeactivate, 409, 'conflict');
  const selfDelete = await request('DELETE', '/admin/accounts/u1', { body: { expected_revision: 1 } });
  expectError('DELETE own account -> 409 conflict', selfDelete, 409, 'conflict');
  const accDelStale = await request('DELETE', `/admin/accounts/${newAccId}`, { body: { expected_revision: 1 } });
  expectError('DELETE admin account stale -> 409', accDelStale, 409, 'conflict');
  const accDel = await request('DELETE', `/admin/accounts/${newAccId}`, { body: { expected_revision: 2 } });
  check('DELETE admin account ok', accDel.status === 200);
  const accInviteDel = await request('DELETE', `/admin/accounts/${inviteAccId}`, { body: { expected_revision: 2 } });
  check('DELETE invited account ok', accInviteDel.status === 200);
  const audit = await request('GET', '/admin/audit?limit=5');
  check('GET /admin/audit newest first limited', audit.status === 200 && audit.body.events.length > 0 && audit.body.events.length <= 5);
  assertSchema('AdminAuditResponseSchema', audit.body);
  const auditBad = await request('GET', '/admin/audit?limit=-1');
  expectError('GET /admin/audit invalid limit -> 400', auditBad, 400, 'validation');

  const sysCfg = await request('GET', '/admin/system-config');
  check('GET /admin/system-config', sysCfg.status === 200 && sysCfg.body.revision === 0 && typeof sysCfg.body.values === 'object');
  assertSchema('SystemConfigResponseSchema', sysCfg.body);
  const sysPatchStale = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: 99, patch: { server: { listen: '127.0.0.1:8788' } } },
  });
  expectError('PATCH /admin/system-config stale -> 409', sysPatchStale, 409, 'conflict');
  const sysPatchBadKey = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: 0, patch: { server: { bogus: 1 } } },
  });
  expectError('PATCH /admin/system-config unknown key -> 400', sysPatchBadKey, 400, 'validation');
  const sysPatchBadProxy = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: 0, patch: { http: { trusted_proxies: ['not-an-ip'] } } },
  });
  expectError('PATCH /admin/system-config invalid trusted proxy -> 400', sysPatchBadProxy, 400, 'validation');
  const sysPatch = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: 0, patch: { server: { listen: '127.0.0.1:8788' } } },
  });
  check(
    'PATCH /admin/system-config updates overrides + restart_required',
    sysPatch.status === 200 &&
      sysPatch.body.revision === 1 &&
      sysPatch.body.values.server.listen === '127.0.0.1:8788' &&
      sysPatch.body.restart_required === true,
  );
  assertSchema('SystemConfigPatchResponseSchema', sysPatch.body);
  const sysPatchLive = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: 1, patch: { compression: { server: { max_per_scan: 2 } }, http: { trusted_proxies: ['127.0.0.1', '10.0.0.0/8'] } } },
  });
  check(
    'PATCH /admin/system-config classifies live vs restart effects',
    sysPatchLive.status === 200 &&
      sysPatchLive.body.restart_required === true &&
      sysPatchLive.body.values.compression.server.max_per_scan === 2,
  );
  const sysPatchBrowser = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: 2, patch: { compression: { browser: { rate: 0.5 } } } },
  });
  check(
    'PATCH /admin/system-config compression.browser.rate is live (no restart)',
    sysPatchBrowser.status === 200 &&
      sysPatchBrowser.body.revision === 3 &&
      sysPatchBrowser.body.values.compression.browser.rate === 0.5 &&
      sysPatchBrowser.body.restart_required === false,
  );
  assertSchema('SystemConfigPatchResponseSchema', sysPatchBrowser.body);
  const status = await request('GET', '/admin/status');
  check(
    'GET /admin/status runtime snapshot',
    status.status === 200 &&
      typeof status.body.started_at === 'number' &&
      typeof status.body.version === 'string' &&
      typeof status.body.listen === 'string' &&
      Array.isArray(status.body.restart_reasons) &&
      status.body.restart_reasons.includes('listen') &&
      typeof status.body.restart_required === 'boolean' &&
      status.body.companion.state === 'stopped' &&
      status.body.compression.enabled === true &&
      status.body.compression.ready === false &&
      status.body.compression.reason === 'the companion is stopped' &&
      Array.isArray(status.body.compression.engines) &&
      status.body.compression.engines.length === 2 &&
      status.body.compression.engines[0].id === 'server' &&
      status.body.compression.engines[0].enabled === true &&
      status.body.compression.engines[0].ready === false &&
      status.body.compression.engines[1].id === 'browser' &&
      typeof status.body.compression.engines[1].enabled === 'boolean' &&
      status.body.compression.engines[1].ready === false,
  );
  assertSchema('SyscontrolStatusSchema', status.body);
  const restart = await request('POST', '/admin/restart', { body: {} });
  check('POST /admin/restart accepted', restart.status === 200 && restart.body.accepted === true);
  assertSchema('AdminOpsAcceptedResponseSchema', restart.body);
  const relisten = await request('POST', '/admin/relisten', { body: {} });
  check('POST /admin/relisten accepted', relisten.status === 200 && relisten.body.accepted === true);
  const serverSetup = await request('GET', '/admin/server-setup');
  check('GET /admin/server-setup', serverSetup.status === 200 && serverSetup.body.listen === (await request('GET', '/admin/status')).body.listen);
  assertSchema('ServerSetupSchema', serverSetup.body);
  const companionStart = await request('POST', '/admin/companion/start', { body: {} });
  check('POST /admin/companion/start', companionStart.status === 200 && companionStart.body.status.running === true && companionStart.body.status.ready === true);
  assertSchema('CompanionActionResponseSchema', companionStart.body);
  const companionStop = await request('POST', '/admin/companion/stop', { body: {} });
  check('POST /admin/companion/stop', companionStop.status === 200 && companionStop.body.status.running === false);
  const companionBad = await request('POST', '/admin/companion/explode', { body: {} });
  expectError('POST /admin/companion invalid action -> 400', companionBad, 400, 'validation');

  const homeOff = await request('GET', '/admin/home-access');
  check('GET /admin/home-access starts off', homeOff.status === 200 && homeOff.body.state === 'off');
  assertSchema('HomeaccessStatusSchema', homeOff.body);
  const homeCheck = await request('POST', '/admin/home-access/check', { body: {} });
  check('POST /admin/home-access/check', homeCheck.status === 200);
  const homeTailscaleOff = await request('PUT', '/admin/home-access/tailscale', { body: { on: false } });
  check('PUT /admin/home-access/tailscale off', homeTailscaleOff.status === 200 && homeTailscaleOff.body.tailscale.state === 'off');
  const homeSaved = await request('PUT', '/admin/home-access', {
    body: { enabled: false, provider: 'duckdns', name: 'tale.duckdns.org', address_mode: 'lan', fixed_address: '', port: 443 },
  });
  check('PUT /admin/home-access keeps settings while off', homeSaved.status === 200 && homeSaved.body.settings.name === 'tale.duckdns.org');
  const homeForgotten = await request('DELETE', '/admin/home-access');
  check('DELETE /admin/home-access forgets', homeForgotten.status === 200 && homeForgotten.body.settings.name === '');

  const backups = await request('GET', '/admin/backups');
  check('GET /admin/backups lists summaries', backups.status === 200 && backups.body.backups.length === 1 && backups.body.backups[0].name && !('manifest' in backups.body.backups[0]));
  assertSchema('BackupsResponseSchema', backups.body);
  const backupGet = await request('GET', `/admin/backups/${backups.body.backups[0].name}`);
  check(
    'GET /admin/backups/{name} returns v2 manifest',
    backupGet.status === 200 &&
      backupGet.body.manifest.format === 'chronicles-decree-backup' &&
      backupGet.body.manifest.version === 2 &&
      backupGet.body.manifest.files.length >= 1,
  );
  assertSchema('BackupDetailResponseSchema', backupGet.body);
  const backupCreate = await request('POST', '/admin/backups', { body: {} });
  check('POST /admin/backups creates backup', backupCreate.status === 200 && backupCreate.body.backup.name && backupCreate.body.backup.bytes > 0);
  assertSchema('BackupResponseSchema', backupCreate.body);
  const pending0 = await request('GET', '/admin/backups/pending');
  check('GET /admin/backups/pending empty', pending0.status === 200 && pending0.body.pending === false);
  assertSchema('PendingBackupResponseSchema', pending0.body);
  const backupName = backupCreate.body.backup.name;
  const restore = await request('POST', `/admin/backups/${backupName}/restore`, { body: {} });
  check(
    'POST /admin/backups/{name}/restore stages pending restore',
    restore.status === 200 && restore.body.restart_required === true && restore.body.pending.source === backupName && typeof restore.body.pending.staged === 'string',
  );
  assertSchema('RestoreStagedResponseSchema', restore.body);
  const pending1 = await request('GET', '/admin/backups/pending');
  check('pending restore visible', pending1.status === 200 && pending1.body.pending === true && pending1.body.restore.source === backupName);
  const statusAfterRestore = await request('GET', '/admin/status');
  check('admin status reports pending restore', statusAfterRestore.body.pending_restore && statusAfterRestore.body.pending_restore.source === backupName);
  const backupDelete = await request('DELETE', `/admin/backups/${backupName}`, { body: {} });
  check('DELETE admin backup ok', backupDelete.status === 200);
  const backupDeletedGet = await request('GET', `/admin/backups/${backupName}`);
  expectError('GET deleted backup -> 404', backupDeletedGet, 404, 'not_found');

  const rotate = await request('POST', '/admin/keys/rotate', { body: {} });
  check('POST /admin/keys/rotate returns new key', rotate.status === 200 && rotate.body.key.id && rotate.body.key.retired_at === 0);
  assertSchema('RotateSigningKeyResponseSchema', rotate.body);
  const rotateRekeyed = mockState.sessions.filter((s) => s.revoked_at === 0);
  check(
    'key rotation resets grace_until + rekeys active families with re-derived refresh tokens',
    rotateRekeyed.length > 0 &&
      rotateRekeyed.every(
        (s) =>
          s.signing_key_id === rotate.body.key.id &&
          s.grace_until === 0 &&
          mockState.authTokens.get(s.refresh_token)?.kid === rotate.body.key.id &&
          mockState.authTokens.get(s.refresh_token)?.gen === s.generation,
      ),
  );
  const rotateOldSession = await request('GET', '/account/sessions');
  expectError('key rotation invalidates pre-rotation session tokens -> 401', rotateOldSession, 401, 'unauthorized');
  check(
    'key rotation old session error is invalid session',
    rotateOldSession.body.error === 'invalid session',
    rotateOldSession.text,
  );
  const rotateRelogin = await request('POST', '/auth/login', { body: { username: 'admin', password: 'admin' } });
  check('login under rotated signing key works', rotateRelogin.status === 200 && cookieJar.has('cd_access'));
  const rotateAudit = await request('GET', '/admin/audit?limit=50');
  const rotateAuditEvent = rotateAudit.body?.events?.find((ev) => ev.event === 'key_rotated');
  check(
    'key_rotated audit uses empty account_id and key detail keys',
    rotateAudit.status === 200 &&
      rotateAuditEvent &&
      rotateAuditEvent.account_id === '' &&
      rotateAuditEvent.detail.key_id === rotate.body.key.id &&
      typeof rotateAuditEvent.detail.rekeyed_families === 'number' &&
      rotateAuditEvent.detail.retired_key_id === 'key1' &&
      Object.keys(rotateAuditEvent.detail).sort().join(',') === 'key_id,rekeyed_families,retired_key_id',
  );

  // 12. Sessions revoke, profile reset, logout, kick-all, password change ---
  const jar2 = new Map();
  const login2 = await request('POST', '/auth/login', { jar: jar2, body: { username: 'admin', password: 'admin' } });
  check('second login session ok', login2.status === 200 && jar2.has('cd_access'));
  const jar3 = new Map();
  await request('POST', '/auth/login', { jar: jar3, body: { username: 'admin', password: 'admin' } });
  const sessions2 = await request('GET', '/account/sessions');
  check('multiple sessions listed', sessions2.status === 200 && sessions2.body.sessions.length >= 3);
  const otherSession = sessions2.body.sessions.find((s) => !s.current);
  const revokeOther = await request('DELETE', `/account/sessions/${otherSession.id}`, { body: {} });
  check('DELETE /account/sessions/{id} revokes family', revokeOther.status === 200 && revokeOther.body.revoked.id === otherSession.id && revokeOther.body.revoked.revoked_at > 0);
  assertSchema('RevokeSessionResponseSchema', revokeOther.body);
  const revokeOthers = await request('POST', '/account/sessions/revoke-others', { body: {} });
  check('POST /account/sessions/revoke-others', revokeOthers.status === 200 && Number.isInteger(revokeOthers.body.revoked));
  assertSchema('RevokeOtherSessionsResponseSchema', revokeOthers.body);
  const jar2Check = await request('GET', '/account', { jar: jar2 });
  expectError('revoked session rejected -> 401', jar2Check, 401, 'unauthorized');

  const profileFile = await request('POST', '/profile/export', { body: { parts: ['settings', 'library'] } });
  check(
    'POST /profile/export sends the file',
    profileFile.status === 200 && String(profileFile.headers.get('content-type')).includes('application/zip'),
  );
  const profileSend = { rawBody: Buffer.from(profileFile.text), contentType: 'application/zip' };
  const profilePreview = await request('POST', '/profile/import/preview', profileSend);
  check('POST /profile/import/preview lists the parts', profilePreview.body.parts?.length === 2);
  assertSchema('ProfileFilePreviewSchema', profilePreview.body);
  const profileImport = await request('POST', '/profile/import?parts=library&mode=skip', profileSend);
  check('POST /profile/import takes the chosen part', profileImport.body.parts?.length === 1);
  assertSchema('ProfileImportResultSchema', profileImport.body);

  // UI-state row before reset
  await request('PUT', '/ui-state/nuxtui/ui.prefs/preReset?scope=ui', { body: { revision: 0, value: { keep: false } } });
  const profileBeforeReset = await request('GET', '/profile/config');
  const reset = await request('POST', '/profile/reset', { body: {} });
  check(
    'POST /profile/reset defaults preserve connections/secrets and clear ui-state',
    reset.status === 200 &&
      reset.body.revision > profileBeforeReset.body.revision &&
      reset.body.values.generation.api_slots === 0 &&
      reset.body.values.image.connection_id === '' &&
      typeof reset.body.catalog_hash === 'string',
  );
  assertSchema('ProfileResetResponseSchema', reset.body);
  const afterResetRow = await request('GET', '/ui-state/nuxtui/ui.prefs/preReset?scope=ui');
  expectError('profile reset clears ui-state rows -> 404', afterResetRow, 404, 'not_found');
  const connsAfterReset = await request('GET', '/connections');
  const secretsAfterReset = await request('GET', '/secrets');
  check(
    'profile reset default flags retain connections and secrets',
    connsAfterReset.status === 200 &&
      connsAfterReset.body.connections.length === 3 &&
      secretsAfterReset.body.secrets.some((s) => s.name === 'openai-key'),
  );

  // Logout / login flow
  const logout = await request('POST', '/auth/logout', { body: {} });
  check('POST /auth/logout ok + clears cookies', logout.status === 200 && cookieJar.size === 0);
  const afterLogout = await request('GET', '/chats');
  expectError('logged out session route -> 401', afterLogout, 401, 'unauthorized');
  const statusOut = await request('GET', '/auth/status');
  check('auth status unauthenticated after logout', statusOut.status === 200 && statusOut.body.authenticated === false);
  const loginBack = await request('POST', '/auth/login', { body: { username: 'admin', password: 'admin' } });
  check('login after logout works', loginBack.status === 200 && loginBack.body.account.id === 'u1');

  // Admin kick-all sessions
  const kickAll = await request('POST', '/admin/sessions/kick-all', { body: {} });
  check('POST /admin/sessions/kick-all revokes sessions', kickAll.status === 200 && kickAll.body.revoked >= 1);
  assertSchema('KickAllSessionsResponseSchema', kickAll.body);
  const afterKick = await request('GET', '/account');
  expectError('kicked session rejected -> 401', afterKick, 401, 'unauthorized');

  // Account password change
  const pwJar = new Map();
  const pwLogin = await request('POST', '/auth/login', { jar: pwJar, body: { username: 'admin', password: 'admin' } });
  check('login before password change', pwLogin.status === 200);
  const pwBad = await request('POST', '/account/password', {
    jar: pwJar,
    body: { current_password: 'wrong', new_password: 'newadminpass' },
  });
  expectError('POST /account/password wrong current -> 401', pwBad, 401, 'unauthorized');
  const pwChange = await request('POST', '/account/password', {
    jar: pwJar,
    body: { current_password: 'admin', new_password: 'newadminpass' },
  });
  check('POST /account/password changes password', pwChange.status === 200 && pwJar.size === 0);
  const pwOldLogin = await request('POST', '/auth/login', { jar: new Map(), body: { username: 'admin', password: 'admin' } });
  expectError('login with old password rejected', pwOldLogin, 401, 'unauthorized');
  const pwNewLogin = await request('POST', '/auth/login', { jar: new Map(), body: { username: 'admin', password: 'newadminpass' } });
  check('login with new password works', pwNewLogin.status === 200 && pwNewLogin.body.account.id === 'u1');

  // Derived auth modes: optional setup password, auto-enter, actor_password, guards, invitations, clear
  resetMockState({ emptyAccounts: true });
  const freshJar = new Map();
  const emptyStatus = await request('GET', '/auth/status', { jar: freshJar });
  check(
    'empty install status allows passwordless setup',
    emptyStatus.status === 200 &&
      emptyStatus.body.mode === 'single' &&
      emptyStatus.body.has_accounts === false &&
      emptyStatus.body.user_count === 0 &&
      emptyStatus.body.setup_allowed === true &&
      emptyStatus.body.login_required === false &&
      emptyStatus.body.auto_login === false &&
      emptyStatus.body.authenticated === false &&
      emptyStatus.body.step_up_required === false &&
      !('account' in emptyStatus.body) &&
      !('single_account_id' in emptyStatus.body),
  );
  assertSchema('AuthStatusResponseSchema', emptyStatus.body, 'empty');
  const setupNoBody = await request('POST', '/auth/setup', { jar: freshJar, body: {} });
  check(
    'setup {} decodes Go zero values -> 400 username is required',
    setupNoBody.status === 400 &&
      setupNoBody.body.code === 'validation' &&
      setupNoBody.body.error === 'username is required' &&
      setupNoBody.body.detail === 'username',
  );
  const setupLong = await request('POST', '/auth/setup', { jar: freshJar, body: { username: 'a'.repeat(129) } });
  check(
    'setup username >128 bytes -> 400 username is too long',
    setupLong.status === 400 &&
      setupLong.body.error === 'username is too long' &&
      setupLong.body.detail === 'username',
  );
  const setupCtrl = await request('POST', '/auth/setup', {
    jar: freshJar,
    body: { username: 'bad\u0001', password: 'password123' },
  });
  check(
    'setup username control char -> 400 username contains invalid characters',
    setupCtrl.status === 400 &&
      setupCtrl.body.error === 'username contains invalid characters' &&
      setupCtrl.body.detail === 'username',
  );
  const setupShortPw = await request('POST', '/auth/setup', {
    jar: freshJar,
    body: { username: 'root', password: '😀'.repeat(7) },
  });
  check(
    'setup password <8 runes (emoji boundary) -> 400 password message/detail',
    setupShortPw.status === 400 &&
      setupShortPw.body.error === 'password must be at least 8 characters' &&
      setupShortPw.body.detail === 'password',
  );
  const pwdSetup = await request('POST', '/auth/setup', { jar: freshJar, body: { username: 'local' } });
  check(
    'single setup with blank optional password creates passwordless admin + session',
    pwdSetup.status === 200 &&
      pwdSetup.body.account.username === 'local' &&
      pwdSetup.body.account.is_admin === true &&
      pwdSetup.body.account.active === true &&
      pwdSetup.body.account.has_password === false &&
      freshJar.has('cd_access') &&
      freshJar.has('cd_refresh') &&
      freshJar.has('cd_device'),
  );
  assertSchema('SessionResponseSchema', pwdSetup.body, 'setup');
  const localId = pwdSetup.body.account.id;
  const afterSetupStatus = await request('GET', '/auth/status', { jar: freshJar });
  check(
    'status reports single mode auto-login after passwordless setup',
    afterSetupStatus.status === 200 &&
      afterSetupStatus.body.mode === 'single' &&
      afterSetupStatus.body.has_accounts === true &&
      afterSetupStatus.body.user_count === 1 &&
      afterSetupStatus.body.login_required === false &&
      afterSetupStatus.body.auto_login === true &&
      afterSetupStatus.body.setup_allowed === false &&
      afterSetupStatus.body.authenticated === true &&
      afterSetupStatus.body.account.id === localId,
  );
  const autoJar = new Map();
  const autoStatus = await request('GET', '/auth/status', { jar: autoJar });
  check(
    'loopback auto-enter creates session cookies for passwordless sole admin',
    autoStatus.status === 200 &&
      autoStatus.body.authenticated === true &&
      autoStatus.body.step_up_required === false &&
      autoStatus.body.account.id === localId &&
      autoJar.has('cd_access') &&
      autoJar.has('cd_refresh'),
  );
  const autoAccount = await request('GET', '/account', { jar: autoJar });
  check('auto-entered session can call session routes', autoAccount.status === 200 && autoAccount.body.account.id === localId);
  const autoDriftStatus = await request('GET', '/auth/status', {
    jar: autoJar,
    headers: { 'User-Agent': 'drifted-loopback-agent' },
  });
  check(
    'passwordless sole-admin drift is waived on status',
    autoDriftStatus.status === 200 &&
      autoDriftStatus.body.authenticated === true &&
      autoDriftStatus.body.step_up_required === false &&
      autoDriftStatus.body.account.id === localId,
  );
  assertSchema('AuthStatusResponseSchema', autoDriftStatus.body, 'auto drift waived');
  const autoDriftAccount = await request('GET', '/account', {
    jar: autoJar,
    headers: { 'User-Agent': 'drifted-loopback-agent' },
  });
  check(
    'passwordless sole-admin drifted session route stays ok',
    autoDriftAccount.status === 200 && autoDriftAccount.body.account.id === localId,
  );
  const autoAudit = await request('GET', '/admin/audit?limit=10', { jar: autoJar });
  const autoEnterEv = autoAudit.body?.events?.find((ev) => ev.event === 'auto_enter');
  check(
    'auto_enter audit detail carries family_id + ip_prefix',
    autoAudit.status === 200 &&
      autoEnterEv &&
      autoEnterEv.detail.family_id !== undefined &&
      autoEnterEv.detail.ip_prefix === '127.0.0.0/24' &&
      Object.keys(autoEnterEv.detail).sort().join(',') === 'family_id,ip_prefix',
  );
  const waivedStep = await request('POST', '/auth/step-up', { jar: autoJar, body: {} });
  check(
    'passwordless sole-admin step-up {} is waived -> 200',
    waivedStep.status === 200 && waivedStep.body.step_up === true,
  );
  const waivedAudit = await request('GET', '/admin/audit?limit=5', { jar: autoJar });
  const waivedEv = waivedAudit.body?.events?.find((ev) => ev.event === 'step_up');
  check(
    'waived step_up audit detail includes waived flag',
    waivedAudit.status === 200 &&
      waivedEv &&
      waivedEv.detail.waived === true &&
      typeof waivedEv.detail.family_id === 'string',
  );
  const passwordlessLogin = await request('POST', '/auth/login', { jar: new Map(), body: { username: 'local', password: '' } });
  expectError('passwordless login rejected -> 401', passwordlessLogin, 401, 'unauthorized');
  const setupAgain = await request('POST', '/auth/setup', { body: { username: 'again', password: 'password123' } });
  expectError('setup with existing account -> 409', setupAgain, 409, 'conflict');

  // Initial password set on sole passwordless admin (no current password required)
  const initialSet = await request('POST', '/account/password', {
    jar: freshJar,
    body: { current_password: '', new_password: 'localpass123' },
  });
  check('POST /account/password initial set for passwordless sole admin', initialSet.status === 200 && freshJar.size === 0);
  const loginReqJar = new Map();
  const loginLocal = await request('POST', '/auth/login', { jar: loginReqJar, body: { username: 'local', password: 'localpass123' } });
  check('login with initial password works', loginLocal.status === 200 && loginLocal.body.account.has_password === true && loginLocal.body.account.revision === 2);
  const statusWithPw = await request('GET', '/auth/status', { jar: loginReqJar });
  check(
    'sole passworded admin derives login-required status',
    statusWithPw.status === 200 &&
      statusWithPw.body.mode === 'single' &&
      statusWithPw.body.login_required === true &&
      statusWithPw.body.auto_login === false &&
      statusWithPw.body.user_count === 1,
  );

  // Clear password route (sole account only) keeps the session
  const clearWrong = await request('POST', '/account/password/clear', {
    jar: loginReqJar,
    body: { current_password: 'wrong-password' },
  });
  expectError('POST /account/password/clear wrong current -> 401', clearWrong, 401, 'unauthorized');
  for (let i = 0; i < 4; i += 1) {
    await request('POST', '/account/password/clear', {
      jar: loginReqJar,
      body: { current_password: 'wrong-password' },
    });
  }
  const clearThrottleKey = `clear_password|${localId}|127.0.0.1`;
  const clearLocked = await request('POST', '/account/password/clear', {
    jar: loginReqJar,
    body: { current_password: 'localpass123' },
  });
  check(
    'clear password 5 wrong currents -> 6th 429 throttled key',
    clearLocked.status === 429 &&
      clearLocked.body.code === 'throttled' &&
      clearLocked.body.error === 'too many attempts; try again later' &&
      Number.isInteger(clearLocked.body.retry_after) &&
      clearLocked.body.retry_after >= 1 &&
      String(clearLocked.headers.get('retry-after')) === String(clearLocked.body.retry_after) &&
      Boolean(mockState.authThrottle.get(clearThrottleKey)),
    clearLocked.text,
  );
  const clearThrottleEntry = mockState.authThrottle.get(clearThrottleKey);
  if (clearThrottleEntry) clearThrottleEntry.lockedUntil = Date.now() - 1;
  const clearOk = await request('POST', '/account/password/clear', {
    jar: loginReqJar,
    body: { current_password: 'localpass123' },
  });
  check('clear password success resets throttle key', !mockState.authThrottle.has(clearThrottleKey));
  check(
    'POST /account/password/clear clears sole account password and keeps session',
    clearOk.status === 200 && Object.keys(clearOk.body).length === 0 && loginReqJar.has('cd_access'),
  );
  const afterClearAccount = await request('GET', '/account', { jar: loginReqJar });
  check(
    'session survives password clear',
    afterClearAccount.status === 200 && afterClearAccount.body.account.has_password === false && afterClearAccount.body.account.revision === 3,
  );
  const afterClearStatus = await request('GET', '/auth/status', { jar: loginReqJar });
  check(
    'status returns to auto-login after sole password clear',
    afterClearStatus.status === 200 &&
      afterClearStatus.body.login_required === false &&
      afterClearStatus.body.auto_login === true &&
      afterClearStatus.body.authenticated === true &&
      afterClearStatus.body.account.has_password === false,
  );
  const clearAgain = await request('POST', '/account/password/clear', { jar: loginReqJar, body: {} });
  expectError('POST /account/password/clear without password -> 409', clearAgain, 409, 'conflict');
  const clearAudit = await request('GET', `/admin/audit?account_id=${localId}&limit=20`);
  check('audit records password_cleared', clearAudit.status === 200 && clearAudit.body.events.some((ev) => ev.event === 'password_cleared'));

  // Adding a second account while actor is passwordless requires actor_password atomically
  const missingActorPw = await request('POST', '/admin/accounts', {
    jar: loginReqJar,
    body: { username: 'admin2', is_admin: true, password: 'admin2pass' },
  });
  expectError('POST /admin/accounts while actor passwordless missing actor_password -> 400', missingActorPw, 400, 'validation');
  const shortActorPw = await request('POST', '/admin/accounts', {
    jar: loginReqJar,
    body: { username: 'admin2', is_admin: true, password: 'admin2pass', actor_password: 'short' },
  });
  expectError('POST /admin/accounts short actor_password -> 400', shortActorPw, 400, 'validation');
  check(
    'actor_password short error/detail match server password rule',
    shortActorPw.body.error === 'password must be at least 8 characters' &&
      shortActorPw.body.detail === 'actor_password',
  );
  const secondAdmin = await request('POST', '/admin/accounts', {
    jar: loginReqJar,
    body: { username: 'admin2', is_admin: true, password: 'admin2pass', actor_password: 'localpass' },
  });
  check(
    'POST /admin/accounts sets actor_password in same transaction',
    secondAdmin.status === 200 &&
      secondAdmin.body.account.username === 'admin2' &&
      secondAdmin.body.account.is_admin === true &&
      secondAdmin.body.account.active === true &&
      secondAdmin.body.account.has_password === true &&
      secondAdmin.body.account.revision === 1,
  );
  assertSchema('AccountResponseSchema', secondAdmin.body, 'second admin');
  const admin2Id = secondAdmin.body.account.id;
  const actorAfter = await request('GET', '/account', { jar: loginReqJar });
  check(
    'actor session preserved after actor_password and actor now has password',
    actorAfter.status === 200 &&
      actorAfter.body.account.id === localId &&
      actorAfter.body.account.has_password === true &&
      actorAfter.body.account.revision === 4,
  );
  const statusMulti = await request('GET', '/auth/status', { jar: loginReqJar });
  check(
    'adding second account derives multi/login-required mode',
    statusMulti.status === 200 &&
      statusMulti.body.mode === 'multi' &&
      statusMulti.body.user_count === 2 &&
      statusMulti.body.login_required === true &&
      statusMulti.body.auto_login === false &&
      statusMulti.body.authenticated === true,
  );
  const actorPwForbidden = await request('POST', '/admin/accounts', {
    jar: loginReqJar,
    body: { username: 'extra', is_admin: false, password: 'extrapass1', actor_password: 'unexpected1' },
  });
  expectError('actor_password rejected once actor has a password -> 400', actorPwForbidden, 400, 'validation');
  const actorLoginJar = new Map();
  const actorLogin = await request('POST', '/auth/login', { jar: actorLoginJar, body: { username: 'local', password: 'localpass' } });
  check('login with actor_password-set password works', actorLogin.status === 200 && actorLogin.body.account.id === localId);
  const actorLogout = await request('POST', '/auth/logout', { jar: actorLoginJar, body: {} });
  check('logout clears session cookies', actorLogout.status === 200 && actorLoginJar.size === 0);

  // Invitations: inactive passwordless account -> accept sets password + activates
  const invited = await request('POST', '/admin/accounts', {
    jar: loginReqJar,
    body: { username: 'invitee', is_admin: false, invite: true },
  });
  check(
    'invite creates inactive passwordless account',
    invited.status === 200 &&
      invited.body.account.active === false &&
      invited.body.account.has_password === false &&
      invited.body.account.revision === 1,
  );
  const invitedAccId = invited.body.account.id;
  const inviteActive = await request('POST', `/admin/accounts/${admin2Id}/invitations`, { jar: loginReqJar, body: {} });
  expectError('invitation for active account -> 409', inviteActive, 409, 'conflict');
  const invitation = await request('POST', `/admin/accounts/${invitedAccId}/invitations`, { jar: loginReqJar, body: {} });
  check('invitation for inactive passwordless account -> 200', invitation.status === 200 && typeof invitation.body.token === 'string');
  const acceptJar = new Map();
  const accepted = await request('POST', '/invitations/accept', {
    jar: acceptJar,
    body: { token: invitation.body.token, password: 'invitepass1' },
  });
  check(
    'invitation acceptance sets password + activates + opens session',
    accepted.status === 200 &&
      accepted.body.account.id === invitedAccId &&
      accepted.body.account.active === true &&
      accepted.body.account.has_password === true &&
      accepted.body.account.revision === 2 &&
      acceptJar.has('cd_access'),
  );
  const acceptReuse = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: invitation.body.token, password: 'anotherpass1' },
  });
  expectError('invitation reuse -> 401', acceptReuse, 401, 'unauthorized');

  // clear_password / clear route are blocked while another account row exists
  const clearBlockedRoute = await request('POST', '/account/password/clear', {
    jar: loginReqJar,
    body: { current_password: 'localpass' },
  });
  expectError('POST /account/password/clear with multiple accounts -> 409', clearBlockedRoute, 409, 'conflict');
  const clearPwMutex = await request('PATCH', `/admin/accounts/${localId}`, {
    jar: loginReqJar,
    body: { expected_revision: 4, clear_password: true, password: 'newlocalpass' },
  });
  expectError('PATCH clear_password with password -> 400', clearPwMutex, 400, 'validation');
  const clearBlockedPatch = await request('PATCH', `/admin/accounts/${localId}`, {
    jar: loginReqJar,
    body: { expected_revision: 4, clear_password: true },
  });
  expectError('PATCH clear_password with multiple accounts -> 409', clearBlockedPatch, 409, 'conflict');

  // Self-demote/self-deactivate/self-delete rejected (sole-admin multi flow)
  const localSelfDemote = await request('PATCH', `/admin/accounts/${localId}`, {
    jar: loginReqJar,
    body: { expected_revision: 4, is_admin: false },
  });
  expectError('PATCH own is_admin rejected -> 409', localSelfDemote, 409, 'conflict');
  const localSelfDeactivate = await request('PATCH', `/admin/accounts/${localId}`, {
    jar: loginReqJar,
    body: { expected_revision: 4, active: false },
  });
  expectError('PATCH own active rejected -> 409', localSelfDeactivate, 409, 'conflict');
  const localSelfDelete = await request('DELETE', `/admin/accounts/${localId}`, {
    jar: loginReqJar,
    body: { expected_revision: 4 },
  });
  expectError('DELETE own account rejected -> 409', localSelfDelete, 409, 'conflict');

  // Another active admin can demote and delete
  const admin2Jar = new Map();
  const admin2Login = await request('POST', '/auth/login', { jar: admin2Jar, body: { username: 'admin2', password: 'admin2pass' } });
  check('second admin login works', admin2Login.status === 200 && admin2Login.body.account.id === admin2Id);
  const admin2SelfDelete = await request('DELETE', `/admin/accounts/${admin2Id}`, {
    jar: admin2Jar,
    body: { expected_revision: 1 },
  });
  expectError('second admin self-delete rejected -> 409', admin2SelfDelete, 409, 'conflict');
  const admin2Demote = await request('PATCH', `/admin/accounts/${localId}`, {
    jar: admin2Jar,
    body: { expected_revision: 4, is_admin: false },
  });
  check(
    'second active admin demotes first admin',
    admin2Demote.status === 200 &&
      admin2Demote.body.account.id === localId &&
      admin2Demote.body.account.is_admin === false &&
      admin2Demote.body.account.revision === 5,
  );
  const admin2Delete = await request('DELETE', `/admin/accounts/${localId}`, {
    jar: admin2Jar,
    body: { expected_revision: 5 },
  });
  check('second active admin deletes demoted account', admin2Delete.status === 200);
  const localAfterDelete = await request('GET', '/account', { jar: loginReqJar });
  expectError('deleted account session rejected -> 401', localAfterDelete, 401, 'unauthorized');

  // 12b. UI-consumed flows -------------------------------------------
  // Derived-auth reset left admin2 (passworded active admin) as the only admin;
  // profile/system config are seeded; pending restore is clear. Exercise the
  // remaining gaps and restore profile/system/control state for the tail.
  cookieJar.clear();
  const p6Login = await request('POST', '/auth/login', { body: { username: 'admin2', password: 'admin2pass' } });
  check('p6 login as remaining passworded admin', p6Login.status === 200 && typeof p6Login.body.account.id === 'string');
  const p6AdminId = p6Login.body.account.id;
  const p6AdminRevision = p6Login.body.account.revision;

  const p6ProfileSnapshot = JSON.parse(JSON.stringify(mockState.profile));
  const p6SysSnapshot = JSON.parse(JSON.stringify(mockState.systemConfig));
  const p6SyscontrolSnapshot = JSON.parse(JSON.stringify(mockState.syscontrol));

  // Regex whole-set: GET shape, stale conflict current shape, whole-set validation,
  // revision bumps only on success.
  const p6Regex0 = await request('GET', '/profile/regex');
  check(
    'p6 GET /profile/regex response shape + revision',
    p6Regex0.status === 200 &&
      Array.isArray(p6Regex0.body.rules.request) &&
      Array.isArray(p6Regex0.body.rules.response) &&
      typeof p6Regex0.body.revision === 'number',
  );
  const p6RegexStale = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: p6Regex0.body.revision + 5,
      rules: {
        request: [{ name: 'p6req', find: 'foo', replace: 'bar', flags: 'i', targets: ['user_message'], instruction: true }],
        response: [{ name: 'p6resp', find: 'x', replace: 'y', targets: ['to_user_response'] }],
      },
    },
  });
  expectError('p6 PUT /profile/regex stale revision -> 409 with current', p6RegexStale, 409, 'conflict');
  check(
    'p6 regex conflict current carries values/revision/updated_at',
    p6RegexStale.body.current &&
      typeof p6RegexStale.body.current.revision === 'number' &&
      p6RegexStale.body.current.revision === p6Regex0.body.revision &&
      typeof p6RegexStale.body.current.updated_at === 'number' &&
      p6RegexStale.body.current.values &&
      typeof p6RegexStale.body.current.values === 'object',
  );
  const p6RegexBadRequestGroup = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: p6Regex0.body.revision,
      rules: {
        request: [{ name: 'p6-nogroup', find: 'x', replace: '', targets: ['user_message'] }],
        response: [],
      },
    },
  });
  expectError('p6 PUT /profile/regex request rule missing block group -> 400', p6RegexBadRequestGroup, 400, 'validation');
  const p6RegexBadResponseGroup = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: p6Regex0.body.revision,
      rules: {
        request: [],
        response: [{ name: 'p6-block', find: 'x', replace: '', targets: ['to_user_response'], instruction: true }],
      },
    },
  });
  expectError('p6 PUT /profile/regex response rule with block group -> 400', p6RegexBadResponseGroup, 400, 'validation');
  const p6RegexBadSection = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: p6Regex0.body.revision,
      rules: {
        request: [],
        response: [{ name: 'p6-wrong', find: 'x', replace: '', targets: ['user_message'] }],
      },
    },
  });
  expectError('p6 PUT /profile/regex response-list request target -> 400', p6RegexBadSection, 400, 'validation');
  check(
    'p6 regex validation failures return string detail naming rule',
    typeof p6RegexBadRequestGroup.body.detail === 'string' &&
      p6RegexBadRequestGroup.body.detail.includes('request rule p6-nogroup') &&
      p6RegexBadRequestGroup.body.detail.includes('choose at least one block group') &&
      typeof p6RegexBadResponseGroup.body.detail === 'string' &&
      p6RegexBadResponseGroup.body.detail.includes('response rule p6-block') &&
      p6RegexBadResponseGroup.body.detail.includes('block groups are request-only') &&
      typeof p6RegexBadSection.body.detail === 'string' &&
      p6RegexBadSection.body.detail.includes('response rule p6-wrong') &&
      p6RegexBadSection.body.detail.includes('wrong list section'),
  );
  const p6RegexUnchanged = await request('GET', '/profile/regex');
  check(
    'p6 regex validation failures leave revision and rules unchanged',
    p6RegexUnchanged.status === 200 &&
      p6RegexUnchanged.body.revision === p6Regex0.body.revision &&
      JSON.stringify(p6RegexUnchanged.body.rules) === JSON.stringify(p6Regex0.body.rules),
  );
  const p6RegexPut = await request('PUT', '/profile/regex', {
    body: {
      expected_revision: p6Regex0.body.revision,
      rules: {
        request: [
          {
            name: 'p6-req',
            find: 'alpha',
            replace: 'beta',
            flags: 'i',
            targets: ['user_message', 'party_generation_request'],
            instruction: true,
          },
        ],
        response: [
          {
            name: 'p6-resp',
            find: '<p6>(.*?)</p6>',
            replace: '$1',
            targets: ['to_user_response'],
            capture_once: true,
            command: '/lastreply self $1',
          },
        ],
      },
    },
  });
  check(
    'p6 PUT /profile/regex whole-set bumps revision and echoes request+response rules',
    p6RegexPut.status === 200 &&
      p6RegexPut.body.revision === p6Regex0.body.revision + 1 &&
      p6RegexPut.body.rules.request.length === 1 &&
      p6RegexPut.body.rules.request[0].name === 'p6-req' &&
      p6RegexPut.body.rules.request[0].find === 'alpha' &&
      p6RegexPut.body.rules.request[0].replace === 'beta' &&
      p6RegexPut.body.rules.request[0].flags === 'i' &&
      p6RegexPut.body.rules.request[0].targets.join(',') === 'user_message,party_generation_request' &&
      p6RegexPut.body.rules.request[0].instruction === true &&
      p6RegexPut.body.rules.response.length === 1 &&
      p6RegexPut.body.rules.response[0].name === 'p6-resp' &&
      p6RegexPut.body.rules.response[0].replace === '$1' &&
      p6RegexPut.body.rules.response[0].targets[0] === 'to_user_response' &&
      p6RegexPut.body.rules.response[0].capture_once === true &&
      p6RegexPut.body.rules.response[0].command === '/lastreply self $1',
  );

  // Profile scroll/compression fields: representative patch, bounds/unknown key, restore.
  const p6Profile0 = await request('GET', '/profile/config');
  check(
    'p6 GET /profile/config has seeded scroll/compression leaves',
    p6Profile0.status === 200 &&
      typeof p6Profile0.body.revision === 'number' &&
      p6Profile0.body.values.scroll &&
      p6Profile0.body.values.compression,
  );
  const p6ProfilePatch = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p6Profile0.body.revision,
      patch: {
        scroll: {
          turn_grouping: 'party_rows',
          lore: { tokens: 1234 },
          connection: {
            budget: { mode: 'advanced', shares: { reserved: 25, verbatim: 45, compression: 20 } },
            cache: { prompt_cache_key: 'on', billing_mode: 'subscription', keepalive: 'off', override: { profile: 'deepseek-disk' } },
          },
        },
        compression: {
          engines: [
            { id: 'browser', enabled: true },
            { id: 'server', enabled: false },
          ],
          use_server: false,
          server_profile: 'strong',
          server_rate: 0.5,
          keep_turns: 4,
          min_chars: 200,
        },
      },
    },
  });
  check(
    'p6 PATCH /profile/config scroll fields echo + revision bump',
    p6ProfilePatch.status === 200 &&
      p6ProfilePatch.body.revision === p6Profile0.body.revision + 1 &&
      p6ProfilePatch.body.values.scroll.turn_grouping === 'party_rows' &&
      p6ProfilePatch.body.values.scroll.lore.tokens === 1234 &&
      p6ProfilePatch.body.values.scroll.connection.budget.mode === 'advanced' &&
      p6ProfilePatch.body.values.scroll.connection.budget.shares.reserved === 25 &&
      p6ProfilePatch.body.values.scroll.connection.budget.shares.verbatim === 45 &&
      p6ProfilePatch.body.values.scroll.connection.budget.shares.compression === 20 &&
      p6ProfilePatch.body.values.scroll.connection.cache.prompt_cache_key === 'on' &&
      p6ProfilePatch.body.values.scroll.connection.cache.billing_mode === 'subscription' &&
      p6ProfilePatch.body.values.scroll.connection.cache.keepalive === 'off' &&
      p6ProfilePatch.body.values.scroll.connection.cache.override.profile === 'deepseek-disk',
  );
  check(
    'p6 PATCH /profile/config compression fields echo',
    p6ProfilePatch.status === 200 &&
      JSON.stringify(p6ProfilePatch.body.values.compression.engines) ===
        JSON.stringify([
          { id: 'browser', enabled: true },
          { id: 'server', enabled: false },
        ]) &&
      p6ProfilePatch.body.values.compression.use_server === false &&
      p6ProfilePatch.body.values.compression.server_profile === 'strong' &&
      p6ProfilePatch.body.values.compression.server_rate === 0.5 &&
      p6ProfilePatch.body.values.compression.keep_turns === 4 &&
      p6ProfilePatch.body.values.compression.min_chars === 200,
  );
  const p6PatchLoreMax = await request('PATCH', '/profile/config', {
    body: { expected_revision: p6Profile0.body.revision + 1, patch: { scroll: { lore: { percent: 81 } } } },
  });
  expectError('p6 PATCH /profile/config scroll.lore.percent out of range -> 400', p6PatchLoreMax, 400, 'validation');
  const p6PatchRateMax = await request('PATCH', '/profile/config', {
    body: { expected_revision: p6Profile0.body.revision + 1, patch: { compression: { server_rate: 1.5 } } },
  });
  expectError('p6 PATCH /profile/config compression.server_rate out of range -> 400', p6PatchRateMax, 400, 'validation');
  const p6PatchEnginesDup = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p6Profile0.body.revision + 1,
      patch: {
        compression: {
          engines: [
            { id: 'browser', enabled: true },
            { id: 'browser', enabled: false },
          ],
        },
      },
    },
  });
  expectError('p6 PATCH /profile/config compression.engines duplicate id -> 400', p6PatchEnginesDup, 400, 'validation');
  check(
    'p6 profile engines duplicate detail names the path',
    String(p6PatchEnginesDup.body.detail ?? '').includes('compression.engines') &&
      String(p6PatchEnginesDup.body.detail ?? '').includes('duplicate'),
  );
  const p6PatchEnginesUnknown = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p6Profile0.body.revision + 1,
      patch: { compression: { engines: [{ id: 'bogus', enabled: true }] } },
    },
  });
  expectError('p6 PATCH /profile/config compression.engines unknown id -> 400', p6PatchEnginesUnknown, 400, 'validation');
  const p6PatchUnknown = await request('PATCH', '/profile/config', {
    body: { expected_revision: p6Profile0.body.revision + 1, patch: { scroll: { nope: true } } },
  });
  expectError('p6 PATCH /profile/config unknown scroll key -> 400', p6PatchUnknown, 400, 'validation');
  const p6PatchBadCacheEnum = await request('PATCH', '/profile/config', {
    body: { expected_revision: p6Profile0.body.revision + 1, patch: { scroll: { connection: { cache: { billing_mode: 'nope' } } } } },
  });
  expectError('p6 PATCH /profile/config scroll.connection.cache.billing_mode bad enum -> 400', p6PatchBadCacheEnum, 400, 'validation');
  check(
    'p6 profile validation detail strings name offending paths',
    String(p6PatchLoreMax.body.detail ?? '').includes('scroll.lore.percent') &&
      String(p6PatchLoreMax.body.detail ?? '').includes('must be <= 80') &&
      String(p6PatchRateMax.body.detail ?? '').includes('compression.server_rate') &&
      String(p6PatchRateMax.body.detail ?? '').includes('must be <= 1') &&
      String(p6PatchUnknown.body.detail ?? '').includes('scroll.nope') &&
      String(p6PatchUnknown.body.detail ?? '').includes('unknown property'),
  );
  const p6ProfileAfterInvalid = await request('GET', '/profile/config');
  check(
    'p6 profile invalid patches leave revision and values unchanged',
    p6ProfileAfterInvalid.status === 200 &&
      p6ProfileAfterInvalid.body.revision === p6Profile0.body.revision + 1 &&
      p6ProfileAfterInvalid.body.values.compression.server_rate === 0.5 &&
      p6ProfileAfterInvalid.body.values.scroll.lore.percent === p6Profile0.body.values.scroll.lore.percent,
  );
  // Browser compression claim/write/release: enabled from the profile engines
  // patch above (browser on), settings echo the app compression.browser.*
  // policy, write lands through the CAS-shaped mock, release answers 204.
  const p6CompClaim = await request('POST', '/compression/claim', {
    body: { session_id: 'smoke-session' },
  });
  check(
    'p6 POST /compression/claim returns browser settings + empty claims',
    p6CompClaim.status === 200 &&
      p6CompClaim.body.enabled === true &&
      typeof p6CompClaim.body.settings.rate === 'number' &&
      typeof p6CompClaim.body.settings.model === 'string' &&
      typeof p6CompClaim.body.settings.quantize === 'string' &&
      Array.isArray(p6CompClaim.body.settings.force_tokens) &&
      typeof p6CompClaim.body.settings.drop_consecutive === 'boolean' &&
      Array.isArray(p6CompClaim.body.claims) &&
      p6CompClaim.body.claims.length === 0,
  );
  assertSchema('CompressionClaimResultSchema', p6CompClaim.body);
  const p6CompWrite = await request('POST', '/compression/write', {
    body: {
      chat_id: 'c1',
      turn_id: 't1',
      source: 'alpha beta gamma',
      text: 'alpha gamma',
      lease_token: 'tok-smoke',
      model: 'test/model',
    },
  });
  check(
    'p6 POST /compression/write returns written:true',
    p6CompWrite.status === 200 && p6CompWrite.body.written === true,
  );
  assertSchema('CompressionWriteResponseSchema', p6CompWrite.body);
  const p6CompRelease = await request('POST', '/compression/release', {
    body: { chat_id: 'c1', turn_id: 't1', lease_token: 'tok-smoke' },
  });
  check('p6 POST /compression/release answers 204 with no body', p6CompRelease.status === 204 && p6CompRelease.text === '');
  const p6CompClaimBlank = await request('POST', '/compression/claim', {
    body: { session_id: '   ' },
  });
  expectError('p6 POST /compression/claim blank session_id -> 400', p6CompClaimBlank, 400, 'validation');
  const p6CompClaimLong = await request('POST', '/compression/claim', {
    body: { session_id: 'x'.repeat(129) },
  });
  expectError('p6 POST /compression/claim oversized session_id -> 400', p6CompClaimLong, 400, 'validation');
  const p6ProfileServerFirst = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p6ProfileAfterInvalid.body.revision,
      patch: {
        compression: {
          engines: [
            { id: 'server', enabled: true },
            { id: 'browser', enabled: true },
          ],
          use_server: true,
        },
      },
    },
  });
  check('p6 PATCH /profile/config accepts server-first priority', p6ProfileServerFirst.status === 200);
  const p6CompClaimServerFirst = await request('POST', '/compression/claim', {
    body: { session_id: 'smoke-session' },
  });
  check(
    'p6 claim keeps the browser polling without claims while the server is first',
    p6CompClaimServerFirst.status === 200 &&
      p6CompClaimServerFirst.body.enabled === true &&
      p6CompClaimServerFirst.body.claims.length === 0,
  );
  const p6ProfileServerOff = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p6ProfileServerFirst.body.revision,
      patch: { compression: { use_server: false } },
    },
  });
  const p6CompClaimServerOff = await request('POST', '/compression/claim', {
    body: { session_id: 'smoke-session' },
  });
  const p6StatusServerOff = await request('GET', '/admin/status');
  check(
    'p6 use_server:false disables only the server engine (claim + status)',
    p6CompClaimServerOff.body.enabled === true &&
      p6StatusServerOff.body.compression.engines[0].enabled === false &&
      p6StatusServerOff.body.compression.engines[1].enabled === true,
  );
  const p6ProfileBrowserFirst = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p6ProfileServerOff.body.revision,
      patch: {
        compression: {
          engines: [
            { id: 'server', enabled: false },
            { id: 'browser', enabled: true },
          ],
        },
      },
    },
  });
  check('p6 PATCH /profile/config restores browser-first priority', p6ProfileBrowserFirst.status === 200);
  const p6CompClaimBrowserFirst = await request('POST', '/compression/claim', {
    body: { session_id: 'smoke-session' },
  });
  check(
    'p6 claim returns enabled:true after priority changes back to browser-first',
    p6CompClaimBrowserFirst.status === 200 && p6CompClaimBrowserFirst.body.enabled === true,
  );
  const p6ProfileDisableBrowser = await request('PATCH', '/profile/config', {
    body: {
      expected_revision: p6ProfileBrowserFirst.body.revision,
      patch: {
        compression: {
          engines: [
            { id: 'browser', enabled: false },
            { id: 'server', enabled: true },
          ],
        },
      },
    },
  });
  check(
    'p6 PATCH /profile/config disables the browser engine',
    p6ProfileDisableBrowser.status === 200 &&
      p6ProfileDisableBrowser.body.values.compression.engines[0].id === 'browser' &&
      p6ProfileDisableBrowser.body.values.compression.engines[0].enabled === false,
  );
  const p6CompClaimDisabled = await request('POST', '/compression/claim', {
    body: { session_id: 'smoke-session' },
  });
  check(
    'p6 POST /compression/claim answers enabled:false when browser engine is off',
    p6CompClaimDisabled.status === 200 &&
      p6CompClaimDisabled.body.enabled === false &&
      p6CompClaimDisabled.body.claims.length === 0,
  );
  mockState.profile = p6ProfileSnapshot;
  const p6ProfileRestored = await request('GET', '/profile/config');
  check(
    'p6 profile config restored to seeded values after UI flow checks',
    p6ProfileRestored.status === 200 &&
      p6ProfileRestored.body.revision === p6ProfileSnapshot.revision &&
      p6ProfileRestored.body.values.scroll.turn_grouping === p6ProfileSnapshot.values.scroll.turn_grouping &&
      p6ProfileRestored.body.values.compression.keep_turns === p6ProfileSnapshot.values.compression.keep_turns &&
      JSON.stringify(p6ProfileRestored.body.values.prompting.regex) ===
        JSON.stringify(p6ProfileSnapshot.values.prompting.regex),
  );

  // SillyTavern macro/probability mapping and greeting macro expansion.
  const stMacroCard = {
    name: 'Macro Mira',
    description: '{{Char}} scouts for {{user}}.',
    system_prompt: '{{original}} Play {{char}}.',
    first_mes: '{{char}} waves at {{user}}. {{random:a,b}}',
    character_book: {
      entries: [
        { comment: 'rare', keys: ['{{char}}', '{{user}}'], content: '{{char}} lore', probability: 40, insertion_order: 0 },
        { comment: 'never', keys: ['x'], content: 'n', probability: 0, insertion_order: 1 },
        { comment: 'chance', constant: true, content: 'c', probability: 25, insertion_order: 2 },
      ],
    },
  };
  const stMacroRaw = Buffer.from(JSON.stringify(stMacroCard), 'utf8');
  const stMacroPreview = await request('POST', '/library/sillytavern/preview', {
    rawBody: stMacroRaw,
    contentType: 'application/json',
  });
  const stMacroData = stMacroPreview.body.universe?.data;
  const stMacroLore = stMacroData?.lorebook ?? [];
  check(
    'SillyTavern macros map to native macros',
    stMacroData?.instructions?.[0]?.instructions === '{{self}} scouts for {{user}}.' &&
      stMacroData.instructions[1].instructions === 'Play {{self}}.' &&
      stMacroData.scenarios[0].greetings[0] === '{{universe}} waves at {{user}}. {{random:a,b}}' &&
      stMacroPreview.body.warnings.includes('{{original}} removed') &&
      stMacroPreview.body.warnings.includes('macro {{random}} is not supported; left as text'),
    JSON.stringify(stMacroPreview.body).slice(0, 600),
  );
  check(
    'SillyTavern lore probability maps only for constant entries',
    stMacroLore.length === 3 &&
      stMacroLore[0].spec.probability === undefined &&
      JSON.stringify(stMacroLore[0].spec.match.keyword.list) === '["{{self}}"]' &&
      stMacroLore[0].spec.description === '{{self}} lore' &&
      stMacroLore[1].spec.enabled === false &&
      stMacroLore[1].spec.probability === undefined &&
      stMacroLore[2].spec.probability === 25,
    JSON.stringify(stMacroLore),
  );
  const stMacroUserBook = await request('POST', '/library/sillytavern/preview?lorebook=user', {
    rawBody: stMacroRaw,
    contentType: 'application/json',
  });
  check(
    'SillyTavern user lorebook keywords use the card name',
    stMacroUserBook.body.lorebook?.entries?.[0]?.spec.match.keyword.list[0] === 'Macro Mira' &&
      stMacroUserBook.body.lorebook.entries[0].spec.description === '{{universe}} lore',
  );
  const stMacroImport = await request('POST', '/library/sillytavern/import', {
    rawBody: stMacroRaw,
    contentType: 'application/json',
  });
  const stMacroChat = await request('POST', '/chats', {
    body: {
      name: 'Macro Chat',
      universe_id: stMacroImport.body.results[0].id,
      scenario: 'default',
      connection_id: '',
      promptbook_refs: [],
      lorebook_refs: [],
      greeting_index: 0,
    },
  });
  const stMacroState = await request('GET', `/chats/${stMacroChat.body.chat.id}/state`);
  check(
    'chat create expands greeting macros in the row and keeps the authored snapshot',
    stMacroState.body.rows[0].text.startsWith('Macro Mira waves at ') &&
      stMacroState.body.rows[0].text.endsWith('{{random:a,b}}') &&
      stMacroState.body.settings.values.greetings[0].startsWith('{{universe}} waves'),
    JSON.stringify(stMacroState.body).slice(0, 600),
  );

  // Shared files: both roots FileInfo shape, streamed downloads, missing -> 404.
  const p6SharedPublic = await request('GET', '/shared-files?root=public');
  const p6SharedPublicEntry = p6SharedPublic.body?.files?.find((f) => f.name === 'starter-universe.json');
  check(
    'p6 GET /shared-files?root=public FileInfo shape',
    p6SharedPublic.status === 200 &&
      p6SharedPublicEntry &&
      typeof p6SharedPublicEntry.size === 'number' &&
      p6SharedPublicEntry.size > 0 &&
      typeof p6SharedPublicEntry.modified_at === 'number' &&
      p6SharedPublicEntry.modified_at > 0,
  );
  const p6SharedProfile = await request('GET', '/shared-files?root=profile');
  const p6SharedProfileEntry = p6SharedProfile.body?.files?.find((f) => f.name === 'my-quick-replies.json');
  check(
    'p6 GET /shared-files?root=profile FileInfo shape',
    p6SharedProfile.status === 200 &&
      p6SharedProfileEntry &&
      typeof p6SharedProfileEntry.size === 'number' &&
      p6SharedProfileEntry.size > 0 &&
      typeof p6SharedProfileEntry.modified_at === 'number' &&
      p6SharedProfileEntry.modified_at > 0,
  );
  const p6SharedDl = await request('GET', '/shared-files/starter-universe.json?root=public');
  check(
    'p6 GET /shared-files public download streams bytes + content type',
    p6SharedDl.status === 200 &&
      String(p6SharedDl.headers.get('content-type') ?? '').includes('application/json') &&
      String(p6SharedDl.headers.get('cache-control') ?? '').includes('no-store') &&
      Number.parseInt(String(p6SharedDl.headers.get('content-length') ?? '-1'), 10) === p6SharedPublicEntry.size &&
      Buffer.byteLength(p6SharedDl.text, 'utf8') === p6SharedPublicEntry.size &&
      p6SharedDl.text.startsWith('{'),
  );
  const p6SharedProfileDl = await request('GET', '/shared-files/my-quick-replies.json?root=profile');
  check(
    'p6 GET /shared-files profile download streams profile fixture bytes',
    p6SharedProfileDl.status === 200 &&
      String(p6SharedProfileDl.headers.get('content-type') ?? '').includes('application/json') &&
      Buffer.byteLength(p6SharedProfileDl.text, 'utf8') === p6SharedProfileEntry.size &&
      JSON.parse(p6SharedProfileDl.text).items[0].name === 'Greeting',
  );
  const p6SharedMissing = await request('GET', '/shared-files/missing-p6.json?root=public');
  expectError('p6 GET missing shared file -> 404', p6SharedMissing, 404, 'not_found');

  // System config: GET shape, bounds rejection, stale current shape, restart flag + reason; restore.
  const p6Sys0 = await request('GET', '/admin/system-config');
  check(
    'p6 GET /admin/system-config shape',
    p6Sys0.status === 200 &&
      typeof p6Sys0.body.revision === 'number' &&
      p6Sys0.body.values &&
      typeof p6Sys0.body.values === 'object' &&
      !Array.isArray(p6Sys0.body.values),
  );
  const p6SysBadMax = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: p6Sys0.body.revision, patch: { http: { max_body_bytes: 0 } } },
  });
  expectError('p6 PATCH /admin/system-config max_body_bytes 0 -> 400', p6SysBadMax, 400, 'validation');
  check(
    'p6 system config invalid numeric detail names max_body_bytes',
    String(p6SysBadMax.body.detail ?? '').includes('http.max_body_bytes'),
  );
  const p6SysStale = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: p6Sys0.body.revision + 5, patch: { server: { listen: '127.0.0.1:8799' } } },
  });
  expectError('p6 PATCH /admin/system-config stale revision -> 409 with current', p6SysStale, 409, 'conflict');
  check(
    'p6 system config conflict current carries values/revision/updated_at',
    p6SysStale.body.current &&
      typeof p6SysStale.body.current.revision === 'number' &&
      p6SysStale.body.current.revision === p6Sys0.body.revision &&
      typeof p6SysStale.body.current.updated_at === 'number' &&
      p6SysStale.body.current.values &&
      typeof p6SysStale.body.current.values === 'object',
  );
  const p6SysUnchanged = await request('GET', '/admin/system-config');
  check(
    'p6 system config failed patches leave revision unchanged',
    p6SysUnchanged.status === 200 && p6SysUnchanged.body.revision === p6Sys0.body.revision,
  );
  const p6SysPatch = await request('PATCH', '/admin/system-config', {
    body: { expected_revision: p6Sys0.body.revision, patch: { server: { listen: '127.0.0.1:8799' } } },
  });
  check(
    'p6 PATCH /admin/system-config listen change requires restart',
    p6SysPatch.status === 200 &&
      p6SysPatch.body.revision === p6Sys0.body.revision + 1 &&
      p6SysPatch.body.values.server.listen === '127.0.0.1:8799' &&
      p6SysPatch.body.restart_required === true,
  );
  const p6StatusAfterPatch = await request('GET', '/admin/status');
  check(
    'p6 admin status reports listen restart reason after config change',
    p6StatusAfterPatch.status === 200 &&
      p6StatusAfterPatch.body.restart_required === true &&
      p6StatusAfterPatch.body.restart_reasons.includes('listen') &&
      p6StatusAfterPatch.body.listen !== '127.0.0.1:8799',
  );
  const p6Relisten = await request('POST', '/admin/relisten', { body: {} });
  check(
    'p6 POST /admin/relisten accepts with ops response shape',
    p6Relisten.status === 200 && p6Relisten.body.accepted === true,
  );
  assertSchema('AdminOpsAcceptedResponseSchema', p6Relisten.body, 'p6 relisten');
  const p6StatusMoved = await request('GET', '/admin/status');
  check(
    'p6 relisten uses the saved address without a restart',
    p6StatusMoved.body.listen === '127.0.0.1:8799' && !p6StatusMoved.body.restart_reasons.includes('listen'),
  );
  mockState.systemConfig = p6SysSnapshot;
  const p6SysRestored = await request('GET', '/admin/system-config');
  check(
    'p6 system config restored to seeded values',
    p6SysRestored.status === 200 &&
      p6SysRestored.body.revision === p6SysSnapshot.revision &&
      JSON.stringify(p6SysRestored.body.values) === JSON.stringify(p6SysSnapshot.values),
  );

  // Backups: list membership after create/delete + manifest detail shape (stage/pending in 11).
  const p6BackupCreate = await request('POST', '/admin/backups', { body: {} });
  const p6BackupName = p6BackupCreate.body?.backup?.name ?? '';
  const p6BackupList1 = await request('GET', '/admin/backups');
  check(
    'p6 created backup appears in backup list summary',
    p6BackupCreate.status === 200 &&
      p6BackupName !== '' &&
      p6BackupCreate.body.backup.bytes > 0 &&
      p6BackupList1.status === 200 &&
      p6BackupList1.body.backups.some((b) => b.name === p6BackupName && !('manifest' in b)),
  );
  const p6BackupDetail = await request('GET', `/admin/backups/${p6BackupName}`);
  check(
    'p6 backup detail manifest lists files with sha256/size',
    p6BackupDetail.status === 200 &&
      p6BackupDetail.body.backup.name === p6BackupName &&
      p6BackupDetail.body.manifest.format === 'chronicles-decree-backup' &&
      p6BackupDetail.body.manifest.version === 2 &&
      Array.isArray(p6BackupDetail.body.manifest.files) &&
      p6BackupDetail.body.manifest.files.every(
        (f) =>
          typeof f.path === 'string' &&
          /^[a-f0-9]{64}$/.test(f.sha256) &&
          Number.isInteger(f.size) &&
          f.size > 0,
      ),
  );
  const p6BackupDelete = await request('DELETE', `/admin/backups/${p6BackupName}`, { body: {} });
  const p6BackupList2 = await request('GET', '/admin/backups');
  check(
    'p6 deleted backup leaves backup list and keeps seeded backup',
    p6BackupDelete.status === 200 &&
      p6BackupList2.status === 200 &&
      !p6BackupList2.body.backups.some((b) => b.name === p6BackupName) &&
      p6BackupList2.body.backups.some((b) => b.name === 'backup-20261201-090000'),
  );
  const p6PendingClean = await request('GET', '/admin/backups/pending');
  check('p6 backup pending state stays clear for tail', p6PendingClean.status === 200 && p6PendingClean.body.pending === false);

  // Accounts/invitations uncovered guards: activation needs password, invitation accept
  // needs password, self-role/self-delete guard messages.
  const p6PendingCreate = await request('POST', '/admin/accounts', {
    body: { username: 'p6-pending', is_admin: false, invite: true },
  });
  const p6PendingId = p6PendingCreate.body?.account?.id ?? '';
  check(
    'p6 pending-invite account created inactive passwordless',
    p6PendingCreate.status === 200 &&
      p6PendingId !== '' &&
      p6PendingCreate.body.account.active === false &&
      p6PendingCreate.body.account.has_password === false &&
      p6PendingCreate.body.account.revision === 1,
  );
  const p6InviteCreate = await request('POST', `/admin/accounts/${p6PendingId}/invitations`, { body: {} });
  check(
    'p6 invitation for pending account returns token + expires_at',
    p6InviteCreate.status === 200 &&
      typeof p6InviteCreate.body.token === 'string' &&
      typeof p6InviteCreate.body.expires_at === 'number' &&
      p6InviteCreate.body.expires_at > Date.now(),
  );
  const p6ActivateNoPw = await request('PATCH', `/admin/accounts/${p6PendingId}`, {
    body: { expected_revision: 1, active: true },
  });
  expectError('p6 PATCH pending account active without password -> 409', p6ActivateNoPw, 409, 'conflict');
  check(
    'p6 activation guard message states password required',
    typeof p6ActivateNoPw.body.error === 'string' && p6ActivateNoPw.body.error.includes('password before activation'),
  );
  const p6AcceptNoPw = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: p6InviteCreate.body.token, password: '' },
  });
  expectError('p6 POST /invitations/accept blank password -> 400', p6AcceptNoPw, 400, 'validation');
  check(
    'p6 invitation accept validation error/detail match server password rule',
    p6AcceptNoPw.body.error === 'password must be at least 8 characters' && p6AcceptNoPw.body.detail === 'password',
  );
  const p6PendingDelete = await request('DELETE', `/admin/accounts/${p6PendingId}`, {
    body: { expected_revision: 1 },
  });
  check('p6 cleanup deletes pending invite account', p6PendingDelete.status === 200);
  const p6SelfRole = await request('PATCH', `/admin/accounts/${p6AdminId}`, {
    body: { expected_revision: p6AdminRevision, is_admin: false },
  });
  expectError('p6 PATCH own admin role guard -> 409', p6SelfRole, 409, 'conflict');
  const p6SelfActive = await request('PATCH', `/admin/accounts/${p6AdminId}`, {
    body: { expected_revision: p6AdminRevision, active: false },
  });
  expectError('p6 PATCH own active guard -> 409', p6SelfActive, 409, 'conflict');
  const p6SelfDelete = await request('DELETE', `/admin/accounts/${p6AdminId}`, {
    body: { expected_revision: p6AdminRevision },
  });
  expectError('p6 DELETE own account guard -> 409', p6SelfDelete, 409, 'conflict');
  check(
    'p6 self account guard messages are actionable',
    String(p6SelfRole.body.error ?? '').includes('cannot change your own admin status') &&
      String(p6SelfActive.body.error ?? '').includes('cannot change your own active status') &&
      String(p6SelfDelete.body.error ?? '').includes('cannot delete your own account'),
  );

  // Audit list: with/without filters, newest-first ordering, invalid limit.
  const p6AuditAll = await request('GET', '/admin/audit');
  check(
    'p6 GET /admin/audit without filter returns newest-first event shapes',
    p6AuditAll.status === 200 &&
      p6AuditAll.body.events.length > 0 &&
      p6AuditAll.body.events.every(
        (ev, i, list) =>
          typeof ev.id === 'string' &&
          typeof ev.account_id === 'string' &&
          typeof ev.event === 'string' &&
          ev.detail !== null &&
          typeof ev.detail === 'object' &&
          typeof ev.created_at === 'number' &&
          (i === 0 || list[i - 1].created_at >= ev.created_at),
      ),
  );
  const p6AuditAdmin = await request('GET', `/admin/audit?account_id=${p6AdminId}&limit=25`);
  check(
    'p6 GET /admin/audit account_id filter scopes and orders events',
    p6AuditAdmin.status === 200 &&
      p6AuditAdmin.body.events.length > 0 &&
      p6AuditAdmin.body.events.length <= 25 &&
      p6AuditAdmin.body.events.every((ev) => ev.account_id === p6AdminId) &&
      p6AuditAdmin.body.events[0].created_at >=
        p6AuditAdmin.body.events[p6AuditAdmin.body.events.length - 1].created_at,
  );
  const p6AuditNone = await request('GET', '/admin/audit?account_id=missing-p6-account&limit=10');
  check(
    'p6 GET /admin/audit unknown account filter returns empty list',
    p6AuditNone.status === 200 && p6AuditNone.body.events.length === 0,
  );
  const p6AuditBadLimit = await request('GET', '/admin/audit?limit=abc');
  expectError('p6 GET /admin/audit non-numeric limit -> 400', p6AuditBadLimit, 400, 'validation');

  // Companion control uncovered action: restart response shape; restore control snapshot.
  const p6CompanionRestart = await request('POST', '/admin/companion/restart', { body: {} });
  check(
    'p6 POST /admin/companion/restart returns running status shape',
    p6CompanionRestart.status === 200 &&
      p6CompanionRestart.body.status.running === true &&
      p6CompanionRestart.body.status.ready === true &&
      p6CompanionRestart.body.status.state === 'running' &&
      p6CompanionRestart.body.status.restarts >= 1,
  );
  mockState.syscontrol = p6SyscontrolSnapshot;
  const p6StatusClean = await request('GET', '/admin/status');
  check(
    'p6 syscontrol state restored for tail',
    p6StatusClean.status === 200 &&
      p6StatusClean.body.restart_required === false &&
      p6StatusClean.body.restart_reasons.length === 0 &&
      p6StatusClean.body.companion.state === 'stopped' &&
      !('pending_restore' in p6StatusClean.body),
  );

  // Unknown route / method envelopes
  const unknownRoute = await request('GET', '/chats/c1/not-a-route');
  expectError('unknown API path -> 404 JSON envelope', unknownRoute, 404, 'not_found');
  const wrongMethod = await request('DELETE', '/capabilities', { body: {} });
  check('known path wrong method -> 405 with Allow', wrongMethod.status === 405 && String(wrongMethod.headers.get('allow') ?? '').includes('GET'), `status=${wrongMethod.status} allow=${wrongMethod.headers.get('allow')}`);
  assertSchema('ErrorEnvelopeSchema', wrongMethod.body, '405');

  // Mock-only control endpoints (dev mock only; never in the route contract) -
  check(
    'mock-only /__mock control routes absent from contract route table and handlers',
    !routeTable.some((entry) => String(entry.path ?? '').startsWith('/__mock')) &&
      !registeredRouteIds().some((id) => id.includes('__mock')),
  );
  const resetCtl = await request('POST', '/__mock/reset', { sendAuth: false });
  check(
    'POST /__mock/reset restores seeded state baseline',
    resetCtl.status === 200 &&
      resetCtl.body?.ok === true &&
      Object.keys(mockState.chats).sort().join(',') === 'c1,c2,c3' &&
      Object.keys(mockState.actions).length === 0 &&
      Object.keys(mockState.jobs).length === 0,
  );
  const controlJar = new Map();
  const controlLogin = await request('POST', '/auth/login', {
    jar: controlJar,
    sendAuth: false,
    body: { username: 'admin', password: 'admin' },
  });
  check('mock reset clears sessions; fresh login succeeds', controlLogin.status === 200);
  const badHoldCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { hold: true, afterChunks: 0 },
  });
  check(
    'POST /__mock/stream rejects invalid afterChunks',
    badHoldCtl.status === 400 && badHoldCtl.body?.code === 'validation',
  );
  const holdCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { hold: true, afterChunks: 1 },
  });
  check(
    'POST /__mock/stream enables held stream',
    holdCtl.status === 200 && holdCtl.body?.ok === true && holdCtl.body.hold === true && holdCtl.body.afterChunks === 1,
  );
  const heldSend = await fetchSse('/chats/c1/actions', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'smoke-held-stream-1' },
    body: { type: 'send', payload: { text: 'Held stream smoke message' } },
    jar: controlJar,
  });
  const heldFrames = [];
  for (;;) {
    const frame = await heldSend.reader.next(5000);
    if (!frame) break;
    heldFrames.push(frame);
    if (frame.event === 'delta') break;
  }
  const heldStart = heldFrames.find((f) => f.event === 'start');
  const heldJobId = heldStart?.data?.job_id ?? '';
  check(
    'held stream emits partial delta then parks before completion',
    heldJobId !== '' &&
      heldFrames.some((f) => f.event === 'delta') &&
      !heldFrames.some((f) => ['job_done', 'cancelled', 'error'].includes(f.event)),
  );
  const heldState = await request('GET', '/__mock/state', { sendAuth: false });
  check(
    'GET /__mock/state reports parked job provisional text',
    heldState.status === 200 &&
      heldState.body?.ok === true &&
      heldState.body.hold === true &&
      Array.isArray(heldState.body.parkedJobs) &&
      heldState.body.parkedJobs.includes(heldJobId) &&
      heldState.body.jobs.some(
        (job) =>
          job.id === heldJobId &&
          job.state === 'running' &&
          typeof job.provisional === 'string' &&
          job.provisional.length > 0,
      ),
  );
  const releaseCtl = await request('POST', '/__mock/stream', {
    sendAuth: false,
    body: { release: true },
  });
  check(
    'POST /__mock/stream releases parked stream',
    releaseCtl.status === 200 && releaseCtl.body?.ok === true && releaseCtl.body.hold === false,
  );
  for (;;) {
    const frame = await heldSend.reader.next(6000);
    if (!frame) break;
    heldFrames.push(frame);
    if (['job_done', 'cancelled', 'error'].includes(frame.event)) break;
  }
  assertEventSequence('held stream released', heldFrames);
  check(
    'held stream release completes with assistant commit after partial',
    heldFrames.some(
      (f) => f.event === 'commit' && (f.data.rows ?? []).some((r) => r.role === 'assistant'),
    ) && heldFrames[heldFrames.length - 1].event === 'job_done',
  );

  // 13. Auth/account mock parity (server authority) ---------------
  const parityJar = new Map();
  const parityLogin = await request('POST', '/auth/login', {
    jar: parityJar,
    body: { username: 'admin', password: 'admin' },
  });
  check(
    'parity: admin login ok',
    parityLogin.status === 200 && parityLogin.body.account.id === 'u1' && parityJar.has('cd_access'),
  );
  const loginCookieWire = rawSetCookieList(parityLogin).join('\n');
  check(
    'parity: session cookie wire HttpOnly/SameSite=Lax/Path=/ (Secure absent on dev HTTP)',
    ['cd_access=', 'cd_refresh=', 'cd_device='].every((name) => loginCookieWire.includes(name)) &&
      !/;\s*Secure/i.test(loginCookieWire) &&
      (loginCookieWire.match(/HttpOnly/gi) ?? []).length >= 3 &&
      (loginCookieWire.match(/SameSite=Lax/gi) ?? []).length >= 3 &&
      (loginCookieWire.match(/Path=\//g) ?? []).length >= 3 &&
      /Expires=/i.test(loginCookieWire),
    loginCookieWire.slice(0, 300),
  );
  const loginAudit = await request('GET', '/admin/audit?limit=5', { jar: parityJar });
  const loginEv = loginAudit.body?.events?.find((ev) => ev.event === 'login');
  check(
    'parity: login audit detail carries family_id + ip_prefix',
    loginAudit.status === 200 &&
      loginEv &&
      loginEv.account_id === 'u1' &&
      typeof loginEv.detail.family_id === 'string' &&
      loginEv.detail.ip_prefix === '127.0.0.0/24' &&
      Object.keys(loginEv.detail).sort().join(',') === 'family_id,ip_prefix',
  );
  const failedLogin = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 'ghost-user', password: 'wrong' },
  });
  expectError('parity: failed login -> 401', failedLogin, 401, 'unauthorized');
  const failedAudit = await request('GET', '/admin/audit?limit=5', { jar: parityJar });
  const failedEv = failedAudit.body?.events?.find((ev) => ev.event === 'login_failed');
  check(
    'parity: login_failed audit detail is reason + ip_prefix only (no username)',
    failedAudit.status === 200 &&
      failedEv &&
      failedEv.account_id === '' &&
      failedEv.detail.reason === 'invalid_credentials' &&
      failedEv.detail.ip_prefix === '127.0.0.0/24' &&
      !('username' in failedEv.detail) &&
      Object.keys(failedEv.detail).sort().join(',') === 'ip_prefix,reason',
  );
  const zeroLogin = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 'admin' },
  });
  expectError('parity: login omitted password decodes zero -> 401 (not 400)', zeroLogin, 401, 'unauthorized');
  const unknownDetail = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 'admin', password: 'admin', extra: 1 },
  });
  expectError('parity: unknown field -> 400', unknownDetail, 400, 'validation');
  check(
    'parity: unknown field detail is Go-style',
    unknownDetail.body.detail === 'json: unknown field "extra"',
    String(unknownDetail.body.detail),
  );
  const wrongType = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 1, password: 'admin' },
  });
  expectError('parity: wrong field type -> 400', wrongType, 400, 'validation');
  check(
    'parity: wrong type detail is Go-style',
    wrongType.body.detail === 'json: cannot unmarshal number into Go struct field LoginRequest.username of type string',
    String(wrongType.body.detail),
  );
  const nonObject = await request('POST', '/auth/login', {
    jar: new Map(),
    rawBody: '[]',
    contentType: 'application/json',
  });
  expectError('parity: non-object body -> 400', nonObject, 400, 'validation');
  check('parity: non-object detail', nonObject.body.detail === 'request body must be a JSON object');
  const trailingJson = await request('POST', '/auth/login', {
    jar: new Map(),
    rawBody: '{"username":"admin","password":"admin"} trailing',
    contentType: 'application/json',
  });
  expectError('parity: trailing JSON data -> 400', trailingJson, 400, 'validation');
  check('parity: trailing data detail is Go-style', trailingJson.body.detail === 'unexpected trailing data');
  const eofJson = await request('POST', '/auth/login', {
    jar: new Map(),
    rawBody: '{"username":',
    contentType: 'application/json',
  });
  expectError('parity: truncated JSON -> 400', eofJson, 400, 'validation');
  check('parity: truncated JSON detail is Go-style', eofJson.body.detail === 'unexpected EOF');
  const emptyBody = await request('POST', '/auth/login', { jar: new Map() });
  expectError('parity: empty required body -> 400', emptyBody, 400, 'validation');
  check(
    'parity: empty body error matches server (no detail)',
    emptyBody.body.error === 'request body is required' && !('detail' in emptyBody.body),
  );

  // Zero-value admin create/patch/delete + username/password validation
  const noAdminCreate = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'parity-no-admin', password: 'somepass1' },
  });
  check(
    'parity: admin create omitted is_admin decodes false -> 200',
    noAdminCreate.status === 200 &&
      noAdminCreate.body.account.is_admin === false &&
      noAdminCreate.body.account.username === 'parity-no-admin',
  );
  const noAdminId = noAdminCreate.body.account.id;
  const patchNoRev = await request('PATCH', `/admin/accounts/${noAdminId}`, {
    jar: parityJar,
    body: { username: 'parity-no-admin-2' },
  });
  expectError('parity: PATCH omitted expected_revision -> 409 conflict', patchNoRev, 409, 'conflict');
  check(
    'parity: PATCH zero revision conflict message/current',
    patchNoRev.body.error === 'account was modified' && patchNoRev.body.current?.id === noAdminId,
  );
  const deleteNoRev = await request('DELETE', `/admin/accounts/${noAdminId}`, {
    jar: parityJar,
    body: {},
  });
  expectError('parity: DELETE omitted expected_revision -> 409 conflict', deleteNoRev, 409, 'conflict');
  check(
    'parity: DELETE zero revision conflict message/current',
    deleteNoRev.body.error === 'account was modified' && deleteNoRev.body.current?.id === noAdminId,
  );
  const cleanupNoAdmin = await request('DELETE', `/admin/accounts/${noAdminId}`, {
    jar: parityJar,
    body: { expected_revision: 1 },
  });
  check('parity: cleanup no-admin account', cleanupNoAdmin.status === 200);

  const patchMutexMissing = await request('PATCH', '/admin/accounts/missing-account-id', {
    jar: parityJar,
    body: { clear_password: true, password: 'newpass123' },
  });
  const patchBadNameMissing = await request('PATCH', '/admin/accounts/missing-account-id', {
    jar: parityJar,
    body: { expected_revision: 1, username: 'bad\u0001' },
  });
  check(
    'parity: admin PATCH validates body before target lookup -> 400 (not 404)',
    patchMutexMissing.status === 400 &&
      patchMutexMissing.body.error === 'clear_password is mutually exclusive with password' &&
      patchMutexMissing.body.detail === 'clear_password' &&
      patchBadNameMissing.status === 400 &&
      patchBadNameMissing.body.error === 'username contains invalid characters' &&
      patchBadNameMissing.body.detail === 'username',
  );

  const unicodeName = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: '  Zoë Temp  ', password: 'somepass1' },
  });
  check(
    'parity: username allows spaces/Unicode (trim + lowercase)',
    unicodeName.status === 200 && unicodeName.body.account.username === 'zoë temp',
  );
  const unicodeNameId = unicodeName.body.account.id;
  const tooLongName = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'a'.repeat(129), password: 'somepass1' },
  });
  check(
    'parity: username >128 -> 400 username is too long/detail username',
    tooLongName.status === 400 &&
      tooLongName.body.error === 'username is too long' &&
      tooLongName.body.detail === 'username',
  );
  const unicodeByteLong = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'é'.repeat(65), password: 'somepass1' },
  });
  check(
    'parity: username 128-byte Go len limit counts UTF-8 bytes',
    unicodeByteLong.status === 400 && unicodeByteLong.body.error === 'username is too long',
  );
  const controlName = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'bad\u007fname', password: 'somepass1' },
  });
  check(
    'parity: username control char -> 400 contains invalid characters',
    controlName.status === 400 &&
      controlName.body.error === 'username contains invalid characters' &&
      controlName.body.detail === 'username',
  );
  const emptyName = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: '   ', password: 'somepass1' },
  });
  check(
    'parity: username blank -> 400 username is required/detail username',
    emptyName.status === 400 &&
      emptyName.body.error === 'username is required' &&
      emptyName.body.detail === 'username',
  );
  const sevenEmojiPw = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'parity-emoji-short', password: '😀'.repeat(7) },
  });
  check(
    'parity: 7-emoji password fails rune min -> 400 password message/detail',
    sevenEmojiPw.status === 400 &&
      sevenEmojiPw.body.error === 'password must be at least 8 characters' &&
      sevenEmojiPw.body.detail === 'password',
  );
  const eightEmojiPw = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'parity-emoji-eight', password: '😀'.repeat(8) },
  });
  check(
    'parity: 8-emoji password passes rune min -> 200',
    eightEmojiPw.status === 200 && eightEmojiPw.body.account.username === 'parity-emoji-eight',
  );
  const eightEmojiId = eightEmojiPw.body.account.id;
  const delUnicodeName = await request('DELETE', `/admin/accounts/${unicodeNameId}`, {
    jar: parityJar,
    body: { expected_revision: 1 },
  });
  const delEmoji = await request('DELETE', `/admin/accounts/${eightEmojiId}`, {
    jar: parityJar,
    body: { expected_revision: 1 },
  });
  check('parity: cleanup validation accounts', delUnicodeName.status === 200 && delEmoji.status === 200);

  // Duplicate-username conflict runs after clear-password/last-admin guards
  const dupAfterClear = await request('PATCH', '/admin/accounts/u1', {
    jar: parityJar,
    body: { expected_revision: 1, clear_password: true, username: 'guest' },
  });
  check(
    'parity: admin PATCH duplicate-username conflict after clear-password guard',
    dupAfterClear.status === 409 &&
      dupAfterClear.body.error === 'remove all other users before clearing the password',
    dupAfterClear.text,
  );

  // Temp user for step-up / change-password / clear-password matrices
  const parityUserCreate = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'parity-user', is_admin: false, password: 'paritypass1' },
  });
  check(
    'parity: create temp user ok',
    parityUserCreate.status === 200 && typeof parityUserCreate.body.account.id === 'string',
  );
  const parityUserId = parityUserCreate.body.account.id;
  const pJar = new Map();
  const pLogin = await request('POST', '/auth/login', {
    jar: pJar,
    body: { username: 'parity-user', password: 'paritypass1' },
  });
  check('parity: temp user login ok', pLogin.status === 200 && pJar.has('cd_access'));
  const pSessions = await request('GET', '/account/sessions', { jar: pJar });
  const pCurrent = pSessions.body?.sessions?.find((s) => s.current);
  check(
    'parity: session step_up_at set at creation',
    pSessions.status === 200 &&
      pCurrent &&
      pCurrent.step_up_at > 0 &&
      pCurrent.step_up_at === pCurrent.created_at,
  );

  const stepKey = `step_up|${parityUserId}|127.0.0.1`;
  const zeroStep = await request('POST', '/auth/step-up', { jar: pJar, body: {} });
  expectError('parity: step-up {} decodes zero password -> 401 invalid password', zeroStep, 401, 'unauthorized');
  check('parity: step-up zero password message', zeroStep.body.error === 'invalid password');
  mockState.authThrottle.delete(stepKey);
  const stepFailures = [];
  for (let i = 0; i < 5; i += 1) {
    stepFailures.push(await request('POST', '/auth/step-up', { jar: pJar, body: { password: 'wrong-pass' } }));
  }
  check(
    'parity: 5 wrong step-up attempts -> 401 invalid password each',
    stepFailures.every((r) => r.status === 401 && r.body.error === 'invalid password'),
  );
  const stepThrottled = await request('POST', '/auth/step-up', {
    jar: pJar,
    body: { password: 'paritypass1' },
  });
  expectError('parity: step-up 6th correct attempt -> 429 throttled', stepThrottled, 429, 'throttled');
  check(
    'parity: step-up 429 body/header shape + lockout key',
    stepThrottled.body.error === 'too many attempts; try again later' &&
      Number.isInteger(stepThrottled.body.retry_after) &&
      stepThrottled.body.retry_after >= 1 &&
      stepThrottled.body.retry_after <= 900 &&
      String(stepThrottled.headers.get('retry-after')) === String(stepThrottled.body.retry_after) &&
      Boolean(mockState.authThrottle.get(stepKey)),
    stepThrottled.text,
  );
  mockState.authThrottle.delete(stepKey);
  for (let i = 0; i < 4; i += 1) {
    await request('POST', '/auth/step-up', { jar: pJar, body: { password: 'wrong-pass' } });
  }
  const stepSuccess = await request('POST', '/auth/step-up', {
    jar: pJar,
    body: { password: 'paritypass1' },
  });
  check(
    'parity: step-up success resets throttle key',
    stepSuccess.status === 200 &&
      stepSuccess.body.step_up === true &&
      !mockState.authThrottle.has(stepKey),
  );
  // Step-up account-state error before Allow (unless waived): passwordless non-sole account
  // returns 401 even while the throttle key is locked.
  const parityAccount = mockState.accounts.find((a) => a.id === parityUserId);
  const savedParityPassword = parityAccount.password;
  parityAccount.password = '';
  parityAccount.has_password = false;
  mockState.authThrottle.set(stepKey, {
    attempts: 0,
    windowStart: 0,
    lockedUntil: Date.now() + 60000,
  });
  const noPwStep = await request('POST', '/auth/step-up', { jar: pJar, body: {} });
  check(
    'parity: step-up account-state error precedes throttle Allow',
    noPwStep.status === 401 && noPwStep.body.error === 'account has no password',
  );
  parityAccount.password = savedParityPassword;
  parityAccount.has_password = true;
  mockState.authThrottle.delete(stepKey);

  const changeKey = `change_password|${parityUserId}|127.0.0.1`;
  const zeroChange = await request('POST', '/account/password', {
    jar: pJar,
    body: { new_password: 'newpass123' },
  });
  expectError('parity: change {new_password} decodes zero current -> 401', zeroChange, 401, 'unauthorized');
  check('parity: change zero current message', zeroChange.body.error === 'current password is incorrect');
  mockState.authThrottle.delete(changeKey);
  const changeWrongs = [];
  for (let i = 0; i < 5; i += 1) {
    changeWrongs.push(
      await request('POST', '/account/password', {
        jar: pJar,
        body: { current_password: 'wrong-current', new_password: 'newpass123' },
      }),
    );
  }
  check(
    'parity: 5 wrong-current change attempts -> 401 each',
    changeWrongs.every((r) => r.status === 401 && r.body.error === 'current password is incorrect'),
  );
  const changeLockedShort = await request('POST', '/account/password', {
    jar: pJar,
    body: { current_password: 'paritypass1', new_password: 'short' },
  });
  expectError('parity: change Allow precedes new-password validation -> 429', changeLockedShort, 429, 'throttled');
  check(
    'parity: change throttle key + retry_after/Retry-After',
    Boolean(mockState.authThrottle.get(changeKey)) &&
      Number.isInteger(changeLockedShort.body.retry_after) &&
      changeLockedShort.body.retry_after >= 1 &&
      String(changeLockedShort.headers.get('retry-after')) === String(changeLockedShort.body.retry_after),
  );
  mockState.authThrottle.delete(changeKey);
  for (let i = 0; i < 4; i += 1) {
    await request('POST', '/account/password', {
      jar: pJar,
      body: { current_password: 'wrong-current', new_password: 'newpass123' },
    });
  }
  const changeEntryAfterFour = mockState.authThrottle.get(changeKey);
  const changeShortNew = await request('POST', '/account/password', {
    jar: pJar,
    body: { current_password: 'paritypass1', new_password: 'short' },
  });
  check(
    'parity: short new password 400 message/detail and not counted toward throttle',
    changeShortNew.status === 400 &&
      changeShortNew.body.error === 'password must be at least 8 characters' &&
      changeShortNew.body.detail === 'password' &&
      changeEntryAfterFour &&
      changeEntryAfterFour.attempts === 4 &&
      mockState.authThrottle.get(changeKey)?.attempts === 4,
  );
  const changeOk = await request('POST', '/account/password', {
    jar: pJar,
    body: { current_password: 'paritypass1', new_password: 'paritypass2' },
  });
  check(
    'parity: change success resets throttle counter',
    changeOk.status === 200 &&
      Object.keys(changeOk.body).length === 0 &&
      pJar.size === 0 &&
      !mockState.authThrottle.has(changeKey),
  );
  const pJar2 = new Map();
  const pLogin2 = await request('POST', '/auth/login', {
    jar: pJar2,
    body: { username: 'parity-user', password: 'paritypass2' },
  });
  check('parity: login with changed temp password ok', pLogin2.status === 200 && pJar2.has('cd_access'));

  // Clear-password guards precede Allow; inactive guard
  const clearKey = `clear_password|${parityUserId}|127.0.0.1`;
  const clearGuardRes = [];
  for (let i = 0; i < 3; i += 1) {
    clearGuardRes.push(
      await request('POST', '/account/password/clear', {
        jar: pJar2,
        body: { current_password: 'whatever' },
      }),
    );
  }
  check(
    'parity: clear guards precede throttle Allow (409 each, no counter key)',
    clearGuardRes.every(
      (r) => r.status === 409 && r.body.error === 'remove all other users before clearing the password',
    ) && !mockState.authThrottle.has(clearKey),
    clearGuardRes[0]?.text,
  );
  parityAccount.active = false;
  const clearInactive = await request('POST', '/account/password/clear', {
    jar: pJar2,
    body: { current_password: 'whatever' },
  });
  parityAccount.active = true;
  check(
    'parity: self clear-password inactive account -> 403 account is inactive',
    clearInactive.status === 403 && clearInactive.body.error === 'account is inactive',
  );

  // Invitation acceptance ordering, token trim, counting, audit detail
  const acceptEmpty = await request('POST', '/invitations/accept', { jar: new Map(), body: {} });
  expectError('parity: accept {} -> 401 invalid/expired (not 400)', acceptEmpty, 401, 'unauthorized');
  check('parity: accept {} message', acceptEmpty.body.error === 'invitation is invalid or expired');
  const invCreateAcc = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'parity-invitee', is_admin: false, invite: true },
  });
  const invAccId = invCreateAcc.body?.account?.id ?? '';
  const invTokenRes = await request('POST', `/admin/accounts/${invAccId}/invitations`, {
    jar: parityJar,
    body: {},
  });
  const invToken = invTokenRes.body?.token ?? '';
  check(
    'parity: invited account + invitation token issued',
    invCreateAcc.status === 200 && invAccId !== '' && invTokenRes.status === 200 && invToken.length > 0,
  );
  const paddedAccept = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: ` ${invToken} `, password: 'invitepass1' },
  });
  expectError('parity: padded invite token not trimmed -> 401', paddedAccept, 401, 'unauthorized');
  const invShortPw = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: invToken, password: 'short' },
  });
  check(
    'parity: accept short password -> 400 password message/detail before stale checks',
    invShortPw.status === 400 &&
      invShortPw.body.error === 'password must be at least 8 characters' &&
      invShortPw.body.detail === 'password' &&
      mockState.authThrottle.get(`accept_invitation|${invAccId}|127.0.0.1`)?.attempts === 1,
  );
  const invAcceptJar = new Map();
  const invAcceptOk = await request('POST', '/invitations/accept', {
    jar: invAcceptJar,
    body: { token: invToken, password: 'invitepass1' },
  });
  check(
    'parity: invite accept activates + resets account throttle key',
    invAcceptOk.status === 200 &&
      invAcceptOk.body.account.id === invAccId &&
      invAcceptOk.body.account.active === true &&
      invAcceptJar.has('cd_access') &&
      !mockState.authThrottle.has(`accept_invitation|${invAccId}|127.0.0.1`),
  );
  const invAcceptAudit = await request('GET', '/admin/audit?limit=10', { jar: parityJar });
  const invAcceptedEv = invAcceptAudit.body?.events?.find((ev) => ev.event === 'invitation_accepted');
  check(
    'parity: invitation_accepted audit detail is {family_id} only',
    invAcceptAudit.status === 200 &&
      invAcceptedEv &&
      invAcceptedEv.account_id === invAccId &&
      typeof invAcceptedEv.detail.family_id === 'string' &&
      Object.keys(invAcceptedEv.detail).sort().join(',') === 'family_id',
  );
  const invReuseShort = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: invToken, password: 'short' },
  });
  check(
    'parity: used invite + short password validates password first -> 400',
    invReuseShort.status === 400 && invReuseShort.body.error === 'password must be at least 8 characters',
  );
  const invReuseValid = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: invToken, password: 'invitepass1' },
  });
  check(
    'parity: used invite + valid password -> 401 already used',
    invReuseValid.status === 401 && invReuseValid.body.error === 'invitation has already been used',
  );
  const expAccRes = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'parity-expired', is_admin: false, invite: true },
  });
  const expAccId = expAccRes.body?.account?.id ?? '';
  const expTokenRes = await request('POST', `/admin/accounts/${expAccId}/invitations`, {
    jar: parityJar,
    body: {},
  });
  const expToken = expTokenRes.body?.token ?? '';
  const expInv = mockState.invitations.find((i) => i.token === expToken);
  if (expInv) expInv.expires_at = Date.now() - 1;
  const expShort = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: expToken, password: 'short' },
  });
  const expValid = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: expToken, password: 'inviteepass1' },
  });
  check(
    'parity: expired invite validates password before expiry -> 400 then 401 expired',
    expAccId !== '' &&
      expToken !== '' &&
      expShort.status === 400 &&
      expShort.body.error === 'password must be at least 8 characters' &&
      expValid.status === 401 &&
      expValid.body.error === 'invitation has expired',
  );
  const delInvitee = await request('DELETE', `/admin/accounts/${invAccId}`, {
    jar: parityJar,
    body: { expected_revision: 2 },
  });
  const delExpired = await request('DELETE', `/admin/accounts/${expAccId}`, {
    jar: parityJar,
    body: { expected_revision: 1 },
  });
  check('parity: cleanup invitee accounts', delInvitee.status === 200 && delExpired.status === 200);
  const bogusToken = 'parity-bogus-invite-token';
  const bogusHash16 = createHash('sha256').update(bogusToken).digest('hex').slice(0, 16);
  const bogusFailures = [];
  for (let i = 0; i < 5; i += 1) {
    bogusFailures.push(
      await request('POST', '/invitations/accept', {
        jar: new Map(),
        body: { token: bogusToken, password: 'whatever1' },
      }),
    );
  }
  const bogusThrottled = await request('POST', '/invitations/accept', {
    jar: new Map(),
    body: { token: bogusToken, password: 'whatever1' },
  });
  check(
    'parity: unknown invite token 5x401 then 429 throttled by token-hash key',
    bogusFailures.every((r) => r.status === 401 && r.body.error === 'invitation is invalid or expired') &&
      bogusThrottled.status === 429 &&
      bogusThrottled.body.code === 'throttled' &&
      bogusThrottled.body.error === 'too many attempts; try again later' &&
      Number.isInteger(bogusThrottled.body.retry_after) &&
      bogusThrottled.body.retry_after >= 1 &&
      String(bogusThrottled.headers.get('retry-after')) === String(bogusThrottled.body.retry_after) &&
      Boolean(mockState.authThrottle.get(`accept_invitation|token:${bogusHash16}|127.0.0.1`)),
    bogusThrottled.text,
  );

  // Login throttle matrix (defaults 5 / 300s / 900s, reset, expiry, config)
  const loginMatrixUser = 'parity-matrix-user';
  const matrixKey = `login|${loginMatrixUser}|127.0.0.1`;
  const matrixFailures = [];
  for (let i = 0; i < 5; i += 1) {
    matrixFailures.push(
      await request('POST', '/auth/login', {
        jar: new Map(),
        body: { username: loginMatrixUser, password: 'wrong-pass' },
      }),
    );
  }
  check(
    'parity: login 5 failures -> 401 invalid username or password',
    matrixFailures.every((r) => r.status === 401 && r.body.error === 'invalid username or password'),
  );
  const matrixEntry = mockState.authThrottle.get(matrixKey);
  check(
    'parity: login lockout defaults 5 attempts / 900s lockout in authThrottle key',
    matrixEntry &&
      matrixEntry.attempts === 0 &&
      matrixEntry.lockedUntil > Date.now() + 890000 &&
      matrixEntry.lockedUntil <= Date.now() + 900001,
  );
  const auditBeforeSixth = mockState.audit.length;
  const matrixThrottled = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: loginMatrixUser, password: 'anything' },
  });
  check(
    'parity: 6th login attempt 429 before lookup/failure audit',
    matrixThrottled.status === 429 &&
      matrixThrottled.body.code === 'throttled' &&
      matrixThrottled.body.error === 'too many attempts; try again later' &&
      Number.isInteger(matrixThrottled.body.retry_after) &&
      matrixThrottled.body.retry_after >= 1 &&
      matrixThrottled.body.retry_after <= 900 &&
      String(matrixThrottled.headers.get('retry-after')) === String(matrixThrottled.body.retry_after) &&
      mockState.audit.length === auditBeforeSixth,
    matrixThrottled.text,
  );
  const guestLogin = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 'guest', password: 'guestpass' },
  });
  check('parity: login throttle key is per account (guest unaffected)', guestLogin.status === 200);
  if (matrixEntry) matrixEntry.lockedUntil = Date.now() - 1;
  const matrixAfterLock = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: loginMatrixUser, password: 'wrong' },
  });
  const matrixResetEntry = mockState.authThrottle.get(matrixKey);
  check(
    'parity: lockout expiry resets entry (Allow clears, failure restarts at 1)',
    matrixAfterLock.status === 401 &&
      matrixResetEntry &&
      matrixResetEntry.attempts === 1 &&
      matrixResetEntry.lockedUntil === 0,
  );
  if (matrixResetEntry) matrixResetEntry.windowStart = Date.now() - 300001;
  const matrixAfterWindow = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: loginMatrixUser, password: 'wrong' },
  });
  check(
    'parity: window expiry (300s default) resets accumulated attempts',
    matrixAfterWindow.status === 401 && mockState.authThrottle.get(matrixKey)?.attempts === 1,
  );
  for (let i = 0; i < 4; i += 1) {
    await request('POST', '/auth/login', {
      jar: new Map(),
      body: { username: 'guest', password: 'wrong' },
    });
  }
  const guestResetLogin = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 'guest', password: 'guestpass' },
  });
  const guestWrongAfterReset = [];
  for (let i = 0; i < 4; i += 1) {
    guestWrongAfterReset.push(
      await request('POST', '/auth/login', {
        jar: new Map(),
        body: { username: 'guest', password: 'wrong' },
      }),
    );
  }
  check(
    'parity: login success resets counter (4 failures + success + 4 failures stay 401)',
    guestResetLogin.status === 200 && guestWrongAfterReset.every((r) => r.status === 401),
  );
  await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 'guest', password: 'guestpass' },
  });
  const sysConfigBeforeThrottle = JSON.parse(JSON.stringify(mockState.systemConfig));
  mockState.systemConfig.values = {
    auth: { throttle: { max_attempts: 2, window_seconds: 60, lockout_seconds: 30 } },
  };
  const cfgUser = 'parity-config-throttle';
  const cfgKey = `login|${cfgUser}|127.0.0.1`;
  await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: cfgUser, password: 'wrong' },
  });
  const cfgSecond = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: cfgUser, password: 'wrong' },
  });
  const cfgThird = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: cfgUser, password: 'wrong' },
  });
  const cfgEntry = mockState.authThrottle.get(cfgKey);
  check(
    'parity: auth.throttle.* effective config caps attempts/lockout',
    cfgSecond.status === 401 &&
      cfgThird.status === 429 &&
      cfgThird.body.retry_after >= 1 &&
      cfgThird.body.retry_after <= 30 &&
      cfgEntry &&
      cfgEntry.lockedUntil <= Date.now() + 31000 &&
      cfgEntry.lockedUntil > Date.now() + 25000,
  );
  mockState.systemConfig = sysConfigBeforeThrottle;
  mockState.authThrottle.delete(cfgKey);

  // Transparent refresh, generation/grace, reuse revocation, messages
  const rJar = new Map();
  const rLogin = await request('POST', '/auth/login', {
    jar: rJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  check('parity: refresh fixture login ok', rLogin.status === 200 && rJar.has('cd_access'));
  const rOldAccess = rJar.get('cd_access');
  const rOldRefresh = rJar.get('cd_refresh');
  const rDevice = rJar.get('cd_device');
  mockState.authTokens.delete(rOldAccess);
  const rResume = await request('GET', '/account', { jar: rJar });
  check(
    'parity: session route transparent refresh (expired access + valid refresh) -> 200 rotated cookies',
    rResume.status === 200 &&
      rResume.body.account.id === 'u2' &&
      rJar.get('cd_access') !== rOldAccess &&
      rJar.get('cd_refresh') !== rOldRefresh &&
      rJar.get('cd_device') === rDevice,
    rResume.text,
  );
  const rRotatedAccess = rJar.get('cd_access');
  const rRotatedRefresh = rJar.get('cd_refresh');
  const sJar = new Map();
  const sLogin = await request('POST', '/auth/login', {
    jar: sJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  const sOldAccess = sJar.get('cd_access');
  const sOldRefresh = sJar.get('cd_refresh');
  const sDevice = sJar.get('cd_device');
  sJar.delete('cd_access');
  const sStatus = await request('GET', '/auth/status', { jar: sJar });
  check(
    'parity: auth.status with refresh+device only -> 200 rotated cookies',
    sLogin.status === 200 &&
      sStatus.status === 200 &&
      sStatus.body.authenticated === true &&
      sStatus.body.account?.id === 'u2' &&
      sJar.get('cd_access') !== sOldAccess &&
      sJar.get('cd_refresh') !== sOldRefresh &&
      sJar.get('cd_device') === sDevice,
    sStatus.text,
  );
  const onlyRefreshJar = new Map();
  const onlyRefreshLogin = await request('POST', '/auth/login', {
    jar: onlyRefreshJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  const onlyRefreshOldAccess = onlyRefreshJar.get('cd_access');
  const onlyRefreshOldRefresh = onlyRefreshJar.get('cd_refresh');
  const onlyRefreshDevice = onlyRefreshJar.get('cd_device');
  onlyRefreshJar.delete('cd_access');
  const onlyRefreshResume = await request('GET', '/account', { jar: onlyRefreshJar });
  check(
    'parity: session route with only refresh+device cookie resumes + rotates',
    onlyRefreshLogin.status === 200 &&
      onlyRefreshResume.status === 200 &&
      onlyRefreshResume.body.account.id === 'u2' &&
      onlyRefreshJar.get('cd_access') !== onlyRefreshOldAccess &&
      onlyRefreshJar.get('cd_refresh') !== onlyRefreshOldRefresh &&
      onlyRefreshJar.get('cd_device') === onlyRefreshDevice,
    onlyRefreshResume.text,
  );
  const badJar = new Map([
    ['cd_access', 'bad-access'],
    ['cd_refresh', 'bad-refresh'],
    ['cd_device', 'bad-device'],
  ]);
  const badResume = await request('GET', '/account', { jar: badJar });
  check(
    'parity: failed session refresh keeps cookies + 401 invalid or expired refresh token',
    badResume.status === 401 &&
      badResume.body.code === 'unauthorized' &&
      badResume.body.error === 'invalid or expired refresh token' &&
      rawSetCookieList(badResume).length === 0 &&
      badJar.size === 3,
    badResume.text,
  );
  const badStatusJar = new Map([
    ['cd_access', 'bad-access'],
    ['cd_refresh', 'bad-refresh'],
    ['cd_device', 'bad-device'],
  ]);
  const badStatus = await request('GET', '/auth/status', { jar: badStatusJar });
  check(
    'parity: failed status refresh stays anonymous without clearing cookies',
    badStatus.status === 200 &&
      badStatus.body.authenticated === false &&
      badStatus.body.step_up_required === false &&
      rawSetCookieList(badStatus).length === 0 &&
      badStatusJar.size === 3,
  );
  const rSessions1 = await request('GET', '/account/sessions', { jar: rJar });
  const rFamilyId = rSessions1.body?.current_family_id;
  const rSession1 = rSessions1.body?.sessions?.find((s) => s.id === rFamilyId);
  check(
    'parity: rotated session generation 2 + grace window active',
    rSessions1.status === 200 &&
      rSession1 &&
      rSession1.generation === 2 &&
      rSession1.grace_until > Date.now(),
  );
  const replayJar = new Map([
    ['cd_refresh', rOldRefresh],
    ['cd_device', rDevice],
  ]);
  const graceRes = await request('POST', '/auth/refresh', { jar: replayJar });
  check(
    'parity: grace replay re-mints fresh access token/expiry, keeps winning refresh credential',
    graceRes.status === 200 &&
      graceRes.body.account.id === 'u2' &&
      replayJar.get('cd_refresh') === rRotatedRefresh &&
      replayJar.get('cd_access') !== rRotatedAccess &&
      Boolean(replayJar.get('cd_access')),
    graceRes.text,
  );
  const rSessions2 = await request('GET', '/account/sessions', { jar: rJar });
  const rSession2 = rSessions2.body?.sessions?.find((s) => s.id === rFamilyId);
  check(
    'parity: grace replay does not advance generation/revision',
    rSession2 &&
      rSession1 &&
      rSession2.generation === rSession1.generation &&
      rSession2.revision === rSession1.revision,
  );
  const rSessionRow = mockState.sessions.find((s) => s.id === rFamilyId);
  if (rSessionRow) rSessionRow.grace_until = Date.now() - 1;
  const postGraceJar = new Map([
    ['cd_refresh', rOldRefresh],
    ['cd_device', rDevice],
  ]);
  const postGrace = await request('POST', '/auth/refresh', { jar: postGraceJar });
  check(
    'parity: post-grace refresh reuse revokes family -> 401 refresh token is no longer valid',
    postGrace.status === 401 &&
      postGrace.body.code === 'unauthorized' &&
      postGrace.body.error === 'refresh token is no longer valid' &&
      rSessionRow &&
      rSessionRow.revoked_at > 0 &&
      rawSetCookieList(postGrace).length === 0,
    postGrace.text,
  );
  const revokedResume = await request('GET', '/account', { jar: rJar });
  check(
    'parity: revoked family session route -> 401 session has been revoked',
    revokedResume.status === 401 && revokedResume.body.error === 'session has been revoked',
    revokedResume.text,
  );
  const rndJar = new Map();
  const rndLogin = await request('POST', '/auth/login', {
    jar: rndJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  const rndFamily = (await request('GET', '/account/sessions', { jar: rndJar })).body?.current_family_id;
  const rndSession = mockState.sessions.find((s) => s.id === rndFamily);
  const rndRefreshJar = new Map([
    ['cd_refresh', 'not-a-valid-refresh-token'],
    ['cd_device', rndJar.get('cd_device')],
  ]);
  const rndRefresh = await request('POST', '/auth/refresh', { jar: rndRefreshJar });
  check(
    'parity: random refresh token -> 401 invalid or expired refresh token, no revocation',
    rndLogin.status === 200 &&
      rndRefresh.status === 401 &&
      rndRefresh.body.error === 'invalid or expired refresh token' &&
      rndSession &&
      rndSession.revoked_at === 0 &&
      rawSetCookieList(rndRefresh).length === 0,
  );
  const noRefreshJar = new Map();
  const noRefresh = await request('POST', '/auth/refresh', { jar: noRefreshJar });
  check(
    'parity: explicit refresh with no cookie sets no cookies + 401 refresh token is required',
    noRefresh.status === 401 &&
      noRefresh.body.error === 'refresh token is required' &&
      rawSetCookieList(noRefresh).length === 0,
  );
  const devJar = new Map();
  await request('POST', '/auth/login', {
    jar: devJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  const devFamily = (await request('GET', '/account/sessions', { jar: devJar })).body?.current_family_id;
  const devRefreshToken = devJar.get('cd_refresh');
  const devSession = mockState.sessions.find((s) => s.id === devFamily);
  const devMismatchJar = new Map([
    ['cd_refresh', devRefreshToken],
    ['cd_device', 'wrong-device'],
  ]);
  const devMismatch = await request('POST', '/auth/refresh', { jar: devMismatchJar });
  check(
    'parity: refresh device mismatch -> 403 device mismatch + family revoked',
    devMismatch.status === 403 &&
      devMismatch.body.error === 'device mismatch' &&
      devSession &&
      devSession.revoked_at > 0 &&
      rawSetCookieList(devMismatch).length === 0,
    devMismatch.text,
  );
  const orderAccRes = await request('POST', '/admin/accounts', {
    jar: parityJar,
    body: { username: 'parity-device-order', is_admin: false, password: 'devicepass1' },
  });
  const orderAccId = orderAccRes.body?.account?.id ?? '';
  const orderJar = new Map();
  await request('POST', '/auth/login', {
    jar: orderJar,
    body: { username: 'parity-device-order', password: 'devicepass1' },
  });
  const orderFamily = (await request('GET', '/account/sessions', { jar: orderJar })).body?.current_family_id;
  const orderRefreshToken = orderJar.get('cd_refresh');
  const orderSession = mockState.sessions.find((s) => s.id === orderFamily);
  mockState.accounts = mockState.accounts.filter((a) => a.id !== orderAccId);
  const orderMismatchJar = new Map([
    ['cd_refresh', orderRefreshToken],
    ['cd_device', 'wrong-device'],
  ]);
  const orderMismatch = await request('POST', '/auth/refresh', { jar: orderMismatchJar });
  check(
    'parity: refresh device mismatch checked before account lookup -> 403',
    orderAccId !== '' &&
      orderMismatch.status === 403 &&
      orderMismatch.body.error === 'device mismatch' &&
      orderSession &&
      orderSession.revoked_at > 0,
    orderMismatch.text,
  );
  if (orderSession) mockState.sessions = mockState.sessions.filter((s) => s.id !== orderFamily);
  const invSessJar = new Map();
  await request('POST', '/auth/login', {
    jar: invSessJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  const invSessFamily = (await request('GET', '/account/sessions', { jar: invSessJar })).body?.current_family_id;
  mockState.sessions = mockState.sessions.filter((s) => s.id !== invSessFamily);
  const invSessResume = await request('GET', '/account', { jar: invSessJar });
  check(
    'parity: missing session family -> 401 invalid session (not revoked)',
    invSessResume.status === 401 && invSessResume.body.error === 'invalid session',
    invSessResume.text,
  );
  const onlyBadAccessJar = new Map([['cd_access', 'bad-access']]);
  const onlyBadAccess = await request('GET', '/account', { jar: onlyBadAccessJar });
  const noCookiesRes = await request('GET', '/account', { jar: new Map() });
  check(
    'parity: session route absent/invalid access + no refresh messages',
    onlyBadAccess.status === 401 &&
      onlyBadAccess.body.error === 'invalid or expired access token' &&
      noCookiesRes.status === 401 &&
      noCookiesRes.body.error === 'authentication required',
  );
  const driftRefreshJar = new Map();
  const drLogin = await request('POST', '/auth/login', {
    jar: driftRefreshJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  const drAccess = driftRefreshJar.get('cd_access');
  const drRefresh = driftRefreshJar.get('cd_refresh');
  const drDevice = driftRefreshJar.get('cd_device');
  driftRefreshJar.delete('cd_access');
  const drStatus1 = await request('GET', '/auth/status', {
    jar: driftRefreshJar,
    headers: { 'User-Agent': 'parity-drifted-agent' },
  });
  check(
    'parity: status refresh with drifted UA reports step-up + rotates cookies without account',
    drLogin.status === 200 &&
      drStatus1.status === 200 &&
      drStatus1.body.authenticated === false &&
      drStatus1.body.step_up_required === true &&
      !('account' in drStatus1.body) &&
      driftRefreshJar.get('cd_access') !== drAccess &&
      driftRefreshJar.get('cd_refresh') !== drRefresh &&
      driftRefreshJar.get('cd_device') === drDevice,
    drStatus1.text,
  );
  const drStep = await request('POST', '/auth/step-up', {
    jar: driftRefreshJar,
    headers: { 'User-Agent': 'parity-drifted-agent' },
    body: { password: 'guestpass' },
  });
  const drStatus2 = await request('GET', '/auth/status', {
    jar: driftRefreshJar,
    headers: { 'User-Agent': 'parity-drifted-agent' },
  });
  check(
    'parity: drifted refresh cookies reach step-up and rebind signals',
    drStep.status === 200 &&
      drStep.body.step_up === true &&
      drStatus2.status === 200 &&
      drStatus2.body.authenticated === true &&
      drStatus2.body.step_up_required === false,
  );
  const slowJar = new Map();
  await request('POST', '/auth/login', {
    jar: slowJar,
    body: { username: 'guest', password: 'guestpass' },
  });
  const slowOldAccess = slowJar.get('cd_access');
  const slowOldRefresh = slowJar.get('cd_refresh');
  mockState.authTokens.delete(slowOldAccess);
  const slowResume = await request('GET', '/account', {
    jar: slowJar,
    headers: { 'User-Agent': 'parity-slowed-agent' },
  });
  check(
    'parity: session transparent refresh applies step-up gate on drift -> 403 step_up_required',
    slowResume.status === 403 &&
      slowResume.body.code === 'step_up_required' &&
      slowJar.get('cd_access') !== slowOldAccess &&
      slowJar.get('cd_refresh') !== slowOldRefresh,
    slowResume.text,
  );

  // Session list tie-break id DESC
  const tieJar1 = new Map();
  await request('POST', '/auth/login', { jar: tieJar1, body: { username: 'guest', password: 'guestpass' } });
  const tieJar2 = new Map();
  await request('POST', '/auth/login', { jar: tieJar2, body: { username: 'guest', password: 'guestpass' } });
  const tieId1 = (await request('GET', '/account/sessions', { jar: tieJar1 })).body?.current_family_id;
  const tieId2 = (await request('GET', '/account/sessions', { jar: tieJar2 })).body?.current_family_id;
  const tieS1 = mockState.sessions.find((s) => s.id === tieId1);
  const tieS2 = mockState.sessions.find((s) => s.id === tieId2);
  if (tieS1) tieS1.created_at = 1;
  if (tieS2) tieS2.created_at = 1;
  const tieList = await request('GET', '/account/sessions', { jar: tieJar1 });
  const tieEqualIds = (tieList.body?.sessions ?? []).filter((s) => s.created_at === 1).map((s) => s.id);
  const tieDesc = tieEqualIds.every((id, i) => i === 0 || tieEqualIds[i - 1] > id);
  check(
    'parity: session list tie-break orders equal created_at by id DESC',
    Boolean(tieId1) &&
      Boolean(tieId2) &&
      tieList.status === 200 &&
      tieEqualIds.length >= 2 &&
      tieDesc,
    `ids=${tieEqualIds.join(',')}`,
  );

  // Admin kick-all audit detail (empty account_id + {count})
  const kickAllParity = await request('POST', '/admin/sessions/kick-all', {
    jar: parityJar,
    body: {},
  });
  check(
    'parity: kick-all revokes sessions',
    kickAllParity.status === 200 &&
      Number.isInteger(kickAllParity.body.revoked) &&
      kickAllParity.body.revoked >= 1,
  );
  const parityRelogin = new Map();
  const parityReloginRes = await request('POST', '/auth/login', {
    jar: parityRelogin,
    body: { username: 'admin', password: 'admin' },
  });
  check('parity: relogin after kick-all ok', parityReloginRes.status === 200 && parityRelogin.has('cd_access'));
  const kickAuditRes = await request('GET', '/admin/audit?limit=200', { jar: parityRelogin });
  const kickEv = kickAuditRes.body?.events?.find((ev) => ev.event === 'sessions_kicked');
  check(
    'parity: sessions_kicked audit account_id empty + {count} detail',
    kickAuditRes.status === 200 &&
      kickEv &&
      kickEv.account_id === '' &&
      kickEv.detail.count === kickAllParity.body.revoked &&
      Object.keys(kickEv.detail).sort().join(',') === 'count',
  );

  // Audit limit: default 50/0->50/+5 OK/>200 clamp/Go Atoi rejects/sliced newest first
  const baseAuditTs = Date.now() + 1000000;
  for (let i = 0; i < 230; i += 1) {
    mockState.audit.push({
      id: `aud-parity-${String(i).padStart(4, '0')}`,
      account_id: 'u-parity-audit',
      event: 'parity_probe',
      detail: { idx: i },
      created_at: baseAuditTs + i,
    });
  }
  const auditAbsent = await request('GET', '/admin/audit', { jar: parityRelogin });
  check(
    'parity: audit limit absent -> default 50 newest-first',
    auditAbsent.status === 200 &&
      auditAbsent.body.events.length === 50 &&
      auditAbsent.body.events[0].id === 'aud-parity-0229' &&
      auditAbsent.body.events.every((ev, i, list) => i === 0 || list[i - 1].created_at >= ev.created_at),
  );
  const auditZero = await request('GET', '/admin/audit?limit=0', { jar: parityRelogin });
  check(
    'parity: audit limit 0 -> default 50',
    auditZero.status === 200 && auditZero.body.events.length === 50,
  );
  const auditPlus = await request('GET', '/admin/audit?limit=%2B5', { jar: parityRelogin });
  check(
    'parity: audit limit +5 accepted -> sliced 5 newest-first',
    auditPlus.status === 200 &&
      auditPlus.body.events.map((ev) => ev.id).join(',') ===
        'aud-parity-0229,aud-parity-0228,aud-parity-0227,aud-parity-0226,aud-parity-0225',
  );
  const auditClamp = await request('GET', '/admin/audit?limit=10000', { jar: parityRelogin });
  check(
    'parity: audit limit >200 clamps to 200',
    auditClamp.status === 200 &&
      auditClamp.body.events.length === 200 &&
      auditClamp.body.events[0].id === 'aud-parity-0229' &&
      auditClamp.body.events[199].id === 'aud-parity-0030',
  );
  const auditFiltered = await request('GET', '/admin/audit?account_id=u-parity-audit&limit=3', {
    jar: parityRelogin,
  });
  check(
    'parity: audit account filter + limit slices newest-first',
    auditFiltered.status === 200 &&
      auditFiltered.body.events.length === 3 &&
      auditFiltered.body.events.every((ev) => ev.account_id === 'u-parity-audit') &&
      auditFiltered.body.events.map((ev) => ev.id).join(',') ===
        'aud-parity-0229,aud-parity-0228,aud-parity-0227',
  );
  const auditBadNeg = await request('GET', '/admin/audit?limit=-1', { jar: parityRelogin });
  const auditBadAlpha = await request('GET', '/admin/audit?limit=abc', { jar: parityRelogin });
  const auditBadOverflow = await request('GET', '/admin/audit?limit=999999999999999999999999', {
    jar: parityRelogin,
  });
  const auditBadSpace = await request('GET', '/admin/audit?limit=%205', { jar: parityRelogin });
  const auditBadPlusRaw = await request('GET', '/admin/audit?limit=+5', { jar: parityRelogin });
  check(
    'parity: audit limit rejects negative/alpha/overflow/space/+ as space -> 400',
    [auditBadNeg, auditBadAlpha, auditBadOverflow, auditBadSpace, auditBadPlusRaw].every(
      (res) =>
        res.status === 400 &&
        res.body.code === 'validation' &&
        res.body.error === 'invalid limit' &&
        res.body.detail === 'limit must be a non-negative integer',
    ),
  );

  // Origin check precedes route match (cross-origin unknown paths -> 403)
  const crossOrigin = await request('POST', '/auth/does-not-exist', {
    jar: new Map(),
    headers: { Origin: 'https://evil.example' },
    body: {},
  });
  check(
    'parity: origin check precedes route match -> cross-origin unknown API path 403',
    crossOrigin.status === 403 &&
      crossOrigin.body.code === 'forbidden' &&
      crossOrigin.body.error === 'cross-origin request rejected',
    crossOrigin.text,
  );
  const sameOriginUnknown = await request('POST', '/auth/does-not-exist', {
    jar: new Map(),
    headers: { Origin: base },
    body: {},
  });
  check(
    'parity: same-origin unknown API path -> 404',
    sameOriginUnknown.status === 404 && sameOriginUnknown.body.code === 'not_found',
  );
  const crossOriginNonApi = await request('POST', '/not-an-api-path', {
    jar: new Map(),
    headers: { Origin: 'https://evil.example' },
    body: {},
  });
  check(
    'parity: cross-origin unknown non-API path also 403 before fallthrough',
    crossOriginNonApi.status === 403 &&
      crossOriginNonApi.body.code === 'forbidden' &&
      crossOriginNonApi.body.error === 'cross-origin request rejected',
  );

  // /__mock/reset clears throttle + token registry + sessions
  const resetLockUser = 'parity-reset-lock';
  for (let i = 0; i < 5; i += 1) {
    await request('POST', '/auth/login', {
      jar: new Map(),
      body: { username: resetLockUser, password: 'wrong' },
    });
  }
  const resetLockKey = `login|${resetLockUser}|127.0.0.1`;
  check('parity: lockout present before reset', mockState.authThrottle.has(resetLockKey));
  const parityReset = await request('POST', '/__mock/reset', { jar: new Map(), sendAuth: false });
  check(
    'parity: /__mock/reset clears throttle + token registry + sessions',
    parityReset.status === 200 &&
      mockState.authThrottle.size === 0 &&
      mockState.authTokens.size === 0 &&
      mockState.sessions.length === 0 &&
      !mockState.authThrottle.has(resetLockKey),
  );
  const postResetLogin = await request('POST', '/auth/login', {
    jar: new Map(),
    body: { username: 'admin', password: 'admin' },
  });
  check('parity: post-reset login succeeds', postResetLogin.status === 200);

  console.log(`mock-smoke: ${results.length} checks passed`);
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  console.error(`mock-smoke: FAILED - ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof Error && error.stack) console.error(error.stack);
  exitCode = 1;
} finally {
  try {
    server.closeAllConnections?.();
  } catch {
    // ignore
  }
  await new Promise((resolve) => server.close(() => resolve()));
  resetMockState();
}
process.exit(exitCode);
