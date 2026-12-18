#!/usr/bin/env node
// Smoke test for the dev-only in-memory mock API (ui/default/scripts).
// Exercises the real server contract: strict request decoding, response schema
// validation, auth cookies, CRUD/CAS flows, streaming actions/jobs, UI-state
// datastore + SSE feed, media, bundles, templates, and admin controls.

import http from 'node:http';
import { createMockHandler, resetMockState, registeredRouteIds } from './mock-api.mjs';
import { state as mockState } from './mock-state.mjs';
import { addChatRow } from './mock-chat.mjs';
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

async function fetchSse(path, { method = 'GET', body, headers = {}, jar = defaultJar } = {}) {
  const init = { method, headers: { Accept: 'text/event-stream', ...headers } };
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
  check('bad party config rejected', validatePartyConfigError({ max_window: -1 }) !== null);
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
      defaults.body.configs.map((c) => c.id).join(',') === 'app,profile,scroll' &&
      defaults.body.configs.find((c) => c.id === 'app').values.compression.server.provider === 'auto' &&
      defaults.body.configs.find((c) => c.id === 'profile').version === '8' &&
      defaults.body.defines.length === 5 &&
      Array.isArray(defaults.body.provenance) &&
      defaults.body.provenance.length > 0 &&
      /^[a-f0-9]{64}$/.test(defaults.body.catalog_hash) &&
      defaults.body.skipped === false,
  );
  assertSchema('DefaultsResponseSchema', defaults.body);
  const effective = await request('GET', '/profile/effective');
  check(
    'GET /profile/effective merges overrides over generated defaults',
    effective.status === 200 &&
      effective.body.values.generation.api_slots === 4 &&
      effective.body.values.chat.connection_id === 'conn1' &&
      effective.body.values.image.connection_id === 'conn3' &&
      effective.body.values.guided.connection_id === 'conn2' &&
      effective.body.values.compression.server_profile === 'balanced',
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
  expectError('profile patch legacy/unknown key -> 400', profileUnknown, 400, 'validation');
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
      seedsReimport.body.values.generation.api_slots === 2 &&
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
      guided.body.scopes.length === 4 &&
      guided.body.connection_id === 'conn2' &&
      typeof guided.body.templates.universe === 'string' &&
      typeof guided.body.schemas.universe === 'object' &&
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
      apiTestMissingSecret.body.error === 'secret not found',
  );
  assertSchema('TestConnectionResponseSchema', apiTestMissingSecret.body, 'missing secret');
  const apiConns = await request('GET', '/apis/api1/connections');
  check('GET /apis/{id}/connections', apiConns.status === 200 && apiConns.body.connections.length === 3);
  assertSchema('ConnectionsResponseSchema', apiConns.body);
  const apiModels = await request('GET', '/apis/api1/models');
  check('GET /apis/{id}/models', apiModels.status === 200 && apiModels.body.models.length >= 1 && Array.isArray(apiModels.body.warnings));
  assertSchema('ModelsResponseSchema', apiModels.body);
  const apiProviders = await request('GET', '/apis/api1/providers');
  check('GET /apis/{id}/providers', apiProviders.status === 200 && apiProviders.body.providers.length >= 1);
  assertSchema('ProvidersResponseSchema', apiProviders.body);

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
      typeof connGet.body.connection.cache_identity === 'string' &&
      connGet.body.connection.cache_identity.includes('gpt-4o-mini') &&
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
      scroll: { budget: { mode: 'simple', preset: 'traditional', rebuild_turns: 4 }, cache: { ttl_secs: 60 } },
      party: { specialize: true, max_window: 1024 },
    },
  });
  check(
    'POST /connections folds max_completion_tokens and stores strict scroll/party',
    connFolded.status === 200 &&
      connFolded.body.connection.options.max_tokens === 250 &&
      !('max_completion_tokens' in connFolded.body.connection.options) &&
      connFolded.body.connection.party.specialize === true &&
      connFolded.body.connection.scroll.cache.ttl_secs === 60,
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
  const badParty = await request('POST', '/connections', {
    body: { name: 'Bad Party', type: 'chat', api_id: 'api1', model: 'm', context_size: 4096, max_concurrency: 1, party: { max_window: -1 } },
  });
  expectError('POST /connections negative party max_window -> 400', badParty, 400, 'validation');
  const badTypeSwitch = await request('PATCH', `/connections/${connFoldedId}`, { body: { expected_revision: 1, type: 'image' } });
  expectError('PATCH /connections type change without options -> 400', badTypeSwitch, 400, 'validation');
  const connPatchStale = await request('PATCH', `/connections/${connId}`, { body: { expected_revision: 9, context_size: 8192 } });
  expectError('PATCH /connections/{id} stale -> 409', connPatchStale, 409, 'conflict');
  const connPatch = await request('PATCH', `/connections/${connId}`, { body: { expected_revision: 1, context_size: 8192 } });
  check('PATCH /connections/{id} updates revision', connPatch.status === 200 && connPatch.body.connection.revision === 2 && connPatch.body.connection.context_size === 8192);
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
  const lookup = await request('GET', '/models/lookup?provider=openai&model=gpt-4o-mini');
  check('GET /models/lookup found', lookup.status === 200 && lookup.body.found === true && lookup.body.entry.model === 'gpt-4o-mini');
  assertSchema('LookupResponseSchema', lookup.body);
  const lookupMiss = await request('GET', '/models/lookup?provider=openai&model=nope');
  check('GET /models/lookup missing', lookupMiss.status === 200 && lookupMiss.body.found === false && lookupMiss.body.entry === undefined);
  const delSecret = await request('DELETE', '/secrets/smoke-key', { body: {} });
  check('DELETE unreferenced secret ok', delSecret.status === 200);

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
        cast: [
          {
            key: 'harbor-master',
            name: 'The Harbor Master',
            character_id: 'ch1',
            description: { description: 'A weathered man with a ledger.' },
            notes: { description: 'Knows every ship that docks.' },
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
            namespaces: [{ name: 'stats', columns: ['undeclared'], fields: [{ name: 'hp', type: 'number' }] }],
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
  const uBadCastShape = await request('POST', '/universes', {
    body: {
      name: 'bad-cast-card',
      data: {
        cast: [{ key: 'k', name: 'N', description: { content: 'legacy shape' }, notes: { description: '' } }],
      },
    },
  });
  expectError('POST /universes legacy cast description.content rejected -> 400', uBadCastShape, 400, 'validation');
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
  const uConflictOther = await request('POST', '/universes', {
    body: { name: 'smoke-other', created_date: '2025-01-02', data: { instructions: [] } },
  });
  check('POST /universes other card at same code', uConflictOther.status === 200 && uConflictOther.body.universe.name === '728_smoke-other');
  const uConflictOtherId = uConflictOther.body.universe.id;
  const uRenameConflict = await request('PUT', `/universes/${uId}`, {
    body: { expected_revision: 3, name: 'smoke-other', created_date: '2025-01-02', data: { instructions: [] } },
  });
  expectError('PUT /universes rename onto occupied canonical -> 409', uRenameConflict, 409, 'conflict');
  const uConflictOtherDel = await request('DELETE', `/universes/${uConflictOtherId}`, { body: { expected_revision: 1 } });
  check('DELETE conflicting card ok', uConflictOtherDel.status === 200);
  const uDelStale = await request('DELETE', `/universes/${uId}`, { body: { expected_revision: 1 } });
  expectError('DELETE /universes/{id} stale -> 409', uDelStale, 409, 'conflict');
  const uDel = await request('DELETE', `/universes/${uId}`, { body: { expected_revision: 3 } });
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
        notes: { description: 'Keeps a small knife.' },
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
    body: { name: 'Bad Date Hero', created_date: '2024-02-30', data: { description: { description: 'x' }, notes: { description: 'y' } } },
  });
  expectError('POST /characters invalid created_date -> 400', chBadDate, 400, 'validation');
  const chUpdStale = await request('PUT', `/characters/${chId}`, {
    body: { expected_revision: 4, name: 'Smoke Hero', data: { description: { description: 'x' }, notes: { description: 'y' } } },
  });
  expectError('PUT /characters/{id} stale -> 409', chUpdStale, 409, 'conflict');
  const chUpdate = await request('PUT', `/characters/${chId}`, {
    body: { expected_revision: 1, name: 'Smoke Hero', data: { description: { description: 'Updated description.' }, notes: { description: 'Updated notes.' } } },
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
    body: { expected_revision: 2, name: 'Smoke Hero', created_date: '2025-01-02', data: { description: { description: 'Updated description.' }, notes: { description: 'Updated notes.' } } },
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
    body: { name: 'Bad Entry Hero', data: { description: { description: 'x' }, notes: { description: 'y' }, entries: [{ key: 'E', position: 0, spec: { description: 'x', bogus: 1 } }] } },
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
  const pbGet = await request('GET', `/promptbook/${pbId}`);
  check('GET /promptbook/{id}', pbGet.status === 200 && pbGet.body.entry.id === pbId);
  const pbDelStale = await request('DELETE', `/promptbook/${pbId}`, { body: { expected_revision: 1 } });
  expectError('DELETE /promptbook/{id} stale -> 409', pbDelStale, 409, 'conflict');
  const pbDel = await request('DELETE', `/promptbook/${pbId}`, { body: { expected_revision: 2 } });
  check('DELETE /promptbook/{id} ok', pbDel.status === 200);

  const qrList = await request('GET', '/quick-replies');
  check('GET /quick-replies lists entries', qrList.status === 200 && qrList.body.entries.length === 4);
  assertSchema('QuickRepliesResponseSchema', qrList.body);
  const qrCreate = await request('POST', '/quick-replies', { body: { name: 'Smoke Reply', shortcut: 'smoke', text: 'Smoke reply text.' } });
  check('POST /quick-replies creates entry', qrCreate.status === 200 && qrCreate.body.entry.shortcut === '/smoke');
  assertSchema('QuickReplyResponseSchema', qrCreate.body);
  const qrId = qrCreate.body.entry.id;
  const qrDup = await request('POST', '/quick-replies', { body: { name: 'Other', shortcut: '/smoke', text: 'dup' } });
  expectError('POST /quick-replies duplicate shortcut -> 409', qrDup, 409, 'conflict');
  const qrReserved = await request('POST', '/quick-replies', { body: { name: 'Roll', shortcut: '/roll', text: 'nope' } });
  expectError('POST /quick-replies reserved shortcut -> 400', qrReserved, 400, 'validation');
  const qrReorder = await request('POST', '/quick-replies/reorder', { body: { ids: [qrId] } });
  check('POST /quick-replies/reorder reorders', qrReorder.status === 200 && qrReorder.body.entries[0].id === qrId && qrReorder.body.entries[0].position === 0);
  assertSchema('QuickRepliesResponseSchema', qrReorder.body, 'reorder');
  const qrUpdate = await request('PUT', `/quick-replies/${qrId}`, {
    body: { expected_revision: 2, name: 'Smoke Reply', shortcut: '/smoke2', text: 'Updated smoke reply.', category: 'smoke' },
  });
  check('PUT /quick-replies/{id} updates', qrUpdate.status === 200 && qrUpdate.body.entry.shortcut === '/smoke2' && qrUpdate.body.entry.revision === 3);
  const qrDel = await request('DELETE', `/quick-replies/${qrId}`, { body: { expected_revision: 3 } });
  check('DELETE /quick-replies/{id} ok', qrDel.status === 200);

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
      templates.body.universes.length >= 10 &&
      templates.body.characters.length >= 5 &&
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
  const templatesBad = await request('POST', '/library/templates/import', { body: { universes: ['missing'], characters: [], mode: 'skip' } });
  expectError('POST /library/templates/import unknown template -> 400', templatesBad, 400, 'validation');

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
  const archive = await request('GET', '/bundles/archive/universe/u1');
  check(
    'GET /bundles/archive returns binary archive headers',
    archive.status === 200 &&
      String(archive.headers.get('content-type') ?? '').includes('zstd') &&
      String(archive.headers.get('content-disposition') ?? '').includes('attachment'),
  );
  const archiveRes = await fetch(`${base}/bundles/archive/universe/u1`, { headers: { Cookie: cookieHeader(cookieJar) } });
  const archiveBytes = Buffer.from(await archiveRes.arrayBuffer());
  check('archive bytes are non-empty', archiveBytes.length > 0);
  const importArchive = await request('POST', '/bundles/import-archive?mode=copy', {
    rawBody: archiveBytes,
    contentType: 'application/zstd',
  });
  check(
    'POST /bundles/import-archive imports archive',
    importArchive.status === 200 && importArchive.body.results.length === 1 && importArchive.body.tally.renamed >= 1,
  );
  assertSchema('BundleImportResponseSchema', importArchive.body, 'archive');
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
  check('GET /chats lists seeded chats', chats0.status === 200 && chats0.body.chats.length === 2 && chats0.body.chats.some((c) => c.id === 'c1'));
  assertSchema('ChatListResponseSchema', chats0.body);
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
      payloadRes.body.max_window === 32768 &&
      payloadRes.body.blocks.length > 0 &&
      payloadRes.body.main.length === 1 &&
      payloadRes.body.main[0].text === 'What happens next?' &&
      payloadRes.body.cached === false,
  );
  assertSchema('PromptPayloadResponseSchema', payloadRes.body);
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
  expectError('GET chat search empty q -> 400', searchEmpty, 400, 'validation');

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
    'new chat party roster seeds from card cast rows',
    smokeChatParty.status === 200 &&
      smokeChatParty.body.party.members.length === 2 &&
      smokeChatParty.body.party.members[0].name === 'Mara Vell' &&
      smokeChatParty.body.party.members[0].character_id === 'ch1' &&
      smokeChatParty.body.party.members[0].enabled === true &&
      smokeChatParty.body.party.members[0].present === false &&
      smokeChatParty.body.party.members[1].name === 'Dorn the Wanderer' &&
      smokeChatParty.body.party.user.name === '',
  );
  const chatRename = await request('PUT', `/chats/${smokeChatId}`, { body: { expected_revision: 1, name: 'Smoke Chat Renamed' } });
  check('PUT /chats/{id} renames chat', chatRename.status === 200 && chatRename.body.chat.revision === 2 && chatRename.body.chat.name === 'Smoke Chat Renamed');
  const chatRenameStale = await request('PUT', `/chats/${smokeChatId}`, { body: { expected_revision: 1, name: 'Stale' } });
  expectError('PUT /chats/{id} stale -> 409', chatRenameStale, 409, 'conflict');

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
      toggles: m.toggles,
      toggle_state: m.toggle_state,
      last_spoke_turn: m.last_spoke_turn,
      connection_id: m.connection_id,
      overrides: m.overrides,
    })),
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
  const partyToggle = await request('PUT', '/chats/c1/party', {
    body: {
      ...partyInput,
      expected_revision: 2,
      members: partyInput.members.map((m, i) =>
        i === 0 ? { ...m, toggles: { alert: false }, toggle_state: { alert: true }, triggers: ['keyword:cellar'] } : m,
      ),
    },
  });
  check(
    'PUT chat party accepts declared toggles + keyword trigger',
    partyToggle.status === 200 &&
      partyToggle.body.party.members[0].toggles.alert === false &&
      partyToggle.body.party.members[0].toggle_state.alert === true &&
      partyToggle.body.party.members[0].triggers[0] === 'keyword:cellar',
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
  const mediaDel = await request('DELETE', `/characters/ch1/media/${mediaId}`, { body: { expected_revision: 2 } });
  check('DELETE entity media ok', mediaDel.status === 200);
  const mediaAfter = await request('GET', '/characters/ch1/media');
  check('entity media delete removes asset', mediaAfter.status === 200 && !mediaAfter.body.assets.some((a) => a.id === mediaId));

  // 7. Chat lorebooks / starred on c2 ----------------------------------------
  const cbCreate = await request('POST', '/chats/c2/lorebooks', { body: { name: 'Smoke Notes' } });
  check('POST chat lorebook creates book', cbCreate.status === 200 && cbCreate.body.book.id);
  assertSchema('ChatLorebookResponseSchema', cbCreate.body);
  const cbId = cbCreate.body.book.id;
  const cbEntryCreate = await request('POST', `/chats/c2/lorebooks/${cbId}/entries`, {
    body: { key: 'Alpha', position: 0, spec: { description: 'Alpha text.', enabled: true } },
  });
  check('POST chat lorebook entry creates entry', cbEntryCreate.status === 200 && cbEntryCreate.body.entry.key === 'Alpha');
  assertSchema('ChatLorebookEntryResponseSchema', cbEntryCreate.body);
  const cbEntryId = cbEntryCreate.body.entry.id;
  const cbEntryDup = await request('POST', `/chats/c2/lorebooks/${cbId}/entries`, {
    body: { key: 'Alpha', position: 1, spec: { description: 'Dup.' } },
  });
  expectError('POST chat lorebook duplicate key -> 409', cbEntryDup, 409, 'conflict');
  const cbEntryUpdate = await request('PUT', `/chats/c2/lorebooks/${cbId}/entries/${cbEntryId}`, {
    body: { expected_revision: 1, key: 'Alpha 2', position: 0, spec: { description: 'Alpha updated.' } },
  });
  check(
    'PUT chat lorebook entry updates',
    cbEntryUpdate.status === 200 && cbEntryUpdate.body.entry.revision === 2 && cbEntryUpdate.body.entry.key === 'Alpha 2',
  );
  const cbList = await request('GET', '/chats/c2/lorebooks');
  check('GET chat lorebooks lists book', cbList.status === 200 && cbList.body.books.some((b) => b.id === cbId));
  assertSchema('ChatLorebooksResponseSchema', cbList.body);
  const cbGet = await request('GET', `/chats/c2/lorebooks/${cbId}`);
  check('GET chat lorebook returns entries', cbGet.status === 200 && cbGet.body.book.id === cbId && cbGet.body.entries.length === 1);
  const cbUpdate = await request('PUT', `/chats/c2/lorebooks/${cbId}`, { body: { expected_revision: 1, name: 'Smoke Notes 2' } });
  check('PUT chat lorebook renames', cbUpdate.status === 200 && cbUpdate.body.book.name === 'Smoke Notes 2');
  const cbEntryDel = await request('DELETE', `/chats/c2/lorebooks/${cbId}/entries/${cbEntryId}`, { body: { expected_revision: 2 } });
  check('DELETE chat lorebook entry ok', cbEntryDel.status === 200);
  const cbDel = await request('DELETE', `/chats/c2/lorebooks/${cbId}`, { body: { expected_revision: 2 } });
  check('DELETE chat lorebook ok', cbDel.status === 200);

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
  const starPromote = await request('PATCH', `/chats/c2/starred/${starNoteId}`, {
    body: { expected_revision: 3, promote: true },
  });
  check('PATCH chat starred promote clears transient/ignore-budget', starPromote.status === 200 && starPromote.body.note.missing === false);
  const starChatBooks = await request('GET', '/chats/c2/lorebooks');
  const notesBook = starChatBooks.body.books.find((b) => b.name === 'Notes');
  const notesBookGet = await request('GET', `/chats/c2/lorebooks/${notesBook.id}`);
  const promotedEntry = notesBookGet.body.entries.find((e) => e.key === 'Quick Note');
  check(
    'promoted quick note is normal lore (transient/ignore_budget cleared)',
    !('transient' in promotedEntry.spec) && !('ignore_budget' in promotedEntry.spec),
  );
  // Dangling pin: delete underlying chat entry then list reports missing (remove-only).
  const danglingEntry = await request('POST', `/chats/c2/lorebooks/${notesBook.id}/entries`, {
    body: { key: 'Dangling', position: 5, spec: { description: 'Will be deleted.' } },
  });
  const danglingNote = await request('POST', '/chats/c2/starred', {
    body: { book_scope: 'chat', entry_id: danglingEntry.body.entry.id, lorebook_id: notesBook.id, title: '', text: '', comment: '' },
  });
  await request('DELETE', `/chats/c2/lorebooks/${notesBook.id}/entries/${danglingEntry.body.entry.id}`, {
    body: { expected_revision: 1 },
  });
  const starListDangling = await request('GET', '/chats/c2/starred');
  const dangling = starListDangling.body.notes.find((n) => n.id === danglingNote.body.note.id);
  check('dangling starred pin resolves missing', dangling && dangling.missing === true && dangling.title === '' && dangling.text === '');
  const starPatchMissing = await request('PATCH', `/chats/c2/starred/${danglingNote.body.note.id}`, {
    body: { expected_revision: 1, comment: 'nope' },
  });
  expectError('PATCH missing starred note -> 400 remove-only', starPatchMissing, 400, 'validation');
  const starDelMissing = await request('DELETE', `/chats/c2/starred/${danglingNote.body.note.id}`, {
    body: { expected_revision: 1 },
  });
  check('DELETE missing starred note ok', starDelMissing.status === 200);

  // 8. Commands ---------------------------------------------------------------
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
  check('send frames ordering start -> commit user -> stage start -> deltas -> commit assistant -> stage done -> job_done',
    sendFrames[1].event === 'commit' &&
      sendFrames[1].data.rows[0].role === 'user' &&
      sendFrames[1].data.rows[0].text === sendText &&
      sendFrames[2].event === 'stage' &&
      sendFrames[2].data.state === 'start' &&
      sendFrames[3].event === 'delta' &&
      sendFrames[3].data.sequence === 1 &&
      sendFrames[sendFrames.length - 1].event === 'job_done',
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
      universeDone.data.outcome.prompt === 'Illustration of The Ember Tavern: Seed demo universe' &&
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

  // D-110 chat image row routes: update/anchor/move/delete/group-delete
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
    body: { expected_revision: 1, prompt: '  new prompt  ', negative: ' new neg ', focus: ' new focus ' },
  });
  check(
    'PUT chat image replaces trimmed metadata + bumps revision',
    imgUpdate.status === 200 &&
      imgUpdate.body.id === 'img-root' &&
      imgUpdate.body.prompt === 'new prompt' &&
      imgUpdate.body.negative === 'new neg' &&
      imgUpdate.body.focus === 'new focus' &&
      imgUpdate.body.revision === 2 &&
      imgUpdate.body.position === 3500 &&
      imgUpdate.body.anchor_turn_id === imgRootAnchor,
  );
  assertSchema('ChatImageResponseSchema', imgUpdate.body, 'image update');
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

  // Chat stage/candidate routes (GET state.stages + select/remove/flush)
  const stageChat = await request('POST', '/chats', {
    body: {
      name: 'Stage Chat',
      universe_id: 'u1',
      scenario: 'A Rainy Evening',
      connection_id: 'conn1',
      promptbook_refs: [],
      greeting_index: 0,
    },
  });
  const stageChatId = stageChat.body.chat.id;
  const stageSend = await request('POST', `/chats/${stageChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-stage-send' },
    body: { type: 'send', payload: { text: 'Stage baseline message.' } },
  });
  await waitForJob(stageSend.body.job_id);
  const stageState0 = await request('GET', `/chats/${stageChatId}/state`);
  const stageUserRow = stageState0.body.rows.find((r) => r.role === 'user');
  check(
    'GET chat state exposes overlay stage candidates',
    stageState0.status === 200 &&
      stageState0.body.stages.length === 1 &&
      stageState0.body.stages[0].stage === 'main' &&
      stageState0.body.stages[0].candidates.length === 1 &&
      stageState0.body.stages[0].selected === 0,
  );
  const stageRegen = await request('POST', `/chats/${stageChatId}/actions`, {
    headers: { 'Idempotency-Key': 'smoke-stage-regen' },
    body: { type: 'regenerate', payload: { keepThrough: stageUserRow.id } },
  });
  check('POST regenerate action accepted for stage variants', stageRegen.status === 202 && typeof stageRegen.body.job_id === 'string');
  await waitForJob(stageRegen.body.job_id);
  const stageState1 = await request('GET', `/chats/${stageChatId}/state`);
  const twoCand = stageState1.body.stages.find((s) => s.stage === 'main');
  check(
    'regenerate accumulates stage candidates (2/2 selected)',
    Boolean(twoCand) && twoCand.candidates.length === 2 && twoCand.selected === 1,
  );
  const stageSelect = await request('POST', `/chats/${stageChatId}/stages/main/select`, { body: { index: 0 } });
  check(
    'POST stages/{stage}/select flushes bound row',
    stageSelect.status === 200 &&
      stageSelect.body.stage.selected === 0 &&
      stageSelect.body.stage.dirty === false &&
      stageSelect.body.row &&
      stageSelect.body.row.text === twoCand.candidates[0],
  );
  assertSchema('ChatStageResponseSchema', stageSelect.body, 'select');
  const stageFlush = await request('POST', `/chats/${stageChatId}/stages/flush`, { body: {} });
  check('POST stages/flush lists committed stages', stageFlush.status === 200 && stageFlush.body.stages.some((s) => s.stage === 'main'));
  assertSchema('ChatStagesResponseSchema', stageFlush.body);
  const stageRemove = await request('POST', `/chats/${stageChatId}/stages/main/remove`, { body: { index: 0 } });
  check(
    'POST stages/{stage}/remove drops candidate and keeps bound row',
    stageRemove.status === 200 &&
      stageRemove.body.stage.candidates.length === 1 &&
      stageRemove.body.stage.selected === 0 &&
      stageRemove.body.row &&
      stageRemove.body.row.text === stageRemove.body.stage.candidates[0],
  );
  assertSchema('ChatStageResponseSchema', stageRemove.body, 'remove');
  const stageBad = await request('POST', `/chats/${stageChatId}/stages/main/select`, { body: { index: 9 } });
  expectError('POST stages select out of range -> 400', stageBad, 400, 'validation');
  const stageMissing = await request('POST', `/chats/${stageChatId}/stages/nope/select`, { body: { index: 0 } });
  expectError('POST stages select unknown stage -> 404', stageMissing, 404, 'not_found');

  // 10. UI-state datastore + feed ------------------------------------------
  const feed = await fetchSse('/ui-state/events?after=0');
  check(
    'ui-state feed SSE headers',
    feed.response.status === 200 &&
      String(feed.response.headers.get('content-type') ?? '').startsWith('text/event-stream') &&
      feed.response.headers.get('cache-control') === 'no-cache' &&
      feed.response.headers.get('x-accel-buffering') === 'no' &&
      feed.reader,
  );
  const uiBase = '/ui-state/default/ui.prefs/theme?scope=ui';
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
  const tooLarge = await request('PUT', '/ui-state/default/ui.prefs/huge?scope=ui', {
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
      frame.data.ui === 'default' &&
      frame.data.namespace === 'ui.prefs' &&
      frame.data.key === 'theme' &&
      frame.data.scope === 'ui' &&
      frame.data.seq === index + 1 &&
      frame.data.revision === index + 1 &&
      !('value' in frame.data),
    ),
  );
  for (const frame of feedFrames) assertSchema('UIStateEventResponseSchema', frame.data, 'feed put');
  feed.reader.cancel();

  const readBatch = await request('POST', '/ui-state/read', {
    body: { ui: 'default', scopes: ['ui'], select: { 'ui.prefs': ['theme'] } },
  });
  check(
    'POST ui-state/read returns rows + limits',
    readBatch.status === 200 &&
      readBatch.body.ui === 'default' &&
      readBatch.body.rows.length === 1 &&
      readBatch.body.rows[0].key === 'theme' &&
      readBatch.body.rows[0].revision === 3 &&
      readBatch.body.limits.rows_per_ui === 65536 &&
      readBatch.body.limits.bytes_per_ui === 8388608 &&
      readBatch.body.limits.bytes_per_profile === 67108864 &&
      readBatch.body.limits.row_bytes === 1048576,
  );
  assertSchema('UIStateReadResponseSchema', readBatch.body);
  const readEmptySelect = await request('POST', '/ui-state/read', { body: { ui: 'default', select: {} } });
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
  const missingRow = await request('GET', '/ui-state/default/ui.prefs/missing?scope=ui');
  expectError('GET missing ui-state row -> 404', missingRow, 404, 'not_found');
  const deleteRow = await request('DELETE', uiBase, { body: {} });
  check('DELETE ui-state row ok', deleteRow.status === 200 && deleteRow.body && Object.keys(deleteRow.body).length === 0);
  await request('PUT', '/ui-state/default/ui.prefs/second?scope=ui', { body: { revision: 0, value: { a: 1 } } });
  const deleteNs = await request('DELETE', '/ui-state/default/ui.prefs?scope=ui', { body: {} });
  check('DELETE ui-state namespace returns deleted count', deleteNs.status === 200 && deleteNs.body.deleted === 1);
  assertSchema('UIStateDeleteNamespaceResponseSchema', deleteNs.body);
  const invalidNs = await request('PUT', '/ui-state/default/Bad.Name/key?scope=ui', { body: { revision: 0, value: 1 } });
  expectError('ui-state invalid namespace -> 400', invalidNs, 400, 'validation');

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
      status.body.compression.provider === 'auto' &&
      status.body.compression.ready === true,
  );
  assertSchema('SyscontrolStatusSchema', status.body);
  const restart = await request('POST', '/admin/restart', { body: {} });
  check('POST /admin/restart accepted', restart.status === 200 && restart.body.accepted === true);
  assertSchema('AdminOpsAcceptedResponseSchema', restart.body);
  const relisten = await request('POST', '/admin/relisten', { body: {} });
  check('POST /admin/relisten accepted', relisten.status === 200 && relisten.body.accepted === true);
  const companionStart = await request('POST', '/admin/companion/start', { body: {} });
  check('POST /admin/companion/start', companionStart.status === 200 && companionStart.body.status.running === true && companionStart.body.status.ready === true);
  assertSchema('CompanionActionResponseSchema', companionStart.body);
  const companionStop = await request('POST', '/admin/companion/stop', { body: {} });
  check('POST /admin/companion/stop', companionStop.status === 200 && companionStop.body.status.running === false);
  const companionBad = await request('POST', '/admin/companion/explode', { body: {} });
  expectError('POST /admin/companion invalid action -> 400', companionBad, 400, 'validation');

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

  // UI-state row before reset
  await request('PUT', '/ui-state/default/ui.prefs/preReset?scope=ui', { body: { revision: 0, value: { keep: false } } });
  const profileBeforeReset = await request('GET', '/profile/config');
  const reset = await request('POST', '/profile/reset', { body: {} });
  check(
    'POST /profile/reset defaults preserve connections/secrets and clear ui-state',
    reset.status === 200 &&
      reset.body.revision > profileBeforeReset.body.revision &&
      reset.body.values.generation.api_slots === 2 &&
      reset.body.values.image.connection_id === '' &&
      typeof reset.body.catalog_hash === 'string',
  );
  assertSchema('ProfileResetResponseSchema', reset.body);
  const afterResetRow = await request('GET', '/ui-state/default/ui.prefs/preReset?scope=ui');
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
  const clearOk = await request('POST', '/account/password/clear', {
    jar: loginReqJar,
    body: { current_password: 'localpass123' },
  });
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

  // Unknown route / method envelopes
  const unknownRoute = await request('GET', '/chats/c1/not-a-route');
  expectError('unknown API path -> 404 JSON envelope', unknownRoute, 404, 'not_found');
  const wrongMethod = await request('DELETE', '/capabilities', { body: {} });
  check('known path wrong method -> 405 with Allow', wrongMethod.status === 405 && String(wrongMethod.headers.get('allow') ?? '').includes('GET'), `status=${wrongMethod.status} allow=${wrongMethod.headers.get('allow')}`);
  assertSchema('ErrorEnvelopeSchema', wrongMethod.body, '405');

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
