// Dev-only in-memory mock of the real Chronicles Decree HTTP API for ui/nuxtui.
// Tooling only: never imported by src/. Wired into Vite dev/preview via
// mockApiPlugin() and into scripts/mock-server.mjs via createMockHandler().
// Requests/responses are decoded/validated against the generated contract.
// Parity notes: contract requests mirror Go zero-value decoding for omitted or
// null non-pointer fields plus Go-style unknown-field/type detail wording;
// ui-state PUT mirrors Go int64 revision/schema_version decode (zero-value
// create; lexical floats rejected); chat DELETE mirrors server live-action
// guard, chat scope removal (`scope_removed` always emitted), and chat
// job/stream/action cleanup; auth mirrors per-action throttling
// (`auth.throttle.*`, action|account|ip keys, 429 throttled + retry_after +
// Retry-After), token-registry sessions with transparent refresh rotation,
// generation/grace replay + reuse revocation, validations, audit details, and
// admin/account ordering (origin check precedes dispatch).

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { crc32, inflateSync } from 'node:zlib';
import { state, tick, allocId, drawnPicture, resetMockState } from './mock-state.mjs';
import {
  HttpError,
  isPlainObject,
  cloneJson,
  writeJson,
  sendError,
  sendBytes,
  readRawBody,
  parseMultipart,
  mergeSparse,
  applyClear,
  deepMerge,
  getPath,
  parseCookies,
  appendSetCookie,
  clearCookie,
  randomHex,
  topLevelJsonRawValues,
  countTokens,
  detectImageMime,
  makePngBuffer,
  makeSilentWav,
  stableStringify,
  slugify,
  identityDateCode,
  identityHasPrefix,
  identityCodeOf,
  identityDisplayName,
  identityCanonical,
  identityCreatedDate,
  identityParseCreatedDate,
  identityAllocate,
} from './mock-util.mjs';
import {
  routeTable,
  schemaExportCount,
  compiledRoutes,
  apiFirstSegments,
  matchRoute,
  firstSegment,
  decodeJsonRequest,
  validateResponse,
  getSchema,
  defaultsSnapshot,
  profileSchema,
  appSchema,
  validateProfilePatch,
  validateProfileValues,
  expandPatch,
  validateSystemPatch,
  systemConfigEffects,
  validateRegexRuleSet,
  draftShares,
  validateChatSettingsResult,
  parseChatSettingValue,
  CHAT_SETTING_DEFAULTS,
  CHAT_SETTING_SPECS,
  validateLoreSpec as validateLoreSpecContract,
  validateScrollConfigValue,
  validatePartyConfigValue,
  validateScrollConfigError,
  validatePartyConfigError,
  normalizeConnectionOptions,
  validateCardRegex,
  validateExtensionDefinitions,
  validateGuidedOverrides,
  resolveGuidedPromptConfig,
  guidedStyles,
  prepareGuidedPrompt,
  GUIDED_WEB_SEARCH_PROTOCOLS,
} from './mock-contract.mjs';
import {
  uiStateRead,
  uiStateGet,
  uiStatePut,
  uiStateDelete,
  uiStateDeleteNamespace,
  uiStateFeed,
  removeUiScope,
  resetUiState,
} from './mock-uistate.mjs';
import {
  chatDto,
  chatRowDto,
  chatSettingsDto,
  partyDto,
  partyMemberDto,
  chatImageDto,
  chatLorebookEntryDto,
  extensionRecordDto,
  entityMediaAssetDto,
  deriveChatRows,
  sortedRows,
  sortedImages,
  isBoundaryRow,
  nextFreePosition,
  getChat,
  requireChat,
  addChatRow,
  touchChat,
  findRow,
  findSpeechPreview,
  searchChat,
  searchProfile,
  chatCommandResult,
  submitOwnerAction,
  jobEventsSse,
  getJobView,
  activeActionsForOwner,
  runningJobsForOwner,
  activeActionConflictDetails,
  cancelChatWork,
  configureMockStreamHold,
  configureMockStreamScript,
  releaseMockStream,
  mockStreamDiagnostics,
  recordMockCacheIntent,
  mockCacheIntentDiagnostics,
  newShortId,
} from './mock-chat.mjs';

const MAX_BODY = 64 * 1024 * 1024;
const MAX_GALLERY_FILE_BYTES = 8 * 1024 * 1024;
const MAX_GALLERY_TAGS = 32;
const MAX_GALLERY_TAG_RUNES = 64;
const MAX_GALLERY_NOTE_RUNES = 500;
const RESERVED_SHORTCUTS = new Set([
  'search',
  'roll',
  'image',
  'img',
  'party',
  'db',
  'compress',
  'summary',
  'lastreply',
  'store',
  'expression',
  'background',
  'scene',
  'choices',
  'if',
  'calc',
]);

// --- Error + response helpers -----------------------------------------------

function bad(message, detail) {
  return new HttpError(400, 'validation', message, detail ? { detail } : {});
}

function notFound(message = 'not found') {
  return new HttpError(404, 'not_found', message);
}

function conflict(message, current) {
  return new HttpError(409, 'conflict', message, current === undefined ? {} : { current });
}

function forbidden(message) {
  return new HttpError(403, 'forbidden', message);
}

function unauthorized(message) {
  return new HttpError(401, 'unauthorized', message);
}

function stepUpRequired() {
  return new HttpError(403, 'step_up_required', 'session signals changed; password step-up required');
}

function ok(body, status = 200) {
  return { status, body };
}

function empty() {
  return { status: 200, body: {} };
}

// noContent is the answer of a 204 route: no body, no content type.
function noContent() {
  return { status: 204, body: undefined };
}

// --- ui-state PUT request decode ----------------------------------------------
// Mirrors Go UIStatePutRequest decoding: revision/schema_version are int64
// fields where missing/null decode to zero (revision 0 = create), non-integer or
// lexical float tokens (e.g. 1.0) fail decoding before the manager (400 invalid
// request body), while negative ints pass decode and fail manager validation.
const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;

function goUnmarshalDetail(token, field) {
  const text = String(token).trim();
  let label = text;
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(text)) label = `number ${text}`;
  else if (text.startsWith('"')) label = 'string';
  else if (text === 'true' || text === 'false') label = 'bool';
  else if (text.startsWith('{')) label = 'object';
  else if (text.startsWith('[')) label = 'array';
  return `json: cannot unmarshal ${label} into Go struct field UIStatePutRequest.${field} of type int64`;
}

function parseGoInt64Token(token, field) {
  const text = String(token).trim();
  if (text === 'null') return 0;
  if (/^-?(0|[1-9]\d*)$/.test(text)) {
    const big = BigInt(text);
    if (big >= INT64_MIN && big <= INT64_MAX) return Number(big);
  }
  throw new HttpError(400, 'validation', 'invalid request body', {
    detail: goUnmarshalDetail(text, field),
  });
}

function decodeUiStatePutRequest(route, rawBody, contentType) {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  const trimmed = text.trim();
  if (trimmed === '' || trimmed[0] !== '{') return decodeJsonRequest(route, rawBody, contentType);
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return decodeJsonRequest(route, rawBody, contentType);
  }
  if (!isPlainObject(parsed)) return decodeJsonRequest(route, rawBody, contentType);
  if (contentType !== undefined && String(contentType).trim() !== '') {
    const mediaType = String(contentType).split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      throw new HttpError(415, 'validation', 'Content-Type must be application/json');
    }
  }
  const props = topLevelJsonRawValues(trimmed);
  const normalized = { ...parsed };
  let revision = 0;
  for (const token of props.get('revision') ?? []) {
    revision = parseGoInt64Token(token, 'revision');
  }
  normalized.revision = revision;
  if (props.has('schema_version')) {
    let schemaVersion = 0;
    for (const token of props.get('schema_version') ?? []) {
      schemaVersion = parseGoInt64Token(token, 'schema_version');
    }
    normalized.schema_version = schemaVersion;
  } else {
    delete normalized.schema_version;
  }
  return decodeJsonRequest(route, Buffer.from(JSON.stringify(normalized), 'utf8'), contentType);
}

function parseQueryInt(query, name, { min = 0, def = null } = {}) {
  const raw = query.get(name);
  if (raw === null || raw === undefined || String(raw).trim() === '') return def;
  const text = String(raw).trim();
  if (!/^-?\d+$/.test(text)) {
    throw bad(`invalid ${name}`, `${name} must be an integer`);
  }
  const value = Number.parseInt(text, 10);
  if (value < min) {
    throw bad(`invalid ${name}`, `${name} must be >= ${min}`);
  }
  return value;
}

function chatParam(ctx, name, label) {
  const value = ctx.params[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw bad(`invalid ${label}`, `${name} is required`);
  }
  return value;
}

function isLoopbackRequest(req) {
  const addr = req.socket?.remoteAddress ?? '';
  if (!addr) return true;
  const clean = addr.replace(/^::ffff:/, '');
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

function authSummary() {
  const userCount = state.accounts.length;
  const mode = userCount > 1 ? 'multi' : 'single';
  let loginRequired = userCount > 1;
  let autoLogin = false;
  if (userCount === 1) {
    const sole = state.accounts[0];
    loginRequired = sole.has_password === true;
    autoLogin = sole.active !== false && sole.is_admin === true && sole.has_password !== true;
  }
  return { userCount, hasAccounts: userCount > 0, mode, loginRequired, autoLogin };
}

function solePasswordlessAdmin(account) {
  return (
    state.accounts.length === 1 &&
    account.active !== false &&
    account.is_admin === true &&
    account.has_password !== true
  );
}

function tryAutoEnter(ctx) {
  if (state.accounts.length !== 1) return null;
  const account = state.accounts[0];
  if (!solePasswordlessAdmin(account)) return null;
  const session = createSessionFamily(account, ctx);
  const detail = { family_id: session.id };
  const prefix = requestIpPrefix(ctx.req);
  if (prefix !== '') detail.ip_prefix = prefix;
  addAudit(account.id, 'auto_enter', detail);
  setSessionCookies(ctx, session);
  ctx.auth = { session, account };
  return ctx.auth;
}

function simpleFingerprint(value) {
  return `fp-${createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 16)}`;
}

function humanDisplayName(name) {
  const text = String(name ?? '').trim();
  if (!text) return '';
  return text
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function cleanTags(tags) {
  if (!Array.isArray(tags)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function assertExpectedRevision(expected, current, currentBody) {
  if (expected !== current) {
    throw conflict('revision conflict', currentBody);
  }
}

// --- Auth / session / cookie helpers ----------------------------------------

const PUBLIC_ROUTES = new Set([
  'health.get',
  'capabilities.get',
  'auth.status',
  'auth.setup',
  'auth.login',
  'auth.refresh',
  'auth.logout',
  'invitations.accept',
  'public.media',
]);

function routeAccess(route) {
  if (PUBLIC_ROUTES.has(route.id)) return 'public';
  if (route.id.startsWith('admin.')) return 'admin';
  return 'session';
}

// --- Auth policy, throttle, and signed-token registry ------------------------
// Mirrors server/internal/auth: policy values come from the effective
// application config (`auth.*`, defaults 15m access / 30d refresh / 30s grace /
// 72h invite / 8 password min / 5 attempts per 300s with 900s lockout), the
// throttle keys `action|account|ip` and keeps Allow/RecordFailure/Reset
// semantics, and sessions issue tokens recorded with kid/sub/fam/dev/gen/iat/exp
// (the dev mock's equivalent of HMAC-signed family tokens).

const THROTTLE_PRUNE_THRESHOLD = 1024;

function authPolicyConfig() {
  const values = applicationConfigValues(state.systemConfig?.values ?? {});
  const pick = (path, def, { allowZero = false } = {}) => {
    const raw = getPath(values, path);
    if (typeof raw === 'number' && Number.isInteger(raw) && (raw > 0 || (allowZero && raw === 0))) {
      return raw;
    }
    return def;
  };
  return {
    accessTtlMs: pick('auth.access_ttl_seconds', 15 * 60) * 1000,
    refreshTtlMs: pick('auth.refresh_ttl_seconds', 30 * 86400) * 1000,
    graceMs: pick('auth.refresh_grace_seconds', 30, { allowZero: true }) * 1000,
    inviteTtlMs: pick('auth.invite_ttl_seconds', 72 * 3600) * 1000,
    passwordMin: pick('auth.password_min_length', 8),
    throttle: {
      maxAttempts: pick('auth.throttle.max_attempts', 5),
      windowMs: pick('auth.throttle.window_seconds', 300) * 1000,
      lockoutMs: pick('auth.throttle.lockout_seconds', 900) * 1000,
    },
  };
}

// Bare loopback placeholder for throttle keys when the mock request has no
// socket/remote address (dev HTTP requests map loopback here; server keys use
// the bare remote IP).
function requestClientIp(req) {
  let addr = String(req.socket?.remoteAddress ?? '').trim();
  if (addr.startsWith('::ffff:')) addr = addr.slice(7);
  if (!addr || addr === 'localhost' || addr === '::1') return '127.0.0.1';
  return addr;
}

function throttleKey(action, account, ip) {
  return `${action}|${account}|${ip}`;
}

function throttleAllow(key) {
  const entries = state.authThrottle;
  const entry = entries.get(key);
  if (!entry) return;
  const now = Date.now();
  if (entry.lockedUntil !== 0 && now < entry.lockedUntil) {
    let retryAfter = Math.ceil((entry.lockedUntil - now) / 1000);
    if (retryAfter < 1) retryAfter = 1;
    throw new HttpError(429, 'throttled', 'too many attempts; try again later', {
      retry_after: retryAfter,
    });
  }
  const policy = authPolicyConfig().throttle;
  if (
    entry.lockedUntil !== 0 ||
    (entry.windowStart !== 0 && now - entry.windowStart >= policy.windowMs)
  ) {
    entries.delete(key);
  }
}

function throttleRecordFailure(key) {
  const policy = authPolicyConfig().throttle;
  const entries = state.authThrottle;
  const now = Date.now();
  let entry = entries.get(key);
  if (!entry) {
    entry = { attempts: 0, windowStart: 0, lockedUntil: 0 };
    entries.set(key, entry);
    if (entries.size > THROTTLE_PRUNE_THRESHOLD) throttlePruneLocked(entries, now, policy);
  }
  if (entry.lockedUntil !== 0) {
    if (now < entry.lockedUntil) return;
    entry.attempts = 0;
    entry.windowStart = 0;
    entry.lockedUntil = 0;
  }
  if (entry.windowStart === 0 || now - entry.windowStart >= policy.windowMs) {
    entry.windowStart = now;
    entry.attempts = 0;
  }
  entry.attempts += 1;
  if (entry.attempts >= policy.maxAttempts) {
    entry.attempts = 0;
    entry.windowStart = 0;
    entry.lockedUntil = now + policy.lockoutMs;
  }
}

function throttleReset(key) {
  state.authThrottle.delete(key);
}

function throttlePruneLocked(entries, now, policy) {
  for (const [key, entry] of [...entries.entries()]) {
    if (entry.lockedUntil !== 0) {
      if (now >= entry.lockedUntil) entries.delete(key);
      continue;
    }
    if (entry.windowStart !== 0 && now - entry.windowStart >= policy.windowMs) entries.delete(key);
  }
  if (entries.size <= THROTTLE_PRUNE_THRESHOLD) return;
  const ages = [...entries.entries()].map(([key, entry]) => {
    let at = entry.windowStart;
    if (entry.lockedUntil !== 0 && (at === 0 || entry.lockedUntil < at)) at = entry.lockedUntil;
    return { key, at };
  });
  ages.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const excess = entries.size - THROTTLE_PRUNE_THRESHOLD;
  for (let i = 0; i < excess && i < ages.length; i += 1) entries.delete(ages[i].key);
}

function registerAccessToken(session, now, ttlMs) {
  const token = randomHex(20);
  const exp = now + ttlMs;
  state.authTokens.set(token, {
    type: 'access',
    kid: session.signing_key_id,
    sub: session.account_id,
    fam: session.id,
    dev: session.device_id,
    gen: session.generation,
    iat: now,
    exp,
  });
  session.access_token = token;
  session.access_expires_at = exp;
  return token;
}

function registerRefreshToken(session, now, exp) {
  const token = randomHex(24);
  state.authTokens.set(token, {
    type: 'refresh',
    kid: session.signing_key_id,
    sub: session.account_id,
    fam: session.id,
    dev: session.device_id,
    gen: session.generation,
    iat: session.issued_at ?? now,
    exp,
  });
  session.refresh_token = token;
  return token;
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function accountDto(account) {
  return {
    id: account.id,
    username: account.username,
    is_admin: account.is_admin === true,
    active: account.active !== false,
    has_password: account.has_password === true,
    idle_logout_minutes: account.idle_logout_minutes ?? 0,
    ui: account.ui ?? '',
    media_limit_bytes: account.media_limit_bytes ?? 0,
    created_at: account.created_at,
    updated_at: account.updated_at,
    revision: account.revision,
  };
}

function sessionInfoDto(session, currentFamilyId) {
  return {
    id: session.id,
    device_id: session.device_id,
    signing_key_id: session.signing_key_id,
    current: Boolean(currentFamilyId) && session.id === currentFamilyId,
    generation: session.generation,
    bound_user_agent_hash: session.bound_user_agent_hash,
    bound_ip_prefix: session.bound_ip_prefix,
    issued_at: session.issued_at,
    expires_at: session.expires_at,
    grace_until: session.grace_until ?? 0,
    step_up_at: session.step_up_at ?? 0,
    revoked_at: session.revoked_at ?? 0,
    created_at: session.created_at,
    updated_at: session.updated_at,
    revision: session.revision,
  };
}

function sessionResponseDto(session, account) {
  return {
    account: accountDto(account),
    access_expires_at: session.access_expires_at,
    refresh_expires_at: session.refresh_expires_at,
  };
}

function setSessionCookies(ctx, session) {
  appendSetCookie(ctx.res, 'cd_access', session.access_token, session.access_expires_at);
  appendSetCookie(ctx.res, 'cd_refresh', session.refresh_token, session.refresh_expires_at);
  appendSetCookie(ctx.res, 'cd_device', session.device_id, session.refresh_expires_at);
}

function clearSessionCookies(ctx) {
  clearCookie(ctx.res, 'cd_access');
  clearCookie(ctx.res, 'cd_refresh');
  clearCookie(ctx.res, 'cd_device');
}

function requestUserAgent(req) {
  return String(req.headers?.['user-agent'] ?? 'mock-agent');
}

function requestUserAgentHash(req) {
  return createHash('sha256').update(requestUserAgent(req)).digest('hex');
}

// Session IP-prefix signal (IPv4 /24, IPv6 /48). Loopback forms normalize to
// the seeded '127.0.0.0/24' prefix so localhost IPv4/IPv6 sockets stay stable.
function requestIpPrefix(req) {
  let addr = String(req.socket?.remoteAddress ?? '').trim();
  if (addr.startsWith('::ffff:')) addr = addr.slice(7);
  if (!addr || addr === 'localhost' || addr === '::1' || addr.startsWith('127.')) {
    return '127.0.0.0/24';
  }
  const family = isIP(addr);
  if (family === 4) {
    const parts = addr.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (family === 6) {
    const groups = addr.split(':');
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return addr;
}

function sessionSignalDrift(session, req) {
  return (
    requestUserAgentHash(req) !== session.bound_user_agent_hash ||
    requestIpPrefix(req) !== session.bound_ip_prefix
  );
}

function createSessionFamily(account, ctx) {
  const policy = authPolicyConfig();
  const now = Date.now();
  const stamp = tick();
  const deviceId = randomHex(12);
  const expiresAt = now + policy.refreshTtlMs;
  const session = {
    id: allocId('s'),
    account_id: account.id,
    device_id: deviceId,
    signing_key_id: state.activeSigningKeyId,
    generation: 1,
    access_token: '',
    refresh_token: '',
    bound_user_agent_hash: requestUserAgentHash(ctx.req),
    bound_ip_prefix: requestIpPrefix(ctx.req),
    issued_at: stamp,
    access_expires_at: now + policy.accessTtlMs,
    refresh_expires_at: expiresAt,
    expires_at: expiresAt,
    grace_until: 0,
    step_up_at: stamp,
    revoked_at: 0,
    created_at: stamp,
    updated_at: stamp,
    revision: 1,
  };
  state.sessions.push(session);
  registerAccessToken(session, now, policy.accessTtlMs);
  registerRefreshToken(session, now, expiresAt);
  return session;
}

// Resolves an access token against the token registry and its session family.
// Mirrors auth.Manager.ResolveSession: invalid/expired token -> invalid or
// expired access token; missing/mismatched family -> invalid session; revoked
// family -> session has been revoked; device mismatch/inactive account ->
// forbidden; signal drift is returned as stepUpRequired (waived for the sole
// passwordless admin).
function resolveSessionTokens(accessToken, deviceOverride, ctx) {
  const now = Date.now();
  const rec = state.authTokens.get(accessToken);
  if (!rec || rec.type !== 'access' || now >= rec.exp || !rec.sub || !rec.fam || rec.gen < 1) {
    throw unauthorized('invalid or expired access token');
  }
  const session = state.sessions.find((s) => s.id === rec.fam);
  if (!session) throw unauthorized('invalid session');
  if (session.revoked_at !== 0) throw unauthorized('session has been revoked');
  if (rec.sub !== session.account_id || rec.kid !== session.signing_key_id) {
    throw unauthorized('invalid session');
  }
  const device = deviceOverride !== undefined ? deviceOverride : (ctx.cookies.cd_device ?? '');
  if (
    session.device_id !== '' &&
    (rec.dev !== session.device_id || device === '' || device !== session.device_id)
  ) {
    throw forbidden('device mismatch');
  }
  const account = state.accounts.find((a) => a.id === session.account_id);
  if (!account) throw unauthorized('invalid session');
  if (account.active === false) throw forbidden('account is inactive');
  let stepUpRequired = sessionSignalDrift(session, ctx.req);
  if (stepUpRequired && account.has_password !== true && solePasswordlessAdmin(account)) {
    stepUpRequired = false;
  }
  return { session, account, stepUpRequired };
}

function resolveSession(ctx) {
  const access = ctx.cookies.cd_access;
  if (!access) return null;
  return resolveSessionTokens(access, undefined, ctx);
}

// Mirrors auth.Manager.Refresh: valid current generation rotates in place
// (generation+1, slid refresh expiry, grace window, new access+refresh tokens);
// previous generation inside grace re-mints a fresh access token/expiry while
// keeping the winning refresh credential; stale-generation/post-grace reuse,
// device mismatch, inactive account, or family/account mismatch revokes the
// family; random/expired tokens fail without revoking.
function refreshSessionTokens(refreshToken, callerDeviceId, ctx) {
  const now = Date.now();
  const rec = refreshToken ? state.authTokens.get(refreshToken) : null;
  if (!rec || rec.type !== 'refresh' || now >= rec.exp || !rec.sub || !rec.fam || rec.gen < 1) {
    throw unauthorized('invalid or expired refresh token');
  }
  const session = state.sessions.find((s) => s.id === rec.fam);
  if (!session) throw unauthorized('invalid session');
  if (session.revoked_at !== 0) throw unauthorized('session has been revoked');
  if (rec.sub !== session.account_id || rec.kid !== session.signing_key_id) {
    revokeSessionFamily(session);
    throw unauthorized('invalid session');
  }
  if (
    session.device_id !== '' &&
    (rec.dev !== session.device_id || callerDeviceId === '' || callerDeviceId !== session.device_id)
  ) {
    revokeSessionFamily(session);
    throw forbidden('device mismatch');
  }
  const account = state.accounts.find((a) => a.id === session.account_id);
  if (!account) {
    revokeSessionFamily(session);
    throw unauthorized('invalid session');
  }
  if (account.active === false) {
    revokeSessionFamily(session);
    throw forbidden('account is inactive');
  }
  const policy = authPolicyConfig();
  if (rec.gen === session.generation && refreshToken === session.refresh_token) {
    const stamp = tick();
    session.generation += 1;
    session.expires_at = now + policy.refreshTtlMs;
    session.refresh_expires_at = session.expires_at;
    session.grace_until = policy.graceMs > 0 ? now + policy.graceMs : 0;
    session.updated_at = stamp;
    session.revision += 1;
    registerAccessToken(session, now, policy.accessTtlMs);
    registerRefreshToken(session, now, session.expires_at);
    return { session, account };
  }
  if (rec.gen === session.generation - 1 && session.grace_until !== 0 && now < session.grace_until) {
    registerAccessToken(session, now, policy.accessTtlMs);
    return { session, account };
  }
  revokeSessionFamily(session);
  throw unauthorized('refresh token is no longer valid');
}

// Edge viaRefresh: rotate through the refresh cookie, write the replacement
// cookies, then resolve the new access token (drift reported as stepUpRequired).
function viaRefresh(ctx) {
  const result = refreshSessionTokens(
    ctx.cookies.cd_refresh ?? '',
    ctx.cookies.cd_device ?? '',
    ctx,
  );
  setSessionCookies(ctx, result.session);
  return resolveSessionTokens(result.session.access_token, result.session.device_id, ctx);
}

// Edge authenticate for session/admin routes: access cookie first (hard verdicts
// propagate), Unauthorized falls back to the refresh cookie; absent refresh keeps
// the original error. A refusal never clears cookies: they may be a newer sign-in's.
function authenticateRequest(ctx, allowSignalDrift) {
  const access = ctx.cookies.cd_access ?? '';
  const hadAccess = access !== '';
  if (hadAccess) {
    try {
      const resolved = resolveSession(ctx);
      if (resolved) {
        if (resolved.stepUpRequired && !allowSignalDrift) throw stepUpRequired();
        return resolved;
      }
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 401) throw error;
    }
  }
  const refreshToken = ctx.cookies.cd_refresh ?? '';
  if (!refreshToken) {
    if (hadAccess) throw unauthorized('invalid or expired access token');
    throw unauthorized('authentication required');
  }
  const resolved = viaRefresh(ctx);
  if (resolved.stepUpRequired && !allowSignalDrift) throw stepUpRequired();
  return resolved;
}

// Edge tryStatusSession for GET /auth/status: valid access resolves (drift
// reports step-up); an Unauthorized access verdict falls back to the refresh
// cookie; hard credential verdicts stay anonymous; failed refresh stays
// anonymous without clearing cookies.
function tryStatusSession(ctx) {
  const access = ctx.cookies.cd_access ?? '';
  if (access !== '') {
    try {
      const resolved = resolveSession(ctx);
      if (resolved) {
        if (resolved.stepUpRequired) {
          ctx.stepUpRequired = true;
          return;
        }
        ctx.auth = resolved;
        return;
      }
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 401) return;
    }
  }
  if (!ctx.cookies.cd_refresh) return;
  let resolved;
  try {
    resolved = viaRefresh(ctx);
  } catch {
    return;
  }
  if (resolved.stepUpRequired) {
    ctx.stepUpRequired = true;
    return;
  }
  ctx.auth = resolved;
}

function tryPublicAuthenticate(ctx) {
  try {
    const resolved = resolveSession(ctx);
    ctx.auth = resolved && !resolved.stepUpRequired ? resolved : null;
  } catch {
    ctx.auth = null;
  }
}

function revokeSessionFamily(session) {
  if (session.revoked_at === 0) {
    session.revoked_at = tick();
    session.updated_at = session.revoked_at;
    session.revision += 1;
  }
}

function revokeAllAccountSessions(accountId) {
  let count = 0;
  for (const session of state.sessions) {
    if (session.account_id === accountId && session.revoked_at === 0) {
      revokeSessionFamily(session);
      count += 1;
    }
  }
  return count;
}

function addAudit(accountId, event, detail = {}) {
  const entry = {
    id: allocId('aud'),
    account_id: accountId ?? '',
    event,
    detail: cloneJson(detail ?? {}),
    created_at: tick(),
  };
  state.audit.push(entry);
  return entry;
}

// Mirrors auth.validateUsername: trim + lowercase, required, Go len bytes
// <= 128, only Unicode control characters rejected (spaces/Unicode allowed);
// messages/details match apperr.Validation.
function validateUsername(raw) {
  const username = String(raw ?? '').trim().toLowerCase();
  if (!username) throw bad('username is required', 'username');
  if (Buffer.byteLength(username, 'utf8') > 128) throw bad('username is too long', 'username');
  for (const ch of username) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) {
      throw bad('username contains invalid characters', 'username');
    }
  }
  return username;
}

// Mirrors auth.validatePasswordField: minimum counts Unicode runes (Go
// utf8.RuneCountInString), message always names "password", detail is the
// request field name (password or actor_password).
function validatePassword(raw, field = 'password') {
  const password = String(raw ?? '');
  const min = authPolicyConfig().passwordMin;
  if ([...password].length < min) {
    throw bad(`password must be at least ${min} characters`, field);
  }
  return password;
}

function validatePasswordField(raw, field) {
  return validatePassword(raw, field);
}

function findAccountByUsername(username) {
  const lower = String(username ?? '').trim().toLowerCase();
  return state.accounts.find((a) => a.username.toLowerCase() === lower) ?? null;
}

// --- Admin / system config helpers ------------------------------------------

function appDefaultListen() {
  const app = state.defaults.configs.find((c) => c.id === 'app');
  return (app && getPath(app.values ?? {}, 'server.listen')) || '127.0.0.1:8787';
}

function effectiveSystemListen() {
  const override = getPath(state.systemConfig.values ?? {}, 'server.listen');
  if (typeof override === 'string' && override.trim() !== '') return override.trim();
  return appDefaultListen();
}

function markRestartReason(reason, on) {
  const set = new Set(state.syscontrol.restart_reasons ?? []);
  if (on) set.add(reason);
  else set.delete(reason);
  state.syscontrol.restart_reasons = [...set].sort();
  state.syscontrol.restart_required = state.syscontrol.restart_reasons.length > 0;
}

function backupSummary(backup) {
  return {
    name: backup.name,
    bytes: backup.bytes,
    files: backup.files,
    created_at: backup.created_at,
  };
}

function companionUsed() {
  return getPath(applicationConfigValues(state.systemConfig.values), 'companion.enabled') !== false;
}

function companionStatusDto() {
  const c = state.syscontrol.companion;
  return {
    enabled: c.enabled !== false,
    endpoint: c.endpoint ?? '',
    liveness: c.liveness === true,
    managed: c.managed === true,
    runtime: c.runtime ?? '',
    ready: c.ready === true,
    restarts: c.restarts ?? 0,
    running: c.running === true,
    script: c.script ?? '',
    shared: c.shared === true,
    state: companionUsed() ? (c.state ?? 'stopped') : 'off',
    ...(c.setup_command ? { setup_command: c.setup_command } : {}),
  };
}

function compressionStatusDto() {
  const app = applicationConfigValues(state.systemConfig.values);
  const enabled = getPath(app, 'compression.server.enabled') === true;
  const ready = enabled && state.syscontrol.companion.ready === true;
  const reason = ready
    ? ''
    : enabled
      ? 'the companion is stopped'
      : 'server compression is turned off';
  const engines = Array.isArray(getPath(effectiveProfileValues(), 'compression.engines'))
    ? getPath(effectiveProfileValues(), 'compression.engines')
    : [];
  const browserEntry = engines.find((entry) => isPlainObject(entry) && entry.id === 'browser');
  const serverEntry = engines.find((entry) => isPlainObject(entry) && entry.id === 'server');
  const serverEnabled = serverEntry?.enabled === true && mockServerEngineSwitchedOn();
  return {
    enabled,
    ready,
    reason,
    engines: [
      { id: 'server', enabled: serverEnabled, ready: serverEnabled && ready },
      {
        id: 'browser',
        enabled: browserEntry?.enabled === true,
        ready: false,
      },
    ],
  };
}

/** App switch, profile opt-out and profile `off` each disable only the server engine. */
function mockServerEngineSwitchedOn() {
  const app = applicationConfigValues(state.systemConfig.values);
  const profile = effectiveProfileValues();
  return (
    getPath(app, 'compression.server.enabled') === true &&
    getPath(profile, 'compression.use_server') !== false &&
    getPath(profile, 'compression.server_profile') !== 'off'
  );
}

function mockBrowserEngineEnabled() {
  const engines = getPath(effectiveProfileValues(), 'compression.engines');
  if (!Array.isArray(engines)) return false;
  return engines.some(
    (item) => isPlainObject(item) && item.id === 'browser' && item.enabled === true,
  );
}

function mockBrowserSettings() {
  const app = applicationConfigValues(state.systemConfig.values);
  const rate = Number(getPath(app, 'compression.browser.rate'));
  const forceTokens = getPath(app, 'compression.browser.force_tokens');
  return {
    rate: Number.isFinite(rate) ? rate : 0.65,
    model: String(getPath(app, 'compression.browser.model') ?? 'auto'),
    quantize: String(getPath(app, 'compression.browser.quantize') ?? 'auto'),
    force_tokens:
      Array.isArray(forceTokens) && forceTokens.every((token) => typeof token === 'string')
        ? [...forceTokens]
        : [],
    drop_consecutive: getPath(app, 'compression.browser.drop_consecutive') !== false,
  };
}

function syscontrolStatusDto() {
  const sc = state.syscontrol;
  const out = {
    started_at: sc.started_at,
    version: sc.version,
    listen: sc.listen,
    restart_reasons: [...(sc.restart_reasons ?? [])],
    restart_required: sc.restart_required === true,
    companion: companionStatusDto(),
    compression: compressionStatusDto(),
  };
  if (state.pendingRestore) out.pending_restore = cloneJson(state.pendingRestore);
  return out;
}

// --- Provider helpers ---------------------------------------------------------

const KNOWN_PROTOCOLS = new Set(['openai', 'openrouter', 'nanogpt', 'anthropic', 'chatgpt', 'koboldcpp', 'a1111', 'comfyui', 'swarmui']);

function apiDto(api) {
  return {
    id: api.id,
    name: api.name ?? '',
    protocol: api.protocol,
    base_url: api.base_url,
    endpoint_mode: api.endpoint_mode,
    fixed_host: api.fixed_host ?? '',
    fixed_port: api.fixed_port ?? 0,
    auth_mode: api.auth_mode,
    auth_header: api.auth_header ?? '',
    secret_name: api.secret_name ?? '',
    extra_headers: cloneJson(api.extra_headers ?? {}),
    max_concurrency: api.max_concurrency,
    created_at: api.created_at,
    updated_at: api.updated_at,
    revision: api.revision,
  };
}

const CACHE_IDENTITY_FLAGS = [
  'reasoning',
  'reasoning_effort',
  'effort',
  'thinking',
  'include_reasoning',
  'verbosity',
];

function providerRoutingMap(raw) {
  if (!isPlainObject(raw)) return null;
  const out = {};
  for (const key of ['allow', 'order', 'fallback']) {
    if (Array.isArray(raw[key]) && raw[key].length > 0) out[key] = [...raw[key]];
  }
  if (typeof raw.allow_fallbacks === 'boolean') out.allow_fallbacks = raw.allow_fallbacks;
  if (typeof raw.sticky === 'boolean') out.sticky = raw.sticky;
  return Object.keys(out).length > 0 ? out : null;
}

function isEmptyCacheValue(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  return false;
}

// Mirrors provider.ProviderIdentityKey: protocol, normalized base, secret
// account, model, and cache-affecting request shape (provider routing plus
// reasoning/effort/thinking flags from options and options.extra_params).
// Missing API/secret rows yield empty identity (omitted from the DTO).
function cacheIdentityFor(conn) {
  const api = state.apis.find((a) => a.id === conn.api_id);
  if (!api) return '';
  const secretName = String(api.secret_name ?? '').trim();
  let secretAccount = '';
  if (secretName !== '') {
    const secret = state.secrets.find((s) => s.name === secretName);
    if (!secret) return '';
    secretAccount = String(secret.account ?? '');
  }
  const protocol = String(api.protocol ?? '').trim().toLowerCase();
  const mode = String(api.endpoint_mode ?? '').trim().toLowerCase();
  const normalizedBase =
    mode === 'fixed'
      ? `fixed:${String(api.fixed_host ?? '').trim()}:${Number(api.fixed_port ?? 0)}`
      : String(api.base_url ?? '').trim().replace(/\/+$/, '');
  const shape = {};
  const routing = providerRoutingMap(conn.provider_config);
  if (routing) shape.provider_routing = routing;
  const opts = isPlainObject(conn.options) ? conn.options : {};
  const extra = isPlainObject(opts.extra_params) ? opts.extra_params : {};
  for (const key of CACHE_IDENTITY_FLAGS) {
    if (Object.prototype.hasOwnProperty.call(opts, key) && !isEmptyCacheValue(opts[key])) shape[key] = opts[key];
    if (Object.prototype.hasOwnProperty.call(extra, key) && !isEmptyCacheValue(extra[key])) shape[key] = extra[key];
  }
  const hash = createHash('sha256');
  const line = (value) => {
    hash.update(value);
    hash.update('\n');
  };
  line('cd-provider-v1');
  line(protocol);
  line(normalizedBase);
  line(secretAccount.trim());
  line(String(conn.model ?? '').trim());
  line(stableStringify(shape));
  return hash.digest('hex');
}

/** What the model of a connection takes: listed, else the catalog; 0 = not known. */
function modelWindow(conn) {
  if (conn.type === 'tts' || conn.type === 'music') return 0;
  if (conn.listed_context > 0) return conn.listed_context;
  const protocol = state.apis.find((a) => a.id === conn.api_id)?.protocol;
  const entry = state.models.find((m) => m.provider === protocol && m.model === conn.model);
  return entry?.context_window ?? 0;
}

function heldContextSize(conn) {
  const window = modelWindow(conn);
  return window > 0 ? Math.min(conn.context_size, window) : conn.context_size;
}

function connectionDto(conn) {
  const out = {
    id: conn.id,
    name: conn.name ?? '',
    type: conn.type,
    api_id: conn.api_id,
    model: conn.model,
    tokenizer: conn.tokenizer ?? '',
    context_size: heldContextSize(conn),
    options: cloneJson(conn.options ?? {}),
    provider_config: cloneJson(conn.provider_config ?? {}),
    extra_headers: cloneJson(conn.extra_headers ?? {}),
    max_concurrency: conn.max_concurrency,
    scroll: cloneJson(conn.scroll ?? {}),
    party: cloneJson(conn.party ?? {}),
    created_at: conn.created_at,
    updated_at: conn.updated_at,
    revision: conn.revision,
  };
  if (conn.listed_context > 0) out.listed_context = conn.listed_context;
  const window = modelWindow(conn);
  if (window > 0) out.model_context_window = window;
  const identity = cacheIdentityFor(conn);
  if (identity !== '') out.cache_identity = identity;
  return out;
}

function secretDto(secret) {
  return {
    name: secret.name,
    account: secret.account ?? '',
    created_at: secret.created_at,
    updated_at: secret.updated_at,
    revision: secret.revision,
  };
}

const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const HEADER_NAME_EXTRA = "!#$%&'*+-.^_`|~";

// Mirrors api.validateHeaderName: HTTP token names, no surrounding whitespace.
function headerNameError(name) {
  if (name.trim() === '') return 'header name is required';
  if (name !== name.trim()) return `header name ${JSON.stringify(name)} has surrounding whitespace`;
  for (const ch of name) {
    const ok =
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= '0' && ch <= '9') ||
      HEADER_NAME_EXTRA.includes(ch);
    if (!ok) return `header name ${JSON.stringify(name)} contains invalid character`;
  }
  if (FORBIDDEN_HEADERS.has(name.toLowerCase())) return `header ${JSON.stringify(name)} is not allowed`;
  return null;
}

// Mirrors api.ValidateHeaders value checks: no CR/LF/NUL/C0 controls except tab.
function headerValueError(name, value) {
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(value)) {
    return `header ${JSON.stringify(name)} contains an invalid character`;
  }
  return null;
}

function normalizeHeaderMap(raw, field) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) throw bad(`invalid ${field}`, `${field} must be a JSON object`);
  const out = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'string') throw bad(`invalid ${field}`, 'header values must be strings');
    const nameErr = headerNameError(name);
    if (nameErr) throw bad(`invalid ${field}`, nameErr);
    const valueErr = headerValueError(name, value);
    if (valueErr) throw bad(`invalid ${field}`, valueErr);
    // Stored under Go's canonical name, so one header has one key.
    const stored = name.toLowerCase().replace(/(^|-)[a-z]/g, (start) => start.toUpperCase());
    if (stored in out) throw bad(`extra headers: header "${name.toLowerCase()}" is given twice`, field);
    out[stored] = value;
  }
  return out;
}

function normalizeProviderConfig(raw) {
  // Mirrors provider.parseProviderConfig: pointer/list nulls are absent,
  // name lists trim, dedupe case-insensitively, drop empty lists, and the
  // canonical shape only keeps non-zero routing fields.
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) throw bad('invalid provider_config', 'provider_config must be a JSON object');
  const allowed = ['allow', 'order', 'fallback', 'allow_fallbacks', 'sticky'];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw bad('invalid provider_config', `unknown field "${key}"`);
  }
  const out = {};
  for (const key of ['allow', 'order', 'fallback']) {
    if (raw[key] === undefined || raw[key] === null) continue;
    if (!Array.isArray(raw[key])) {
      throw bad(`invalid provider_config.${key}`, `${key} must be an array of strings`);
    }
    const seen = new Set();
    const values = [];
    for (const entry of raw[key]) {
      if (typeof entry !== 'string') {
        throw bad(`invalid provider_config.${key}`, `${key} must be an array of strings`);
      }
      const trimmed = entry.trim();
      if (trimmed === '') throw bad(`invalid provider_config.${key}`, 'entries must be non-empty');
      const folded = trimmed.toLowerCase();
      if (seen.has(folded)) continue;
      seen.add(folded);
      values.push(trimmed);
    }
    if (values.length > 0) out[key] = values;
  }
  if (raw.allow_fallbacks !== undefined && raw.allow_fallbacks !== null) {
    if (typeof raw.allow_fallbacks !== 'boolean') {
      throw bad('invalid provider_config', 'allow_fallbacks must be a boolean');
    }
    out.allow_fallbacks = raw.allow_fallbacks;
  }
  if (raw.sticky !== undefined && raw.sticky !== null) {
    if (typeof raw.sticky !== 'boolean') throw bad('invalid provider_config', 'sticky must be a boolean');
    out.sticky = raw.sticky;
  }
  return out;
}

function normalizeOptions(type, raw) {
  const res = normalizeConnectionOptions(type, raw);
  if (res.error) throw bad('invalid options', res.error);
  return res.value;
}

function normalizeScrollConfig(raw) {
  const err = validateScrollConfigError(raw);
  if (err) throw bad('invalid scroll', err);
  return validateScrollConfigValue(raw);
}

function normalizePartyConfig(raw) {
  const err = validatePartyConfigError(raw);
  if (err) throw bad('invalid party', err);
  return validatePartyConfigValue(raw);
}

function validateApiFields(api) {
  api.name = String(api.name ?? '').trim();
  if (!api.name) throw bad('name is required', 'name');
  if (!KNOWN_PROTOCOLS.has(api.protocol)) {
    throw bad('unknown protocol', api.protocol);
  }
  api.endpoint_mode = String(api.endpoint_mode ?? '').trim().toLowerCase();
  if (api.endpoint_mode === 'api') {
    let u = null;
    try {
      u = new URL(api.base_url);
    } catch {
      u = null;
    }
    if (!u || !['http:', 'https:'].includes(u.protocol) || !u.host) {
      throw bad('base_url must be a valid http(s) URL', 'base_url');
    }
  } else if (api.endpoint_mode === 'fixed') {
    const host = String(api.fixed_host ?? '').trim();
    if (!host) throw bad('invalid fixed endpoint', 'fixed_host is required');
    if (/[/\\?#@ \t\r\n]/.test(host)) throw bad('invalid fixed endpoint', 'fixed_host must be a host name or IP address');
    if (host.includes(':') && !host.includes('::')) throw bad('invalid fixed endpoint', 'fixed_host must not include a port');
    api.fixed_host = host;
    if (!Number.isInteger(api.fixed_port) || api.fixed_port < 1 || api.fixed_port > 65535) {
      throw bad('invalid fixed endpoint', 'fixed_port must be in 1..65535');
    }
  } else {
    throw bad('invalid endpoint_mode', 'endpoint_mode must be api or fixed');
  }
  api.auth_mode = String(api.auth_mode ?? '').trim().toLowerCase();
  if (api.auth_mode === 'bearer' || api.auth_mode === 'x-api-key') {
    api.auth_header = '';
  } else if (api.auth_mode === 'header') {
    api.auth_header = String(api.auth_header ?? '').trim();
    if (!api.auth_header) throw bad('auth_header is required when auth_mode is header', 'auth_header');
    const headerErr = headerNameError(api.auth_header);
    if (headerErr) throw bad('invalid auth_header', headerErr);
  } else {
    throw bad('invalid auth_mode', 'auth_mode must be bearer, x-api-key, or header');
  }
  api.secret_name = String(api.secret_name ?? '').trim();
  if (api.protocol === 'chatgpt') {
    api.base_url = 'https://api.openai.com/v1';
    if (api.secret_name && !state.chatgpt.signIns.some((s) => s.secret_name === api.secret_name)) {
      throw bad('secret not found', 'secret_name');
    }
  } else if (api.secret_name && !state.secrets.some((s) => s.name === api.secret_name)) {
    throw bad('secret not found', 'secret_name');
  }
  api.extra_headers = normalizeHeaderMap(api.extra_headers, 'extra_headers');
  if (!Number.isInteger(api.max_concurrency) || api.max_concurrency < 0) {
    throw bad('max_concurrency must be >= 0 (0 = no limit)', 'max_concurrency');
  }
}

function validateConnectionFields(conn) {
  conn.type = String(conn.type ?? '').trim().toLowerCase();
  if (!['chat', 'image', 'tts', 'music'].includes(conn.type)) {
    throw bad('invalid connection type', 'type must be chat, image, tts, or music');
  }
  conn.name = String(conn.name ?? '').trim();
  conn.api_id = String(conn.api_id ?? '').trim();
  if (!conn.api_id) throw bad('api_id is required', 'api_id');
  if (!state.apis.some((a) => a.id === conn.api_id)) {
    throw bad('api not found', 'api_id');
  }
  conn.model = String(conn.model ?? '').trim();
  if (!conn.model) throw bad('model is required', 'model');
  conn.tokenizer = String(conn.tokenizer ?? '').trim();
  if (conn.tokenizer.length > 64) throw bad('invalid tokenizer', 'tokenizer name is too long');
  if (!/^[A-Za-z0-9_.-]*$/.test(conn.tokenizer)) {
    throw bad('invalid tokenizer', 'tokenizer name contains invalid characters');
  }
  if (!Number.isInteger(conn.context_size) || conn.context_size <= 0) {
    throw bad('context_size must be > 0', 'context_size');
  }
  if (!Number.isInteger(conn.listed_context ?? 0) || conn.listed_context < 0) {
    throw bad('listed_context must be >= 0 (0 = not listed)', 'listed_context');
  }
  conn.context_size = heldContextSize(conn);
  if (!Number.isInteger(conn.max_concurrency) || conn.max_concurrency < 0) {
    throw bad('max_concurrency must be >= 0 (0 = no limit)', 'max_concurrency');
  }
  conn.extra_headers = normalizeHeaderMap(conn.extra_headers, 'extra_headers');
  if (conn.options !== undefined) {
    conn.options = normalizeOptions(conn.type, conn.options);
  }
  if (conn.provider_config !== undefined) {
    conn.provider_config = normalizeProviderConfig(conn.provider_config);
  }
  if (conn.scroll !== undefined) conn.scroll = normalizeScrollConfig(conn.scroll);
  if (conn.party !== undefined) conn.party = normalizePartyConfig(conn.party);
}

const PROFILE_CONNECTION_KEYS = [
  'chat.connection_id',
  'image.connection_id',
  'image.text_connection_id',
  'speech.connection_id',
  'music.connection_id',
  'party.role.response_connection_id',
  'party.role.generation_connection_id',
  'guided.connection_id',
  'reword.connection_id',
  'compression.llm.connection_id',
];
const MEMBER_CONNECTION_KEYS = ['response_connection_id', 'generation_connection_id'];

/** Everything that names a connection; with `to` it also moves all of it there. */
function connectionUses(id, to) {
  const names = (value) => typeof value === 'string' && value.trim() === id;
  const values = effectiveProfileValues();
  const defaults = PROFILE_CONNECTION_KEYS.filter((key) => names(getPath(values, key)));
  if (to && defaults.length > 0) {
    for (const key of defaults) setPathMutable(state.profile.values, key, to);
    state.profile.revision += 1;
  }
  const chats = [];
  for (const chat of Object.values(state.chats)) {
    const settings = chat.settings?.values ?? {};
    const keys = [...CHAT_SETTING_SPECS.entries()]
      .filter(([key, spec]) => spec.ref && names(settings[key]))
      .map(([key]) => key);
    const members = (chat.party?.members ?? []).filter(
      (member) =>
        names(member.connection_id) ||
        MEMBER_CONNECTION_KEYS.some((key) => names(member.overrides?.[key])),
    );
    if (keys.length === 0 && members.length === 0) continue;
    chats.push({ id: chat.id, name: chat.name });
    if (!to) continue;
    for (const key of keys) settings[key] = to;
    if (keys.length > 0) chat.settings.revision += 1;
    for (const member of members) {
      if (names(member.connection_id)) member.connection_id = to;
      for (const key of MEMBER_CONNECTION_KEYS) {
        if (names(member.overrides?.[key])) member.overrides[key] = to;
      }
    }
    if (members.length > 0) chat.party.revision += 1;
  }
  return { defaults, chats };
}

function connectionReferenced(id) {
  const uses = connectionUses(id);
  return uses.defaults.length + uses.chats.length > 0;
}

/** What a chat made now copies from the profile. */
function chatSettingDefaults() {
  const values = effectiveProfileValues();
  const out = {};
  for (const [key, path] of CHAT_SETTING_DEFAULTS) {
    const value = getPath(values, path);
    if (value === undefined || value === null || (key === 'connection_id' && value === '')) continue;
    out[key] = value;
  }
  return out;
}

/** Values chosen for a new chat instead of those it would copy. */
function createSettings(chosen) {
  return Object.fromEntries(
    Object.entries(chosen ?? {}).map(([key, value]) => {
      const switches = key === 'toggles.instructions' || key === 'toggles.lore_entries';
      if ((!CHAT_SETTING_DEFAULTS.has(key) && !switches) || key === 'connection_id') {
        throw bad('invalid chat creation', `settings.${key}: not a setting to choose for a new chat`);
      }
      const parsed = parseChatSettingValue(key, value);
      if (parsed.error) throw bad('invalid setting', parsed.error);
      return [key, parsed.value];
    }),
  );
}

// --- Profile / defaults helpers ----------------------------------------------

function effectiveProfileValues() {
  return mergeSparse(cloneJson(state.defaultsValues ?? {}), state.profile?.values ?? {});
}

function validateProfileOrThrow(fn, label) {
  const err = fn();
  if (err) throw bad(label, err);
}

function profileSnapshotDto() {
  return {
    values: cloneJson(state.profile.values ?? {}),
    revision: state.profile.revision,
    updated_at: state.profile.updated_at,
  };
}

function flattenLeaves(value, prefix, out) {
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0 && prefix) {
      out.push([prefix, {}]);
      return out;
    }
    for (const key of keys) flattenLeaves(value[key], prefix ? `${prefix}.${key}` : key, out);
  } else {
    out.push([prefix, value]);
  }
  return out;
}

function setPathMutable(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!isPlainObject(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = cloneJson(value);
}

// As in the server's seed manager, a shipped regex rule is a leaf by itself and
// the list as a whole is none.
const RULE_LEAF = /^(prompting\.regex\.\w+)\.(.+)$/;

function seedLeaves(value, prefix = '') {
  return flattenLeaves(value ?? {}, prefix, []).flatMap(([path, leaf]) =>
    /^prompting\.regex\.\w+$/.test(path) ? leaf.map((rule) => [`${path}.${rule.id}`, rule]) : [[path, leaf]],
  );
}

function seedValue(path) {
  const [, list, id] = RULE_LEAF.exec(path) ?? [];
  const values = state.profile?.values ?? {};
  return list ? (getPath(values, list) ?? []).find((rule) => rule.id === id) : getPath(values, path);
}

function putSeed(path, value) {
  const [, list, id] = RULE_LEAF.exec(path) ?? [];
  if (!list) return setPathMutable(state.profile.values, path, value);
  const rules = [...(getPath(state.profile.values, list) ?? [])];
  const at = rules.findIndex((rule) => rule.id === id);
  rules.splice(at < 0 ? rules.length : at, at < 0 ? 0 : 1, cloneJson(value));
  return setPathMutable(state.profile.values, list, rules);
}

function buildDefaultsProvenance() {
  const out = [];
  const now = tick();
  const versionByUnit = new Map(
    (defaultsSnapshot.profile_units ?? []).map((unit) => [unit.id, unit.version]),
  );
  for (const [path, value] of seedLeaves(state.defaultsValues)) {
    const unit = path.split('.')[0];
    const current = seedValue(path);
    let status = 'seeded';
    if (current === undefined) status = 'missing';
    else if (stableStringify(current) !== stableStringify(value)) status = 'edited';
    out.push({
      unit,
      path,
      status,
      source_version: versionByUnit.get(unit) ?? '1',
      leaf_hash: simpleFingerprint(value),
      updated_at: now,
    });
  }
  out.sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

function historySettings() {
  const values = effectiveProfileValues();
  const h = values.history ?? {};
  return {
    main_turns: Number.isInteger(h.main_turns) ? h.main_turns : 200,
    older_turns: Number.isInteger(h.older_turns) ? h.older_turns : 100,
    main_images: Number.isInteger(h.main_images) ? h.main_images : 50,
    older_images: Number.isInteger(h.older_images) ? h.older_images : 50,
  };
}

function applyProfilePatch(ctx, expectedRevision, patch, clear) {
  if (patch !== undefined && patch !== null && !isPlainObject(patch)) {
    throw bad('invalid profile config patch', 'patch must be a JSON object');
  }
  if (clear !== undefined && clear !== null && (!Array.isArray(clear) || clear.some((p) => typeof p !== 'string'))) {
    throw bad('invalid profile config patch', 'clear must be an array of strings');
  }
  // Mirrors config.ProfileConfig.Patch: schema/patch/clear/validator checks run
  // before the CAS write, so an invalid patch beats a stale revision.
  const validationErr = validateProfilePatch(state.profile.values, patch ?? {}, clear ?? [], {
    connections: state.connections,
  });
  if (validationErr) throw bad('invalid profile config patch', validationErr);
  if (expectedRevision !== state.profile.revision) {
    throw conflict('profile config revision conflict', profileSnapshotDto());
  }
  const expanded = expandPatch(patch ?? {});
  const merged = applyClear(mergeSparse(state.profile.values, expanded), clear ?? []);
  const now = tick();
  state.profile.values = merged;
  state.profile.revision = expectedRevision + 1;
  state.profile.updated_at = now;
  return { values: cloneJson(state.profile.values), revision: state.profile.revision };
}

function validateRuleSetOrThrow(rules) {
  const err = validateRegexRuleSet(rules);
  if (err) throw bad('invalid regex rules', err);
  return cloneJson(rules);
}

function readProfileRegex() {
  const raw = getPath(state.profile.values ?? {}, 'prompting.regex');
  const request = Array.isArray(raw?.request) ? raw.request : [];
  const response = Array.isArray(raw?.response) ? raw.response : [];
  const display = Array.isArray(raw?.display) ? raw.display : [];
  return { request, response, display };
}

// --- Guided helpers -----------------------------------------------------------

function guidedCatalogView() {
  const values = effectiveProfileValues();
  const profileGuided = isPlainObject(values.guided) ? values.guided : {};
  const connectionId =
    typeof profileGuided.connection_id === 'string' && profileGuided.connection_id.trim()
      ? profileGuided.connection_id.trim()
      : '';
  const templates = {};
  const schemas = {};
  const shipped = {};
  const overrides = {};
  const scopes = [];
  for (const scope of state.guided.scopes) {
    const effective = resolveGuidedPromptConfig(scope.kind, values, '', '');
    templates[scope.kind] = effective.template;
    schemas[scope.kind] = effective.schema;
    const plain = resolveGuidedPromptConfig(scope.kind, {}, '', '');
    shipped[scope.kind] = { template: plain.template, schema: plain.schema };
    overrides[scope.kind] = {
      template: effective.profileTemplate,
      schema: effective.profileSchema,
    };
    const item = {
      kind: scope.kind,
      label: scope.label,
      template_source: effective.templateSource,
      schema_source: effective.schemaSource,
      request_overrides: true,
      connection_required: connectionId === '',
      profile_template_override: effective.profileTemplate,
      profile_schema_override: effective.profileSchema,
    };
    if (scope.description) item.description = scope.description;
    if (Array.isArray(scope.next_kinds) && scope.next_kinds.length > 0) item.next_kinds = [...scope.next_kinds];
    if (scope.version) item.shipped_version = scope.version;
    if (scope.research) item.research = true;
    const styles = Object.keys(guidedStyles(scope.kind)).sort();
    if (styles.length > 0) item.styles = styles;
    scopes.push(item);
  }
  const out = {
    scopes,
    templates,
    schemas,
    shipped,
    overrides,
    catalog_version: state.guided.catalog_version,
    web_search_protocols: [...GUIDED_WEB_SEARCH_PROTOCOLS],
  };
  if (connectionId) out.connection_id = connectionId;
  return out;
}

function renderGuidedPreview(body) {
  const prepared = prepareGuidedPrompt({
    payload: body,
    profileValues: effectiveProfileValues(),
    connections: state.connections,
    apis: state.apis,
    mode: 'preview',
  });
  return {
    kind: prepared.kind,
    prompt: prepared.prompt,
    prompt_tokens: prepared.promptTokens,
    context_size: prepared.contextSize,
    output_cap: prepared.outputCap,
    fits: true,
    blocks: prepared.blocks,
    template_source: prepared.templateSource,
    schema_source: prepared.schemaSource,
    connection_id: prepared.connectionId,
  };
}

function extensionDefinitionsForChat(chat) {
  const universeId = chat.settings?.values?.universe_id;
  const card = state.universes.find((u) => u.id === universeId);
  const defs = Array.isArray(card?.data?.extensions) ? card.data.extensions : [];
  return defs.filter((d) => isPlainObject(d) && typeof d.ext_uid === 'string');
}

// --- Handlers: health, capabilities, auth, account, admin ------------------

const handlers = {};

handlers['health.get'] = () => ok({ status: 'ok' });

handlers['capabilities.get'] = () =>
  ok({
    api_version: '1',
    build_version: '0.1.0-mock',
    features: { streaming: true, ui_state: true, backups: true, companion: true },
  });

handlers['auth.status'] = (ctx) => {
  const summary = authSummary();
  const out = {
    mode: summary.mode,
    has_accounts: summary.hasAccounts,
    setup_allowed: !summary.hasAccounts,
    ...(!isLoopbackRequest(ctx.req) && !summary.hasAccounts ? { setup_code_required: true } : {}),
    login_required: summary.loginRequired,
    auto_login: summary.autoLogin,
    user_count: summary.userCount,
    authenticated: Boolean(ctx.auth),
    step_up_required: ctx.stepUpRequired === true,
  };
  if (!summary.hasAccounts) out.server = serverSetupDto(ctx.req);
  if (ctx.auth) {
    out.account = accountDto(ctx.auth.account);
    out.session_id = ctx.auth.session.id;
  }
  return ok(out);
};

const MOCK_SETUP_CODE = 'MOCKSETUPCODE234';

handlers['auth.setup'] = (ctx) => {
  if (state.accounts.length > 0) throw conflict('setup has already been completed');
  if (!isLoopbackRequest(ctx.req)) {
    if (String(ctx.body.setup_code ?? '').toUpperCase() !== MOCK_SETUP_CODE) {
      throw forbidden("a setup code is required from another machine or a container port; it is in the server's log");
    }
  }
  const username = validateUsername(ctx.body.username);
  const rawPassword = typeof ctx.body.password === 'string' ? ctx.body.password : '';
  let password = '';
  let hasPassword = false;
  if (rawPassword !== '') {
    password = validatePassword(rawPassword);
    hasPassword = true;
  }
  if (findAccountByUsername(username)) throw conflict('username already exists');
  const { settings } = ctx.body;
  if (settings) {
    const invalid = validateSystemPatch(state.systemConfig.values ?? {}, settings, []);
    if (invalid) throw bad('invalid system config patch', invalid);
    state.systemConfig.values = mergeSparse(state.systemConfig.values ?? {}, settings);
    state.systemConfig.revision += 1;
    relisten();
  }
  const now = tick();
  const account = {
    id: allocId('acc'),
    username,
    password,
    is_admin: true,
    active: true,
    has_password: hasPassword,
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.accounts.push(account);
  const session = createSessionFamily(account, ctx);
  addAudit(account.id, 'setup', { username: account.username, has_password: hasPassword, family_id: session.id });
  setSessionCookies(ctx, session);
  return ok(sessionResponseDto(session, account));
};

handlers['auth.login'] = (ctx) => {
  const username = String(ctx.body.username ?? '').trim().toLowerCase();
  const key = throttleKey('login', username, requestClientIp(ctx.req));
  throttleAllow(key);
  const account = findAccountByUsername(username);
  if (
    !account ||
    !account.active ||
    !account.has_password ||
    account.password !== ctx.body.password
  ) {
    throttleRecordFailure(key);
    const detail = { reason: 'invalid_credentials' };
    const prefix = requestIpPrefix(ctx.req);
    if (prefix !== '') detail.ip_prefix = prefix;
    addAudit('', 'login_failed', detail);
    throw unauthorized('invalid username or password');
  }
  const session = createSessionFamily(account, ctx);
  const detail = { family_id: session.id };
  const prefix = requestIpPrefix(ctx.req);
  if (prefix !== '') detail.ip_prefix = prefix;
  addAudit(account.id, 'login', detail);
  setSessionCookies(ctx, session);
  throttleReset(key);
  return ok(sessionResponseDto(session, account));
};

handlers['auth.refresh'] = (ctx) => {
  const refreshToken = ctx.cookies.cd_refresh ?? '';
  if (!refreshToken) {
    throw unauthorized('refresh token is required');
  }
  const result = refreshSessionTokens(refreshToken, ctx.cookies.cd_device ?? '', ctx);
  setSessionCookies(ctx, result.session);
  return ok(sessionResponseDto(result.session, result.account));
};

handlers['auth.logout'] = (ctx) => {
  const refreshToken = ctx.cookies.cd_refresh ?? '';
  if (refreshToken) {
    const rec = state.authTokens.get(refreshToken);
    if (rec && rec.type === 'refresh') {
      const session = state.sessions.find((s) => s.id === rec.fam);
      if (session && session.revoked_at === 0) {
        revokeSessionFamily(session);
        addAudit(session.account_id, 'logout', { family_id: session.id });
      }
    }
  }
  clearSessionCookies(ctx);
  return empty();
};

handlers['invitations.accept'] = (ctx) => {
  // Token is looked up raw (no trim): whitespace-padded or unknown tokens fail
  // lookup. Allow runs after token resolution (keyed by account or token-hash
  // prefix + ip); any failure after Allow is counted and success resets.
  const token = String(ctx.body.token ?? '');
  if (token.trim() === '') throw unauthorized('invitation is invalid or expired');
  const tokenHash = sha256Hex(token);
  const invitation = state.invitations.find((i) => i.token === token) ?? null;
  const key = invitation
    ? throttleKey('accept_invitation', invitation.account_id, requestClientIp(ctx.req))
    : throttleKey('accept_invitation', `token:${tokenHash.slice(0, 16)}`, requestClientIp(ctx.req));
  throttleAllow(key);
  try {
    if (!invitation) throw unauthorized('invitation is invalid or expired');
    // Password validation precedes stale/used invite state checks (400 beats 401).
    const password = validatePassword(ctx.body.password);
    if (invitation.accepted_at !== 0) throw unauthorized('invitation has already been used');
    if (Date.now() >= invitation.expires_at) throw unauthorized('invitation has expired');
    const account = state.accounts.find((a) => a.id === invitation.account_id);
    if (!account) throw unauthorized('invitation is invalid or expired');
    if (account.has_password) throw conflict('account already has a password');
    if (state.accounts.some((a) => a.id !== account.id && a.active && !a.has_password)) {
      throw conflict('cannot activate account while another active account has no password', accountDto(account));
    }
    const now = tick();
    account.password = password;
    account.has_password = true;
    account.active = true;
    account.updated_at = now;
    account.revision += 1;
    invitation.accepted_at = now;
    invitation.updated_at = now;
    invitation.revision = (invitation.revision ?? 0) + 1;
    const session = createSessionFamily(account, ctx);
    addAudit(account.id, 'invitation_accepted', { family_id: session.id });
    setSessionCookies(ctx, session);
    throttleReset(key);
    return ok(sessionResponseDto(session, account));
  } catch (error) {
    throttleRecordFailure(key);
    throw error;
  }
};

handlers['auth.stepUp'] = (ctx) => {
  const { session, account } = ctx.auth;
  let waived = false;
  if (account.has_password !== true) {
    if (!solePasswordlessAdmin(account)) {
      throw unauthorized('account has no password');
    }
    waived = true;
  }
  const key = throttleKey('step_up', account.id, requestClientIp(ctx.req));
  if (!waived) {
    throttleAllow(key);
    if (account.password !== ctx.body.password) {
      throttleRecordFailure(key);
      throw unauthorized('invalid password');
    }
  }
  const now = tick();
  session.step_up_at = now;
  session.bound_user_agent_hash = requestUserAgentHash(ctx.req);
  session.bound_ip_prefix = requestIpPrefix(ctx.req);
  session.updated_at = now;
  session.revision += 1;
  const detail = { family_id: session.id };
  if (waived) detail.waived = true;
  addAudit(account.id, 'step_up', detail);
  if (!waived) throttleReset(key);
  return ok({ step_up: true });
};

handlers['account.get'] = (ctx) => ok({ account: accountDto(ctx.auth.account) });

handlers['account.password.change'] = (ctx) => {
  const { account } = ctx.auth;
  const key = throttleKey('change_password', account.id, requestClientIp(ctx.req));
  throttleAllow(key);
  // Short/invalid new passwords fail validation without counting toward the
  // current-password throttle (Allow already passed, no RecordFailure).
  const next = validatePassword(ctx.body.new_password);
  let initialSet = false;
  if (!account.has_password) {
    if (!solePasswordlessAdmin(account)) {
      throw unauthorized('account has no password');
    }
    initialSet = true;
  }
  if (account.active === false) throw forbidden('account is inactive');
  if (!initialSet && account.password !== ctx.body.current_password) {
    throttleRecordFailure(key);
    throw unauthorized('current password is incorrect');
  }
  account.password = next;
  account.has_password = true;
  account.updated_at = tick();
  account.revision += 1;
  const revoked = revokeAllAccountSessions(account.id);
  addAudit(account.id, 'password_changed', { families_revoked: revoked });
  throttleReset(key);
  clearSessionCookies(ctx);
  return empty();
};

handlers['account.password.clear'] = (ctx) => {
  const { account } = ctx.auth;
  if (account.active === false) throw forbidden('account is inactive');
  // Sole-account/no-password guards run before the throttle Allow.
  if (state.accounts.length !== 1) {
    throw conflict('remove all other users before clearing the password', accountDto(account));
  }
  if (!account.has_password) {
    throw conflict('account has no password', accountDto(account));
  }
  const key = throttleKey('clear_password', account.id, requestClientIp(ctx.req));
  throttleAllow(key);
  if (account.password !== ctx.body.current_password) {
    throttleRecordFailure(key);
    throw unauthorized('current password is incorrect');
  }
  const now = tick();
  account.password = '';
  account.has_password = false;
  account.updated_at = now;
  account.revision += 1;
  addAudit(account.id, 'password_cleared', { self: true, family_id: ctx.auth.session.id });
  throttleReset(key);
  return empty();
};

handlers['account.sessions.list'] = (ctx) => {
  const { account, session } = ctx.auth;
  const sessions = state.sessions
    .filter((s) => s.account_id === account.id)
    .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .map((s) => sessionInfoDto(s, session.id));
  return ok({ sessions, current_family_id: session.id });
};

handlers['account.sessions.revoke'] = (ctx) => {
  const { account, session } = ctx.auth;
  const id = ctx.params.id;
  const target = state.sessions.find((s) => s.id === id && s.account_id === account.id);
  if (!target) throw notFound('session not found');
  if (target.revoked_at === 0) {
    revokeSessionFamily(target);
    addAudit(account.id, 'session_revoked', { family_id: target.id, current: target.id === session.id });
  }
  if (target.id === session.id) clearSessionCookies(ctx);
  return ok({ revoked: sessionInfoDto(target, session.id) });
};

handlers['account.idleLogout'] = (ctx) => {
  const { minutes } = ctx.body;
  if (minutes !== 0 && (minutes < 5 || minutes > 10080)) throw bad('minutes must be 0 or 5 to 10080');
  ctx.auth.account.idle_logout_minutes = minutes;
  return ok({ account: accountDto(ctx.auth.account) });
};

const SHIPPED_UI = 'nuxtui';

/** Rules of the server's `installedUIs` (ddecr_access.28), over `state.uis`. */
function installedUis() {
  const sole = state.accounts.length === 1;
  const hidden = getPath(state.systemConfig.values ?? {}, 'ui.hidden') ?? [];
  const uis = state.uis.map(({ id, problem = '' }) => ({
    id, shipped: id === SHIPPED_UI, hidden: hidden.includes(id), problem,
  }));
  const choosable = (ui) => ui.problem === '' && (ui.shipped || sole || !ui.hidden);
  const wanted = getPath(state.systemConfig.values ?? {}, 'ui.start');
  const start = uis.some((ui) => ui.id === wanted && ui.problem === '') ? wanted : SHIPPED_UI;
  const landing = (chosen) =>
    chosen === '' ? start : uis.some((ui) => ui.id === chosen && choosable(ui)) ? chosen : SHIPPED_UI;
  return { uis, sole, start, choosable, landing };
}

handlers['account.uis'] = (ctx) => {
  const { uis, sole, start, choosable, landing } = installedUis();
  const { account } = ctx.auth;
  const chosen = account.ui ?? '';
  return ok({
    uis: account.is_admin ? uis : uis.filter(choosable),
    chosen, landing: landing(chosen), start, start_fixed: false, only_account: sole,
  });
};

handlers['account.ui'] = (ctx) => {
  const { sole, landing } = installedUis();
  const { ui } = ctx.body;
  if (ui === '' || landing(ui) !== ui) throw bad('this interface is not installed or not available');
  if (sole) {
    state.systemConfig.values = mergeSparse(state.systemConfig.values ?? {}, { ui: { start: ui, hidden: [] } });
    state.systemConfig.revision += 1;
  }
  ctx.auth.account.ui = ui;
  return ok({ account: accountDto(ctx.auth.account) });
};

// What the own media take; other accounts of the mock hold none.
const MOCK_MEDIA = { images: 31_457_280, audio: 5_242_880, 'gallery/universe': 15_728_640 };
const mockMediaBytes = Object.values(MOCK_MEDIA).reduce((sum, bytes) => sum + bytes, 0);

/** The first chat holds the spoken audio, until it is deleted. */
function mockAudio() {
  const chat = Object.values(state.chats)[0];
  return chat && !chat._audioDeleted ? [{ kind: 'audio', id: chat.id, bytes: MOCK_MEDIA.audio }] : [];
}

function deleteMockAudio(id) {
  const gone = mockAudio().filter((owner) => id === undefined || owner.id === id);
  for (const owner of gone) state.chats[owner.id]._audioDeleted = true;
  return ok({ bytes: gone.reduce((sum, owner) => sum + owner.bytes, 0) });
}

handlers['account.media.deleteAudio'] = () => deleteMockAudio();
handlers['chats.audio.delete'] = (ctx) => deleteMockAudio(requireChat(ctx.params.id).id);

handlers['account.media'] = (ctx) => {
  const audio = mockAudio();
  const { audio: audioBytes, ...others } = MOCK_MEDIA;
  const chat = Object.values(state.chats)[0];
  const universe = state.universes?.[0];
  return ok({
    bytes: mockMediaBytes - (audio.length > 0 ? 0 : audioBytes),
    limit_bytes: ctx.auth.account.media_limit_bytes ?? 0,
    kinds: audio.length > 0 ? MOCK_MEDIA : others,
    largest: [
      ...(chat ? [{ kind: 'images', id: chat.id, bytes: MOCK_MEDIA.images }] : []),
      ...(universe ? [{ kind: 'gallery/universe', id: universe.id, bytes: MOCK_MEDIA['gallery/universe'] }] : []),
      ...audio,
    ],
    audio,
  });
};

handlers['account.activity'] = () => empty();

handlers['account.sessions.revokeOthers'] = (ctx) => {
  const { account, session } = ctx.auth;
  let revoked = 0;
  for (const s of state.sessions) {
    if (s.account_id === account.id && s.id !== session.id && s.revoked_at === 0) {
      revokeSessionFamily(s);
      revoked += 1;
    }
  }
  addAudit(account.id, 'sessions_revoked', {
    count: revoked,
    current_family_id: session.id,
    reason: 'revoke_others',
  });
  return ok({ revoked });
};

handlers['admin.accounts.list'] = () =>
  ok({
    accounts: [...state.accounts]
      .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(accountDto),
  });

handlers['admin.accounts.create'] = (ctx) => {
  const b = ctx.body;
  const username = validateUsername(b.username);
  const invite = b.invite === true;
  if (invite) {
    if (b.password !== undefined && b.password !== null && String(b.password) !== '') {
      throw bad('password is not allowed for an invited account', 'password');
    }
  } else {
    if (b.password === undefined || b.password === null || String(b.password) === '') {
      throw bad('password is required for an active account', 'password');
    }
    validatePassword(b.password);
  }
  const actor = state.accounts.find((a) => a.id === ctx.auth.account.id) ?? ctx.auth.account;
  if (!actor.active || !actor.is_admin) throw forbidden('admin required');
  const actorPasswordRaw = b.actor_password === undefined || b.actor_password === null ? '' : String(b.actor_password);
  if (actor.has_password) {
    if (actorPasswordRaw !== '') {
      throw bad('actor_password must be empty when the acting admin has a password', 'actor_password');
    }
  } else {
    if (actorPasswordRaw === '') {
      throw bad('actor_password is required because the acting admin has no password', 'actor_password');
    }
    validatePasswordField(actorPasswordRaw, 'actor_password');
  }
  if (findAccountByUsername(username)) throw conflict('username already exists');
  const now = tick();
  let actorPasswordSet = false;
  if (!actor.has_password) {
    actor.password = actorPasswordRaw;
    actor.has_password = true;
    actor.updated_at = now;
    actor.revision += 1;
    const currentFamilyId = ctx.auth.session?.id ?? '';
    let revoked = 0;
    for (const s of state.sessions) {
      if (s.account_id === actor.id && s.revoked_at === 0 && s.id !== currentFamilyId) {
        revokeSessionFamily(s);
        revoked += 1;
      }
    }
    actorPasswordSet = true;
    addAudit(actor.id, 'password_changed', {
      source: 'account_created',
      families_revoked: revoked,
      current_family_id: currentFamilyId,
    });
  }
  const account = {
    id: allocId('acc'),
    username,
    password: invite ? '' : String(b.password),
    is_admin: b.is_admin === true,
    active: !invite,
    has_password: !invite,
    media_limit_bytes: getPath(applicationConfigValues(state.systemConfig?.values ?? {}), 'media.new_profile_limit_bytes') ?? 0,
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.accounts.push(account);
  addAudit(account.id, 'account_created', {
    actor_id: actor.id,
    username: account.username,
    is_admin: account.is_admin,
    active: account.active,
    has_password: account.has_password,
    invite,
    actor_password_set: actorPasswordSet,
  });
  return ok({ account: accountDto(account) });
};

handlers['admin.accounts.update'] = (ctx) => {
  const b = ctx.body;
  // Server order: body validation (clear_password mutex, username, password)
  // before actor/target lookup; clear-password and last-admin guards run before
  // the unique-username conflict during CAS.
  const passwordProvided = b.password !== undefined && b.password !== null;
  const clearPassword = b.clear_password === true;
  if (clearPassword && passwordProvided) {
    throw bad('clear_password is mutually exclusive with password', 'clear_password');
  }
  const usernameProvided = b.username !== undefined && b.username !== null;
  const nextUsername = usernameProvided ? validateUsername(b.username) : '';
  const parsedPassword = passwordProvided ? validatePassword(b.password) : '';
  const actor = state.accounts.find((a) => a.id === ctx.auth.account.id) ?? ctx.auth.account;
  if (!actor.active || !actor.is_admin) throw forbidden('admin required');
  const target = state.accounts.find((a) => a.id === ctx.params.id);
  if (!target) throw notFound('account not found');
  if (target.revision !== b.expected_revision) {
    throw conflict('account was modified', accountDto(target));
  }
  const resolvedUsername = usernameProvided ? nextUsername : target.username;
  let resolvedPassword = passwordProvided ? parsedPassword : target.password;
  const nextAdmin = b.is_admin !== undefined && b.is_admin !== null ? b.is_admin : target.is_admin;
  const nextActive = b.active !== undefined && b.active !== null ? b.active : target.active;
  if (target.id === actor.id) {
    if (nextAdmin !== target.is_admin) {
      throw conflict('cannot change your own admin status; another admin must change it', accountDto(target));
    }
    if (nextActive !== target.active) {
      throw conflict('cannot change your own active status; another admin must change it', accountDto(target));
    }
  }
  const total = state.accounts.length;
  let passwordCleared = false;
  if (clearPassword) {
    if (total !== 1) {
      throw conflict('remove all other users before clearing the password', accountDto(target));
    }
    if (!target.has_password) {
      throw conflict('account has no password', accountDto(target));
    }
    resolvedPassword = '';
    passwordCleared = true;
  }
  const nextHasPassword = resolvedPassword !== '';
  if (target.active && target.is_admin && (!nextAdmin || !nextActive)) {
    const another = state.accounts.some((a) => a.id !== target.id && a.active && a.is_admin);
    if (!another) throw conflict('cannot remove the last active admin', accountDto(target));
  }
  if (nextActive && !nextHasPassword && total > 1) {
    throw conflict('account must have a password before activation', accountDto(target));
  }
  if (resolvedUsername !== target.username) {
    const other = state.accounts.find(
      (a) => a.id !== target.id && a.username.toLowerCase() === resolvedUsername.toLowerCase(),
    );
    if (other) throw conflict('username already exists');
  }
  const passwordChanged = passwordProvided;
  const wasActive = target.active;
  const now = tick();
  target.username = resolvedUsername;
  target.password = resolvedPassword;
  target.is_admin = nextAdmin;
  target.active = nextActive;
  target.has_password = nextHasPassword;
  if (b.media_limit_bytes !== undefined && b.media_limit_bytes !== null) target.media_limit_bytes = b.media_limit_bytes;
  target.updated_at = now;
  target.revision += 1;
  if (passwordChanged || (wasActive && !nextActive)) {
    revokeAllAccountSessions(target.id);
  }
  if (passwordChanged) {
    state.invitations = state.invitations.filter((inv) => inv.account_id !== target.id || inv.accepted_at !== 0);
  }
  addAudit(target.id, 'account_updated', {
    actor_id: actor.id,
    username: target.username,
    is_admin: target.is_admin,
    active: target.active,
    password_changed: passwordChanged,
    password_cleared: passwordCleared,
  });
  if (passwordCleared) {
    addAudit(target.id, 'password_cleared', { actor_id: actor.id });
  }
  return ok({ account: accountDto(target) });
};

handlers['admin.accounts.delete'] = (ctx) => {
  const actor = state.accounts.find((a) => a.id === ctx.auth.account.id) ?? ctx.auth.account;
  if (!actor.active || !actor.is_admin) throw forbidden('admin required');
  const target = state.accounts.find((a) => a.id === ctx.params.id);
  if (!target) throw notFound('account not found');
  if (target.revision !== ctx.body.expected_revision) {
    throw conflict('account was modified', accountDto(target));
  }
  if (target.id === actor.id) {
    throw conflict('cannot delete your own account; another admin must delete it', accountDto(target));
  }
  if (target.active && target.is_admin) {
    const another = state.accounts.some((a) => a.id !== target.id && a.active && a.is_admin);
    if (!another) throw conflict('cannot delete the last active admin', accountDto(target));
  }
  state.accounts = state.accounts.filter((a) => a.id !== target.id);
  state.sessions = state.sessions.filter((s) => s.account_id !== target.id);
  state.invitations = state.invitations.filter((inv) => inv.account_id !== target.id);
  addAudit(target.id, 'account_deleted', { actor_id: actor.id, username: target.username });
  return empty();
};

handlers['admin.accounts.signOut'] = (ctx) => {
  const target = state.accounts.find((a) => a.id === ctx.params.id);
  if (!target) throw notFound('account not found');
  const live = state.sessions.filter(
    (s) => s.account_id === target.id && s.revoked_at === 0 && s.id !== ctx.auth.session?.id,
  );
  live.forEach(revokeSessionFamily);
  addAudit(target.id, 'sessions_revoked', {
    actor_id: ctx.auth.account.id, count: live.length, reason: 'admin_sign_out',
  });
  return ok({ revoked: live.length });
};

handlers['admin.accounts.stats'] = (ctx) =>
  ok({
    accounts: state.accounts.map((a) => {
      const live = state.sessions.filter((s) => s.account_id === a.id && s.revoked_at === 0);
      const own = a.id === ctx.auth.account.id;
      return {
        account_id: a.id,
        last_active_at: Math.max(0, ...live.map((s) => s.created_at)),
        devices: live.length,
        chats: own ? Object.keys(state.chats).length : 0,
        media_bytes: own ? mockMediaBytes : 0,
      };
    }),
  });

handlers['admin.accounts.usage'] = () => ok({ totals: emptyUsageTotals() });

handlers['admin.load'] = (ctx) =>
  ok({
    at: Date.now(),
    server: { cpu_ms: Math.round(process.uptime() * 100), cpus: 8, memory_bytes: 180_000_000, disk_free_bytes: 200_000_000_000 },
    accounts: [{ account_id: ctx.auth.account.id, online: true, running: 0, waiting: 0 }],
  });

handlers['admin.accounts.invitations.create'] = (ctx) => {
  const actor = state.accounts.find((a) => a.id === ctx.auth.account.id) ?? ctx.auth.account;
  if (!actor.active || !actor.is_admin) throw forbidden('admin required');
  if (!actor.has_password) {
    throw conflict('acting admin must have a password before creating invitations');
  }
  const target = state.accounts.find((a) => a.id === ctx.params.id);
  if (!target) throw notFound('account not found');
  if (target.has_password) throw conflict('account already has a password');
  if (target.active) throw conflict('account must be inactive until invitation acceptance', accountDto(target));
  const now = tick();
  state.invitations = state.invitations.filter(
    (inv) => !(inv.account_id === target.id && inv.accepted_at === 0),
  );
  const invitation = {
    id: allocId('inv'),
    account_id: target.id,
    token: randomHex(16),
    expires_at: now + authPolicyConfig().inviteTtlMs,
    accepted_at: 0,
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.invitations.push(invitation);
  addAudit(target.id, 'invitation_created', {
    invitation_id: invitation.id,
    actor_id: actor.id,
  });
  return ok({ token: invitation.token, expires_at: invitation.expires_at });
};

handlers['admin.audit.list'] = (ctx) => {
  const accountId = ctx.query.get('account_id') ?? '';
  const rawLimit = ctx.query.get('limit') ?? '';
  let limit = 0;
  if (rawLimit !== '') {
    // Go strconv.Atoi parity: optional +/- sign, decimal digits within int64;
    // negative or overflow/non-numeric -> 400; zero/absent -> default 50; >200
    // clamps to 200.
    if (!/^[+-]?\d+$/.test(rawLimit)) {
      throw bad('invalid limit', 'limit must be a non-negative integer');
    }
    let big;
    try {
      big = BigInt(rawLimit);
    } catch {
      throw bad('invalid limit', 'limit must be a non-negative integer');
    }
    if (big < -9223372036854775808n || big > 9223372036854775807n || big < 0n) {
      throw bad('invalid limit', 'limit must be a non-negative integer');
    }
    limit = big > 200n ? 200 : Number(big);
  }
  if (limit <= 0) limit = 50;
  const events = state.audit
    .filter((ev) => !accountId || ev.account_id === accountId)
    .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, limit);
  return ok({
    events: events.map((ev) => ({
      id: ev.id,
      account_id: ev.account_id,
      event: ev.event,
      detail: cloneJson(ev.detail ?? {}),
      created_at: ev.created_at,
    })),
  });
};

handlers['admin.systemConfig.get'] = () =>
  ok({ values: cloneJson(state.systemConfig.values ?? {}), revision: state.systemConfig.revision });

function applicationConfigValues(overrides) {
  const app = state.defaults.configs.find((c) => c.id === 'app');
  return mergeSparse(cloneJson(app?.values ?? {}), overrides ?? {});
}

handlers['admin.systemConfig.update'] = (ctx) => {
  const expected = ctx.body.expected_revision;
  if (state.systemConfig.revision !== expected) {
    throw conflict('system config revision conflict', {
      values: cloneJson(state.systemConfig.values ?? {}),
      revision: state.systemConfig.revision,
      updated_at: state.systemConfig.updated_at,
    });
  }
  const patch = ctx.body.patch;
  const clear = ctx.body.clear;
  if (patch !== undefined && patch !== null && !isPlainObject(patch)) {
    throw bad('invalid system config patch', 'patch must be a JSON object');
  }
  if (clear !== undefined && clear !== null && (!Array.isArray(clear) || clear.some((p) => typeof p !== 'string'))) {
    throw bad('invalid system config patch', 'clear must be an array of strings');
  }
  const validationErr = validateSystemPatch(state.systemConfig.values ?? {}, patch ?? {}, clear ?? []);
  if (validationErr) throw bad('invalid system config patch', validationErr);
  const beforeApp = applicationConfigValues(state.systemConfig.values);
  const nextOverrides = applyClear(
    mergeSparse(state.systemConfig.values ?? {}, patch ?? {}),
    clear ?? [],
  );
  const nextApp = applicationConfigValues(nextOverrides);
  state.systemConfig.values = nextOverrides;
  state.systemConfig.revision = expected + 1;
  state.systemConfig.updated_at = tick();
  const changed = systemConfigEffects(beforeApp, nextApp);
  const newListen = getPath(nextApp, 'server.listen') ?? '';
  let restartRequired = false;
  for (const reason of changed.restart_reasons) {
    if (reason === 'listen') {
      if (newListen !== state.syscontrol.listen) {
        markRestartReason('listen', true);
        restartRequired = true;
      } else {
        markRestartReason('listen', false);
      }
    } else {
      markRestartReason(reason, true);
      restartRequired = true;
    }
  }
  addAudit(ctx.auth.account.id, 'system_config_patched', {
    actor_id: ctx.auth.account.id,
    revision: state.systemConfig.revision,
    patch_keys: Object.keys(patch ?? {}),
    clear: Array.isArray(clear) ? [...clear] : [],
    restart_required: restartRequired,
    ...(changed.changed.length > 0 ? { changed: changed.changed } : {}),
    ...(changed.restart_reasons.length > 0 ? { restart_reasons: changed.restart_reasons } : {}),
  });
  return ok({
    values: cloneJson(state.systemConfig.values),
    revision: state.systemConfig.revision,
    restart_required: restartRequired,
  });
};

function relisten() {
  state.syscontrol.listen = getPath(applicationConfigValues(state.systemConfig.values), 'server.listen');
  markRestartReason('listen', false);
}

function serverSetupDto(req) {
  const app = applicationConfigValues(state.systemConfig.values);
  return {
    listen: getPath(app, 'server.listen'),
    listen_fixed: '',
    network_address: '192.168.1.20',
    data_dir: 'C:\\Chronicles\\data',
    os: 'windows',
    remote: !isLoopbackRequest(req),
    password_needed: false,
    meaning_allowed: getPath(app, 'vectors.allowed') === true,
    server_compression: getPath(app, 'compression.server.enabled') === true,
    companion_used: companionUsed(),
    companion_installed: state.syscontrol.companion.ready === true,
    companion_command: state.syscontrol.companion.setup_command ?? '',
  };
}

handlers['admin.serverSetup.get'] = (ctx) => ok(serverSetupDto(ctx.req));

handlers['admin.status.get'] = () => ok(syscontrolStatusDto());

handlers['admin.restart'] = (ctx) => {
  markRestartReason('requested', true);
  addAudit(ctx.auth.account.id, 'restart_requested', {});
  return ok({ accepted: true });
};

handlers['admin.relisten'] = (ctx) => {
  relisten();
  addAudit(ctx.auth.account.id, 'relisten_requested', {});
  return ok({ accepted: true });
};

// HTTPS for other devices: turning on succeeds at once; a name starting with
// "taken" already points elsewhere, and the token "wrong" is refused.
const homeAccessOff = () => ({ enabled: false, provider: '', name: '', address_mode: 'lan', fixed_address: '', port: 443 });

function homeAccessDto() {
  const h = (state.homeAccess ??= { settings: homeAccessOff(), token: false, tailscale: false });
  const { settings: s } = h;
  return {
    settings: cloneJson(s),
    token_saved: h.token,
    state: s.enabled ? 'on' : 'off',
    url: s.enabled ? `https://${s.name}${s.port === 443 ? '' : `:${s.port}`}` : '',
    address: s.enabled ? '192.168.1.20' : '',
    lan_address: '192.168.1.20',
    tailscale_address: '100.101.102.103',
    error: '',
    certificate_expires_at: s.enabled ? Date.now() + 80 * 86_400_000 : 0,
    certificate_error: '',
    name_check: s.enabled ? 'ok' : 'unknown',
    tailscale: {
      state: h.tailscale ? 'on' : 'off',
      url: h.tailscale ? 'https://desk.tail1234.ts.net' : '',
      approve_url: '',
      error: '',
    },
  };
}

handlers['admin.homeAccess.get'] = () => ok(homeAccessDto());
handlers['admin.homeAccess.check'] = () => ok(homeAccessDto());
handlers['admin.homeAccess.forget'] = () => {
  homeAccessDto();
  state.homeAccess.settings = homeAccessOff();
  state.homeAccess.token = false;
  return ok(homeAccessDto());
};
handlers['admin.homeAccess.update'] = (ctx) => {
  homeAccessDto();
  const { token = '', replace = false, ...settings } = ctx.body;
  if (settings.enabled) {
    if (!token && !state.homeAccess.token) throw bad('enter the token', 'token');
    if (token === 'wrong') throw bad('DuckDNS refused this name or token. Check both on duckdns.org.');
    if (settings.name.startsWith('taken') && !replace) {
      throw conflict(`${settings.name} already points to 203.0.113.2; turning this on points it at this computer instead`, { address: '203.0.113.2' });
    }
    if (settings.provider === 'duckdns' && !settings.name.includes('.')) settings.name += '.duckdns.org';
    state.homeAccess.token = true;
  }
  state.homeAccess.settings = { ...settings, port: settings.port || 443 };
  return ok(homeAccessDto());
};
handlers['admin.homeAccess.tailscale'] = (ctx) => {
  homeAccessDto();
  state.homeAccess.tailscale = ctx.body.on;
  return ok(homeAccessDto());
};

handlers['admin.companion.control'] = (ctx) => {
  const action = ctx.params.action;
  if (!['start', 'stop', 'restart'].includes(action)) {
    throw bad('invalid companion action', 'action must be start|stop|restart');
  }
  if (!companionUsed()) throw validation('the companion is switched off', 'switch it on in Server > Companion');
  const c = state.syscontrol.companion;
  if (action === 'start' || action === 'restart') {
    if (action === 'restart') c.restarts = (c.restarts ?? 0) + 1;
    c.running = true;
    c.ready = true;
    c.liveness = true;
    c.state = 'running';
  } else {
    c.running = false;
    c.ready = false;
    c.liveness = false;
    c.state = 'stopped';
  }
  addAudit(ctx.auth.account.id, 'companion_control', { action });
  return ok({ status: companionStatusDto() });
};

handlers['admin.sessions.kickAll'] = (ctx) => {
  let revoked = 0;
  for (const s of state.sessions) {
    if (s.revoked_at === 0) {
      revokeSessionFamily(s);
      revoked += 1;
    }
  }
  addAudit('', 'sessions_kicked', { count: revoked });
  return ok({ revoked });
};

handlers['admin.keys.rotate'] = (ctx) => {
  const now = tick();
  const current = state.signingKeys.find((k) => k.id === state.activeSigningKeyId);
  if (current && current.retired_at === 0) current.retired_at = now;
  const next = { id: allocId('key'), created_at: now, retired_at: 0 };
  state.signingKeys.push(next);
  state.activeSigningKeyId = next.id;
  let rekeyed = 0;
  const stampNow = Date.now();
  for (const session of state.sessions) {
    if (session.revoked_at === 0) {
      session.signing_key_id = next.id;
      session.grace_until = 0;
      session.updated_at = now;
      session.revision += 1;
      // Server re-derives the winning refresh hash under the new key id; old
      // tokens stay known but fail the family signing-key check (invalid session).
      registerRefreshToken(session, stampNow, session.expires_at);
      rekeyed += 1;
    }
  }
  const detail = { key_id: next.id, rekeyed_families: rekeyed };
  if (current?.id) detail.retired_key_id = current.id;
  addAudit('', 'key_rotated', detail);
  return ok({ key: cloneJson(next) });
};

handlers['admin.backups.list'] = () =>
  ok({
    backups: [...state.backups]
      .sort((a, b) => b.created_at - a.created_at || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
      .map(backupSummary),
  });

handlers['admin.backups.create'] = (ctx) => {
  const now = tick();
  let name = `backup-${new Date(now).toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}`;
  let suffix = 1;
  while (state.backups.some((b) => b.name === name)) {
    suffix += 1;
    name = `backup-${new Date(now).toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}-${suffix}`;
  }
  const manifest = {
    format: 'chronicles-decree-backup',
    version: 2,
    created_at: now,
    app_version: '0.1.0-mock',
    files: [
      { path: 'App_Core.db', size: 40960, sha256: 'c'.repeat(64) },
      { path: 'profile.db', size: 143360, sha256: 'd'.repeat(64) },
    ],
  };
  const backup = {
    name,
    bytes: 184320,
    files: manifest.files.length,
    created_at: now,
    manifest,
  };
  state.backups.push(backup);
  addAudit(ctx.auth.account.id, 'backup_created', { name: backup.name });
  return ok({ backup: backupSummary(backup) });
};

handlers['admin.backups.databases'] = (ctx) => {
  const check = ctx.query.get('check') === 'true';
  const databases = [
    { tier: 'app', path: 'App_Core.db', bytes: 40960, wal_bytes: 0 },
    { tier: 'profile', account_id: ctx.auth.account.id, path: 'profile.db', bytes: 143360, wal_bytes: 0 },
  ].map((db) => (check ? { ...db, integrity: 'ok' } : db));
  return ok({
    bytes: databases.reduce((sum, db) => sum + db.bytes + db.wal_bytes, 0),
    databases,
    ...(check ? { integrity: 'ok', checked_at: tick() } : {}),
  });
};

handlers['admin.backups.get'] = (ctx) => {
  const backup = state.backups.find((b) => b.name === ctx.params.name);
  if (!backup) throw notFound('backup not found');
  return ok({ backup: backupSummary(backup), manifest: cloneJson(backup.manifest) });
};

handlers['admin.backups.delete'] = (ctx) => {
  const name = ctx.params.name;
  const index = state.backups.findIndex((b) => b.name === name);
  if (index === -1) throw notFound('backup not found');
  state.backups.splice(index, 1);
  addAudit(ctx.auth.account.id, 'backup_deleted', { name });
  return empty();
};

handlers['admin.backups.pending.get'] = () => {
  if (!state.pendingRestore) return ok({ pending: false });
  return ok({ pending: true, restore: cloneJson(state.pendingRestore) });
};

// The mock keeps its data: applying only ends the pending state.
handlers['admin.backups.pending.apply'] = (ctx) => {
  if (!state.pendingRestore) throw conflict('no restore is staged');
  state.pendingRestore = null;
  if (state.syscontrol) markRestartReason('restore_pending', false);
  addAudit(ctx.auth.account.id, 'restart_requested', { reason: 'apply_restore' });
  return ok({ accepted: true });
};

handlers['admin.backups.pending.cancel'] = (ctx) => {
  if (!state.pendingRestore) throw notFound('no restore is pending');
  state.pendingRestore = null;
  if (state.syscontrol) markRestartReason('restore_pending', false);
  addAudit(ctx.auth.account.id, 'backup_restore_cancelled', {});
  return empty();
};

handlers['admin.backups.restore'] = (ctx) => {
  const name = ctx.params.name;
  const backup = state.backups.find((b) => b.name === name);
  if (!backup) throw notFound('backup not found');
  const now = tick();
  state.pendingRestore = {
    created_at: now,
    source: backup.name,
    staged: `restore-${backup.name}`,
  };
  if (state.syscontrol) markRestartReason('restore_pending', true);
  addAudit(ctx.auth.account.id, 'backup_restore_staged', { name: backup.name });
  return ok({ pending: cloneJson(state.pendingRestore), restart_required: true });
};

// --- Handlers: providers, secrets, models, profile, defaults, guided --------

handlers['secrets.list'] = () =>
  ok({
    secrets: [...state.secrets]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(secretDto),
  });

function normalizeSecretName(raw) {
  const name = String(raw ?? '').trim();
  if (!name) throw bad('secret name is required', 'name');
  if (/[\x00-\x1f\x7f]/.test(name)) throw bad('secret name contains invalid characters', 'name');
  return name;
}

// Mirrors secrets.NormalizeAccount: trim, lowercase, lowercase alphanumeric
// only (empty allowed). Omitted/empty account overwrites any prior account.
function normalizeSecretAccount(raw) {
  const account = String(raw ?? '').trim().toLowerCase();
  if (!/^[a-z0-9]*$/.test(account)) throw bad('account must be lowercase alphanumeric', 'account');
  return account;
}

handlers['secrets.put'] = (ctx) => {
  const name = normalizeSecretName(ctx.params.name);
  if (typeof ctx.body.value !== 'string') throw bad('invalid secret', 'value must be a string');
  const account = normalizeSecretAccount(typeof ctx.body.account === 'string' ? ctx.body.account : '');
  const now = tick();
  let secret = state.secrets.find((s) => s.name === name);
  if (secret) {
    secret.value = ctx.body.value;
    secret.account = account;
    secret.updated_at = now;
    secret.revision += 1;
  } else {
    secret = {
      name,
      account,
      value: ctx.body.value,
      created_at: now,
      updated_at: now,
      revision: 1,
    };
    state.secrets.push(secret);
  }
  return ok({ secret: secretDto(secret) });
};

handlers['secrets.delete'] = (ctx) => {
  const name = normalizeSecretName(ctx.params.name);
  const index = state.secrets.findIndex((s) => s.name === name);
  if (index === -1) throw notFound('secret not found');
  if (state.apis.some((api) => String(api.secret_name ?? '').trim() === name)) {
    throw conflict('secret is referenced by an API configuration');
  }
  state.secrets.splice(index, 1);
  return empty();
};

// A sign-in ends after two looks at it, or with any address of this attempt.
handlers['chatgpt.signIns.list'] = () => ok({ sign_ins: cloneJson(state.chatgpt.signIns) });

handlers['chatgpt.signIns.start'] = (ctx) => {
  const name = ctx.body.secret_name || '';
  if (name && !state.chatgpt.signIns.some((s) => s.secret_name === name)) throw notFound('ChatGPT sign-in not found');
  state.chatgpt.attempt = { id: allocId('attempt'), name, looks: 0, state: 'waiting' };
  return ok(chatgptAttempt(state.chatgpt.attempt.id));
};

function chatgptAttempt(id) {
  const a = state.chatgpt.attempt;
  if (!a || a.id !== id) throw notFound('This sign-in is no longer waiting. Start again');
  return {
    id,
    url: 'about:blank#chatgpt-sign-in',
    state: a.state,
    error: '',
    secret_name: a.state === 'done' ? a.name : '',
    same_computer: true,
  };
}

function finishChatgptAttempt() {
  const a = state.chatgpt.attempt;
  a.state = 'done';
  a.name ||= `chatgpt:${a.id}`;
  state.chatgpt.signIns = state.chatgpt.signIns.filter((s) => s.secret_name !== a.name);
  state.chatgpt.signIns.push({ secret_name: a.name, email: 'player@example.test', signed_in: true, plan_allowed: true });
}

handlers['chatgpt.attempts.get'] = (ctx) => {
  chatgptAttempt(ctx.params.id);
  const a = state.chatgpt.attempt;
  a.looks += 1;
  if (a.state === 'waiting' && a.looks >= 2) finishChatgptAttempt();
  return ok(chatgptAttempt(ctx.params.id));
};

handlers['chatgpt.attempts.finish'] = (ctx) => {
  chatgptAttempt(ctx.params.id);
  if (!String(ctx.body.address ?? '').startsWith('http://127.0.0.1')) {
    throw bad('This is not the address of the page ChatGPT sent you to. It starts with http://127.0.0.1', 'address');
  }
  finishChatgptAttempt();
  return ok(chatgptAttempt(ctx.params.id));
};

handlers['chatgpt.attempts.cancel'] = (ctx) => {
  if (state.chatgpt.attempt?.id === ctx.params.id) state.chatgpt.attempt = null;
  return empty();
};

handlers['chatgpt.signIns.delete'] = (ctx) => {
  const found = state.chatgpt.signIns.find((s) => s.secret_name === ctx.params.name);
  if (!found) throw notFound('ChatGPT sign-in not found');
  if (state.apis.some((api) => api.secret_name === found.secret_name)) {
    Object.assign(found, { signed_in: false, plan_allowed: false });
  } else {
    state.chatgpt.signIns = state.chatgpt.signIns.filter((s) => s !== found);
  }
  return ok({ confirmed: true });
};

handlers['apis.list'] = () =>
  ok({
    apis: [...state.apis]
      .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(apiDto),
  });

handlers['apis.create'] = (ctx) => {
  const b = ctx.body;
  const candidate = {
    id: allocId('api'),
    name: b.name ?? '',
    protocol: String(b.protocol ?? '').trim().toLowerCase(),
    base_url: String(b.base_url ?? '').trim(),
    endpoint_mode: b.endpoint_mode,
    fixed_host: b.fixed_host ?? '',
    fixed_port: b.fixed_port ?? 0,
    auth_mode: b.auth_mode,
    auth_header: b.auth_header ?? '',
    secret_name: b.secret_name ?? '',
    extra_headers: normalizeHeaderMap(b.extra_headers, 'extra_headers'),
    max_concurrency: b.max_concurrency,
  };
  validateApiFields(candidate);
  const now = tick();
  candidate.created_at = now;
  candidate.updated_at = now;
  candidate.revision = 1;
  state.apis.push(candidate);
  return ok({ api: apiDto(candidate) });
};

handlers['apis.get'] = (ctx) => {
  const api = state.apis.find((a) => a.id === ctx.params.id);
  if (!api) throw notFound('api not found');
  return ok({ api: apiDto(api) });
};

handlers['apis.update'] = (ctx) => {
  const current = state.apis.find((a) => a.id === ctx.params.id);
  if (!current) throw notFound('api not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('api revision conflict', apiDto(current));
  }
  const b = ctx.body;
  const next = {
    ...cloneJson(current),
    fixed_host: current.fixed_host ?? '',
    fixed_port: current.fixed_port ?? 0,
    auth_header: current.auth_header ?? '',
    secret_name: current.secret_name ?? '',
    extra_headers: cloneJson(current.extra_headers ?? {}),
  };
  for (const key of [
    'name',
    'protocol',
    'base_url',
    'endpoint_mode',
    'fixed_host',
    'auth_mode',
    'auth_header',
    'secret_name',
  ]) {
    if (b[key] !== undefined && b[key] !== null) next[key] = String(b[key]);
  }
  for (const key of ['fixed_port', 'max_concurrency']) {
    if (b[key] !== undefined && b[key] !== null) next[key] = b[key];
  }
  // extra_headers is a map: absent/null unchanged, {} clears. The strict wire
  // schema rejects null so only omission (preserve) and {} (clear) reach here.
  if (b.extra_headers !== undefined) {
    next.extra_headers = normalizeHeaderMap(b.extra_headers, 'extra_headers');
  }
  next.protocol = next.protocol.trim().toLowerCase();
  next.base_url = next.base_url.trim();
  validateApiFields(next);
  next.updated_at = tick();
  next.revision = current.revision + 1;
  if (['protocol', 'base_url', 'endpoint_mode', 'fixed_host', 'fixed_port'].some((key) => next[key] !== (current[key] ?? (key === 'fixed_port' ? 0 : '')))) {
    for (const conn of state.connections) if (conn.api_id === current.id) conn.listed_context = 0;
  }
  Object.assign(current, next);
  return ok({ api: apiDto(current) });
};

handlers['apis.delete'] = (ctx) => {
  const current = state.apis.find((a) => a.id === ctx.params.id);
  if (!current) throw notFound('api not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('api revision conflict', apiDto(current));
  }
  if (state.connections.some((c) => c.api_id === current.id)) {
    throw conflict('api is referenced by connections');
  }
  state.apis = state.apis.filter((a) => a.id !== current.id);
  return empty();
};

handlers['apis.connections.list'] = (ctx) => {
  const api = state.apis.find((a) => a.id === ctx.params.id);
  if (!api) throw notFound('api not found');
  return ok({
    connections: state.connections.filter((c) => c.api_id === api.id).map(connectionDto),
  });
};

handlers['apis.imageChoices.list'] = (ctx) => {
  const api = state.apis.find((a) => a.id === ctx.params.id);
  if (!api) throw notFound('api not found');
  if (!['a1111', 'comfyui', 'swarmui', 'koboldcpp'].includes(api.protocol)) return ok({ samplers: [], schedulers: [] });
  return ok({
    samplers: [{ id: 'euler', name: 'Euler' }, { id: 'dpmpp_2m', name: 'DPM++ 2M' }],
    schedulers: [{ id: 'normal', name: 'Normal' }, { id: 'karras', name: 'Karras' }],
    ...(api.protocol === 'swarmui' && ctx.query.get('model') ? { width: 1024, height: 1024 } : {}),
  });
};

handlers['apis.voices.list'] = (ctx) => {
  if (!state.apis.some((a) => a.id === ctx.params.id)) throw notFound('api not found');
  // As long a list as the largest services give.
  if (ctx.query.get('model') === 'many-voices') {
    return ok({ voices: Array.from({ length: 500 }, (_, i) => ({ id: `voice_${i}`, name: `Speaker ${i}` })) });
  }
  return ok({ voices: [{ id: 'af_bella', name: 'Bella' }, { id: 'af_sky' }, { id: 'bm_george' }] });
};

handlers['apis.models.list'] = (ctx) => {
  const api = state.apis.find((a) => a.id === ctx.params.id);
  if (!api) throw notFound('api not found');
  const type = ctx.query.get('type') || '';
  if (!['', 'chat', 'image', 'tts', 'music'].includes(type)) throw new HttpError(400, 'validation', 'invalid model type');
  if (type === 'music') return ok({ models: [{ id: 'mock-music', mode: 'audio_music', metadata_source: 'provider' }], warnings: [] });
  if (type === 'tts') return ok({ models: [{ id: 'kokoro', mode: 'audio_speech', metadata_source: 'provider' }], warnings: [] });
  if (type === 'image') return ok({ models: [{ id: 'mock-image', mode: 'image_generation', metadata_source: 'provider' }], warnings: [] });
  const models = state.models
    .filter((m) => m.provider === api.protocol)
    .map((m) => ({
      id: m.model,
      owned_by: m.provider,
      context_window: m.listed_context ?? m.context_window,
      ...(m.listed_context ? { listed_context: m.listed_context } : {}),
      max_output_tokens: m.max_output_tokens,
      mode: 'chat',
      supports_vision: m.capabilities.includes('vision'),
      supports_reasoning: m.capabilities.includes('reasoning'),
      ...m.cost,
      metadata_source: 'catalog',
    }));
  return ok({ models, warnings: [], ...(models.some((m) => m.subscription_included) ? { plan_pays: true } : {}) });
};

handlers['apis.providers.list'] = (ctx) => {
  const api = state.apis.find((a) => a.id === ctx.params.id);
  if (!api) throw notFound('api not found');
  // Only a router has upstream providers, each with its own list per model.
  const model = ctx.query.get('model') || '';
  if (!['openrouter', 'nanogpt'].includes(api.protocol) || !model.includes('/')) return ok({ providers: [] });
  if (api.protocol === 'nanogpt' && model.startsWith('anthropic/')) return ok({ providers: [] });
  if (model.startsWith('anthropic/')) {
    return ok({
      providers: [
        { id: 'anthropic', name: 'Anthropic', context_window: 1000000, input_cost_per_million: 3, output_cost_per_million: 15 },
        { id: 'google-vertex/global', name: 'Google', description: 'global', context_window: 1000000, input_cost_per_million: 3, output_cost_per_million: 15 },
      ],
    });
  }
  return ok({
    providers: [
      { id: 'deepinfra/fp4', name: 'DeepInfra', description: 'fp4', context_window: 163840, input_cost_per_million: 0.26, output_cost_per_million: 0.38, prompt_cache: true, cached_input_cost_per_million: 0.13 },
      { id: 'novita', name: 'Novita', available: false, context_window: 131072, input_cost_per_million: 0.27, output_cost_per_million: 0.4, prompt_cache: false },
      { id: 'siliconflow/fp8', name: 'SiliconFlow', description: 'fp8', context_window: 163840, input_cost_per_million: 0.27, output_cost_per_million: 0.42, prompt_cache: true },
    ],
  });
};

// Mirrors provider.decryptSecret failure inside probeAPI: a missing referenced
// secret is a configuration error on a 200 {ok:false,error} health result,
// never a request failure.
function probeSecretError(api) {
  const secretName = String(api.secret_name ?? '').trim();
  if (secretName === '') return '';
  if (state.secrets.some((s) => s.name === secretName)) return '';
  if (state.chatgpt.signIns.some((s) => s.secret_name === secretName && s.signed_in)) return '';
  return `not_configured: secret ${JSON.stringify(secretName)} is not configured`;
}

handlers['apis.test'] = (ctx) => {
  const api = state.apis.find((a) => a.id === ctx.params.id);
  if (!api) throw notFound('api not found');
  const secretErr = probeSecretError(api);
  if (secretErr) return ok({ ok: false, latency_ms: 0, error: secretErr });
  return ok({ ok: true, latency_ms: 12 });
};

handlers['connections.list'] = (ctx) => {
  const apiId = ctx.query.get('api_id') ?? '';
  const rows = state.connections
    .filter((c) => !apiId || c.api_id === apiId)
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ok({ connections: rows.map(connectionDto) });
};

handlers['connections.create'] = (ctx) => {
  const b = ctx.body;
  const type = String(b.type ?? '').trim().toLowerCase();
  const options = normalizeOptions(['chat', 'image', 'tts', 'music'].includes(type) ? type : 'chat', b.options);
  const candidate = {
    id: allocId('conn'),
    name: b.name ?? '',
    type,
    api_id: b.api_id,
    model: b.model,
    tokenizer: b.tokenizer ?? '',
    context_size: b.context_size,
    listed_context: b.listed_context ?? 0,
    options,
    provider_config: normalizeProviderConfig(b.provider_config),
    extra_headers: normalizeHeaderMap(b.extra_headers, 'extra_headers'),
    max_concurrency: b.max_concurrency,
    scroll: normalizeScrollConfig(b.scroll),
    party: normalizePartyConfig(b.party),
  };
  validateConnectionFields(candidate);
  const now = tick();
  candidate.created_at = now;
  candidate.updated_at = now;
  candidate.revision = 1;
  state.connections.push(candidate);
  return ok({ connection: connectionDto(candidate) });
};

handlers['connections.get'] = (ctx) => {
  const conn = state.connections.find((c) => c.id === ctx.params.id);
  if (!conn) throw notFound('connection not found');
  return ok({ connection: connectionDto(conn) });
};

handlers['connections.duplicate'] = (ctx) => {
  const source = state.connections.find((c) => c.id === ctx.params.id);
  if (!source) throw notFound('connection not found');
  const name = String(ctx.body?.name ?? '').trim() || (source.name ? `${source.name} (copy)` : '');
  const now = tick();
  const copy = { ...cloneJson(source), id: allocId('conn'), name, created_at: now, updated_at: now, revision: 1 };
  state.connections.push(copy);
  return ok({ connection: connectionDto(copy) });
};

handlers['connections.update'] = (ctx) => {
  const current = state.connections.find((c) => c.id === ctx.params.id);
  if (!current) throw notFound('connection not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('connection revision conflict', connectionDto(current));
  }
  const b = ctx.body;
  const next = cloneJson(current);
  const nextTypeCandidate = b.type !== undefined && b.type !== null ? String(b.type).trim().toLowerCase() : current.type;
  // Mirrors ConnectionPatch raw fields: presence (including JSON null) counts
  // as supplied; null clears the block to {}. Options presence is also
  // required when the type changes.
  const hasOptions = b.options !== undefined;
  if (nextTypeCandidate !== current.type && !hasOptions) {
    throw bad('invalid connection update', 'options must be supplied when changing connection type');
  }
  for (const key of ['name', 'type', 'api_id', 'model', 'tokenizer']) {
    if (b[key] !== undefined && b[key] !== null) next[key] = b[key];
  }
  if (b.context_size !== undefined && b.context_size !== null) next.context_size = b.context_size;
  if (b.listed_context !== undefined && b.listed_context !== null) next.listed_context = b.listed_context;
  else if (String(next.model).trim() !== current.model || String(next.api_id).trim() !== current.api_id) next.listed_context = 0;
  if (b.max_concurrency !== undefined && b.max_concurrency !== null) next.max_concurrency = b.max_concurrency;
  // extra_headers is a map on the server: absent/null unchanged, {} clears.
  // The strict wire schema rejects null (so null never reaches this handler);
  // {} clears and omission preserves.
  if (b.extra_headers !== undefined) next.extra_headers = normalizeHeaderMap(b.extra_headers, 'extra_headers');
  if (hasOptions) {
    next.options = normalizeOptions(String(next.type ?? '').trim().toLowerCase(), b.options);
  }
  if (b.provider_config !== undefined) next.provider_config = normalizeProviderConfig(b.provider_config);
  if (b.scroll !== undefined) next.scroll = normalizeScrollConfig(b.scroll);
  if (b.party !== undefined) next.party = normalizePartyConfig(b.party);
  validateConnectionFields(next);
  next.updated_at = tick();
  next.revision = current.revision + 1;
  Object.assign(current, next);
  return ok({ connection: connectionDto(current) });
};

handlers['connections.delete'] = (ctx) => {
  const current = state.connections.find((c) => c.id === ctx.params.id);
  if (!current) throw notFound('connection not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('connection revision conflict', connectionDto(current));
  }
  if (connectionReferenced(current.id)) {
    throw conflict('connection is referenced');
  }
  state.connections = state.connections.filter((c) => c.id !== current.id);
  return empty();
};

handlers['connections.madeToday'] = (ctx) => {
  if (!state.connections.some((c) => c.id === ctx.params.id)) throw notFound('connection not found');
  return ok({ count: 0 });
};

handlers['connections.uses'] = (ctx) => {
  const conn = state.connections.find((c) => c.id === ctx.params.id);
  if (!conn) throw notFound('connection not found');
  return ok(connectionUses(conn.id));
};

handlers['connections.replace'] = (ctx) => {
  const conn = state.connections.find((c) => c.id === ctx.params.id);
  if (!conn) throw notFound('connection not found');
  const target = state.connections.find((c) => c.id === String(ctx.body.with ?? '').trim());
  if (!target) throw bad('invalid replacement', 'with: connection not found');
  if (target.id === conn.id) throw bad('invalid replacement', 'with: must be another connection');
  if (target.type !== conn.type) {
    throw bad('invalid replacement', 'with: must be a connection of the same type');
  }
  return ok(connectionUses(conn.id, target.id));
};

handlers['connections.test'] = (ctx) => {
  const conn = state.connections.find((c) => c.id === ctx.params.id);
  if (!conn) throw notFound('connection not found');
  const api = state.apis.find((a) => a.id === conn.api_id);
  if (!api) throw notFound('api not found');
  const secretErr = probeSecretError(api);
  if (secretErr) return ok({ ok: false, latency_ms: 0, error: secretErr });
  return ok({ ok: true, latency_ms: 12 });
};

// The shipped file is also the online one; the mock never downloads.
handlers['online.get'] = () =>
  ok(JSON.parse(readFileSync(new URL('../../../server/defaults/online.json', import.meta.url), 'utf8')));

handlers['models.lookup'] = (ctx) => {
  const provider = (ctx.query.get('provider') ?? '').trim();
  const model = (ctx.query.get('model') ?? '').trim();
  const entry =
    state.models.find(
      (m) =>
        (m.model === model || m.id === model) &&
        (!provider || m.provider === provider || m.id === model),
    ) ?? null;
  if (!entry) return ok({ found: false, source: 'default', warnings: [] });
  return ok({
    found: true,
    source: 'litellm',
    entry: {
      provider: entry.provider,
      model: entry.model,
      context_window: entry.context_window,
      max_output: entry.max_output_tokens,
      capabilities: [...entry.capabilities],
      raw: { id: entry.id, owned_by: entry.provider, context_window: entry.context_window },
    },
    warnings: [],
  });
};

handlers['models.fallback.refresh'] = () =>
  ok({ status: { source: 'litellm', refreshing: false, fallback_fetched_at: tick() } });

handlers['profile.config.get'] = () => {
  validateStoredProfileOrThrow();
  return ok({ values: cloneJson(state.profile.values ?? {}), revision: state.profile.revision });
};

handlers['profile.effective.get'] = () =>
  ok({
    values: effectiveProfileValues(),
    server_compression_available:
      getPath(applicationConfigValues(state.systemConfig.values), 'compression.server.enabled') === true,
    server_compression_ready: compressionStatusDto().ready,
    server_compression_block: !companionUsed()
      ? 'off'
      : state.syscontrol.companion.state === 'not_set_up'
        ? 'not_installed'
        : '',
  });

handlers['profile.config.patch'] = (ctx) => {
  const out = applyProfilePatch(ctx, ctx.body.expected_revision, ctx.body.patch, ctx.body.clear);
  return ok({ values: out.values, revision: out.revision });
};

function validateStoredProfileOrThrow() {
  const err = validateProfileValues(state.profile.values, { connections: state.connections });
  if (err) throw bad('invalid stored profile config', err);
}

handlers['defaults.get'] = () =>
  ok({
    configs: cloneJson(state.defaults.configs),
    defines: cloneJson(state.defaults.defines),
    catalog_hash: state.defaults.catalog_hash,
    skipped: state.defaults.skipped === true,
    provenance: buildDefaultsProvenance(),
  });

handlers['profile.seeds.apply'] = () => {
  const applied = [];
  for (const [path, value] of flattenLeaves(state.defaultsValues ?? {}, '', [])) {
    if (getPath(state.profile.values ?? {}, path) === undefined) {
      setPathMutable(state.profile.values, path, value);
      applied.push(path);
    }
  }
  if (applied.length > 0) {
    state.profile.revision += 1;
    state.profile.updated_at = tick();
  }
  applied.sort();
  return ok({ applied, catalog_hash: state.defaults.catalog_hash });
};

handlers['profile.seeds.skip'] = () => {
  state.defaults.skipped = true;
  state.defaults.skippedAt = tick();
  return ok({ skipped: true, catalog_hash: state.defaults.catalog_hash });
};

handlers['profile.seeds.reimport'] = (ctx) => {
  const units = Array.isArray(ctx.body.units) ? ctx.body.units : [];
  const leaves = Array.isArray(ctx.body.leaves) ? ctx.body.leaves : [];
  const unitByID = new Map(
    (defaultsSnapshot.profile_units ?? []).map((unit) => [unit.id, unit.values]),
  );
  const leafByPath = new Map(seedLeaves(state.defaultsValues));
  for (const raw of units) {
    const id = String(raw ?? '').trim();
    if (!unitByID.has(id)) throw bad('unknown seed unit', id);
  }
  for (const raw of leaves) {
    const path = String(raw ?? '').trim();
    if (!leafByPath.has(path)) throw bad('unknown seed leaf', path);
  }
  const applied = [];
  for (const raw of units) {
    const id = String(raw ?? '').trim();
    const value = unitByID.get(id);
    const ownRules = id === 'prompting' ? state.profile.values.prompting?.regex : undefined;
    state.profile.values[id] = cloneJson(value);
    if (ownRules) state.profile.values[id].regex = ownRules;
    for (const [path, leaf] of seedLeaves(value, id)) {
      if (RULE_LEAF.test(path)) putSeed(path, leaf);
      applied.push(path);
    }
  }
  for (const raw of leaves) {
    const path = String(raw ?? '').trim();
    putSeed(path, leafByPath.get(path));
    applied.push(path);
  }
  const uniqueApplied = [...new Set(applied)].sort();
  if (uniqueApplied.length > 0) {
    state.profile.revision += 1;
    state.profile.updated_at = tick();
  }
  return ok({
    applied: uniqueApplied,
    values: cloneJson(state.profile.values),
    revision: state.profile.revision,
    catalog_hash: state.defaults.catalog_hash,
  });
};

handlers['profile.reset'] = (ctx) => {
  state.profile.values = cloneJson(state.defaultsValues);
  state.profile.revision += 1;
  state.profile.updated_at = tick();
  state.defaults.skipped = false;
  state.defaults.skippedAt = 0;
  if (ctx.body.keep_connections === false) state.connections = [];
  if (ctx.body.keep_secrets === false) state.secrets = [];
  state.starterChosen = false;
  resetUiState();
  return ok({
    values: cloneJson(state.profile.values),
    revision: state.profile.revision,
    catalog_hash: state.defaults.catalog_hash,
  });
};

const PROFILE_PARTS = ['settings', 'connections', 'keys', 'library', 'chats', 'pictures', 'music'];

function profileFileParts(raw) {
  const unknown = raw.find((part) => !PROFILE_PARTS.includes(part));
  if (unknown !== undefined) throw bad(`unknown part "${unknown}"`);
  const parts = PROFILE_PARTS.filter((part) => raw.includes(part));
  if (!parts.some((part) => ['settings', 'connections', 'library', 'chats', 'music'].includes(part))) {
    throw bad('choose at least one part');
  }
  return parts;
}

function readProfileFile(ctx) {
  const text = ctx.rawBody.toString('utf8');
  if (!text.startsWith('mock-profile\n')) throw bad('This is not a profile file.');
  return JSON.parse(text.slice('mock-profile\n'.length));
}

handlers['profile.export'] = (ctx) => {
  const parts = profileFileParts(ctx.body.parts);
  const count = {
    settings: 1,
    connections: state.connections.length,
    keys: state.secrets.length,
    library: 3,
    chats: state.chats.length,
    pictures: 0,
    music: 2,
  };
  const file = {
    exported_at: new Date().toISOString(),
    app_version: 'mock',
    parts: parts.map((part) => ({ part, count: count[part] })),
  };
  sendBytes(ctx.res, 200, ctx.reqId, Buffer.from(`mock-profile\n${JSON.stringify(file)}`), 'application/zip', {
    'Content-Disposition': 'attachment; filename="chronicles_profile_mock.zip"',
  });
};

handlers['profile.import.preview'] = (ctx) => ok(readProfileFile(ctx));

handlers['profile.import'] = (ctx) => {
  const parts = profileFileParts((ctx.query.get('parts') ?? '').split(','));
  const mode = importMode(ctx.query.get('mode') ?? '');
  const file = readProfileFile(ctx);
  const key = mode === 'overwrite' ? 'overwritten' : mode === 'copy' ? 'renamed' : 'skipped';
  return ok({
    parts: file.parts
      .filter((row) => parts.includes(row.part) && row.part !== 'pictures')
      .map((row) => ({
        part: row.part,
        tally: { ...emptyTally(), [row.part === 'settings' ? 'overwritten' : key]: row.count },
      })),
    failures: [],
    unresolved: [],
  });
};

handlers['profile.regex.get'] = () =>
  ok({ rules: cloneJson(readProfileRegex()), revision: state.profile.revision });

handlers['profile.regex.put'] = (ctx) => {
  const rules = validateRuleSetOrThrow({
    request: Array.isArray(ctx.body.rules?.request) ? ctx.body.rules.request : [],
    response: Array.isArray(ctx.body.rules?.response) ? ctx.body.rules.response : [],
    display: Array.isArray(ctx.body.rules?.display) ? ctx.body.rules.display : [],
  });
  const out = applyProfilePatch(
    ctx,
    ctx.body.expected_revision,
    { prompting: { regex: rules } },
    undefined,
  );
  const stored = readProfileRegex();
  return ok({ rules: stored, revision: out.revision });
};

handlers['compression.claim'] = (ctx) => {
  const sessionId = String(ctx.body.session_id ?? '').trim();
  if (!sessionId) throw bad('invalid compression session', 'session_id is required');
  if (Buffer.byteLength(sessionId, 'utf8') > 128) {
    throw bad('invalid compression session', 'session_id is too long');
  }
  if (!mockBrowserEngineEnabled()) {
    return ok({ enabled: false, settings: mockBrowserSettings(), claims: [] });
  }
  return ok({ enabled: true, settings: mockBrowserSettings(), claims: [] });
};

handlers['compression.preview'] = (ctx) => {
  const text = String(ctx.body.text ?? '');
  if (!text.trim()) throw bad('invalid text', 'text is required and at most 256 KiB');
  const words = text.trim().split(/\s+/);
  return ok({ text: words.filter((_, i) => i % 3 !== 2).join(' '), model: 'mock-compressor' });
};

handlers['compression.write'] = (ctx) => {
  if (!String(ctx.body.chat_id ?? '').trim()) throw bad('invalid chat id', 'chat_id is required');
  if (!String(ctx.body.turn_id ?? '').trim()) throw bad('invalid turn id', 'turn_id is required');
  if (!String(ctx.body.source ?? '')) throw bad('invalid source text', 'source is required');
  if (!String(ctx.body.text ?? '').trim()) {
    throw bad('invalid compressed text', 'text is required');
  }
  if (!String(ctx.body.lease_token ?? '').trim()) {
    throw bad('invalid lease token', 'lease_token is required');
  }
  if (!String(ctx.body.model ?? '').trim()) throw bad('invalid model', 'model is required');
  return ok({ written: true });
};

handlers['compression.again'] = () => ok({ turns: 0 });

handlers['compression.release'] = (ctx) => {
  if (!String(ctx.body.chat_id ?? '').trim()) throw bad('invalid chat id', 'chat_id is required');
  if (!String(ctx.body.turn_id ?? '').trim()) throw bad('invalid turn id', 'turn_id is required');
  if (!String(ctx.body.lease_token ?? '').trim()) {
    throw bad('invalid lease token', 'lease_token is required');
  }
  return noContent();
};

// Profile display rules only; card rules and macros stay with the server.
handlers['prompting.display'] = (ctx) => {
  const rules = readProfileRegex().display.filter((rule) => rule.enabled !== false);
  return ok({
    texts: ctx.body.items.map(({ target, text }) =>
      rules
        .filter((rule) => rule.targets?.includes(target))
        .reduce(
          (shown, rule) =>
            shown.replace(
              new RegExp(rule.find, `g${(rule.flags ?? '').replace('U', '')}`),
              rule.replace ?? '',
            ),
          text,
        ),
    ),
  });
};

handlers['prompting.tokens'] = (ctx) => {
  if (ctx.body.texts.length > 1024) {
    throw bad('too many texts', 'at most 1024 texts per request');
  }
  if (ctx.body.connection_id) {
    if (!state.connections.some((c) => c.id === ctx.body.connection_id)) {
      throw notFound('connection not found');
    }
  }
  return ok({
    counts: ctx.body.texts.map((text) => countTokens(text)),
    encoding: 'mock-cl100k',
  });
};

handlers['scroll.shares'] = (ctx) => {
  const b = ctx.body;
  if (b.shares !== undefined && b.shares !== null && !isPlainObject(b.shares)) {
    throw bad('invalid scroll shares', 'shares must be an object');
  }
  const result = draftShares(b);
  if (result.error) throw bad('invalid scroll shares', result.error);
  return ok(result.value);
};

handlers['guided.get'] = () => ok(guidedCatalogView());

handlers['guided.page'] = (ctx) => {
  let url = null;
  try {
    url = new URL(String(ctx.body.url).trim());
  } catch {
    /* handled below */
  }
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw bad('This address cannot be read: only http and https addresses are supported', 'url');
  }
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(url.hostname)) {
    throw bad('This address cannot be read: only public web addresses are allowed', 'url');
  }
  if (url.pathname === '/refused') {
    throw new HttpError(502, 'upstream', 'The page could not be read: the site answered with status 403');
  }
  return ok({
    url: url.href,
    title: `Mock page ${url.hostname}`,
    text: '# Harbor Guild\nThe guild runs the docks and takes a tenth of every cargo.',
    truncated: false,
  });
};

handlers['guided.preview'] = (ctx) => ok(renderGuidedPreview(ctx.body));

// --- Handlers: universes, characters, lorebooks, promptbook, quick replies,

function validateLoreSpec(key, rawSpec) {
  const res = validateLoreSpecContract(key, rawSpec);
  if (res.error) throw bad('invalid lore entry spec', `${key}: ${res.error}`);
  return cloneJson(res.value);
}

function validateCharacterEntryBlock(role, raw) {
  if (!isPlainObject(raw)) throw bad('invalid character data', `${role} must be a JSON object`);
  const copy = cloneJson(raw);
  if (typeof copy.description !== 'string') throw bad('invalid character data', `${role}.description must be a string`);
  if (copy.description.trim() === '') copy.description = '';
  const sanitized = { ...copy, description: copy.description.trim() || role };
  const res = validateLoreSpecContract(role, sanitized);
  if (res.error) throw bad('invalid character data', `${role}: ${res.error}`);
  res.value.description = copy.description;
  return res.value;
}

function validateScopeArray(scope) {
  if (scope === undefined || scope === null) return ['user', 'party', 'universe'];
  if (!Array.isArray(scope)) throw bad('invalid prompt scope', 'scope must be an array of surfaces');
  const seen = new Set();
  const styles = new Set();
  for (const raw of scope) {
    const value = String(raw ?? '').trim().toLowerCase();
    if (value === '') continue;
    if (value === 'narrator') {
      seen.add('user').add('universe');
      continue;
    }
    if (value === 'narrative' || value === 'free-form') {
      styles.add(value);
      continue;
    }
    if (!['user', 'party', 'universe'].includes(value)) {
      throw bad('invalid prompt scope', `prompt scope "${raw}" must be user|party|universe`);
    }
    seen.add(value);
  }
  const who = ['user', 'party', 'universe'].filter((surface) => seen.size === 0 || seen.has(surface));
  return styles.size === 1 ? [...who, ...styles] : who;
}

function validateCardData(data) {
  if (!isPlainObject(data)) throw bad('invalid universe data', 'data must be a JSON object');
  const out = cloneJson(data);
  const checkInstructions = (list, label) => {
    if (list === undefined) return;
    if (!Array.isArray(list)) throw bad('invalid universe data', `${label} must be an array`);
    const seen = new Set();
    list.forEach((set, i) => {
      if (!isPlainObject(set)) throw bad('invalid universe data', `${label}[${i}] must be an object`);
      const name = typeof set.name === 'string' ? set.name.trim() : '';
      if (!name) throw bad('instruction set name is required', `data.${label}[${i}].name`);
      if (seen.has(name)) throw bad('duplicate card section name', name);
      seen.add(name);
      if (typeof set.instructions !== 'string' || set.instructions.trim() === '') {
        throw bad('instruction text is required', `data.${label}[${i}].instructions`);
      }
      set.name = name;
      if (set.scope !== undefined) set.scope = validateScopeArray(set.scope);
    });
  };
  checkInstructions(out.instructions, 'instructions');
  checkInstructions(out.post_instructions, 'post_instructions');
  if (out.scenarios !== undefined) {
    if (!Array.isArray(out.scenarios)) throw bad('invalid universe data', 'scenarios must be an array');
    const seen = new Set();
    out.scenarios.forEach((sc, i) => {
      if (!isPlainObject(sc)) throw bad('invalid universe data', `scenarios[${i}] must be an object`);
      const name = typeof sc.name === 'string' ? sc.name.trim() : '';
      if (!name) throw bad('scenario name is required', `data.scenarios[${i}].name`);
      if (seen.has(name)) throw bad('duplicate card section name', name);
      seen.add(name);
      sc.name = name;
      if (sc.greetings !== undefined) {
        if (!Array.isArray(sc.greetings) || sc.greetings.some((g) => typeof g !== 'string')) {
          throw bad('invalid universe data', `scenarios[${i}].greetings must be an array of strings`);
        }
      }
      delete sc.scope;
      delete sc.order;
      delete sc.enabled;
      if (sc.instruction !== undefined && typeof sc.instruction !== 'string') {
        throw bad('invalid universe data', `scenarios[${i}].instruction must be a string`);
      }
      if (sc.post_instruction !== undefined && typeof sc.post_instruction !== 'string') {
        throw bad('invalid universe data', `scenarios[${i}].post_instruction must be a string`);
      }
      if (sc.image_style !== undefined && typeof sc.image_style !== 'string') {
        throw bad('invalid universe data', `scenarios[${i}].image_style must be a string`);
      }
      if (sc.cover !== undefined && typeof sc.cover !== 'string') {
        throw bad('invalid universe data', `scenarios[${i}].cover must be a string`);
      }
    });
  }
  if (out.lorebook !== undefined) {
    if (!Array.isArray(out.lorebook)) throw bad('invalid universe data', 'lorebook must be an array');
    const seen = new Set();
    out.lorebook.forEach((entry, i) => {
      if (!isPlainObject(entry)) throw bad('invalid universe data', `lorebook[${i}] must be an object`);
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      if (!key) throw bad('lore entry key is required', `data.lorebook[${i}].key`);
      if (seen.has(key)) throw bad('duplicate lore entry key', key);
      seen.add(key);
      entry.key = key;
      if (!entry.id || entry.id === key) delete entry.id;
      if (!Number.isInteger(entry.position)) entry.position = i;
      entry.spec = validateLoreSpec(key, entry.spec);
    });
  }
  if (out.cast !== undefined) throw bad('invalid universe data', 'json: unknown field "cast"');
  if (out.characters !== undefined) {
    if (!Array.isArray(out.characters)) throw bad('invalid universe data', 'characters must be an array');
    const keys = new Set();
    const names = new Set();
    out.characters = out.characters.map((row, i) => {
      if (!isPlainObject(row)) throw bad('invalid universe data', `characters[${i}] must be an object`);
      const key = String(row.key ?? '');
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)) {
        throw bad('invalid bundled character key', `data.characters[${i}].key`);
      }
      if (keys.has(key)) throw bad('duplicate bundled character key', key);
      keys.add(key);
      const name = String(row.name ?? '').trim();
      if (!name) throw bad('invalid bundled character', `data.characters[${i}]: character name is required`);
      if (names.has(name)) throw bad('duplicate bundled character name', name);
      names.add(name);
      return { ...row, key, name, tags: cleanTags(row.tags), data: validateSheetData(row.data) };
    });
  }
  if (out.regex !== undefined && out.regex !== null) {
    const regexErr = validateCardRegex(out.regex);
    if (regexErr) throw bad('invalid card regex', regexErr);
  }
  if (out.extensions !== undefined) {
    const extErr = validateExtensionDefinitions(out.extensions);
    if (extErr) throw bad('invalid extension definition', extErr);
  }
  return out;
}

function validateSheetData(data) {
  if (!isPlainObject(data)) throw bad('invalid character data', 'data must be a JSON object');
  const out = cloneJson(data);
  if (out.notes !== undefined) throw bad('invalid character data', 'unknown field "notes"');
  if (out.description !== undefined) out.description = validateCharacterEntryBlock('description', out.description);
  if (out.entries !== undefined) {
    if (!Array.isArray(out.entries)) throw bad('invalid character data', 'entries must be an array');
    const seen = new Set();
    out.entries.forEach((entry, i) => {
      if (!isPlainObject(entry)) throw bad('invalid character data', `entries[${i}] must be an object`);
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      if (!key) throw bad('lore entry key is required', `data.entries[${i}].key`);
      if (seen.has(key)) throw bad('duplicate lore entry key', key);
      seen.add(key);
      entry.key = key;
      if (!Number.isInteger(entry.position)) entry.position = i;
      entry.spec = validateLoreSpec(key, entry.spec);
    });
  }
  return out;
}

function cardDto(card) {
  return {
    id: card.id,
    name: card.name,
    display_name: card.display_name ?? identityDisplayName(card.name),
    created_date: card.created_date ?? identityCreatedDate(card.name),
    created_by: card.created_by ?? '',
    version: card.version ?? '1.0',
    tags: cleanTags(card.tags),
    data: cloneJson(card.data ?? {}),
    fingerprint: card.fingerprint,
    created_at: card.created_at,
    updated_at: card.updated_at,
    revision: card.revision,
    ...(card.data?.lorebook?.length ? { lorebook_size: bookSize(card.data.lorebook) } : {}),
  };
}

function sheetDto(sheet) {
  return {
    id: sheet.id,
    name: sheet.name,
    display_name: sheet.display_name ?? identityDisplayName(sheet.name),
    created_date: sheet.created_date ?? identityCreatedDate(sheet.name),
    created_by: sheet.created_by ?? '',
    version: sheet.version ?? '1.0',
    tags: cleanTags(sheet.tags),
    persona: sheet.persona === true,
    data: cloneJson(sheet.data ?? {}),
    fingerprint: sheet.fingerprint,
    created_at: sheet.created_at,
    updated_at: sheet.updated_at,
    revision: sheet.revision,
  };
}

/** What a lorebook holds; mirrors the server's lore.BookSize. */
function bookSize(entries = []) {
  const size = {
    entries: entries.length,
    tokens: 0,
    always_entries: 0,
    always_tokens: 0,
    ignore_budget_entries: 0,
    ignore_budget_tokens: 0,
  };
  for (const { spec } of entries) {
    const tokens = countTokens(spec.description ?? '');
    size.tokens += tokens;
    if (spec.enabled === false) continue;
    const triggered = (spec.match?.keyword?.list ?? []).length > 0 || (spec.probability ?? null) !== null;
    const every = spec.on_turn_count ?? (triggered ? 0 : 1);
    if (every === 1 && !spec.probability_gate && !spec.cooldown) {
      size.always_entries += 1;
      size.always_tokens += tokens;
    }
    if (spec.ignore_budget === true) {
      size.ignore_budget_entries += 1;
      size.ignore_budget_tokens += tokens;
    }
  }
  return size;
}

function bookDto(book) {
  return {
    id: book.id,
    name: book.name,
    display_name: book.display_name ?? identityDisplayName(book.name),
    created_date: book.created_date ?? identityCreatedDate(book.name),
    home: book.home ?? 'user',
    created_by: book.created_by ?? '',
    version: book.version ?? '1.0',
    tags: cleanTags(book.tags),
    note: book.note ?? '',
    created_at: book.created_at,
    updated_at: book.updated_at,
    revision: book.revision,
    size: bookSize(state.lorebookEntries[book.id]),
  };
}

function entryRecordDto(entry) {
  return {
    id: entry.id,
    book_id: entry.book_id,
    key: entry.key,
    position: entry.position,
    spec: cloneJson(entry.spec),
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    revision: entry.revision,
  };
}

function promptbookDto(entry) {
  return {
    id: entry.id,
    name: entry.name,
    display_name: entry.display_name ?? humanDisplayName(entry.name),
    placement: entry.placement,
    text: entry.text,
    scope: Array.isArray(entry.scope) ? [...entry.scope] : [],
    created_by: entry.created_by ?? '',
    version: entry.version ?? '1.0',
    tags: cleanTags(entry.tags),
    note: entry.note ?? '',
    fingerprint: entry.fingerprint,
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    revision: entry.revision,
  };
}

function quickReplyDto(entry) {
  return {
    id: entry.id,
    name: entry.name,
    display_name: entry.display_name ?? humanDisplayName(entry.name),
    shortcut: entry.shortcut ?? '',
    text: entry.text,
    category: entry.category ?? '',
    scope: entry.scope ?? [],
    position: typeof entry.position === 'number' ? entry.position : 0,
    created_by: entry.created_by ?? '',
    version: entry.version ?? '1.0',
    tags: cleanTags(entry.tags),
    created_at: entry.created_at,
    updated_at: entry.updated_at,
    revision: entry.revision,
  };
}

function findUniverse(id) {
  return state.universes.find((u) => u.id === id) ?? null;
}

function findCharacter(id) {
  return state.characters.find((c) => c.id === id) ?? null;
}

function findBook(id) {
  return state.lorebooks.find((b) => b.id === id) ?? null;
}

function parseCreatedDateCode(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  const parsed = identityParseCreatedDate(trimmed);
  if (parsed.error) throw bad('invalid created_date', parsed.error);
  return parsed.code;
}

function validateDisplayName(raw, emptyMessage) {
  const display = String(raw ?? '').trim();
  if (!display) throw bad(emptyMessage, 'name');
  if (identityHasPrefix(display)) {
    throw bad(`name ${JSON.stringify(display)} starts with a reserved prefix code`, 'name');
  }
  return display;
}

function creatorLabel(ctx, body) {
  return String(body.created_by ?? ctx.auth?.account?.username ?? 'admin').trim() || 'admin';
}

function normalizedVersion(raw) {
  return String(raw ?? '1.0').trim() || '1.0';
}

function prepareCardCreate(ctx, body) {
  const rawName = String(body.name ?? '').trim();
  if (!rawName) throw bad('universe name is required', 'name');
  if (identityHasPrefix(rawName)) {
    throw bad(`name ${JSON.stringify(rawName)} starts with a reserved prefix code`, 'name');
  }
  const dateCode = parseCreatedDateCode(body.created_date);
  const code = dateCode || identityDateCode(new Date());
  const taken = new Set(state.universes.map((u) => u.name));
  const canonical = identityAllocate(code, rawName, (candidate) => taken.has(candidate));
  if (!canonical) throw conflict(`universe "${rawName}" has no free identity slot`);
  const data = validateCardData(body.data);
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: creatorLabel(ctx, body),
    version: normalizedVersion(body.version),
    tags: cleanTags(body.tags),
    data,
  };
}

function prepareCardUpdate(ctx, current, body) {
  const rawName = String(body.name ?? '').trim();
  if (!rawName) throw bad('universe name is required', 'name');
  const display = validateDisplayName(identityDisplayName(rawName), 'universe name is required');
  const dateCode = parseCreatedDateCode(body.created_date);
  const code = dateCode || identityCodeOf(current.name) || identityDateCode(new Date());
  const canonical = identityCanonical(code, display);
  const other = state.universes.find((u) => u.id !== current.id && u.name === canonical);
  if (other) throw conflict(`universe "${canonical}" already exists`, cardDto(other));
  const data = validateCardData(body.data);
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: creatorLabel(ctx, body),
    version: normalizedVersion(body.version),
    tags: cleanTags(body.tags),
    data,
  };
}

function prepareSheetCreate(ctx, body) {
  const rawName = String(body.name ?? '').trim();
  if (!rawName) throw bad('character name is required', 'name');
  if (identityHasPrefix(rawName)) {
    throw bad(`name ${JSON.stringify(rawName)} starts with a reserved prefix code`, 'name');
  }
  const dateCode = parseCreatedDateCode(body.created_date);
  const code = dateCode || identityDateCode(new Date());
  const taken = new Set(state.characters.map((c) => c.name));
  const canonical = identityAllocate(code, rawName, (candidate) => taken.has(candidate));
  if (!canonical) throw conflict(`character "${rawName}" has no free identity slot`);
  const data = validateSheetData(body.data);
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: creatorLabel(ctx, body),
    version: normalizedVersion(body.version),
    tags: cleanTags(body.tags),
    persona: body.persona === true,
    data,
  };
}

function prepareSheetUpdate(ctx, current, body) {
  const rawName = String(body.name ?? '').trim();
  if (!rawName) throw bad('character name is required', 'name');
  const display = validateDisplayName(identityDisplayName(rawName), 'character name is required');
  const dateCode = parseCreatedDateCode(body.created_date);
  const code = dateCode || identityCodeOf(current.name) || identityDateCode(new Date());
  const canonical = identityCanonical(code, display);
  const other = state.characters.find((c) => c.id !== current.id && c.name === canonical);
  if (other) throw conflict(`character "${canonical}" already exists`, sheetDto(other));
  const data = validateSheetData(body.data);
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: creatorLabel(ctx, body),
    version: normalizedVersion(body.version),
    tags: cleanTags(body.tags),
    persona: body.persona === true,
    data,
  };
}

function prepareBookCreate(ctx, body) {
  const rawName = String(body.name ?? '').trim();
  if (!rawName) throw bad('lorebook name is required', 'name');
  if (identityHasPrefix(rawName)) {
    throw bad(`name ${JSON.stringify(rawName)} starts with a reserved prefix code`, 'name');
  }
  const dateCode = parseCreatedDateCode(body.created_date);
  const code = dateCode || identityDateCode(new Date());
  const taken = new Set(state.lorebooks.map((b) => b.name));
  const canonical = identityAllocate(code, rawName, (candidate) => taken.has(candidate));
  if (!canonical) throw conflict(`lorebook "${rawName}" has no free identity slot`);
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: creatorLabel(ctx, body),
    version: normalizedVersion(body.version),
    tags: cleanTags(body.tags),
    note: String(body.note ?? '').trim(),
  };
}

function prepareBookUpdate(ctx, current, body) {
  const rawName = String(body.name ?? '').trim();
  if (!rawName) throw bad('lorebook name is required', 'name');
  const display = validateDisplayName(identityDisplayName(rawName), 'lorebook name is required');
  const dateCode = parseCreatedDateCode(body.created_date);
  const code = dateCode || identityCodeOf(current.name) || identityDateCode(new Date());
  const canonical = identityCanonical(code, display);
  const other = state.lorebooks.find((b) => b.id !== current.id && b.name === canonical);
  if (other) throw conflict(`lorebook "${canonical}" already exists`, bookDto(other));
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: creatorLabel(ctx, body),
    version: normalizedVersion(body.version),
    tags: cleanTags(body.tags),
    note: String(body.note ?? '').trim(),
  };
}

handlers['universes.list'] = () =>
  ok({
    universes: [...state.universes]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(cardDto),
  });

handlers['universes.create'] = (ctx) => {
  const prepared = prepareCardCreate(ctx, ctx.body);
  const now = tick();
  const card = {
    id: allocId('u'),
    ...prepared,
    fingerprint: simpleFingerprint({ ...prepared }),
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.universes.push(card);
  return ok({ universe: cardDto(card) });
};

handlers['universes.get'] = (ctx) => {
  const card = findUniverse(ctx.params.id);
  if (!card) throw notFound('universe not found');
  return ok({ universe: cardDto(card) });
};

handlers['universes.update'] = (ctx) => {
  const current = findUniverse(ctx.params.id);
  if (!current) throw notFound('universe not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('universe revision conflict', cardDto(current));
  }
  const { renamed_scenarios: renamed = {}, ...body } = ctx.body;
  const prepared = prepareCardUpdate(ctx, current, body);
  for (const name of Object.values(renamed)) {
    if (!(prepared.data?.scenarios ?? []).some((sc) => sc.name === name.trim())) {
      throw bad('invalid universe data', `renamed_scenarios: no scenario is named ${name}`);
    }
  }
  Object.assign(current, prepared, {
    fingerprint: simpleFingerprint({ ...prepared }),
    updated_at: tick(),
    revision: current.revision + 1,
  });
  dropCharacterMedia(current.id, (current.data?.characters ?? []).map((row) => row.key));
  for (const { settings } of Object.values(state.chats)) {
    const next = Object.hasOwn(renamed, settings?.values.scenario) && renamed[settings.values.scenario].trim();
    if (!next || settings.values.universe_id !== current.id) continue;
    settings.values.scenario = next;
    settings.revision += 1;
  }
  return ok({ universe: cardDto(current) });
};

/** Pictures of a bundled character go when the character does. */
function dropCharacterMedia(cardId, kept) {
  for (const id of Object.keys(state.media.universe)) {
    const [owner, key] = id.split('.');
    if (owner === cardId && key !== undefined && !kept.includes(key)) delete state.media.universe[id];
  }
}

handlers['universes.delete'] = (ctx) => {
  const current = findUniverse(ctx.params.id);
  if (!current) throw notFound('universe not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('universe revision conflict', cardDto(current));
  }
  state.universes = state.universes.filter((u) => u.id !== current.id);
  if (state.media.universe[current.id]) delete state.media.universe[current.id];
  dropCharacterMedia(current.id, []);
  return empty();
};

handlers['characters.list'] = () =>
  ok({
    characters: [...state.characters]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(sheetDto),
  });

handlers['characters.create'] = (ctx) => {
  const prepared = prepareSheetCreate(ctx, ctx.body);
  const now = tick();
  const sheet = {
    id: allocId('ch'),
    ...prepared,
    fingerprint: simpleFingerprint({ ...prepared }),
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.characters.push(sheet);
  return ok({ character: sheetDto(sheet) });
};

handlers['characters.get'] = (ctx) => {
  const sheet = findCharacter(ctx.params.id);
  if (!sheet) throw notFound('character not found');
  return ok({ character: sheetDto(sheet) });
};

handlers['characters.update'] = (ctx) => {
  const current = findCharacter(ctx.params.id);
  if (!current) throw notFound('character not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('character revision conflict', sheetDto(current));
  }
  const prepared = prepareSheetUpdate(ctx, current, ctx.body);
  Object.assign(current, prepared, {
    fingerprint: simpleFingerprint({ ...prepared }),
    updated_at: tick(),
    revision: current.revision + 1,
  });
  return ok({ character: sheetDto(current) });
};

handlers['characters.delete'] = (ctx) => {
  const current = findCharacter(ctx.params.id);
  if (!current) throw notFound('character not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('character revision conflict', sheetDto(current));
  }
  state.characters = state.characters.filter((c) => c.id !== current.id);
  if (state.media.character[current.id]) delete state.media.character[current.id];
  return empty();
};

// --- Lorebooks ---------------------------------------------------------------

handlers['lorebooks.list'] = () =>
  ok({
    lorebooks: [...state.lorebooks]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(bookDto),
  });

handlers['lorebooks.create'] = (ctx) => {
  const prepared = prepareBookCreate(ctx, ctx.body);
  const now = tick();
  const book = {
    id: allocId('lb'),
    ...prepared,
    home: 'user',
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.lorebooks.push(book);
  state.lorebookEntries[book.id] = [];
  return ok({ lorebook: bookDto(book) });
};

handlers['lorebooks.get'] = (ctx) => {
  const book = findBook(ctx.params.id);
  if (!book) throw notFound('lorebook not found');
  const entries = (state.lorebookEntries[book.id] ?? [])
    .slice()
    .sort((a, b) => a.position - b.position || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) || (a.id < b.id ? -1 : 1));
  return ok({ lorebook: bookDto(book), entries: entries.map(entryRecordDto) });
};

handlers['lorebooks.update'] = (ctx) => {
  const current = findBook(ctx.params.id);
  if (!current) throw notFound('lorebook not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('lorebook revision conflict', bookDto(current));
  }
  const prepared = prepareBookUpdate(ctx, current, ctx.body);
  current.name = prepared.name;
  current.display_name = prepared.display_name;
  current.created_date = prepared.created_date;
  if (ctx.body.created_by !== undefined) current.created_by = prepared.created_by;
  if (ctx.body.version !== undefined) current.version = prepared.version;
  if (ctx.body.tags !== undefined) current.tags = prepared.tags;
  current.note = prepared.note;
  current.updated_at = tick();
  current.revision += 1;
  return ok({ lorebook: bookDto(current) });
};

handlers['lorebooks.delete'] = (ctx) => {
  const current = findBook(ctx.params.id);
  if (!current) throw notFound('lorebook not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('lorebook revision conflict', bookDto(current));
  }
  state.lorebooks = state.lorebooks.filter((b) => b.id !== current.id);
  delete state.lorebookEntries[current.id];
  return empty();
};

handlers['lorebooks.entries.list'] = (ctx) => {
  const book = findBook(ctx.params.id);
  if (!book) throw notFound('lorebook not found');
  const entries = (state.lorebookEntries[book.id] ?? [])
    .slice()
    .sort((a, b) => a.position - b.position || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) || (a.id < b.id ? -1 : 1));
  return ok({ entries: entries.map(entryRecordDto) });
};

handlers['lorebooks.entries.create'] = (ctx) => {
  const book = findBook(ctx.params.id);
  if (!book) throw notFound('lorebook not found');
  const key = String(ctx.body.key ?? '').trim();
  if (!key) throw bad('lore entry key is required', 'key');
  const spec = validateLoreSpec(key, ctx.body.spec);
  const entries = (state.lorebookEntries[book.id] ??= []);
  if (entries.some((e) => e.key === key)) {
    throw conflict(`lore entry "${key}" already exists`, entryRecordDto(entries.find((e) => e.key === key)));
  }
  const position =
    typeof ctx.body.position === 'number'
      ? ctx.body.position
      : entries.reduce((max, e) => Math.max(max, e.position ?? 0), -1) + 1;
  const now = tick();
  const entry = {
    id: allocId('le'),
    book_id: book.id,
    key,
    position,
    spec,
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  entries.push(entry);
  return ok({ entry: entryRecordDto(entry), size: bookSize(entries) });
};

handlers['lorebooks.entries.update'] = (ctx) => {
  const book = findBook(ctx.params.id);
  if (!book) throw notFound('lorebook not found');
  const entries = state.lorebookEntries[book.id] ?? [];
  const current = entries.find((e) => e.id === ctx.params.entryId);
  if (!current) throw notFound('lore entry not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('lore entry revision conflict', entryRecordDto(current));
  }
  const patch = ctx.body;
  let key = current.key;
  if (patch.key !== undefined && patch.key !== null) {
    key = String(patch.key).trim();
    if (!key) throw bad('lore entry key is required', 'key');
    const other = entries.find((e) => e.id !== current.id && e.key === key);
    if (other) throw conflict(`lore entry "${key}" already exists`, entryRecordDto(other));
  }
  let spec = current.spec;
  if (patch.spec !== undefined) spec = validateLoreSpec(key, patch.spec);
  const position = patch.position !== undefined && patch.position !== null ? patch.position : current.position;
  current.key = key;
  current.spec = spec;
  current.position = position;
  current.updated_at = tick();
  current.revision += 1;
  return ok({ entry: entryRecordDto(current), size: bookSize(entries) });
};

handlers['lorebooks.entries.delete'] = (ctx) => {
  const book = findBook(ctx.params.id);
  if (!book) throw notFound('lorebook not found');
  const entries = state.lorebookEntries[book.id] ?? [];
  const current = entries.find((e) => e.id === ctx.params.entryId);
  if (!current) throw notFound('lore entry not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('lore entry revision conflict', entryRecordDto(current));
  }
  state.lorebookEntries[book.id] = entries.filter((e) => e.id !== current.id);
  return ok({ size: bookSize(state.lorebookEntries[book.id]) });
};

handlers['lorebooks.entries.reorder'] = (ctx) => {
  const book = findBook(ctx.params.id);
  if (!book) throw notFound('lorebook not found');
  if (book.revision !== ctx.body.expected_revision) {
    throw conflict('lorebook revision conflict', bookDto(book));
  }
  const entries = state.lorebookEntries[book.id] ?? [];
  const ids = Array.isArray(ctx.body.entry_ids) ? ctx.body.entry_ids : [];
  if (ids.length !== entries.length) {
    throw bad('entry_ids must list every entry id exactly once', 'entry_ids');
  }
  const known = new Set(entries.map((e) => e.id));
  const seen = new Set();
  const orderedIds = [];
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (!id || !known.has(id)) throw bad('unknown lorebook entry id', String(raw ?? ''));
    if (seen.has(id)) throw bad('duplicate lorebook entry id', id);
    seen.add(id);
    orderedIds.push(id);
  }
  const byId = new Map(entries.map((e) => [e.id, e]));
  const ordered = orderedIds.map((id) => byId.get(id));
  let changed = false;
  const now = tick();
  ordered.forEach((entry, index) => {
    if (entry.position !== index) {
      changed = true;
      entry.position = index;
      entry.updated_at = now;
      entry.revision += 1;
    }
  });
  if (changed) {
    book.updated_at = now;
    book.revision += 1;
  }
  const updated = (state.lorebookEntries[book.id] ?? [])
    .slice()
    .sort(
      (a, b) =>
        a.position - b.position ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  return ok({ entries: updated.map(entryRecordDto) });
};

// --- Promptbook ---------------------------------------------------------------

function validatePromptbookInput(ctx, body) {
  const name = String(body.name ?? '').trim();
  if (!name) throw bad('promptbook name is required', 'name');
  const text = String(body.text ?? '').trim();
  if (!text) throw bad('promptbook text is required', 'text');
  const placement = String(body.placement ?? '').trim();
  if (!['instruction', 'post'].includes(placement)) {
    throw bad('invalid promptbook placement', 'placement must be instruction|post');
  }
  const scope = validateScopeArray(body.scope);
  const createdBy = String(body.created_by ?? ctx.auth?.account?.username ?? 'admin').trim() || 'admin';
  const version = String(body.version ?? '1.0').trim() || '1.0';
  const tags = cleanTags(body.tags);
  return { name, placement, text, scope, created_by: createdBy, version, tags, note: String(body.note ?? '').trim() };
}

handlers['promptbook.list'] = () =>
  ok({
    entries: [...state.promptbook]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(promptbookDto),
  });

handlers['promptbook.create'] = (ctx) => {
  const prepared = validatePromptbookInput(ctx, ctx.body);
  const existing = state.promptbook.find((e) => e.name === prepared.name);
  if (existing) throw conflict(`promptbook entry "${prepared.name}" already exists`, promptbookDto(existing));
  const now = tick();
  const entry = {
    id: allocId('pb'),
    ...prepared,
    fingerprint: simpleFingerprint(prepared),
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.promptbook.push(entry);
  return ok({ entry: promptbookDto(entry) });
};

handlers['promptbook.get'] = (ctx) => {
  const entry = state.promptbook.find((e) => e.id === ctx.params.id);
  if (!entry) throw notFound('promptbook entry not found');
  return ok({ entry: promptbookDto(entry) });
};

handlers['promptbook.update'] = (ctx) => {
  const current = state.promptbook.find((e) => e.id === ctx.params.id);
  if (!current) throw notFound('promptbook entry not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('promptbook revision conflict', promptbookDto(current));
  }
  const prepared = validatePromptbookInput(ctx, ctx.body);
  const other = state.promptbook.find((e) => e.id !== current.id && e.name === prepared.name);
  if (other) throw conflict(`promptbook entry "${prepared.name}" already exists`, promptbookDto(other));
  Object.assign(current, prepared, {
    fingerprint: simpleFingerprint(prepared),
    updated_at: tick(),
    revision: current.revision + 1,
  });
  return ok({ entry: promptbookDto(current) });
};

handlers['promptbook.delete'] = (ctx) => {
  const current = state.promptbook.find((e) => e.id === ctx.params.id);
  if (!current) throw notFound('promptbook entry not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('promptbook revision conflict', promptbookDto(current));
  }
  state.promptbook = state.promptbook.filter((e) => e.id !== current.id);
  return empty();
};

// --- Quick replies ------------------------------------------------------------

function normalizeShortcutInput(raw) {
  let shortcut = String(raw ?? '').trim();
  if (!shortcut) return '';
  if (!shortcut.startsWith('/')) shortcut = `/${shortcut}`;
  shortcut = shortcut.toLowerCase();
  if (shortcut.length < 2 || !/^\/[a-z0-9_-]+$/.test(shortcut)) {
    throw bad('invalid quick-reply shortcut', 'shortcut may contain only letters, digits, _ and -');
  }
  if (RESERVED_SHORTCUTS.has(shortcut.slice(1))) {
    throw bad('invalid quick-reply shortcut', 'shortcut is a reserved command name');
  }
  return shortcut;
}

function nextQuickReplyPosition() {
  return state.quickReplies.reduce((max, q) => Math.max(max, q.position ?? 0), -1) + 1;
}

function validateQuickReplyInput(ctx, body, { requireShortcut = false } = {}) {
  const name = String(body.name ?? '').trim();
  if (!name) throw bad('quick reply name is required', 'name');
  const text = String(body.text ?? '').trim();
  if (!text) throw bad('quick reply text is required', 'text');
  const category = String(body.category ?? '').trim();
  const shortcut = normalizeShortcutInput(body.shortcut);
  if (requireShortcut && !shortcut) throw bad('quick reply shortcut is required', 'shortcut');
  const createdBy = String(body.created_by ?? ctx.auth?.account?.username ?? 'admin').trim() || 'admin';
  const version = String(body.version ?? '1.0').trim() || '1.0';
  const tags = cleanTags(body.tags);
  const styles = (body.scope ?? []).filter((word) => word === 'narrative' || word === 'free-form');
  const scope = styles.length === 1 ? styles : [];
  return { name, text, category, scope, shortcut, created_by: createdBy, version, tags };
}

handlers['quickReplies.list'] = () =>
  ok({
    entries: [...state.quickReplies]
      .sort((a, b) => a.position - b.position || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : 1))
      .map(quickReplyDto),
  });

handlers['quickReplies.create'] = (ctx) => {
  const prepared = validateQuickReplyInput(ctx, ctx.body);
  const dupName = state.quickReplies.find((q) => q.name === prepared.name);
  if (dupName) throw conflict(`quick reply "${prepared.name}" already exists`, quickReplyDto(dupName));
  if (prepared.shortcut) {
    const dupShortcut = state.quickReplies.find((q) => q.shortcut.toLowerCase() === prepared.shortcut);
    if (dupShortcut) {
      throw conflict(`quick reply shortcut "${prepared.shortcut}" is already in use`, quickReplyDto(dupShortcut));
    }
  }
  const now = tick();
  const entry = {
    id: allocId('qr'),
    ...prepared,
    display_name: humanDisplayName(prepared.name),
    position: nextQuickReplyPosition(),
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  state.quickReplies.push(entry);
  return ok({ entry: quickReplyDto(entry) });
};

handlers['quickReplies.update'] = (ctx) => {
  const current = state.quickReplies.find((q) => q.id === ctx.params.id);
  if (!current) throw notFound('quick reply not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('quick reply revision conflict', quickReplyDto(current));
  }
  const prepared = validateQuickReplyInput(ctx, {
    ...ctx.body,
    category: ctx.body.category ?? current.category,
    shortcut: ctx.body.shortcut ?? current.shortcut,
  });
  const dupName = state.quickReplies.find((q) => q.id !== current.id && q.name === prepared.name);
  if (dupName) throw conflict(`quick reply "${prepared.name}" already exists`, quickReplyDto(dupName));
  if (prepared.shortcut) {
    const dupShortcut = state.quickReplies.find(
      (q) => q.id !== current.id && q.shortcut.toLowerCase() === prepared.shortcut,
    );
    if (dupShortcut) {
      throw conflict(`quick reply shortcut "${prepared.shortcut}" is already in use`, quickReplyDto(dupShortcut));
    }
  }
  current.name = prepared.name;
  current.display_name = humanDisplayName(prepared.name);
  current.text = prepared.text;
  current.category = prepared.category;
  current.scope = prepared.scope;
  current.shortcut = prepared.shortcut;
  current.created_by = prepared.created_by;
  current.version = prepared.version;
  current.tags = prepared.tags;
  current.updated_at = tick();
  current.revision += 1;
  return ok({ entry: quickReplyDto(current) });
};

handlers['quickReplies.delete'] = (ctx) => {
  const current = state.quickReplies.find((q) => q.id === ctx.params.id);
  if (!current) throw notFound('quick reply not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('quick reply revision conflict', quickReplyDto(current));
  }
  state.quickReplies = state.quickReplies.filter((q) => q.id !== current.id);
  return empty();
};

handlers['quickReplies.reorder'] = (ctx) => {
  const list = [...state.quickReplies].sort(
    (a, b) => a.position - b.position || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : 1),
  );
  const byID = new Map(list.map((q) => [q.id, q]));
  const ordered = [];
  const seen = new Set();
  for (const id of ctx.body.ids) {
    const trimmed = String(id ?? '').trim();
    if (!byID.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ordered.push(byID.get(trimmed));
  }
  for (const q of list) if (!seen.has(q.id)) ordered.push(q);
  ordered.forEach((q, index) => {
    if (q.position !== index) {
      q.position = index;
      q.updated_at = tick();
      q.revision += 1;
    }
  });
  ordered.sort((a, b) => a.position - b.position || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : 1));
  return ok({ entries: ordered.map(quickReplyDto) });
};

// --- Entity media -------------------------------------------------------------

/** A universe gallery id is the card id, or `<card id>.<key>` for a bundled character. */
function entityExists(kind, id) {
  if (kind === 'profile') return true;
  if (kind === 'chat') return Boolean(state.chats[id]);
  if (kind === 'character') return Boolean(findCharacter(id));
  const [cardId, key] = id.split('.');
  const card = findUniverse(cardId);
  return Boolean(card) && (key === undefined || (card.data?.characters ?? []).some((row) => row.key === key));
}

function entityNotFound(kind) {
  return notFound(kind === 'character' ? 'character not found' : 'universe not found');
}

function splitTags(values) {
  const out = [];
  for (const raw of values) {
    const text = String(raw ?? '').replace(/\r\n?/g, '\n');
    for (const piece of text.split(/[,\n]/)) {
      const tag = piece.trim();
      if (tag) out.push(tag);
    }
  }
  return out;
}

function normalizeGalleryTags(values) {
  const out = [];
  const seen = new Set();
  for (const raw of values) {
    let tag = String(raw ?? '').trim();
    if (!tag) continue;
    tag = [...tag].slice(0, MAX_GALLERY_TAG_RUNES).join('').trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_GALLERY_TAGS) break;
  }
  return out;
}

function normalizeGalleryNote(note) {
  const text = String(note ?? '').trim();
  return [...text].slice(0, MAX_GALLERY_NOTE_RUNES).join('').trim();
}

function parseEntityMediaUpload(ctx) {
  const ct = String(ctx.contentType ?? '').trim();
  let mediaType = '';
  const params = {};
  if (ct) {
    const parts = ct.split(';');
    mediaType = parts[0].trim().toLowerCase();
    for (const part of parts.slice(1)) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim().toLowerCase();
      let value = part.slice(idx + 1).trim();
      if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
      params[key] = value;
    }
  }
  if (mediaType === 'multipart/form-data') {
    const boundary = params.boundary ?? '';
    if (!boundary) {
      throw new HttpError(415, 'validation', 'multipart/form-data boundary is required');
    }
    const limit = MAX_GALLERY_FILE_BYTES + 64 * 1024;
    if (ctx.rawBody.length > limit) {
      throw new HttpError(413, 'validation', 'request body is too large', { limit });
    }
    const parsed = parseMultipart(ctx.rawBody, ct);
    const file = parsed.files.find((f) => f.field === 'file' || f.field === 'image') ?? parsed.files[0] ?? null;
    const tags = splitTags([parsed.fields.tags ?? '']);
    const note = parsed.fields.note ?? '';
    return { data: file ? file.data : Buffer.alloc(0), tags, note };
  }
  if (mediaType === 'image/png' || mediaType === 'image/jpeg' || mediaType === 'image/webp' || mediaType === 'image/gif' || mediaType === '') {
    if (ctx.rawBody.length > MAX_GALLERY_FILE_BYTES) {
      throw new HttpError(413, 'validation', 'request body is too large', { limit: MAX_GALLERY_FILE_BYTES });
    }
    const tags = splitTags(ctx.query.getAll('tags'));
    return { data: ctx.rawBody, tags, note: ctx.query.get('note') ?? '' };
  }
  throw new HttpError(
    415,
    'validation',
    'Content-Type must be multipart/form-data or image/png|jpeg|webp|gif',
  );
}

function prepareGalleryImage(data) {
  if (!data || data.length === 0) {
    throw bad('image file is required', 'file is empty');
  }
  if (data.length > MAX_GALLERY_FILE_BYTES) {
    throw bad('image file is too large', `${data.length} bytes exceeds ${MAX_GALLERY_FILE_BYTES}`);
  }
  const mime = detectImageMime(data);
  if (!mime) {
    throw bad('unsupported image type', 'file must be png, jpeg, webp, or gif');
  }
  return mime;
}

const isTrack = (asset) => asset.mime.startsWith('audio/');

function listEntityMedia(ctx, kind, tracks = false) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const assets = (state.media[kind][id] ?? []).filter((asset) => isTrack(asset) === tracks);
  // Stored order is gallery order: uploads append, reorder rewrites it.
  return ok({ assets: assets.map(entityMediaAssetDto) });
}

function bulkEntityMedia(ctx, kind, tracks = false) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const ct = String(ctx.req.headers['content-type'] ?? '');
  if (!ct.toLowerCase().startsWith('multipart/form-data')) {
    throw new HttpError(415, 'validation', 'Content-Type must be multipart/form-data');
  }
  const parsed = parseMultipart(ctx.rawBody, ct);
  const files = parsed.files.filter((f) => f.field === 'file' || f.field === 'image');
  if (files.length === 0) throw bad('image file is required', 'no file parts');
  const tags = normalizeGalleryTags(splitTags([parsed.fields.tags ?? '']));
  const note = normalizeGalleryNote(parsed.fields.note ?? '');
  const mimes = files.map((file) => (tracks ? 'audio/wav' : prepareGalleryImage(file.data)));
  const now = tick();
  const added = files.map((file, i) => ({
    id: allocId('ga'),
    mime: mimes[i],
    size_bytes: file.data.length,
    tags: [...tags],
    note: tracks ? file.filename.replace(/\.\w+$/, '') : note,
    created_at: now,
    updated_at: now,
    revision: 1,
    _bytes: Buffer.from(file.data),
  }));
  const gallery = (state.media[kind][id] ??= []);
  for (const asset of added) {
    asset.short_id = newShortId(gallery, asset.tags);
    gallery.push(asset);
  }
  return ok({ assets: added.map(entityMediaAssetDto) });
}

function tagEntityMedia(ctx, kind) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const assets = state.media[kind][id] ?? [];
  const selected = ctx.body.asset_ids.map((assetId) => {
    const asset = assets.find((a) => a.id === assetId);
    if (!asset) throw notFound('media asset not found');
    return asset;
  });
  const remove = new Set(normalizeGalleryTags(ctx.body.remove ?? []));
  const next = selected.map((asset) =>
    normalizeGalleryTags([...asset.tags.filter((t) => !remove.has(t)), ...(ctx.body.add ?? [])]),
  );
  selected.forEach((asset, i) => {
    asset.tags = next[i];
    asset.updated_at = tick();
    asset.revision += 1;
  });
  return ok({ assets: selected.map(entityMediaAssetDto) });
}

function reorderEntityMedia(ctx, kind) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const ids = ctx.body.asset_ids;
  // A list is of pictures or of tracks; the other kind keeps its place behind.
  const all = state.media[kind][id] ?? [];
  const tracks = all.some((a) => a.id === ids[0] && isTrack(a));
  const assets = all.filter((a) => isTrack(a) === tracks);
  const byId = new Map(assets.map((a) => [a.id, a]));
  if (ids.length !== assets.length || new Set(ids).size !== ids.length || !ids.every((x) => byId.has(x))) {
    throw bad('invalid gallery order', 'asset_ids must list every asset exactly once');
  }
  const ordered = ids.map((x) => byId.get(x));
  const rest = all.filter((a) => isTrack(a) !== tracks);
  state.media[kind][id] = tracks ? [...rest, ...ordered] : [...ordered, ...rest];
  return ok({ assets: ordered.map(entityMediaAssetDto) });
}

function uploadEntityMedia(ctx, kind) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const upload = parseEntityMediaUpload(ctx);
  const mime = prepareGalleryImage(upload.data);
  const tags = normalizeGalleryTags(upload.tags);
  const note = normalizeGalleryNote(upload.note);
  const now = tick();
  const asset = {
    id: allocId('ga'),
    short_id: newShortId(state.media[kind][id] ?? [], tags),
    mime,
    size_bytes: upload.data.length,
    tags,
    note,
    created_at: now,
    updated_at: now,
    revision: 1,
    _bytes: Buffer.from(upload.data),
  };
  (state.media[kind][id] ??= []).push(asset);
  return ok(entityMediaAssetDto(asset));
}

function updateEntityMedia(ctx, kind) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const assets = state.media[kind][id] ?? [];
  const current = assets.find((a) => a.id === ctx.params.assetID);
  if (!current) throw notFound('media asset not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('media asset revision conflict', entityMediaAssetDto(current));
  }
  const shortId = (ctx.body.short_id ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (shortId && !/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u.test(shortId)) throw bad('invalid picture id', 'use letters, digits, - and _');
  if (assets.some((asset) => asset !== current && asset.short_id === shortId)) {
    throw bad('invalid picture id', `another picture of this gallery is called "${shortId}"`);
  }
  if (shortId) current.short_id = shortId;
  current.tags = normalizeGalleryTags(ctx.body.tags);
  current.note = normalizeGalleryNote(ctx.body.note);
  current.updated_at = tick();
  current.revision += 1;
  return ok(entityMediaAssetDto(current));
}

function deleteEntityMedia(ctx, kind) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const assets = state.media[kind][id] ?? [];
  const current = assets.find((a) => a.id === ctx.params.assetID);
  if (!current) throw notFound('media asset not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('media asset revision conflict', entityMediaAssetDto(current));
  }
  state.media[kind][id] = assets.filter((a) => a.id !== current.id);
  return empty();
}

function entityMediaBytes(ctx, kind) {
  const id = ctx.params.id;
  if (!entityExists(kind, id)) throw entityNotFound(kind);
  const assets = state.media[kind][id] ?? [];
  const asset = assets.find((a) => a.id === ctx.params.assetID);
  if (!asset) throw notFound('media asset not found');
  const bytes = asset._bytes ?? Buffer.alloc(0);
  sendBytes(ctx.res, 200, ctx.reqId, bytes, asset.mime, {
    'Cache-Control': 'private, max-age=3600',
  });
  return undefined;
}

handlers['media.avatars'] = () =>
  ok({
    avatars: Object.entries(state.media).flatMap(([entity_kind, galleries]) =>
      Object.entries(galleries)
        .filter(([, assets]) => assets.length > 0)
        .map(([entity_id, assets]) => ({ entity_kind, entity_id, asset_id: assets[0].id })),
    ),
    // The mock finds a cover by its id only.
    covers: state.universes.flatMap((card) =>
      (card.data.scenarios ?? []).flatMap((scenario) => {
        const found = scenario.cover && state.media.universe[card.id]?.find((asset) => asset.short_id === scenario.cover);
        return found
          ? [{ universe_id: card.id, scenario: scenario.name, entity_kind: 'universe', entity_id: card.id, asset_id: found.id }]
          : [];
      }),
    ),
  });

// The mock names nobody by reading the prompt: every character whose name is in
// it and who has an avatar goes along, once a connection sends avatars.
handlers['media.pictureAvatars'] = (ctx) => {
  const { prompt = '', without_avatars: without = [] } = ctx.body;
  const sends = state.connections.some((conn) => conn.type === 'image' && conn.options?.send_avatars);
  const avatars = !sends
    ? []
    : state.characters
        .filter((one) => prompt.includes(one.name.split(' ')[0]) && !without.includes(`character:${one.id}`))
        .flatMap((one) => {
          const first = state.media.character[one.id]?.[0];
          return first ? [{ entity_kind: 'character', entity_id: one.id, asset_id: first.id, name: one.name }] : [];
        });
  return ok({ avatars });
};

handlers['media.picturePrompt'] = (ctx) => {
  const { character, universe } = ctx.body;
  if (Boolean(character) === Boolean(universe)) {
    throw bad('invalid picture prompt request', 'send either a character or a universe');
  }
  const card = character ?? universe;
  const about = character
    ? card.data?.appearance || card.data?.description?.description || ''
    : card.data?.note || card.data?.scenarios?.[0]?.instruction || '';
  const first = `${character ? 'Portrait' : 'Illustration'} of ${card.name}`;
  return ok({ prompt: [first, about].filter(Boolean).join('\n'), width: 1024, height: 1024 });
};

for (const [kind, prefix] of [
  ['character', 'characters'],
  ['universe', 'universes'],
]) {
  handlers[`${prefix}.media.list`] = (ctx) => listEntityMedia(ctx, kind);
  handlers[`${prefix}.media.upload`] = (ctx) => uploadEntityMedia(ctx, kind);
  handlers[`${prefix}.media.update`] = (ctx) => updateEntityMedia(ctx, kind);
  handlers[`${prefix}.media.delete`] = (ctx) => deleteEntityMedia(ctx, kind);
  handlers[`${prefix}.media.bulk`] = (ctx) => bulkEntityMedia(ctx, kind);
  handlers[`${prefix}.media.tags`] = (ctx) => tagEntityMedia(ctx, kind);
  handlers[`${prefix}.media.reorder`] = (ctx) => reorderEntityMedia(ctx, kind);
  handlers[`${prefix}.media.bytes`] = (ctx) => entityMediaBytes(ctx, kind);
}

// --- Music ----------------------------------------------------------------------

handlers['universes.tracks.list'] = (ctx) => listEntityMedia(ctx, 'universe', true);
handlers['universes.tracks.add'] = (ctx) => bulkEntityMedia(ctx, 'universe', true);
const ownMusic = (run) => (ctx) => run({ ...ctx, params: { ...ctx.params, id: 'music' } }, 'profile', true);
handlers['music.list'] = ownMusic(listEntityMedia);
handlers['music.add'] = ownMusic(bulkEntityMedia);
handlers['music.tags'] = ownMusic(tagEntityMedia);
handlers['music.reorder'] = ownMusic(reorderEntityMedia);
handlers['music.update'] = ownMusic(updateEntityMedia);
handlers['music.delete'] = ownMusic(deleteEntityMedia);
handlers['music.bytes'] = ownMusic(entityMediaBytes);
handlers['media.trackSound'] = (ctx) => {
  const asset = [...Object.values(state.media.universe), ...Object.values(state.media.profile), ...Object.values(state.media.chat)]
    .flat()
    .find((one) => one.id === ctx.params.assetID);
  if (!asset) throw notFound('media asset not found');
  asset.sound = ctx.body;
  return empty();
};

/** The tracks of the universe, then the user's own of the chosen categories. */
function musicOf(chat) {
  const { universe_id: universeId, 'music.categories': categories = [] } = chat.settings.values;
  const read = (entity_kind, entity_id) =>
    (state.media[entity_kind][entity_id] ?? []).filter(isTrack).map((asset) => {
      const named = (prefix) => asset.tags.filter((tag) => tag.startsWith(prefix)).map((tag) => tag.slice(prefix.length));
      return {
        entity_kind, entity_id, id: asset.id, short_id: asset.short_id, name: asset.note,
        revision: asset.revision, moods: named('mood:'), categories: named('category:'), sound: asset.sound,
        ...(asset._madeIn ? { made_in: asset._madeIn } : {}),
      };
    });
  const own = read('profile', 'music');
  return [
    ...read('universe', universeId),
    ...read('chat', chat.id),
    ...(categories.length > 0 ? own.filter((track) => track.categories.some((name) => categories.includes(name))) : own),
  ];
}

const tracksFor = (tracks, play) => {
  const one = tracks.filter((track) => track.short_id === play);
  if (one.length > 0) return one;
  const fits = tracks.filter((track) => track.moods.includes(play));
  return fits.filter((track) => track.entity_kind === fits[0].entity_kind);
};

handlers['chats.music.get'] = (ctx) => {
  const { values } = requireChat(ctx.params.id).settings;
  const tracks = musicOf(requireChat(ctx.params.id));
  const mode = values['music.mode'] ?? 'off';
  const pick = values['music.pick'];
  return ok({
    mode,
    categories: values['music.categories'] ?? [],
    tracks,
    wanted: mode === 'create' ? wantedMoods(requireChat(ctx.params.id), tracks) : [],
    making: mode === 'off' ? [] : moodsBeingMade(ctx.params.id),
    ...(pick && mode !== 'off' ? { now: { ...pick, by_hand: true, track_ids: tracksFor(tracks, pick.play).map((track) => track.id) } } : {}),
  });
};

/** Moods of music tags without a track, the last one first; the mock keeps no limits. */
function wantedMoods(chat, tracks) {
  const making = moodsBeingMade(chat.id);
  const out = [];
  for (const row of [...chat.rows].reverse()) {
    const [mood, ...words] = String(row.meta?.music?.play ?? '').split(',').map((part) => part.trim());
    if (!mood || out.some((want) => want.mood === mood) || making.includes(mood)) continue;
    if (tracks.some((track) => track.moods.includes(mood))) continue;
    out.push({ mood, row_id: row.id, ...(words.length > 0 ? { words: words.join(', ') } : {}) });
  }
  return out;
}

const moodsBeingMade = (chatId) =>
  Object.values(state.actions)
    .filter((a) => a.type === 'music' && a.owner.id === chatId && ['queued', 'running'].includes(a.state))
    .flatMap((a) => a.payload.moods ?? []);

handlers['chats.music.delete'] = (ctx) => deleteEntityMedia(ctx, 'chat');
handlers['chats.music.bytes'] = (ctx) => entityMediaBytes(ctx, 'chat');
handlers['chats.music.keep'] = (ctx) => {
  const { id, assetID } = ctx.params;
  const asset = (requireChat(id), state.media.chat[id] ?? []).find((one) => one.id === assetID);
  if (!asset) throw notFound('media asset not found');
  state.media.chat[id] = state.media.chat[id].filter((one) => one !== asset);
  const kept = { ...asset, id: allocId('ga'), revision: 1, _madeIn: id, tags: [...asset.tags, ...ctx.body.categories.map((name) => `category:${name}`)] };
  (state.media.profile.music ??= []).push(kept);
  return ok(entityMediaAssetDto(kept));
};
handlers['music.prompt'] = (ctx) => {
  const { mood = '', words = '' } = ctx.body;
  const { moods = [], style = '' } = effectiveProfileValues().prompting?.music ?? {};
  const sound = moods.find((one) => one.name === mood)?.sound ?? '';
  return ok({ prompt: [mood, sound, words, style, 'background music, instrumental'].filter(Boolean).join(', ') });
};

/** `/music` by hand; the mock tells no story. */
function executeMusicCommand(chat, play) {
  if (play !== 'none' && tracksFor(musicOf(chat), play).length === 0) {
    throw bad('no track found', `no track has this mood, id or tag: ${play}`);
  }
  const { values } = chat.settings;
  values['music.pick'] = { play, at: tick() };
  if ((values['music.mode'] ?? 'off') === 'off' && play !== 'none') values['music.mode'] = 'me';
  chat.settings.revision += 1;
  touchChat(chat);
  return chatCommandResult('toast', 'Music chosen');
}

// --- Library favorites --------------------------------------------------------

for (const [prefix, noun, find, listKey] of [
  ['characters', 'character', findCharacter, 'characters'],
  ['universes', 'universe', findUniverse, 'universes'],
  ['lorebooks', 'lorebook', findBook, 'lorebooks'],
  ['promptbook', 'promptbook entry', (id) => state.promptbook.find((e) => e.id === id), 'entries'],
]) {
  handlers[`${prefix}.favorite`] = (ctx) => {
    if (!find(ctx.params.id)) throw notFound(`${noun} not found`);
    const set = (state.favorites[prefix] ?? []).filter((id) => id !== ctx.params.id);
    if (ctx.body.favorite) set.push(ctx.params.id);
    state.favorites[prefix] = set;
    return ok({ favorite: ctx.body.favorite });
  };
  const list = handlers[`${prefix}.list`];
  handlers[`${prefix}.list`] = (ctx) => {
    const res = list(ctx);
    const ids = new Set(state.favorites[prefix] ?? []);
    const favorites = (res.body?.[listKey] ?? []).map((item) => item.id).filter((id) => ids.has(id));
    if (favorites.length > 0) res.body.favorite_ids = favorites;
    return res;
  };
}

// --- Shared files, library templates, bundles ---------------------------------

function sharedRoot(ctx) {
  const root = String(ctx.query.get('root') ?? '').trim();
  return root === '' ? 'public' : root;
}

handlers['shared.files.list'] = (ctx) => {
  const root = sharedRoot(ctx);
  if (root !== 'public' && root !== 'profile') {
    throw bad('invalid shared root', 'root must be public or profile');
  }
  const entries = state.sharing[root] ?? new Map();
  const files = [...entries.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([name, info]) => ({
      name,
      size: info.content.length,
      modified_at: info.modified_at,
    }));
  return ok({ files });
};

handlers['shared.files.download'] = (ctx) => {
  const root = sharedRoot(ctx);
  if (root !== 'public' && root !== 'profile') {
    throw bad('invalid shared root', 'root must be public or profile');
  }
  const name = ctx.params.name;
  if (
    !name ||
    name.includes('/') ||
    name.includes('\\') ||
    name === '.' ||
    name === '..' ||
    name.startsWith('.') ||
    name.endsWith('.')
  ) {
    throw bad('invalid shared file name', name);
  }
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
  if (!['.json', '.md', '.txt', '.zip'].includes(ext)) {
    throw bad('shared file type is not allowed', ext);
  }
  const info = (state.sharing[root] ?? new Map()).get(name);
  if (!info) throw notFound('shared file not found');
  const contentType =
    ext === '.json'
      ? 'application/json'
      : ext === '.md' || ext === '.txt'
        ? 'text/plain; charset=utf-8'
        : 'application/zip';
  sendBytes(ctx.res, 200, ctx.reqId, info.content, contentType, {
    'Cache-Control': 'private, no-store',
  });
  return undefined;
};

function writeSharedFile(ctx, root, name, content, overwrite) {
  if (root !== 'public' && root !== 'profile') {
    throw bad('invalid shared root', 'root must be public or profile');
  }
  if (!name || /[/\\]/.test(name) || name.startsWith('.') || name.endsWith('.')) {
    throw bad('invalid shared file name', name);
  }
  if (!/\.(json|md|txt|zip)$/i.test(name)) throw bad('shared file type is not allowed', name);
  if (overwrite && root === 'public' && ctx.auth.account.is_admin !== true) {
    throw forbidden('replacing a public shared file requires admin');
  }
  const entries = (state.sharing[root] ??= new Map());
  if (entries.has(name) && !overwrite) throw conflict('shared file already exists');
  const modified_at = tick();
  entries.set(name, { content, modified_at });
  return ok({ file: { name, size: content.length, modified_at } });
}

handlers['shared.files.upload'] = (ctx) => {
  const raw = ctx.query.get('overwrite') ?? '';
  if (!['', 'true', 'false'].includes(raw)) throw bad('invalid overwrite flag', raw);
  return writeSharedFile(ctx, sharedRoot(ctx), ctx.params.name, ctx.rawBody, raw === 'true');
};

handlers['shared.files.delete'] = (ctx) => {
  const root = sharedRoot(ctx);
  if (root !== 'public' && root !== 'profile') {
    throw bad('invalid shared root', 'root must be public or profile');
  }
  if (root === 'public' && ctx.auth.account.is_admin !== true) {
    throw forbidden('deleting a public shared file requires admin');
  }
  if (!state.sharing[root]?.delete(ctx.params.name)) throw notFound('shared file not found');
  return ok({});
};

handlers['shared.files.export'] = (ctx) => {
  const { kind, id, overwrite } = ctx.body;
  const format = ctx.body.format || 'json';
  if (format !== 'json' && format !== 'archive') {
    throw bad('invalid export format', 'format must be json|archive');
  }
  if (format === 'archive' && kind !== 'universe' && kind !== 'character') {
    throw bad('invalid bundle kind', `kind "${kind}" must be universe|character`);
  }
  const bundle = buildJSONBundle(kind, id);
  const name = `${kind}_${slugify(bundle.items[0].name, kind)}${format === 'json' ? '.json' : '.zip'}`;
  const text = JSON.stringify(bundle);
  const content = Buffer.from(format === 'json' ? text : `mock-archive\n${text}`, 'utf8');
  const root = String(ctx.body.root ?? '').trim() || 'public';
  return writeSharedFile(ctx, root, name, content, overwrite === true);
};

handlers['shared.files.import'] = (ctx) => {
  const mode = importMode(ctx.query.get('mode') ?? '');
  const name = ctx.params.name;
  if (!/\.(json|zip)$/i.test(name)) throw bad('shared file type cannot be imported', name);
  const root = sharedRoot(ctx);
  const info = (state.sharing[root] ?? new Map()).get(name);
  if (!info) throw notFound('shared file not found');
  let bundle;
  try {
    bundle = JSON.parse(String(info.content).replace(/^mock-archive\n/, ''));
  } catch (error) {
    throw bad('invalid JSON bundle', error instanceof Error ? error.message : String(error));
  }
  return ok(importJSONBundle(bundle, mode));
};

function templateItemFor(kind, name) {
  const list = { universe: state.templates.universes, character: state.templates.characters, lorebook: state.templates.lorebooks }[kind];
  const tpl = list.find((t) => t.name === name);
  if (!tpl) {
    throw bad(`unknown ${kind} template`, name);
  }
  if (kind === 'lorebook') {
    return {
      name: tpl.name,
      note: tpl.description,
      entries: tpl.entries.map(({ name: key, note }, position) => ({
        key,
        position,
        spec: { description: `${key} template text.`, note, transient: true, on_turn_count: 0, probability: 10 },
      })),
    };
  }
  if (kind === 'universe') {
    return {
      name: tpl.name,
      created_by: 'system',
      version: '1.0',
      tags: ['template'],
      data: {
        instructions: [
          {
            name: 'Setting',
            instructions: `${tpl.display_name} template instructions: keep the scene grounded and responsive.`,
            scope: ['user', 'party', 'universe'],
          },
        ],
      },
    };
  }
  return {
    name: tpl.name,
    created_by: 'system',
    version: '1.0',
    tags: ['template'],
    persona: false,
    data: {
      description: { description: `${tpl.display_name} template description.` },
    },
  };
}

function importMode(raw) {
  const mode = String(raw ?? '').trim().toLowerCase();
  if (mode === '' || mode === 'skip') return 'skip';
  if (mode === 'overwrite' || mode === 'copy') return mode;
  throw bad('invalid import mode', `mode "${raw}" must be skip, overwrite, or copy`);
}

handlers['library.templates.list'] = () => {
  const listed = (templates, owned) =>
    templates.map((t) => ({ ...t, imported: owned.some((one) => one.name === t.name) }));
  return ok({
    universes: listed(state.templates.universes, state.universes),
    characters: listed(state.templates.characters, state.characters),
    lorebooks: listed(state.templates.lorebooks, state.lorebooks),
    warnings: [],
    choice_pending: !state.starterChosen,
  });
};

handlers['library.templates.picture'] = (ctx) => {
  const { kind, name } = ctx.params;
  const list = { universe: state.templates.universes, character: state.templates.characters }[kind] ?? [];
  const at = list.findIndex((t) => t.name === name && t.picture);
  if (at < 0) throw notFound('template picture not found');
  sendBytes(ctx.res, 200, ctx.reqId, drawnPicture(640, 640, (at * 47 + (kind === 'universe' ? 200 : 20)) % 360), 'image/svg+xml', {
    'Cache-Control': 'private, max-age=3600',
  });
};

handlers['library.templates.import'] = (ctx) => {
  const mode = importMode(ctx.body.mode);
  const picked = (kind, names) =>
    (names ?? []).map((raw) => [kind, normalizeBundleItem(kind, templateItemFor(kind, String(raw ?? '').trim()))]);
  const normalized = [
    ...picked('universe', ctx.body.universes),
    ...picked('character', ctx.body.characters),
    ...picked('lorebook', ctx.body.lorebooks),
  ];
  const tally = emptyTally();
  let index = 0;
  for (const [kind, item] of normalized) {
    const result = applyImportItem(kind, item, mode, index);
    recordSource(kind, result, 'shipped', identityDisplayName(item.name));
    addTally(tally, result.action);
    index += 1;
  }
  state.starterChosen = true;
  return ok({ tally, unresolved: [], warnings: [] });
};

function emptyTally() {
  return {
    added: 0,
    updated: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    duplicate: 0,
  };
}

function addTally(tally, action) {
  if (action === 'added') tally.added += 1;
  else if (action === 'updated') tally.updated += 1;
  else if (action === 'overwritten') tally.overwritten += 1;
  else if (action === 'renamed') tally.renamed += 1;
  else if (action === 'skipped') tally.skipped += 1;
  else if (action === 'duplicate') tally.duplicate += 1;
}

function normalizeImportedIdentity(rawName, createdDate, emptyMessage) {
  const input = String(rawName ?? '').trim();
  if (!input) throw bad(emptyMessage, 'name');
  const parsedDate = parseCreatedDateCode(createdDate);
  let display;
  let code;
  if (identityHasPrefix(input)) {
    display = identityDisplayName(input).trim();
    code = identityCodeOf(input);
  } else {
    display = input;
    code = parsedDate || identityDateCode(new Date());
  }
  const validDisplay = validateDisplayName(display, emptyMessage);
  return { canonical: identityCanonical(code, validDisplay), display: validDisplay };
}

function normalizeCardImport(raw) {
  const { canonical } = normalizeImportedIdentity(raw.name, raw.created_date, 'universe name is required');
  const data = validateCardData(raw.data);
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: String(raw.created_by ?? '').trim() || 'admin',
    version: normalizedVersion(raw.version),
    tags: cleanTags(raw.tags),
    data,
  };
}

function normalizeSheetImport(raw) {
  const { canonical } = normalizeImportedIdentity(raw.name, raw.created_date, 'character name is required');
  const data = validateSheetData(raw.data);
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: String(raw.created_by ?? '').trim() || 'admin',
    version: normalizedVersion(raw.version),
    tags: cleanTags(raw.tags),
    persona: raw.persona === true,
    data,
  };
}

function normalizeBookImport(raw) {
  const { canonical } = normalizeImportedIdentity(raw.name, raw.created_date, 'lorebook name is required');
  const entries = [];
  const seen = new Set();
  if (raw.entries !== undefined) {
    if (!Array.isArray(raw.entries)) throw bad('invalid bundle item', 'entries must be an array');
    raw.entries.forEach((entry, i) => {
      if (!isPlainObject(entry)) throw bad('invalid bundle item', `entries[${i}] must be an object`);
      const key = String(entry.key ?? '').trim();
      if (!key) throw bad('lore entry key is required', `entries[${i}].key`);
      if (seen.has(key)) throw bad('duplicate lore entry key', key);
      seen.add(key);
      const spec = validateLoreSpec(key, entry.spec);
      entries.push({
        key,
        position: typeof entry.position === 'number' ? entry.position : null,
        spec,
      });
    });
  }
  return {
    name: canonical,
    display_name: identityDisplayName(canonical),
    created_date: identityCreatedDate(canonical),
    created_by: String(raw.created_by ?? '').trim() || 'admin',
    version: normalizedVersion(raw.version),
    tags: cleanTags(raw.tags),
    note: String(raw.note ?? '').trim(),
    entries,
  };
}

function normalizeBundleItem(kind, raw) {
  if (!isPlainObject(raw)) throw bad('invalid bundle item', 'item must be a JSON object');
  if (kind === 'universe') {
    const allowed = ['name', 'created_by', 'created_date', 'version', 'tags', 'data', 'display_name'];
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) throw bad('invalid bundle item', `universe item: unknown field "${key}"`);
    }
    return normalizeCardImport(raw);
  }
  if (kind === 'character') {
    const allowed = ['name', 'created_by', 'created_date', 'version', 'tags', 'persona', 'data', 'display_name'];
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) throw bad('invalid bundle item', `character item: unknown field "${key}"`);
    }
    return normalizeSheetImport(raw);
  }
  if (kind === 'lorebook') {
    const allowed = ['name', 'created_by', 'created_date', 'version', 'tags', 'note', 'entries'];
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) throw bad('invalid bundle item', `lorebook item: unknown field "${key}"`);
    }
    return normalizeBookImport(raw);
  }
  if (kind === 'promptbook') {
    const allowed = ['name', 'created_by', 'version', 'tags', 'note', 'placement', 'text', 'scope'];
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) throw bad('invalid bundle item', `promptbook item: unknown field "${key}"`);
    }
    return validatePromptbookInput({ auth: null }, raw);
  }
  throw bad('invalid bundle kind', `kind "${kind}" must be universe|character|promptbook|lorebook`);
}

function findImportTarget(kind, name) {
  if (kind === 'universe') {
    const card = state.universes.find((u) => u.name === name);
    return card ? { entity: card, id: card.id, name: card.name, fingerprint: card.fingerprint } : null;
  }
  if (kind === 'character') {
    const sheet = state.characters.find((c) => c.name === name);
    return sheet ? { entity: sheet, id: sheet.id, name: sheet.name, fingerprint: sheet.fingerprint } : null;
  }
  if (kind === 'lorebook') {
    const book = state.lorebooks.find((b) => b.name === name);
    if (!book) return null;
    const entries = state.lorebookEntries[book.id] ?? [];
    const fp = lorebookFingerprint(book.name, book.created_by, book.version, book.tags, entries, book.note);
    return { entity: book, id: book.id, name: book.name, fingerprint: fp };
  }
  if (kind === 'promptbook') {
    const entry = state.promptbook.find((e) => e.name === name);
    return entry ? { entity: entry, id: entry.id, name: entry.name, fingerprint: entry.fingerprint } : null;
  }
  return null;
}

function normalizeLoreEntriesForFingerprint(entries) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => ({
      key: String(entry?.key ?? ''),
      position: Number.isInteger(entry?.position) ? entry.position : 0,
      spec: cloneJson(entry?.spec ?? {}),
    }))
    .sort((a, b) => a.position - b.position || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function lorebookFingerprint(name, createdBy, version, tags, entries, note = '') {
  return simpleFingerprint({
    name,
    created_by: createdBy ?? '',
    version: version || '1.0',
    tags: cleanTags(tags),
    note,
    entries: normalizeLoreEntriesForFingerprint(entries),
  });
}

function itemFingerprint(kind, item) {
  if (kind === 'lorebook') {
    return lorebookFingerprint(item.name, item.created_by, item.version, item.tags, item.entries, item.note);
  }
  return simpleFingerprint(item);
}

function uniqueImportName(kind, base) {
  const taken = (name) => Boolean(findImportTarget(kind, name));
  if (!taken(base)) return base;
  let candidate = `${base} (copy)`;
  if (!taken(candidate)) return candidate;
  for (let n = 2; n < 1000; n += 1) {
    candidate = `${base} (${n})`;
    if (!taken(candidate)) return candidate;
  }
  return `${base} (copy)`;
}

function copyImportName(kind, item) {
  if (kind === 'universe' || kind === 'character' || kind === 'lorebook') {
    const list = kind === 'universe' ? state.universes : kind === 'character' ? state.characters : state.lorebooks;
    const taken = new Set(list.map((entry) => entry.name));
    let code = identityCodeOf(item.name);
    if (code.length > 3) code = code.slice(0, 3);
    if (code.length < 3) code = identityDateCode(new Date());
    const allocated = identityAllocate(code, identityDisplayName(item.name), (candidate) => taken.has(candidate));
    if (allocated) return allocated;
  }
  return uniqueImportName(kind, item.name);
}

function applyImportItem(kind, item, mode, index) {
  const existing = findImportTarget(kind, item.name);
  const fp = itemFingerprint(kind, item);
  let action;
  let targetName = item.name;
  if (!existing) {
    action = 'added';
  } else if (existing.fingerprint === fp) {
    action = 'duplicate';
  } else {
    if (mode === 'skip') action = 'skipped';
    else if (mode === 'overwrite') action = 'overwritten';
    else if (mode === 'copy') {
      action = 'renamed';
      targetName = copyImportName(kind, item);
    } else action = 'skipped';
  }
  const now = tick();
  if (action === 'skipped' || action === 'duplicate') {
    return { index, action, name: existing.name, id: existing.id };
  }
  if (action === 'added' || action === 'renamed') {
    if (kind === 'universe') {
      const card = {
        id: allocId('u'),
        name: targetName,
        display_name: identityDisplayName(targetName),
        created_date: identityCreatedDate(targetName),
        created_by: item.created_by ?? 'admin',
        version: item.version || '1.0',
        tags: item.tags,
        data: validateCardData(item.data),
        fingerprint: fp,
        created_at: now,
        updated_at: now,
        revision: 1,
      };
      state.universes.push(card);
      return { index, action, name: card.name, id: card.id };
    }
    if (kind === 'character') {
      const sheet = {
        id: allocId('ch'),
        name: targetName,
        display_name: identityDisplayName(targetName),
        created_date: identityCreatedDate(targetName),
        created_by: item.created_by ?? 'admin',
        version: item.version || '1.0',
        tags: item.tags,
        persona: item.persona === true,
        data: validateSheetData(item.data),
        fingerprint: fp,
        created_at: now,
        updated_at: now,
        revision: 1,
      };
      state.characters.push(sheet);
      return { index, action, name: sheet.name, id: sheet.id };
    }
    if (kind === 'lorebook') {
      const book = {
        id: allocId('lb'),
        name: targetName,
        display_name: identityDisplayName(targetName),
        created_date: identityCreatedDate(targetName),
        home: 'user',
        created_by: item.created_by ?? 'admin',
        version: item.version || '1.0',
        tags: item.tags,
        note: item.note,
        created_at: now,
        updated_at: now,
        revision: 1,
      };
      state.lorebooks.push(book);
      state.lorebookEntries[book.id] = (item.entries ?? []).map((entry, i) => ({
        id: allocId('le'),
        book_id: book.id,
        key: entry.key,
        position: entry.position === null ? i : entry.position,
        spec: validateLoreSpec(entry.key, entry.spec),
        created_at: now,
        updated_at: now,
        revision: 1,
      }));
      return { index, action, name: book.name, id: book.id };
    }
    if (kind === 'promptbook') {
      const entry = {
        id: allocId('pb'),
        name: targetName,
        placement: item.placement,
        text: item.text,
        scope: item.scope,
        created_by: item.created_by ?? 'admin',
        version: item.version || '1.0',
        tags: item.tags,
        note: item.note,
        fingerprint: fp,
        created_at: now,
        updated_at: now,
        revision: 1,
      };
      state.promptbook.push(entry);
      return { index, action, name: entry.name, id: entry.id };
    }
  }
  // updated / overwritten existing entity
  const target = existing.entity;
  if (kind === 'universe') {
    const display = identityDisplayName(item.name);
    const code = identityCodeOf(target.name) || identityDateCode(new Date());
    target.name = identityCanonical(code, display);
    target.display_name = identityDisplayName(target.name);
    target.created_date = identityCreatedDate(target.name);
    target.created_by = item.created_by ?? target.created_by;
    target.version = item.version || target.version;
    target.tags = item.tags;
    target.data = validateCardData(item.data);
    target.fingerprint = fp;
    target.updated_at = now;
    target.revision += 1;
    return { index, action, name: target.name, id: target.id };
  }
  if (kind === 'character') {
    const display = identityDisplayName(item.name);
    const code = identityCodeOf(target.name) || identityDateCode(new Date());
    target.name = identityCanonical(code, display);
    target.display_name = identityDisplayName(target.name);
    target.created_date = identityCreatedDate(target.name);
    target.created_by = item.created_by ?? target.created_by;
    target.version = item.version || target.version;
    target.tags = item.tags;
    target.persona = item.persona === true;
    target.data = validateSheetData(item.data);
    target.fingerprint = fp;
    target.updated_at = now;
    target.revision += 1;
    return { index, action, name: target.name, id: target.id };
  }
  if (kind === 'lorebook') {
    const display = identityDisplayName(item.name);
    const code = identityCodeOf(target.name) || identityDateCode(new Date());
    target.name = identityCanonical(code, display);
    target.display_name = identityDisplayName(target.name);
    target.created_date = identityCreatedDate(target.name);
    target.created_by = item.created_by ?? target.created_by;
    target.version = item.version || target.version;
    target.tags = item.tags;
    target.note = item.note;
    target.updated_at = now;
    target.revision += 1;
    state.lorebookEntries[target.id] = (item.entries ?? []).map((entry, i) => ({
      id: allocId('le'),
      book_id: target.id,
      key: entry.key,
      position: entry.position === null ? i : entry.position,
      spec: validateLoreSpec(entry.key, entry.spec),
      created_at: now,
      updated_at: now,
      revision: 1,
    }));
    return { index, action, name: target.name, id: target.id };
  }
  if (kind === 'promptbook') {
    target.placement = item.placement;
    target.text = item.text;
    target.scope = item.scope;
    target.created_by = item.created_by ?? target.created_by;
    target.version = item.version || target.version;
    target.tags = item.tags;
    target.note = item.note;
    target.fingerprint = fp;
    target.updated_at = now;
    target.revision += 1;
    return { index, action, name: target.name, id: target.id };
  }
  return { index, action, name: targetName, id: existing.id };
}

// Where library records came from: `kind/id` to the place and the item as it came in.
const entitySources = new Map();

function recordSource(kind, result, origin, name) {
  if (!origin || !name || !result.id || result.action === 'skipped') return;
  const key = `${kind}/${result.id}`;
  if (result.action === 'duplicate' && entitySources.has(key)) return;
  entitySources.set(key, {
    origin,
    name,
    original: JSON.stringify(exportItemFor(kind, result.id)),
    brought_at: tick(),
  });
}

function sourceDto(kind, id) {
  if (!['universe', 'character', 'lorebook', 'promptbook'].includes(kind)) {
    throw bad('invalid library kind', 'kind must be universe|character|lorebook|promptbook');
  }
  const current = JSON.stringify(exportItemFor(kind, id));
  const row = entitySources.get(`${kind}/${id}`);
  if (!row) return { origin: '', name: '', edited: false, newer: false, resettable: false };
  return {
    origin: row.origin,
    name: row.name,
    brought_at: row.brought_at,
    edited: current !== row.original,
    newer: false,
    resettable: true,
  };
}

handlers['library.sources.get'] = (ctx) =>
  ok({ source: sourceDto(ctx.params.kind, ctx.params.id) });

/** What the links of the mock hold: the first universe, a new version from `/new`. */
function linkedBundle(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw bad('This address cannot be read: not a valid address', 'url');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw bad('This address cannot be read: only http and https addresses are supported', 'url');
  }
  const bundle = buildJSONBundle('universe', 'u1');
  bundle.items[0].name = 'Linked tavern';
  if (url.pathname.startsWith('/new')) bundle.items[0].version = '2.0';
  return bundle;
}

handlers['library.links.import'] = (ctx) => {
  const url = String(ctx.body.url).trim();
  const out = importJSONBundle(linkedBundle(url), importMode(ctx.body.mode));
  out.results.forEach((result) => recordSource('universe', result, 'link', url));
  return ok({ ...out, warnings: [] });
};

function linkSource(kind, id) {
  const row = entitySources.get(`${kind}/${id}`);
  if (row?.origin !== 'link') throw conflict('This was not imported from a link.');
  const [item] = linkedBundle(row.name).items;
  // An address under `/new` holds another version from the first check on.
  if (row.name.includes('/new')) item.version = '3.0';
  return { row, item, newer: item.version !== JSON.parse(row.original).version };
}

handlers['library.sources.check'] = (ctx) => {
  const { kind, id } = ctx.params;
  const source = sourceDto(kind, id);
  return ok({ source: { ...source, newer: linkSource(kind, id).newer } });
};

handlers['library.sources.update'] = (ctx) => {
  const { kind, id } = ctx.params;
  sourceDto(kind, id);
  const { row, item } = linkSource(kind, id);
  const before = row.original;
  row.original = JSON.stringify({ ...JSON.parse(before), ...item, name: JSON.parse(before).name });
  try {
    return handlers['library.sources.reset'](ctx);
  } catch (error) {
    row.original = before;
    throw error;
  }
};

handlers['library.sources.reset'] = (ctx) => {
  const { kind, id } = ctx.params;
  const source = sourceDto(kind, id);
  if (!source.resettable) throw conflict('There is no original to go back to.');
  const lists = {
    universe: state.universes,
    character: state.characters,
    lorebook: state.lorebooks,
    promptbook: state.promptbook,
  };
  const target = lists[kind].find((entry) => entry.id === id);
  if (ctx.body.expected_revision !== target.revision) {
    throw conflict(`${kind} revision conflict`, target);
  }
  const row = entitySources.get(`${kind}/${id}`);
  const item = normalizeBundleItem(kind, JSON.parse(row.original));
  target.name = item.name;
  // The mock keeps the import fingerprint through an edit of a lorebook.
  target.fingerprint = '';
  applyImportItem(kind, item, 'overwrite', 0);
  return ok({ source: sourceDto(kind, id) });
};

function exportItemFor(kind, id) {
  if (kind === 'universe') {
    const card = findUniverse(id);
    if (!card) throw notFound('universe not found');
    return {
      name: card.name,
      created_by: card.created_by ?? '',
      version: card.version ?? '1.0',
      tags: cleanTags(card.tags),
      data: cloneJson(card.data ?? {}),
    };
  }
  if (kind === 'character') {
    const sheet = findCharacter(id);
    if (!sheet) throw notFound('character not found');
    return {
      name: sheet.name,
      created_by: sheet.created_by ?? '',
      version: sheet.version ?? '1.0',
      tags: cleanTags(sheet.tags),
      persona: sheet.persona === true,
      data: cloneJson(sheet.data ?? {}),
    };
  }
  if (kind === 'lorebook') {
    const book = findBook(id);
    if (!book) throw notFound('lorebook not found');
    return {
      name: book.name,
      created_by: book.created_by ?? '',
      version: book.version ?? '1.0',
      tags: cleanTags(book.tags),
      note: book.note ?? '',
      entries: (state.lorebookEntries[book.id] ?? []).map((e) => ({
        key: e.key,
        position: e.position,
        spec: cloneJson(e.spec),
      })),
    };
  }
  if (kind === 'promptbook') {
    const entry = state.promptbook.find((e) => e.id === id);
    if (!entry) throw notFound('promptbook entry not found');
    return {
      name: entry.name,
      placement: entry.placement,
      text: entry.text,
      scope: [...(entry.scope ?? [])],
      created_by: entry.created_by ?? '',
      version: entry.version ?? '1.0',
      tags: cleanTags(entry.tags),
      note: entry.note ?? '',
    };
  }
  if (kind === 'quick_reply') {
    const entry = state.quickReplies.find((e) => e.id === id);
    if (!entry) throw notFound('quick reply not found');
    return { name: entry.name, shortcut: entry.shortcut ?? '', text: entry.text };
  }
  if (kind === 'connection') {
    const conn = state.connections.find((c) => c.id === id);
    if (!conn) throw notFound('connection not found');
    return { name: conn.name, model: conn.model };
  }
  throw bad('invalid bundle kind', `kind "${kind}" must be universe|character|promptbook|lorebook`);
}

function buildJSONBundle(kind, id) {
  if (
    !['universe', 'character', 'promptbook', 'lorebook', 'quick_reply', 'connection'].includes(kind)
  ) {
    throw bad('invalid bundle kind', `kind "${kind}" must be universe|character|promptbook|lorebook`);
  }
  return {
    format: 'chronicles-decree',
    version: 1,
    kind,
    items: [exportItemFor(kind, id)],
  };
}

function importJSONBundle(bundle, mode, file = '') {
  if (!isPlainObject(bundle)) throw bad('invalid JSON bundle', 'bundle must be a JSON object');
  if (bundle.format !== 'chronicles-decree') {
    throw bad('invalid JSON bundle', 'format must be "chronicles-decree"');
  }
  if (bundle.version !== 1) {
    throw bad('invalid JSON bundle', `unsupported version ${bundle.version}`);
  }
  if (!['universe', 'character', 'promptbook', 'lorebook'].includes(bundle.kind)) {
    throw bad('invalid bundle kind', `kind "${bundle.kind}" must be universe|character|promptbook|lorebook`);
  }
  if (!Array.isArray(bundle.items) || bundle.items.length === 0) {
    throw bad('bundle has no items', 'items');
  }
  const normalized = bundle.items.map((raw, i) => {
    try {
      return normalizeBundleItem(bundle.kind, raw);
    } catch (error) {
      if (error instanceof HttpError) {
        throw new HttpError(error.status, error.code, error.message, {
          ...error.extras,
          detail: `items[${i}]: ${error.extras?.detail ?? error.message}`,
        });
      }
      throw error;
    }
  });
  const tally = emptyTally();
  const results = normalized.map((item, index) => {
    const result = applyImportItem(bundle.kind, item, mode, index);
    recordSource(bundle.kind, result, 'file', file);
    addTally(tally, result.action);
    return result;
  });
  return { tally, results, unresolved: [] };
}

/** Library duplicate: a copy-named clone with fresh ids and revision 1. */
function duplicateEntity(kind, list, prefix, id) {
  const source = list.find((entry) => entry.id === id);
  if (!source) throw notFound(`${kind === 'promptbook' ? 'promptbook entry' : kind} not found`);
  const now = tick();
  const name = copyImportName(kind, source);
  const copy = { ...cloneJson(source), id: allocId(prefix), name, created_at: now, updated_at: now, revision: 1 };
  if (source.display_name !== undefined) copy.display_name = identityDisplayName(name);
  list.push(copy);
  return copy;
}

handlers['universes.duplicate'] = (ctx) =>
  ok({ universe: cardDto(duplicateEntity('universe', state.universes, 'u', ctx.params.id)) });

/** Library ids of bundled characters: identical content is reused, else copied. */
function addUniverseCharacters(card, keys) {
  const items = [...new Set(keys)].map((key) => {
    const row = (card.data?.characters ?? []).find((entry) => entry.key === key);
    if (!row) throw bad('unknown universe character', key);
    const { key: _key, ...sheet } = row;
    return { key, item: normalizeSheetImport(sheet) };
  });
  if (items.length === 0) throw bad('keys is required', 'keys');
  const same = (sheet, item) =>
    sheet.display_name === item.display_name &&
    ['data', 'persona', 'created_by', 'version', 'tags'].every(
      (field) => JSON.stringify(sheet[field]) === JSON.stringify(item[field]),
    );
  return items.map(({ key, item }, index) => {
    const existing = state.characters.find((sheet) => same(sheet, item));
    if (existing) return { index, action: 'duplicate', name: existing.name, id: existing.id };
    const result = applyImportItem('character', item, 'copy', index);
    const pictures = state.media.universe[`${card.id}.${key}`];
    if (pictures) state.media.character[result.id] = pictures.map((asset) => ({ ...asset, id: allocId('m') }));
    return result;
  });
}

handlers['universes.characters.add'] = (ctx) => {
  const card = findUniverse(ctx.params.id);
  if (!card) throw notFound('universe not found');
  const results = addUniverseCharacters(card, ctx.body.keys ?? []);
  const tally = emptyTally();
  for (const result of results) addTally(tally, result.action);
  return ok({ tally, results, unresolved: [] });
};

handlers['characters.duplicate'] = (ctx) =>
  ok({ character: sheetDto(duplicateEntity('character', state.characters, 'ch', ctx.params.id)) });

handlers['lorebooks.duplicate'] = (ctx) => {
  const copy = duplicateEntity('lorebook', state.lorebooks, 'lb', ctx.params.id);
  state.lorebookEntries[copy.id] = (state.lorebookEntries[ctx.params.id] ?? []).map((entry) => ({
    ...cloneJson(entry),
    id: allocId('le'),
    book_id: copy.id,
  }));
  return ok({ lorebook: bookDto(copy) });
};

handlers['promptbook.duplicate'] = (ctx) =>
  ok({ entry: promptbookDto(duplicateEntity('promptbook', state.promptbook, 'pb', ctx.params.id)) });

handlers['quickReplies.duplicate'] = (ctx) => {
  const source = state.quickReplies.find((q) => q.id === ctx.params.id);
  if (!source) throw notFound('quick reply not found');
  let n = 2;
  while (state.quickReplies.some((q) => q.name === `${source.name} (${n})`)) n += 1;
  const now = tick();
  const entry = {
    ...cloneJson(source),
    id: allocId('qr'),
    name: `${source.name} (${n})`,
    shortcut: '',
    position: nextQuickReplyPosition(),
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  entry.display_name = humanDisplayName(entry.name);
  state.quickReplies.push(entry);
  return ok({ entry: quickReplyDto(entry) });
};

function chatLorebookBundle(ctx) {
  const chat = requireChat(ctx.params.id);
  const entries = sortedChatEntries(chat).map((e) => ({ key: e.key, position: e.position, spec: cloneJson(e.spec) }));
  return { format: 'chronicles-decree', version: 1, kind: 'lorebook', items: [{ name: chat.chat.name, entries }] };
}

handlers['chats.lorebook.export'] = (ctx) => ok(chatLorebookBundle(ctx));

handlers['chats.lorebook.copy'] = (ctx) => ok(importJSONBundle(chatLorebookBundle(ctx), 'copy'));

handlers['bundles.export'] = (ctx) =>
  ok(buildJSONBundle(ctx.params.kind, ctx.params.id));

handlers['bundles.import'] = (ctx) => {
  const mode = importMode(ctx.body.mode);
  let bundle = ctx.body.bundle;
  if (ctx.body.text) {
    // The real server also reads comments and <<< >>> text blocks here.
    try {
      bundle = JSON.parse(ctx.body.text);
    } catch {
      throw bad('invalid JSON bundle', 'the mock reads plain JSON only');
    }
  }
  return ok(importJSONBundle(bundle, mode, ctx.body.file));
};

handlers['bundles.archive.export'] = (ctx) => {
  const kind = ctx.params.kind;
  const id = ctx.params.id;
  if (kind === 'chat') {
    sendBytes(ctx.res, 200, ctx.reqId, Buffer.from(`mock-chat ${id}`, 'utf8'), 'application/zip', {
      'Content-Disposition': `attachment; filename="chat_${slugify(id, 'chat')}.zip"`,
    });
    return;
  }
  if (kind !== 'universe' && kind !== 'character') {
    throw bad('invalid bundle kind', `kind "${kind}" must be universe|character`);
  }
  const bundle = buildJSONBundle(kind, id);
  const bytes = Buffer.from(`mock-archive\n${JSON.stringify(bundle)}`, 'utf8');
  const filename = `${kind}_${slugify(id, 'entity')}.zip`;
  sendBytes(ctx.res, 200, ctx.reqId, bytes, 'application/zip', {
    'Content-Disposition': `attachment; filename="${filename}"`,
  });
  return undefined;
};

handlers['bundles.importArchive'] = (ctx) => {
  const mode = importMode(ctx.query.get('mode') ?? '');
  const ct = String(ctx.contentType ?? '').trim();
  if (ct) {
    const mediaType = ct.split(';')[0].trim().toLowerCase();
    if (!['application/zip', 'application/x-zip-compressed', 'application/octet-stream'].includes(mediaType)) {
      throw new HttpError(
        415,
        'validation',
        'Content-Type must be application/zip or application/octet-stream',
      );
    }
  }
  if (ctx.rawBody.length > MAX_BODY) {
    throw new HttpError(413, 'validation', 'request body is too large', { limit: MAX_BODY });
  }
  const text = ctx.rawBody.toString('utf8');
  if (text.startsWith('mock-chat ')) {
    const created = handlers['chats.create']({ ...ctx, body: { name: 'Imported chat' } });
    const tally = emptyTally();
    addTally(tally, 'added');
    return ok({
      tally,
      results: [{ index: 0, action: 'added', name: 'Imported chat', id: created.body.chat.id }],
      unresolved: ['universe card "u-elsewhere"'],
    });
  }
  const prefix = 'mock-archive\n';
  if (!text.startsWith(prefix)) {
    throw bad('invalid archive', 'unrecognized archive format');
  }
  let bundle;
  try {
    bundle = JSON.parse(text.slice(prefix.length));
  } catch (error) {
    throw bad('invalid archive', error instanceof Error ? error.message : String(error));
  }
  return ok(importJSONBundle(bundle, mode, ctx.query.get('file') ?? ''));
};

// --- SillyTavern card / world-info import (mirrors server/internal/sillytavern) ---

const ST_MAX_INPUT_BYTES = 16 * 1024 * 1024;
const ST_PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ST_CARD_KEYS = [
  'name',
  'description',
  'personality',
  'scenario',
  'first_mes',
  'mes_example',
  'creator_notes',
  'system_prompt',
  'post_history_instructions',
  'alternate_greetings',
  'group_only_greetings',
  'creator',
  'character_version',
  'tags',
  'character_book',
];

function stHas(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function stPresent(obj, key) {
  return stHas(obj, key) && obj[key] !== null && obj[key] !== undefined;
}

function stWarningLog() {
  const seen = new Set();
  const list = [];
  return {
    add(message) {
      const text = String(message ?? '').trim();
      if (!text || seen.has(text)) return;
      seen.add(text);
      list.push(text);
    },
    list() {
      return [...list];
    },
  };
}

function stStringField(obj, key) {
  if (!stPresent(obj, key)) return { present: false, valid: false, value: '' };
  if (typeof obj[key] !== 'string') return { present: true, valid: false, value: '' };
  return { present: true, valid: true, value: obj[key] };
}

function stBoolField(obj, key) {
  if (!stPresent(obj, key)) return { present: false, valid: false, value: false };
  if (typeof obj[key] !== 'boolean') return { present: true, valid: false, value: false };
  return { present: true, valid: true, value: obj[key] };
}

function stNumberField(obj, key) {
  if (!stPresent(obj, key)) return { present: false, valid: false, value: 0 };
  if (typeof obj[key] !== 'number' || !Number.isFinite(obj[key])) {
    return { present: true, valid: false, value: 0 };
  }
  return { present: true, valid: true, value: obj[key] };
}

function stScalarStringField(obj, key) {
  if (!stPresent(obj, key)) return '';
  const value = obj[key];
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).trim();
  return '';
}

function stRawHasContent(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return true;
}

function stDecodeStringSlice(raw) {
  if (raw === null || raw === undefined) return { values: [], nonStrings: 0, malformed: false };
  if (Array.isArray(raw)) {
    const values = [];
    let nonStrings = 0;
    for (const item of raw) {
      if (typeof item === 'string') values.push(item);
      else nonStrings += 1;
    }
    return { values, nonStrings, malformed: false };
  }
  if (typeof raw === 'string') return { values: [raw], nonStrings: 0, malformed: false };
  return { values: [], nonStrings: 0, malformed: true };
}

function stCardString(obj, key, warn) {
  const field = stStringField(obj, key);
  if (field.present && !field.valid) {
    warn.add(`ignored non-string field "${key}"`);
    return '';
  }
  if (!field.valid) return '';
  return field.value.trim();
}

const ST_MACRO_RE = /\{\{([^{}]*)\}\}/g;
const ST_NATIVE_MACROS = new Set([
  'user',
  'universe',
  'self',
  'party',
  'allparty',
  'allnotuser',
  'firstnotuser',
  'image_model',
]);

/** Rewrite SillyTavern macros to native ones (mirrors sillytavern/macros.go). */
function stMapMacros(text, char, warn) {
  return text
    .replace(ST_MACRO_RE, (token, rawInner) => {
      const inner = rawInner.trim();
      const name = inner.toLowerCase();
      if (name === 'char') return char;
      if (name === 'original') {
        warn.add('{{original}} removed');
        return '';
      }
      if (ST_NATIVE_MACROS.has(name)) return `{{${name}}}`;
      const cut = inner.search(/[: \t\r\n]/);
      warn.add(`macro {{${cut > 0 ? inner.slice(0, cut) : inner}}} is not supported; left as text`);
      return token;
    })
    .trim();
}

function stMapGreetings(greetings, warn) {
  return greetings.map((text) => stMapMacros(text, '{{universe}}', warn)).filter(Boolean);
}

/** Keywords expand {{self}} only; one left with any other macro is dropped. */
function stMapLoreKeyword(text, names, warn) {
  const mapped = stMapMacros(text, names.keyChar || '{{universe}}', warn);
  if ((mapped.match(ST_MACRO_RE) ?? []).some((token) => token !== names.keyChar)) {
    warn.add(
      `lore keyword ${JSON.stringify(text.trim())} uses a macro keywords cannot expand; ignored`,
    );
    return '';
  }
  return mapped;
}

function stParseVersionParts(raw) {
  let text = String(raw ?? '').trim();
  if (text.startsWith('v') || text.startsWith('V')) text = text.slice(1);
  if (!text) return null;
  const parts = text.split('.');
  const out = [];
  for (const part of parts) {
    const piece = part.trim();
    if (!piece || !/^\d+$/.test(piece)) return null;
    out.push(Number.parseInt(piece, 10));
  }
  return out;
}

function stMapVersion(doc, warn) {
  const field = stStringField(doc, 'character_version');
  if (field.present && !field.valid) {
    warn.add('character_version is not a string; using 1.0');
    return '1.0';
  }
  const trimmed = field.valid ? field.value.trim() : '';
  if (!field.present || trimmed === '') return '1.0';
  if (!stParseVersionParts(trimmed)) {
    warn.add(`character_version ${JSON.stringify(trimmed)} is not dotted numeric; using 1.0`);
    return '1.0';
  }
  return trimmed;
}

function stMapTags(doc, warn) {
  if (!stPresent(doc, 'tags')) return [];
  if (!Array.isArray(doc.tags)) {
    warn.add('tags is not an array; ignored');
    return [];
  }
  const decoded = stDecodeStringSlice(doc.tags);
  if (decoded.malformed) {
    warn.add('tags is not an array; ignored');
    return [];
  }
  if (decoded.nonStrings > 0) warn.add('non-string tag ignored');
  const out = [];
  for (const raw of decoded.values) {
    const tag = raw.trim();
    if (!tag) {
      warn.add('blank tag ignored');
      continue;
    }
    out.push(tag);
  }
  return out;
}

function stMapStringList(doc, key, label, warn) {
  if (!stPresent(doc, key)) return [];
  if (!Array.isArray(doc[key])) {
    warn.add(`${key} is not an array; ignored`);
    return [];
  }
  const decoded = stDecodeStringSlice(doc[key]);
  if (decoded.malformed) {
    warn.add(`${key} is not an array; ignored`);
    return [];
  }
  if (decoded.nonStrings > 0) warn.add(`non-string ${label} ignored`);
  const out = [];
  for (const raw of decoded.values) {
    const value = raw.trim();
    if (value) out.push(value);
  }
  return out;
}

function stInflateText(data) {
  let out;
  try {
    out = inflateSync(data);
  } catch (error) {
    throw bad(
      'invalid PNG compressed text chunk',
      error instanceof Error ? error.message : String(error),
    );
  }
  if (out.length > ST_MAX_INPUT_BYTES) {
    throw bad('PNG text data is too large', `text exceeds ${ST_MAX_INPUT_BYTES} bytes`);
  }
  return out;
}

function stParsePngTextChunk(type, data) {
  const nul = data.indexOf(0);
  if (nul <= 0) throw bad('invalid PNG text chunk', 'missing keyword separator');
  const keyword = data.subarray(0, nul).toString('latin1');
  let rest = data.subarray(nul + 1);
  if (type === 'tEXt') return { keyword, text: rest };
  if (type === 'zTXt') {
    if (rest.length < 1) throw bad('invalid PNG zTXt chunk', 'missing compression method');
    const method = rest[0];
    if (method !== 0) {
      throw bad('invalid PNG zTXt chunk', `unsupported compression method ${method}`);
    }
    return { keyword, text: stInflateText(rest.subarray(1)) };
  }
  if (type === 'iTXt') {
    if (rest.length < 2) {
      throw bad('invalid PNG iTXt chunk', 'missing compression flag or method');
    }
    const flag = rest[0];
    const method = rest[1];
    if (flag !== 0 && flag !== 1) {
      throw bad('invalid PNG iTXt chunk', `invalid compression flag ${flag}`);
    }
    if (method !== 0) {
      throw bad('invalid PNG iTXt chunk', `unsupported compression method ${method}`);
    }
    rest = rest.subarray(2);
    const langEnd = rest.indexOf(0);
    if (langEnd < 0) throw bad('invalid PNG iTXt chunk', 'missing language tag separator');
    rest = rest.subarray(langEnd + 1);
    const translatedEnd = rest.indexOf(0);
    if (translatedEnd < 0) {
      throw bad('invalid PNG iTXt chunk', 'missing translated keyword separator');
    }
    const textBytes = rest.subarray(translatedEnd + 1);
    return { keyword, text: flag === 1 ? stInflateText(textBytes) : textBytes };
  }
  throw bad('invalid PNG text chunk', 'unsupported chunk type');
}

function stDecodeChunkBase64(encoded) {
  const cleaned = String(encoded ?? '').replace(/[ \t\r\n]/g, '');
  if (!cleaned) throw bad('invalid PNG character data', 'text chunk is empty');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
    throw bad('invalid PNG character data', 'base64 decode failed: invalid base64');
  }
  const padded = cleaned.length % 4 === 0 ? cleaned : cleaned + '='.repeat(4 - (cleaned.length % 4));
  try {
    return Buffer.from(padded, 'base64');
  } catch (error) {
    throw bad(
      'invalid PNG character data',
      `base64 decode failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function stIsPng(raw) {
  return (
    raw.length >= ST_PNG_SIGNATURE.length &&
    raw.subarray(0, ST_PNG_SIGNATURE.length).equals(ST_PNG_SIGNATURE)
  );
}

function stExtractPngJson(raw) {
  if (raw.length > ST_MAX_INPUT_BYTES) {
    throw bad('PNG is too large', `input exceeds ${ST_MAX_INPUT_BYTES} bytes`);
  }
  let ccv3Text = null;
  let charaText = null;
  let sawIend = false;
  let totalText = 0;
  let pos = ST_PNG_SIGNATURE.length;
  while (pos < raw.length) {
    if (raw.length - pos < 12) throw bad('invalid PNG', 'truncated chunk header');
    const length = raw.readUInt32BE(pos);
    if (length > raw.length || length > ST_MAX_INPUT_BYTES) {
      throw bad('invalid PNG', 'chunk length exceeds bounds');
    }
    const type = raw.subarray(pos + 4, pos + 8).toString('latin1');
    if (!/^[A-Za-z]{4}$/.test(type)) {
      throw bad('invalid PNG', 'chunk type must be four ASCII letters');
    }
    const dataStart = pos + 8;
    const crcStart = dataStart + length;
    const next = crcStart + 4;
    if (next > raw.length) throw bad('invalid PNG', 'truncated chunk data');
    const data = raw.subarray(dataStart, crcStart);
    const wantCrc = raw.readUInt32BE(crcStart);
    const actualCrc = crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])) >>> 0;
    if (actualCrc !== wantCrc) throw bad('invalid PNG', 'chunk CRC mismatch');
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      const parsed = stParsePngTextChunk(type, data);
      totalText += parsed.text.length;
      if (totalText > ST_MAX_INPUT_BYTES) {
        throw bad('PNG text data is too large', `text exceeds ${ST_MAX_INPUT_BYTES} bytes`);
      }
      const keyword = parsed.keyword.trim().toLowerCase();
      if (keyword === 'ccv3') ccv3Text = parsed.text;
      else if (keyword === 'chara') charaText = parsed.text;
    } else if (type === 'IEND') {
      sawIend = true;
    }
    pos = next;
    if (sawIend) {
      if (pos !== raw.length) throw bad('invalid PNG', 'trailing data after IEND');
      break;
    }
  }
  if (!sawIend) throw bad('invalid PNG', 'missing IEND chunk');
  let encoded;
  if (ccv3Text !== null) encoded = ccv3Text;
  else if (charaText !== null) encoded = charaText;
  else {
    throw bad(
      'PNG has no SillyTavern character text chunk',
      'expected a tEXt/iTXt/zTXt chunk with keyword ccv3 or chara',
    );
  }
  return stDecodeChunkBase64(encoded.toString('utf8'));
}

function stDecodeJsonObject(raw, label) {
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '');
  const trimmed = text.trim();
  if (!trimmed) throw bad('invalid SillyTavern JSON', `${label}: empty document`);
  if (trimmed[0] !== '{') {
    throw bad('invalid SillyTavern JSON', `${label}: expected a JSON object`);
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw bad(
      'invalid SillyTavern JSON',
      `${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw bad('invalid SillyTavern JSON', `${label}: expected a JSON object`);
  }
  return parsed;
}

function stWorldInfoShape(doc) {
  if (stPresent(doc, 'entries')) return true;
  if (stPresent(doc, 'originalData') && isPlainObject(doc.originalData)) {
    if (stPresent(doc.originalData, 'entries')) return true;
  }
  return false;
}

function stLooksLikeCard(doc) {
  return ST_CARD_KEYS.some((key) => stHas(doc, key));
}

function stClassify(doc, format) {
  if (stPresent(doc, 'spec')) {
    if (typeof doc.spec !== 'string') {
      throw bad('invalid SillyTavern card spec', 'spec must be a string');
    }
    const spec = doc.spec.trim();
    if (spec) {
      if (spec === 'chara_card_v2' || spec === 'chara_card_v3') {
        if (!stPresent(doc, 'data')) {
          throw bad('invalid SillyTavern card', `data object is required for ${spec}`);
        }
        if (!isPlainObject(doc.data)) {
          throw bad('invalid SillyTavern JSON', 'card data: expected a JSON object');
        }
        const combined = { ...doc };
        for (const [key, value] of Object.entries(doc.data)) {
          if (value === null || value === undefined) continue;
          combined[key] = value;
        }
        return {
          source: {
            format,
            spec: spec === 'chara_card_v3' ? 'v3' : 'v2',
            kind: 'character_card',
          },
          effective: combined,
        };
      }
      throw bad(
        'unsupported SillyTavern card spec',
        `spec ${JSON.stringify(spec)} is not supported`,
      );
    }
  }
  if (stWorldInfoShape(doc)) {
    return {
      source: { format, spec: 'world_info', kind: 'world_info' },
      effective: doc,
    };
  }
  if (stLooksLikeCard(doc)) {
    return {
      source: { format, spec: 'v1', kind: 'character_card' },
      effective: doc,
    };
  }
  throw bad('unrecognized SillyTavern JSON', 'expected a character card or world-info object');
}

function stLoreReader(entry) {
  const ext = isPlainObject(entry.extensions) ? entry.extensions : {};
  const lookup = (keys) => {
    for (const key of keys) {
      if (stPresent(entry, key)) return { found: true, value: entry[key] };
    }
    for (const key of keys) {
      if (stPresent(ext, key)) return { found: true, value: ext[key] };
    }
    return { found: false, value: undefined };
  };
  return {
    lookup,
    has(keys) {
      return lookup(keys).found;
    },
    string(keys) {
      const hit = lookup(keys);
      if (!hit.found) return { present: false, valid: false, value: '' };
      if (typeof hit.value !== 'string') return { present: true, valid: false, value: '' };
      return { present: true, valid: true, value: hit.value.trim() };
    },
    boolean(keys) {
      const hit = lookup(keys);
      if (!hit.found) return { present: false, valid: false, value: false };
      if (typeof hit.value !== 'boolean') return { present: true, valid: false, value: false };
      return { present: true, valid: true, value: hit.value };
    },
    number(keys) {
      const hit = lookup(keys);
      if (!hit.found) return { present: false, valid: false, value: 0 };
      if (typeof hit.value !== 'number' || !Number.isFinite(hit.value)) {
        return { present: true, valid: false, value: 0 };
      }
      return { present: true, valid: true, value: hit.value };
    },
    boolTrue(keys) {
      const field = this.boolean(keys);
      return field.present && field.valid && field.value;
    },
    positive(keys) {
      const field = this.number(keys);
      return field.present && field.valid && field.value > 0;
    },
  };
}

function stCollectLoreEntries(raw) {
  if (Array.isArray(raw)) {
    return {
      items: raw.map((value, index) => ({ raw: value, mapKey: '', index })),
      malformed: false,
    };
  }
  if (isPlainObject(raw)) {
    return {
      items: Object.entries(raw).map(([mapKey, value], index) => ({
        raw: value,
        mapKey,
        index,
      })),
      malformed: false,
    };
  }
  return { items: [], malformed: true };
}

function stMapLoreEntry(entryRaw, used, names, warn) {
  const { raw, mapKey, index } = entryRaw;
  if (!isPlainObject(raw)) {
    warn.add(`lore entry ${index} is not an object; skipped`);
    return null;
  }
  let label = '';
  for (const field of ['comment', 'name']) {
    const value = stStringField(raw, field);
    if (value.present && value.valid && value.value.trim()) {
      label = value.value.trim();
      break;
    }
  }
  if (!label) label = stScalarStringField(raw, 'id');
  if (!label && mapKey) label = mapKey.trim();
  if (!label) label = `entry_${index}`;

  const contentField = stStringField(raw, 'content');
  const content = contentField.valid ? stMapMacros(contentField.value, names.textChar, warn) : '';
  if (!contentField.present || !contentField.valid || !content) {
    warn.add(`lore entry ${JSON.stringify(label)} has blank content; skipped`);
    return null;
  }

  const reader = stLoreReader(raw);
  const constantField = reader.boolean(['constant']);
  const constant = constantField.present && constantField.valid && constantField.value;
  let keys = [];
  const rawKeys = ['keys', 'key'];
  const keysHit = reader.lookup(rawKeys);
  if (keysHit.found) {
    const decoded = stDecodeStringSlice(keysHit.value);
    if (decoded.malformed) {
      warn.add('lore entries: key list is not a string or array; ignored');
    }
    if (decoded.nonStrings > 0) warn.add('lore entries: non-string keyword ignored');
    for (const value of decoded.values) {
      const keyword = stMapLoreKeyword(value, names, warn);
      if (keyword) keys.push(keyword);
    }
  }

  const secondaryKeys = ['secondary_keys', 'keysecondary'];
  const secondaryHit = reader.lookup(secondaryKeys);
  if (secondaryHit.found) {
    const decoded = stDecodeStringSlice(secondaryHit.value);
    if (decoded.malformed || decoded.nonStrings > 0) {
      warn.add('lore entries: secondary_keys ignored');
    }
    for (const value of decoded.values) {
      if (value.trim()) {
        warn.add('lore entries: secondary_keys ignored');
        break;
      }
    }
  }
  if (reader.boolTrue(['selective'])) warn.add('lore entries: selective ignored');
  if (constant) {
    if (keys.length > 0) {
      warn.add('constant lore entry keys ignored');
      keys = [];
    }
  } else if (keys.length === 0) {
    warn.add(`lore entry ${JSON.stringify(label)} has no keys; skipped`);
    return null;
  }

  let enabled = true;
  const enabledField = reader.boolean(['enabled']);
  if (enabledField.present && enabledField.valid) {
    enabled = enabledField.value;
  } else {
    const disableField = reader.boolean(['disable']);
    if (disableField.present && disableField.valid) enabled = !disableField.value;
  }
  const ignoreField = reader.boolean(['ignoreBudget', 'ignore_budget']);
  const ignoreBudget = ignoreField.present && ignoreField.valid && ignoreField.value;

  let probabilitySet = false;
  let probability = 0;
  let useProbabilityDisabled = false;
  const useField = reader.boolean(['useProbability']);
  if (useField.present && useField.valid && !useField.value) useProbabilityDisabled = true;
  const probabilityField = reader.number(['probability']);
  if (probabilityField.present && !useProbabilityDisabled) {
    if (!probabilityField.valid) {
      warn.add('lore entries: probability is not numeric; ignored');
    } else {
      let value = probabilityField.value;
      if (value < 0) {
        value = 0;
        warn.add('lore entry probability clamped to 0..100');
      } else if (value > 100) {
        value = 100;
        warn.add('lore entry probability clamped to 0..100');
      }
      probability = value;
      probabilitySet = true;
    }
  }
  // SillyTavern rolls probability after an entry triggered; here it is its own
  // trigger, so it maps only for a constant entry with a real chance.
  const neverFires = probabilitySet && probability === 0;
  if (probabilitySet && !constant && probability < 100) {
    warn.add(
      neverFires
        ? 'lore entries: probability 0 never triggers; entry imported disabled'
        : 'lore entries: probability below 100 on a keyword entry not mapped; the entry fires on every keyword match',
    );
  }
  if (!constant || probability === 100) probabilitySet = false;

  if (reader.has(['position'])) warn.add('ignored lore entry field "position"');
  if (reader.boolTrue(['case_sensitive', 'caseSensitive'])) {
    warn.add('ignored lore entry field "case_sensitive"');
  }
  if (reader.boolTrue(['matchWholeWords', 'match_whole_words'])) {
    warn.add('ignored lore entry field "matchWholeWords"');
  }
  if (reader.boolTrue(['use_regex', 'useRegex'])) {
    warn.add('ignored lore entry field "use_regex"');
  }
  if (reader.boolTrue(['exclude_recursion', 'excludeRecursion'])) {
    warn.add('ignored lore entry field "exclude_recursion"');
  }
  if (reader.boolTrue(['prevent_recursion', 'preventRecursion'])) {
    warn.add('ignored lore entry field "prevent_recursion"');
  }
  if (reader.boolTrue(['delay_until_recursion', 'delayUntilRecursion'])) {
    warn.add('ignored lore entry field "delay_until_recursion"');
  }
  if (reader.positive(['sticky'])) warn.add('ignored lore entry field "sticky"');
  if (reader.positive(['cooldown'])) warn.add('ignored lore entry field "cooldown"');
  if (reader.positive(['delay'])) warn.add('ignored lore entry field "delay"');
  const groupField = reader.string(['group']);
  if (groupField.present && groupField.valid && groupField.value) {
    warn.add('ignored lore entry field "group"');
  }
  if (reader.boolTrue(['group_override', 'groupOverride'])) {
    warn.add('ignored lore entry field "group_override"');
  }
  const groupWeight = reader.number(['group_weight', 'groupWeight']);
  if (groupWeight.present && groupWeight.valid && groupWeight.value !== 100) {
    warn.add('ignored lore entry field "group_weight"');
  }
  if (reader.boolTrue(['use_group_scoring', 'useGroupScoring'])) {
    warn.add('ignored lore entry field "use_group_scoring"');
  }
  if (reader.boolTrue(['vectorized'])) warn.add('ignored lore entry field "vectorized"');

  let sortValue = index;
  const insertion = reader.number(['insertion_order']);
  if (insertion.present && insertion.valid) sortValue = insertion.value;
  else {
    const order = reader.number(['order']);
    if (order.present && order.valid) sortValue = order.value;
    else {
      const priority = reader.number(['priority']);
      if (priority.present && priority.valid) sortValue = priority.value;
    }
  }

  let key = label;
  if (used.has(key)) {
    for (let n = 2; ; n += 1) {
      const candidate = `${label} (${n})`;
      if (!used.has(candidate)) {
        warn.add(`duplicate lore entry key ${JSON.stringify(label)} renamed to ${JSON.stringify(candidate)}`);
        key = candidate;
        break;
      }
    }
  }
  used.add(key);

  const spec = { description: content };
  if (!enabled || neverFires) spec.enabled = false;
  if (ignoreBudget) spec.ignore_budget = true;
  if (probabilitySet) spec.probability = probability;
  if (!constant && keys.length > 0) spec.match = { keyword: { list: keys } };
  return {
    key,
    position: 0,
    spec: validateLoreSpec(key, spec),
    sortValue,
    origIndex: index,
  };
}

function stMapLoreEntries(raws, names, warn) {
  const used = new Set();
  const mapped = [];
  for (const raw of raws) {
    const entry = stMapLoreEntry(raw, used, names, warn);
    if (entry) mapped.push(entry);
  }
  if (mapped.length === 0) return [];
  mapped.sort((a, b) =>
    a.sortValue !== b.sortValue ? a.sortValue - b.sortValue : a.origIndex - b.origIndex,
  );
  mapped.forEach((entry, index) => {
    entry.position = index;
  });
  return mapped;
}

function stMapCharacterBook(rawBook, cardDisplay, target, warn) {
  if (!isPlainObject(rawBook)) {
    warn.add('character_book is not an object; ignored');
    warn.add('lorebook has no importable entries');
    return { embedded: [], book: null };
  }
  let bookName = '';
  const nameField = stStringField(rawBook, 'name');
  if (nameField.present && nameField.valid) bookName = nameField.value.trim();
  if (!bookName) bookName = `${cardDisplay} Lorebook`;
  let rawEntries = [];
  if (stPresent(rawBook, 'entries')) {
    const collected = stCollectLoreEntries(rawBook.entries);
    if (collected.malformed) warn.add('character_book entries are invalid; ignored');
    else rawEntries = collected.items;
  }
  // {{self}} stays literal in user books; keywords there expand nothing.
  const names =
    target === 'user'
      ? { textChar: '{{universe}}', keyChar: cardDisplay }
      : { textChar: '{{self}}', keyChar: '{{self}}' };
  const mapped = stMapLoreEntries(rawEntries, names, warn);
  if (mapped.length === 0) {
    warn.add('lorebook has no importable entries');
    return { embedded: [], book: null };
  }
  const entries = mapped.map((entry) => ({
    key: entry.key,
    position: entry.position,
    spec: entry.spec,
  }));
  if (target === 'embedded') {
    return { embedded: entries, book: null };
  }
  if (target === 'user') {
    return { embedded: [], book: { name: bookName, entries } };
  }
  if (target === 'none') {
    warn.add('character_book dropped because lorebook target is none');
    return { embedded: [], book: null };
  }
  throw bad('invalid lorebook target', `lorebook target ${JSON.stringify(target)} is not supported`);
}

function stMapCard(effective, source, target, warn) {
  const nameField = stStringField(effective, 'name');
  const name = nameField.valid ? nameField.value.trim() : '';
  if (!nameField.present || !nameField.valid || !name) {
    throw bad('SillyTavern card name is required', 'name must be a non-blank string');
  }
  if (stPresent(effective, 'extensions') && stRawHasContent(effective.extensions)) {
    warn.add('extensions not mapped');
  }
  if (source.spec === 'v3') {
    if (stPresent(effective, 'creation_date') && stRawHasContent(effective.creation_date)) {
      warn.add('creation_date not mapped');
    }
    if (stPresent(effective, 'assets') && stRawHasContent(effective.assets)) {
      warn.add('assets not mapped');
    }
  }
  const creator = stCardString(effective, 'creator', warn);
  const version = stMapVersion(effective, warn);
  const tags = stMapTags(effective, warn);
  const data = {};
  const note = stCardString(effective, 'creator_notes', warn);
  if (note) data.note = note;
  const example = stMapMacros(stCardString(effective, 'mes_example', warn), '{{self}}', warn);
  if (example) data.example = example;

  const description = stCardString(effective, 'description', warn);
  const personality = stCardString(effective, 'personality', warn);
  const parts = [];
  if (description) parts.push(description);
  if (personality) parts.push(personality);
  const instructions = [];
  if (parts.length > 0) {
    instructions.push({
      name: 'character',
      instructions: stMapMacros(parts.join('\n\n'), '{{self}}', warn),
      default_toggle: true,
      required: true,
    });
  }
  const systemPrompt = stMapMacros(stCardString(effective, 'system_prompt', warn), '{{self}}', warn);
  if (systemPrompt) {
    instructions.push({ name: 'system_prompt', instructions: systemPrompt, default_toggle: true });
  }
  if (instructions.length > 0) data.instructions = instructions;
  const postHistory = stMapMacros(
    stCardString(effective, 'post_history_instructions', warn),
    '{{self}}',
    warn,
  );
  if (postHistory) {
    data.post_instructions = [
      { name: 'post_history', instructions: postHistory, default_toggle: true },
    ];
  }

  const scenario = stMapMacros(stCardString(effective, 'scenario', warn), '{{self}}', warn);
  const greetings = [];
  const first = stMapMacros(stCardString(effective, 'first_mes', warn), '{{universe}}', warn);
  if (first) greetings.push(first);
  greetings.push(
    ...stMapGreetings(
      stMapStringList(effective, 'alternate_greetings', 'alternate greeting', warn),
      warn,
    ),
  );
  const groupOnly = stMapStringList(
    effective,
    'group_only_greetings',
    'group_only greeting',
    warn,
  );
  if (groupOnly.length > 0) {
    warn.add('group_only_greetings appended to default scenario greetings');
    greetings.push(...stMapGreetings(groupOnly, warn));
  }
  if (scenario || greetings.length > 0) {
    const entry = { name: 'default' };
    if (scenario) entry.instruction = scenario;
    if (greetings.length > 0) entry.greetings = greetings;
    data.scenarios = [entry];
  }

  let lorebook = null;
  if (stPresent(effective, 'character_book')) {
    const bookResult = stMapCharacterBook(effective.character_book, name, target, warn);
    if (bookResult.embedded.length > 0) data.lorebook = bookResult.embedded;
    lorebook = bookResult.book;
  }
  return {
    displayName: name,
    name,
    creator,
    version,
    tags,
    data,
    lorebook,
    warnings: warn.list(),
  };
}

function stMapWorldInfo(doc, source, opts, warn) {
  let name = stCardString(doc, 'name', warn);
  let original = null;
  if (stPresent(doc, 'originalData')) {
    if (isPlainObject(doc.originalData)) original = doc.originalData;
    else warn.add('originalData is not an object; ignored');
  }
  if (!name && original) name = stCardString(original, 'name', warn);
  if (!name) name = String(opts.nameHint ?? '').trim();
  if (!name) name = 'Imported Lorebook';
  let entriesRaw = null;
  let haveEntries = false;
  if (stPresent(doc, 'entries')) {
    entriesRaw = doc.entries;
    haveEntries = true;
  } else if (original && stPresent(original, 'entries')) {
    entriesRaw = original.entries;
    haveEntries = true;
  }
  let rawEntries = [];
  if (haveEntries) {
    const collected = stCollectLoreEntries(entriesRaw);
    if (collected.malformed) warn.add('world-info entries are invalid; ignored');
    else rawEntries = collected.items;
  }
  const mapped = stMapLoreEntries(rawEntries, { textChar: '{{universe}}', keyChar: '' }, warn);
  let lorebook = null;
  if (mapped.length === 0) {
    warn.add('lorebook has no importable entries');
  } else {
    lorebook = {
      name,
      entries: mapped.map((entry) => ({
        key: entry.key,
        position: entry.position,
        spec: entry.spec,
      })),
    };
  }
  return { displayName: name, name, lorebook, warnings: warn.list() };
}

function stParseLorebookTarget(raw) {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  if (trimmed === '') return '';
  if (trimmed === 'embedded' || trimmed === 'user' || trimmed === 'none') return trimmed;
  throw bad(
    'invalid lorebook target',
    `lorebook ${JSON.stringify(String(raw ?? ''))} must be embedded, user, or none`,
  );
}

function stPrepareCardItem(mapped) {
  const { canonical } = normalizeImportedIdentity(
    mapped.name,
    '',
    'universe name is required',
  );
  const display = identityDisplayName(canonical);
  const item = {
    name: canonical,
    display_name: display,
    created_date: identityCreatedDate(canonical),
    created_by: mapped.creator,
    version: normalizedVersion(mapped.version),
    tags: [...mapped.tags],
    data: validateCardData(mapped.data),
  };
  const view = {
    name: item.name,
    data: cloneJson(item.data),
    version: item.version,
  };
  if (item.created_by) view.created_by = item.created_by;
  if (item.tags.length > 0) view.tags = [...item.tags];
  return { kind: 'universe', item, view };
}

function stPrepareLorebookItem(raw) {
  const { canonical } = normalizeImportedIdentity(raw.name, '', 'lorebook name is required');
  const display = identityDisplayName(canonical);
  const seen = new Set();
  const entries = [];
  for (const entry of raw.entries ?? []) {
    const key = String(entry.key ?? '').trim();
    if (!key) throw bad('lore entry key is required', 'key');
    if (seen.has(key)) throw bad('duplicate lore entry key', key);
    seen.add(key);
    const spec = validateLoreSpec(key, entry.spec);
    entries.push({
      key,
      position: Number.isInteger(entry.position) ? entry.position : entries.length,
      spec,
    });
  }
  const item = {
    name: canonical,
    display_name: display,
    created_by: '',
    version: '1.0',
    tags: [],
    entries,
  };
  const view = {
    name: item.name,
    version: item.version,
    entries: item.entries.map((entry) => ({
      key: entry.key,
      position: entry.position,
      spec: cloneJson(entry.spec),
    })),
  };
  return { kind: 'lorebook', item, view };
}

function stParseAndPrepare(rawBody, opts) {
  if (rawBody.length === 0) {
    throw bad('SillyTavern input is required', 'request body is empty');
  }
  if (rawBody.length > ST_MAX_INPUT_BYTES) {
    throw bad('SillyTavern input is too large', `input exceeds ${ST_MAX_INPUT_BYTES} bytes`);
  }
  const requested = stParseLorebookTarget(opts.requestedTarget ?? '');
  let format = 'json';
  let jsonRaw = rawBody;
  let label = 'request body';
  if (stIsPng(rawBody)) {
    jsonRaw = stExtractPngJson(rawBody);
    format = 'png';
    label = 'PNG character data';
  }
  const doc = stDecodeJsonObject(jsonRaw, label);
  const warn = stWarningLog();
  const classified = stClassify(doc, format);
  const source = classified.source;
  const target = source.kind === 'world_info' ? 'user' : requested || 'embedded';
  const items = [];
  let displayName = '';
  if (source.kind === 'world_info') {
    const mapped = stMapWorldInfo(doc, source, opts, warn);
    displayName = mapped.displayName;
    if (mapped.lorebook) items.push(stPrepareLorebookItem(mapped.lorebook));
  } else {
    const mapped = stMapCard(classified.effective, source, target, warn);
    const cardItem = stPrepareCardItem(mapped);
    items.push(cardItem);
    if (mapped.lorebook) items.push(stPrepareLorebookItem(mapped.lorebook));
    displayName = cardItem.item.display_name;
  }
  let canonicalName = '';
  if (items.length > 0) {
    displayName = identityDisplayName(items[0].item.name);
    canonicalName = items[0].item.name;
  }
  return {
    source,
    displayName,
    canonicalName,
    warnings: warn.list(),
    items,
  };
}

function stReadUpload(ctx) {
  const mode = importMode(ctx.query.get('mode') ?? '');
  const requestedTarget = stParseLorebookTarget(ctx.query.get('lorebook') ?? '');
  const ctRaw = String(ctx.contentType ?? '').trim();
  if (ctRaw) {
    const parts = ctRaw.split(';');
    const mediaType = parts.shift().trim().toLowerCase();
    let invalid = !mediaType;
    for (const part of parts) {
      const piece = part.trim();
      const eq = piece.indexOf('=');
      if (!piece || eq <= 0 || !piece.slice(0, eq).trim()) {
        invalid = true;
        break;
      }
    }
    if (invalid) throw new HttpError(415, 'validation', 'invalid Content-Type');
    if (!['image/png', 'application/json', 'application/octet-stream'].includes(mediaType)) {
      throw new HttpError(
        415,
        'validation',
        'Content-Type must be image/png, application/json, or application/octet-stream',
      );
    }
  }
  if (ctx.rawBody.length > ST_MAX_INPUT_BYTES) {
    throw new HttpError(413, 'validation', 'request body is too large', {
      limit: ST_MAX_INPUT_BYTES,
    });
  }
  return {
    mode,
    opts: {
      requestedTarget,
      nameHint: String(ctx.query.get('name') ?? ''),
    },
    rawBody: ctx.rawBody,
  };
}

function stFindExisting(kind, item) {
  if (kind === 'universe') {
    const card = state.universes.find((entry) => entry.name === item.name);
    if (!card) return null;
    return {
      id: card.id,
      name: card.name,
      revision: card.revision,
      fingerprint: card.fingerprint,
      createdBy: card.created_by ?? '',
      version: card.version ?? '1.0',
    };
  }
  if (kind === 'lorebook') {
    const book = state.lorebooks.find((entry) => entry.name === item.name);
    if (!book) return null;
    const entries = state.lorebookEntries[book.id] ?? [];
    return {
      id: book.id,
      name: book.name,
      revision: book.revision,
      fingerprint: lorebookFingerprint(book.name, book.created_by, book.version, book.tags, entries, book.note),
      createdBy: book.created_by ?? '',
      version: book.version ?? '1.0',
    };
  }
  return null;
}

function stExistingAction(kind, item, mode) {
  const existing = stFindExisting(kind, item);
  if (!existing) return null;
  const same = existing.fingerprint === itemFingerprint(kind, item);
  let action;
  if (same) action = 'duplicate';
  else if (mode === 'skip') action = 'skipped';
  else if (mode === 'overwrite') action = 'overwritten';
  else if (mode === 'copy') action = 'renamed';
  else action = 'skipped';
  return {
    kind,
    id: existing.id,
    name: existing.name,
    revision: existing.revision,
    action,
  };
}

handlers['library.sillyTavern.preview'] = (ctx) => {
  const upload = stReadUpload(ctx);
  const parsed = stParseAndPrepare(upload.rawBody, upload.opts);
  const existing = [];
  for (const entry of parsed.items) {
    const collision = stExistingAction(entry.kind, entry.item, upload.mode);
    if (collision) existing.push(collision);
  }
  const universeEntry = parsed.items.find((entry) => entry.kind === 'universe') ?? null;
  const lorebookEntry = parsed.items.find((entry) => entry.kind === 'lorebook') ?? null;
  return ok({
    source: parsed.source,
    display_name: parsed.displayName,
    canonical_name: parsed.canonicalName,
    universe: universeEntry ? cloneJson(universeEntry.view) : null,
    lorebook: lorebookEntry ? cloneJson(lorebookEntry.view) : null,
    existing,
    warnings: parsed.warnings,
    unresolved: [],
  });
};

handlers['library.sillyTavern.import'] = (ctx) => {
  const upload = stReadUpload(ctx);
  const parsed = stParseAndPrepare(upload.rawBody, upload.opts);
  const tally = emptyTally();
  const results = parsed.items.map((entry, index) => {
    const result = applyImportItem(entry.kind, entry.item, upload.mode, index);
    recordSource(entry.kind, result, 'file', ctx.query.get('file') ?? '');
    addTally(tally, result.action);
    return result;
  });
  return ok({
    tally,
    results,
    warnings: parsed.warnings,
    unresolved: [],
  });
};

// --- Chat helpers -------------------------------------------------------------

function throwLiveActionConflict(chatId) {
  const details = activeActionConflictDetails(chatId);
  if (!details) return;
  throw new HttpError(
    409,
    'conflict',
    `chat has a live action "${details.action_id}" (job "${details.job_id}")`,
    details,
  );
}

function pageRows(chat, beforePosition, limit) {
  let rows = sortedRows(chat);
  if (beforePosition !== null && beforePosition !== undefined) {
    rows = rows.filter((row) => row.position < beforePosition);
  }
  const hasMore = rows.length > limit;
  if (hasMore) rows = rows.slice(rows.length - limit);
  return { rows, hasMore };
}

function pageImages(chat, beforePosition, limit) {
  let images = sortedImages(chat);
  if (beforePosition !== null && beforePosition !== undefined) {
    images = images.filter((img) => img.position < beforePosition);
  }
  const hasMore = images.length > limit;
  if (hasMore) images = images.slice(images.length - limit);
  const nextBefore = images.length > 0 ? images[0].position : 0;
  return { images, hasMore, nextBefore };
}

function limitQuery(ctx, def, max = 200) {
  const raw = ctx.query.get('limit');
  if (raw === null || raw === undefined || String(raw).trim() === '') return Math.min(Math.max(1, def), max);
  if (!/^\d+$/.test(String(raw).trim())) {
    throw bad('invalid limit', 'limit must be a non-negative integer');
  }
  const n = Number.parseInt(String(raw).trim(), 10);
  if (n < 0) throw bad('invalid limit', 'limit must be a non-negative integer');
  if (n === 0) return 1;
  return Math.min(n, max);
}

function beforePositionQuery(ctx) {
  const raw = ctx.query.get('before_position');
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const text = String(raw).trim();
  if (!/^-?\d+$/.test(text)) {
    throw bad('invalid before_position', 'before_position must be a non-negative integer');
  }
  const n = Number.parseInt(text, 10);
  if (n < 0) throw bad('invalid before_position', 'before_position must be a non-negative integer');
  return n;
}

function chatStateView(chat, limitRaw) {
  const history = historySettings();
  let limit = history.main_turns;
  if (limitRaw !== null && limitRaw !== undefined && String(limitRaw).trim() !== '') {
    if (!/^\d+$/.test(String(limitRaw).trim())) {
      throw bad('invalid limit', 'limit must be a non-negative integer');
    }
    limit = Number.parseInt(String(limitRaw).trim(), 10);
  }
  if (!Number.isFinite(limit) || limit < 1) limit = 1;
  if (limit > 200) limit = 200;
  const page = pageRows(chat, null, limit);
  const imgLimit = Math.min(200, Math.max(1, history.main_images));
  const { images, hasMore: hasMoreImages } = pageImages(chat, null, imgLimit);
  const owner = { kind: 'chat', id: chat.id };
  return {
    chat: chatDto(chat),
    settings: chatSettingsDto(chat),
    rows: page.rows.map(chatRowDto),
    has_more_rows: page.hasMore,
    images: images.map(chatImageDto),
    has_more_images: hasMoreImages,
    actions: activeActionsForOwner(owner),
    jobs: runningJobsForOwner(owner),
  };
}

function settingsValidationError(key, reason) {
  return bad('invalid chat settings', `${key}: ${reason}`);
}

function parseChatSettingForPatch(key, value) {
  if (!CHAT_SETTING_SPECS.has(key)) throw settingsValidationError(key, 'unknown key');
  const parsed = parseChatSettingValue(key, value);
  if (parsed.error) throw bad('invalid chat settings', parsed.error);
  return parsed.value;
}

function validateChatSettingsResultForChat(values) {
  const err = validateChatSettingsResult(values, { connections: state.connections });
  if (err) throw bad('invalid chat settings', err);
  const universeId = typeof values.universe_id === 'string' ? values.universe_id.trim() : '';
  const universe = universeId ? state.universes.find((u) => u.id === universeId) : null;
  if (universeId && !universe) throw settingsValidationError('universe_id', 'universe not found');
  const scenario = typeof values.scenario === 'string' ? values.scenario.trim() : '';
  if (scenario) {
    if (!universeId) throw settingsValidationError('scenario', 'scenario requires universe_id');
    const scenarios = universe?.data?.scenarios ?? [];
    if (!scenarios.some((sc) => sc.name === scenario)) {
      throw settingsValidationError('scenario', 'scenario not found in universe card');
    }
  }
  if (Array.isArray(values['promptbook.refs'])) {
    for (const ref of values['promptbook.refs']) {
      if (!state.promptbook.some((e) => e.id === ref)) {
        throw settingsValidationError('promptbook.refs', `promptbook entry not found: ${ref}`);
      }
    }
  }
  if (Array.isArray(values['lorebook.refs'])) {
    for (const ref of values['lorebook.refs']) {
      if (!state.lorebooks.some((b) => b.id === ref)) {
        throw settingsValidationError('lorebook.refs', `lorebook not found: ${ref}`);
      }
    }
  }
}

function deriveStarred(chat, note) {
  let title = '';
  let text = '';
  let missing = false;
  if (note.book_scope === 'chat') {
    const entry = chat.entries.find((e) => e.id === note.entry_id);
    if (entry) {
      title = entry.key;
      text = typeof entry.spec?.description === 'string' ? entry.spec.description : '';
    } else {
      missing = true;
    }
  } else if (note.book_scope === 'profile') {
    const entry = (state.lorebookEntries[note.lorebook_id] ?? []).find((e) => e.id === note.entry_id);
    if (entry) {
      title = entry.key;
      text = typeof entry.spec?.description === 'string' ? entry.spec.description : '';
    } else {
      missing = true;
    }
  } else if (note.book_scope === 'universe' || note.book_scope === 'character') {
    title = note.entry_id;
  } else {
    missing = true;
  }
  return {
    id: note.id,
    entry_id: note.entry_id,
    lorebook_id: note.lorebook_id,
    book_scope: note.book_scope,
    position: note.position,
    enabled: note.enabled !== false,
    comment: note.comment ?? '',
    title: missing ? '' : title,
    text: missing ? '' : text,
    missing,
    created_at: note.created_at,
    updated_at: note.updated_at,
    revision: note.revision ?? 1,
  };
}

function starredNoteDto(note) {
  const out = {
    id: note.id,
    entry_id: note.entry_id,
    lorebook_id: note.lorebook_id,
    book_scope: note.book_scope,
    position: note.position,
    enabled: note.enabled !== false,
    comment: note.comment ?? '',
    title: note.title ?? '',
    text: note.text ?? '',
    missing: note.missing === true,
    created_at: note.created_at,
    updated_at: note.updated_at,
    revision: note.revision ?? 1,
  };
  return out;
}

function sortedStarred(chat) {
  return [...(chat.starred ?? [])].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

function nextStarredPosition(chat) {
  return (chat.starred ?? []).reduce((max, n) => Math.max(max, n.position), -1) + 1;
}

function sortedChatEntries(chat) {
  return [...chat.entries].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Add an entry to the lorebook of the chat; the name must be free. */
function addChatEntry(chat, { key, position, spec, character_id = '' }) {
  const existing = chat.entries.find((e) => e.key === key);
  if (existing) throw conflict(`chat lorebook entry "${key}" already exists`, chatLorebookEntryDto(existing));
  const now = tick();
  const last = chat.entries.reduce((max, e) => Math.max(max, e.position), -1);
  const entry = { id: allocId('cen'), key, position: position ?? last + 1, spec, character_id, created_at: now, updated_at: now, revision: 1 };
  chat.entries.push(entry);
  return entry;
}

/**
 * Expand a greeting's macros for its chat row; the settings snapshot keeps the
 * authored text. Unavailable names leave their macro literal.
 */
function expandGreeting(chat, text, universe) {
  const universeName = universe?.display_name || universe?.name || '';
  const user = String(chat.party?.user?.name ?? '').trim();
  const others = (chat.party?.members ?? []).map((member) => member.name);
  const values = {
    user,
    universe: universeName,
    self: universeName,
    allparty: [user, ...others].join(', '),
    allnotuser: others.join(', '),
    firstnotuser: others[0],
  };
  return text.replace(/\{\{([^{}\s]+)\}\}/g, (token, name) =>
    Object.hasOwn(values, name) ? String(values[name] ?? '').trim() || token : token,
  );
}

// --- Chat handlers ------------------------------------------------------------

handlers['chats.list'] = () =>
  ok({
    chats: Object.values(state.chats)
      .sort((a, b) => b.updated_at - a.updated_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(chatDto),
  });

handlers['chats.create'] = (ctx) => {
  const b = ctx.body;
  const name = String(b.name ?? '').trim();
  if (!name) throw bad('chat name is required', 'name');
  const universeId = String(b.universe_id ?? '').trim();
  const scenario = String(b.scenario ?? '').trim();
  const connectionId = String(b.connection_id ?? '').trim();
  const profileValues = effectiveProfileValues();
  const profilePB = Array.isArray(profileValues?.prompting?.promptbook)
    ? profileValues.prompting.promptbook
    : [];
  const profileLore = Array.isArray(profileValues?.prompting?.lorebook)
    ? profileValues.prompting.lorebook
    : [];
  const mergeRefs = (base, extra) => {
    const out = [];
    for (const raw of [...(base ?? []), ...(extra ?? [])]) {
      const ref = String(raw ?? '').trim();
      if (ref && !out.includes(ref)) out.push(ref);
    }
    return out;
  };
  const promptbookRefs = mergeRefs(profilePB, b.promptbook_refs ?? []);
  const lorebookRefs = mergeRefs(profileLore, b.lorebook_refs ?? []);
  const universe = universeId ? findUniverse(universeId) : null;
  if (universeId && !universe) {
    throw bad('invalid chat creation', 'universe_id: universe not found');
  }
  let greetings = [];
  if (scenario) {
    if (!universeId) throw bad('invalid chat creation', 'scenario requires universe_id');
    const sc = (universe?.data?.scenarios ?? []).find((s) => s.name === scenario);
    if (!sc) throw bad('invalid chat creation', 'scenario: scenario not found in universe card');
    greetings = Array.isArray(sc.greetings) ? [...sc.greetings] : [];
  }
  if (connectionId) {
    const conn = state.connections.find((c) => c.id === connectionId);
    if (!conn) throw bad('invalid chat creation', 'connection_id: connection not found');
    if (conn.type !== 'chat') throw bad('invalid chat creation', 'connection_id: must reference a chat connection');
  }
  for (const ref of promptbookRefs) {
    if (!state.promptbook.some((e) => e.id === ref)) {
      throw bad('invalid chat creation', 'promptbook.refs: promptbook entry not found');
    }
  }
  for (const ref of lorebookRefs) {
    if (!state.lorebooks.some((b) => b.id === ref)) {
      throw bad('invalid chat creation', 'lorebook.refs: lorebook not found');
    }
  }
  let greetingIndex = 0;
  if (b.greeting_index !== undefined && b.greeting_index !== null) greetingIndex = b.greeting_index;
  if (greetingIndex < 0 || !Number.isInteger(greetingIndex)) {
    throw bad('invalid chat creation', 'greeting_index must be >= 0');
  }
  if (greetings.length === 0) {
    if (greetingIndex !== 0) throw bad('invalid chat creation', 'greeting_index out of range');
  } else if (greetingIndex >= greetings.length) {
    throw bad('invalid chat creation', 'greeting_index out of range');
  }
  // Absent: the profile's persona; empty: none.
  const personaId = String(b.user_character_id ?? profileValues?.party?.user_character_id ?? '').trim();
  let userName = '';
  if (personaId) {
    const sheet = findCharacter(personaId);
    if (!sheet) throw bad('invalid chat creation', `user_character_id: character not found: ${personaId}`);
    userName = sheet.display_name;
  }
  const now = tick();
  const chatId = allocId('c');
  // The picked library characters join the party, then those of the universe.
  const cardCharacters = universe?.data?.characters ?? [];
  const pickedKeys =
    b.universe_characters ??
    (universe?.data?.characters_default_on === true ? cardCharacters.map((row) => row.key) : []);
  const copies = pickedKeys.length > 0 ? addUniverseCharacters(universe ?? {}, pickedKeys).map((result) => result.id) : [];
  const memberIds = mergeRefs(b.party_character_ids, copies);
  const ownSettings = createSettings(b.settings);
  // Instructions of universe characters go by the library copy from here on.
  const switched = ownSettings['toggles.instructions'];
  if (switched) {
    ownSettings['toggles.instructions'] = Object.fromEntries(
      Object.entries(switched).map(([name, on]) => {
        const at = pickedKeys.findIndex((key) => name.startsWith(`universe:${key}/`));
        return [at < 0 ? name : `${copies[at]}${name.slice(`universe:${pickedKeys[at]}`.length)}`, on];
      }),
    );
  }
  const members = memberIds.map((characterId, index) => {
    const sheet = findCharacter(characterId);
    if (!sheet) throw bad('unknown character reference', characterId);
    return {
      id: String(index + 1),
      name: sheet.display_name,
      character_id: characterId,
      enabled: true,
      present: false,
      trigger_mode: 'normal',
      triggers: [`turn:${b.type === 'party' ? 'any' : 'universe'}:1`, 'keyword:{{self}}'],
      match_turns: 1,
      fuzzy: true,
      word_order: 'any_word',
      cooldown: 0,
      connection_id: '',
      overrides: {},
      created_at: now,
      updated_at: now,
      revision: 1,
    };
  });
  const chat = {
    id: chatId,
    name,
    created_at: now,
    updated_at: now,
    revision: 1,
    settings: {
      values: {
        ...chatSettingDefaults(),
        universe_id: universeId,
        scenario,
        'promptbook.refs': promptbookRefs,
        'lorebook.refs': lorebookRefs,
        greetings,
        greeting_index: greetingIndex,
        'toggles.lorebook': { universe: b.universe_lorebook ?? universe?.data?.lorebook_default_off !== true },
        ...(connectionId ? { connection_id: connectionId } : {}),
        ...ownSettings,
        ...(b.type === 'party' ? { chat_type: 'party' } : {}),
      },
      revision: 1,
      updated_at: now,
    },
    rows: [],
    images: [],
    party: {
      user: { name: userName, character_id: personaId },
      members,
      order: 'roster',
      response_mode: 'parallel',
      universe_reaction: 'off',
      created_at: now,
      updated_at: now,
      revision: 1,
    },
    starred: [],
    entries: [],
    extensionRecords: [],
  };
  if (greetings.length > 0) {
    addChatRow(chat, {
      position: 0,
      role: 'assistant',
      author: universe?.display_name || universe?.name || 'Assistant',
      text: expandGreeting(chat, greetings[greetingIndex], universe),
      origin: 'greeting',
      meta: { phase: 'greeting' },
    });
  }
  state.chats[chatId] = chat;
  return ok({ chat: chatDto(chat) });
};

handlers['chats.get'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  return ok({ chat: chatDto(chat) });
};

handlers['chats.update'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  if (ctx.body.expected_revision !== chat.revision) {
    throw conflict('chat revision conflict', chatDto(chat));
  }
  const name = String(ctx.body.name ?? '').trim();
  if (!name) throw bad('chat name is required', 'name');
  chat.name = name;
  chat.updated_at = tick();
  chat.revision += 1;
  return ok({ chat: chatDto(chat) });
};

handlers['chats.delete'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  if (ctx.body.expected_revision !== chat.revision) {
    throw conflict('chat revision conflict', chatDto(chat));
  }
  throwLiveActionConflict(chat.id);
  delete state.chats[chat.id];
  delete state.media.chat[chat.id];
  removeUiScope(`chat:${chat.id}`);
  cancelChatWork(chat.id);
  return empty();
};

handlers['chats.state'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  return ok(chatStateView(chat, ctx.query.get('limit')));
};

handlers['chats.rows.list'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const before = beforePositionQuery(ctx);
  const limit = limitQuery(ctx, historySettings().older_turns);
  const page = pageRows(chat, before, limit);
  return ok({ rows: page.rows.map(chatRowDto), has_more: page.hasMore });
};

handlers['chats.rows.update'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const row = findRow(chat, chatParamsRow(ctx));
  if (!row) throw notFound('chat row not found');
  throwLiveActionConflict(chat.id);
  if (ctx.body.expected_revision !== row.revision) {
    throw conflict('chat row revision conflict', chatRowDto(row));
  }
  if (row.variants?.length) row.variants[row.variant_index] = ctx.body.text;
  return writeRowText(chat, row, ctx.body.text);
};

function writeRowText(chat, row, text) {
  row.text = text;
  row._summary = '';
  row._compressed_text = '';
  row._compressed_at = 0;
  row._compressed_model = '';
  row.updated_at = tick();
  row.revision += 1;
  touchChat(chat);
  deriveChatRows(chat);
  return ok({ row: chatRowDto(row) });
}

function compressedRow(ctx) {
  const chat = requireChat(ctx.params.id);
  const row = findRow(chat, chatParamsRow(ctx));
  if (!row) throw notFound('chat row not found');
  return row;
}

const compressedDto = (row) => ({ text: row._compressed_text ?? '', model: row._compressed_model ?? '' });

handlers['chats.rows.compressed.get'] = (ctx) => ok(compressedDto(compressedRow(ctx)));

handlers['chats.rows.compressed.set'] = (ctx) => {
  const row = compressedRow(ctx);
  const { text } = ctx.body;
  if (text !== '' && text.length >= row.text.length) {
    throw bad('the compressed text must be shorter than the message', 'text');
  }
  row._compressed_text = text;
  row._compressed_model = text ? 'command' : '';
  row._compressed_at = text ? tick() : 0;
  return ok(compressedDto(row));
};

handlers['chats.rows.hidden'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const row = findRow(chat, chatParamsRow(ctx));
  if (!row) throw notFound('chat row not found');
  throwLiveActionConflict(chat.id);
  if (ctx.body.expected_revision !== row.revision) {
    throw conflict('chat row revision conflict', chatRowDto(row));
  }
  if (row.role === 'system') throw bad('invalid chat row', 'system rows are never part of the prompt');
  const { hidden: before = false, ...meta } = row.meta ?? {};
  if (before !== ctx.body.hidden) {
    row.meta = ctx.body.hidden ? { ...meta, hidden: true } : meta;
    row.updated_at = tick();
    row.revision += 1;
    touchChat(chat);
  }
  return ok({ row: chatRowDto(row) });
};

function changeRowVariant(ctx, change) {
  const chat = requireChat(ctx.params.id);
  const row = findRow(chat, chatParamsRow(ctx));
  if (!row) throw notFound('chat row not found');
  throwLiveActionConflict(chat.id);
  if (ctx.body.expected_revision !== row.revision) {
    throw conflict('chat row revision conflict', chatRowDto(row));
  }
  const later = deriveChatRows(chat);
  if (later.slice(later.findIndex((r) => r.id === row.id) + 1).some(isBoundaryRow)) {
    throw bad('invalid variant', 'another version can be chosen on the last turn only');
  }
  const { index } = ctx.body;
  const variants = row.variants ?? [];
  if (!Number.isInteger(index) || index < 0 || index >= variants.length) {
    throw bad('invalid variant', 'variant index out of range');
  }
  change(row, index);
  const text = row.variants[row.variant_index];
  if (row.variants.length < 2) {
    row.variants = [];
    row.variant_index = 0;
  }
  return writeRowText(chat, row, text);
}

handlers['chats.rows.variants.select'] = (ctx) =>
  changeRowVariant(ctx, (row, index) => {
    row.variant_index = index;
  });

handlers['chats.rows.variants.remove'] = (ctx) =>
  changeRowVariant(ctx, (row, index) => {
    row.variants.splice(index, 1);
    if (row.variant_index > index || row.variant_index >= row.variants.length) {
      row.variant_index -= 1;
    }
  });

function chatParamsRow(ctx) {
  return chatParam(ctx, 'rowID', 'row id');
}

function dropRows(chat, ids) {
  chat.rows = chat.rows.filter((r) => !ids.has(r.id));
  // Their pictures leave the story and stay in the gallery.
  for (const img of chat.images ?? []) {
    if (ids.has(img.anchor_turn_id)) Object.assign(img, { removed: true, anchor_turn_id: null, reply_row_id: '', position: img.position + 1 });
  }
  deriveChatRows(chat);
  touchChat(chat);
}

handlers['chats.rows.delete'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const rowId = chatParamsRow(ctx);
  const sorted = deriveChatRows(chat);
  const idx = sorted.findIndex((r) => r.id === rowId);
  if (idx === -1) throw notFound('chat row not found');
  const row = sorted[idx];
  throwLiveActionConflict(chat.id);
  if (ctx.body.expected_revision !== row.revision) {
    throw conflict('chat row revision conflict', chatRowDto(row));
  }
  let end = idx + 1;
  if (isBoundaryRow(row)) {
    while (end < sorted.length && !isBoundaryRow(sorted[end])) end += 1;
  }
  const deletedIds = new Set(sorted.slice(idx, end).map((r) => r.id));
  dropRows(chat, deletedIds);
  return empty();
};

handlers['chats.rows.deleteRange'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const startId = String(ctx.body.start_row_id ?? '').trim();
  const endId = String(ctx.body.end_row_id ?? '').trim();
  if (!startId || !endId) {
    throw bad('invalid delete range', 'start_row_id and end_row_id are required');
  }
  throwLiveActionConflict(chat.id);
  const sorted = deriveChatRows(chat);
  const startIdx = sorted.findIndex((r) => r.id === startId);
  const endIdx = sorted.findIndex((r) => r.id === endId);
  if (startIdx === -1 || endIdx === -1) throw notFound('chat row not found');
  if (startIdx > endIdx) throw bad('invalid delete range', 'start row follows end row');
  let turnEnd = startIdx + 1;
  while (turnEnd < sorted.length && !isBoundaryRow(sorted[turnEnd])) turnEnd += 1;
  let delEnd = endIdx + 1;
  if (endIdx !== sorted.length - 1) {
    if (endIdx >= turnEnd) {
      throw bad('a range over several turns must end at the last message of the chat', 'end_row_id');
    }
    if (isBoundaryRow(sorted[startIdx])) delEnd = turnEnd;
  }
  const deletedIds = new Set(sorted.slice(startIdx, delEnd).map((r) => r.id));
  dropRows(chat, deletedIds);
  return empty();
};

handlers['chats.rows.move'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const rowId = chatParamsRow(ctx).trim();
  const beforeId = String(ctx.body.before_row_id ?? '').trim();
  const afterId = String(ctx.body.after_row_id ?? '').trim();
  if (!rowId) throw bad('invalid row move', 'row id is required');
  if (!beforeId && !afterId) throw bad('invalid row move', 'before_row_id or after_row_id is required');
  if (beforeId === rowId || afterId === rowId) {
    throw bad('invalid row move', 'neighbors must differ from the moved row');
  }
  if (beforeId && beforeId === afterId) {
    throw bad('invalid row move', 'before and after neighbors must differ');
  }
  throwLiveActionConflict(chat.id);
  const moved = findRow(chat, rowId);
  if (!moved) throw notFound('chat row not found');
  let before = null;
  let after = null;
  if (beforeId) {
    before = findRow(chat, beforeId);
    if (!before) throw notFound('chat row not found');
  }
  if (afterId) {
    after = findRow(chat, afterId);
    if (!after) throw notFound('chat row not found');
  }
  let newPos;
  if (!before) {
    newPos = after.position - 1000;
  } else if (!after) {
    newPos = before.position + 1000;
  } else {
    const beforeLess =
      before.position < after.position ||
      (before.position === after.position && before.id < after.id);
    if (!beforeLess) throw bad('invalid row move', 'before neighbor must precede after neighbor');
    const gap = after.position - before.position;
    if (gap <= 1) throw bad('invalid row move', 'no position gap between neighbors');
    newPos = before.position + Math.floor(gap / 2);
    if (newPos <= before.position || newPos >= after.position) {
      throw bad('invalid row move', 'no position gap between neighbors');
    }
  }
  if (newPos < 0) throw bad('invalid row move', 'computed position must be >= 0');
  const rowConflict = chat.rows.find((r) => r.id !== moved.id && r.position === newPos);
  if (rowConflict) {
    throw new HttpError(409, 'conflict', 'position is occupied', { existing_row: rowConflict.id });
  }
  const imageConflict = (chat.images ?? []).find((img) => img.position === newPos);
  if (imageConflict) {
    throw new HttpError(409, 'conflict', 'position is occupied', { existing_source: 'chat_image' });
  }
  moved.position = newPos;
  moved.updated_at = tick();
  moved.revision += 1;
  touchChat(chat);
  deriveChatRows(chat);
  return ok({ row: chatRowDto(moved) });
};

handlers['chats.branch'] = (ctx) => {
  const source = requireChat(ctx.params.id);
  const name = String(ctx.body.name ?? '').trim();
  if (!name) throw bad('chat name is required', 'name');
  const throughId = String(ctx.body.through_row_id ?? '').trim();
  if (!throughId) throw bad('invalid branch', 'through_row_id is required');
  throwLiveActionConflict(source.id);
  const sorted = deriveChatRows(source);
  const through = sorted.find((r) => r.id === throughId);
  if (!through) throw notFound('chat row not found');
  const now = tick();
  const newId = allocId('c');
  const prefixRows = sorted
    .filter(
      (r) =>
        r.position < through.position ||
        (r.position === through.position && r.id <= through.id),
    )
    .map((r) => cloneJson({ ...chatRowDto(r), _summary: r._summary ?? '', _compressed_text: r._compressed_text ?? '', _compressed_at: r._compressed_at ?? 0, _compressed_model: r._compressed_model ?? '' }));
  const branched = {
    id: newId,
    name,
    created_at: now,
    updated_at: now,
    revision: 1,
    settings: {
      values: cloneJson(source.settings.values),
      revision: 1,
      updated_at: now,
    },
    rows: prefixRows,
    images: [],
    party: cloneJson(source.party),
    starred: cloneJson(source.starred ?? []),
    entries: cloneJson(source.entries),
    extensionRecords: cloneJson(source.extensionRecords ?? []),
  };
  derivChatRowsOn(branched);
  state.chats[newId] = branched;
  return ok({ chat: chatDto(branched) });
};

function derivChatRowsOn(chat) {
  deriveChatRows(chat);
}

handlers['chats.search'] = (ctx) =>
  ok(searchChat(ctx.params.id, ctx.query.get('q'), ctx.query.get('limit'), ctx.query.get('cursor')));

handlers['search.global'] = (ctx) =>
  ok(searchProfile(ctx.query.get('q'), ctx.query.get('limit'), ctx.query.get('cursor')));

handlers['chats.settings.get'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  return ok({ settings: chatSettingsDto(chat) });
};

handlers['chats.settings.update'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const b = ctx.body;
  if (b.expected_revision !== chat.settings.revision) {
    throw conflict('chat settings revision conflict', chatSettingsDto(chat));
  }
  const patch = b.patch ?? {};
  const clear = b.clear ?? [];
  if (!isPlainObject(patch)) throw bad('invalid chat settings', 'patch must be a JSON object');
  if (!Array.isArray(clear)) throw bad('invalid chat settings', 'clear must be an array of strings');
  const normalizedPatch = {};
  for (const [rawKey, value] of Object.entries(patch)) {
    const key = String(rawKey).trim();
    normalizedPatch[key] = parseChatSettingForPatch(key, value);
  }
  const clearSet = new Set();
  for (const rawKey of clear) {
    const key = String(rawKey ?? '').trim();
    if (!CHAT_SETTING_SPECS.has(key)) throw settingsValidationError(key, 'unknown key');
    clearSet.add(key);
  }
  const before = cloneJson(chat.settings.values);
  const next = { ...before };
  for (const [key, value] of Object.entries(normalizedPatch)) {
    if (clearSet.has(key)) continue;
    next[key] = value;
  }
  const defaults = clearSet.size > 0 ? chatSettingDefaults() : {};
  for (const key of clearSet) {
    delete next[key];
    if (key in defaults) next[key] = defaults[key];
  }
  const explicitGreetings =
    Object.prototype.hasOwnProperty.call(normalizedPatch, 'greetings') && !clearSet.has('greetings')
      ? true
      : clearSet.has('greetings');
  const explicitGreetingIndex =
    Object.prototype.hasOwnProperty.call(normalizedPatch, 'greeting_index') && !clearSet.has('greeting_index')
      ? true
      : clearSet.has('greeting_index');
  const scenarioChanged =
    String(before.universe_id ?? '').trim() !== String(next.universe_id ?? '').trim() ||
    String(before.scenario ?? '').trim() !== String(next.scenario ?? '').trim();
  if (scenarioChanged && !explicitGreetings) {
    const universe = state.universes.find((u) => u.id === String(next.universe_id ?? '').trim());
    const sc = (universe?.data?.scenarios ?? []).find((s) => s.name === String(next.scenario ?? '').trim());
    next.greetings = Array.isArray(sc?.greetings) ? [...sc.greetings] : [];
    if (!explicitGreetingIndex) next.greeting_index = 0;
  }
  validateChatSettingsResultForChat(next);
  const greetingAffecting = ['greetings', 'greeting_index', 'universe_id', 'scenario'].some(
    (key) =>
      Object.prototype.hasOwnProperty.call(normalizedPatch, key) ||
      clearSet.has(key) ||
      stableStringify(before[key]) !== stableStringify(next[key]),
  );
  if (greetingAffecting) throwLiveActionConflict(chat.id);
  const greetings = Array.isArray(next.greetings) ? next.greetings : [];
  const idx = Number.isInteger(next.greeting_index) ? next.greeting_index : 0;
  const sorted = deriveChatRows(chat);
  const greetingRows = sorted.filter((r) => r.origin === 'greeting');
  const newestGreeting = greetingRows.length > 0 ? greetingRows[greetingRows.length - 1] : null;
  const tail = sorted.length > 0 ? sorted[sorted.length - 1] : null;
  const hasStory = sorted.some((r) => r.origin !== 'greeting');
  const now = tick();
  const greetingsChanged =
    stableStringify(before.greetings ?? []) !== stableStringify(greetings) ||
    (before.greeting_index ?? 0) !== idx;
  if (greetings.length > 0 && (scenarioChanged || greetingsChanged)) {
    const universe = state.universes.find((u) => u.id === String(next.universe_id ?? '').trim());
    const author = universe?.display_name || universe?.name || 'Assistant';
    const opener = expandGreeting(chat, greetings[idx] ?? greetings[0] ?? '', universe);
    if (scenarioChanged) {
      if (!hasStory) {
        if (newestGreeting) {
          newestGreeting.text = opener;
          newestGreeting.updated_at = now;
          newestGreeting.revision += 1;
        } else {
          addChatRow(chat, {
            position: nextFreePosition(chat),
            role: 'assistant',
            author,
            text: opener,
            origin: 'greeting',
            meta: { phase: 'greeting' },
          });
        }
      } else if (tail && tail.origin === 'greeting') {
        tail.text = opener;
        tail.updated_at = now;
        tail.revision += 1;
      } else {
        addChatRow(chat, {
          position: nextFreePosition(chat),
          role: 'assistant',
          author,
          text: opener,
          origin: 'greeting',
          meta: { phase: 'greeting' },
        });
      }
    } else if (newestGreeting) {
      newestGreeting.text = opener;
      newestGreeting.updated_at = now;
      newestGreeting.revision += 1;
    } else {
      addChatRow(chat, {
        position: nextFreePosition(chat),
        role: 'assistant',
        author,
        text: opener,
        origin: 'greeting',
        meta: { phase: 'greeting' },
      });
    }
    deriveChatRows(chat);
  }
  chat.settings.values = next;
  chat.settings.revision += 1;
  chat.settings.updated_at = tick();
  touchChat(chat);
  return ok({ settings: chatSettingsDto(chat) });
};

// --- Chat lorebook ------------------------------------------------------------

handlers['chats.lorebook.get'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  return ok({ entries: sortedChatEntries(chat).map(chatLorebookEntryDto), size: bookSize(chat.entries) });
};

handlers['chats.lorebook.entries.create'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const key = String(ctx.body.key ?? '').trim();
  if (!key) throw bad('chat lorebook entry key is required', 'key');
  const entry = addChatEntry(chat, {
    key,
    position: ctx.body.position,
    character_id: String(ctx.body.character_id ?? '').trim(),
    spec: validateLoreSpec(key, ctx.body.spec),
  });
  return ok({ entry: chatLorebookEntryDto(entry), size: bookSize(chat.entries) });
};

function chatEntryFor(ctx, chat) {
  const current = chat.entries.find((e) => e.id === ctx.params.entryID);
  if (!current) throw notFound('chat lorebook entry not found');
  if (ctx.body.expected_revision !== current.revision) {
    throw conflict('chat lorebook entry revision conflict', chatLorebookEntryDto(current));
  }
  return current;
}

handlers['chats.lorebook.entries.update'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const current = chatEntryFor(ctx, chat);
  const key = String(ctx.body.key ?? '').trim();
  if (!key) throw bad('chat lorebook entry key is required', 'key');
  const other = chat.entries.find((e) => e.id !== current.id && e.key === key);
  if (other) throw conflict(`chat lorebook entry "${key}" already exists`, chatLorebookEntryDto(other));
  const spec = validateLoreSpec(key, ctx.body.spec);
  current.key = key;
  current.position = ctx.body.position;
  current.character_id = String(ctx.body.character_id ?? '').trim();
  current.spec = spec;
  current.updated_at = tick();
  current.revision += 1;
  // keep chat-scope starred entries enabled in sync with the entry spec
  const enabled = spec.enabled !== false;
  for (const note of chat.starred ?? []) {
    if (note.book_scope === 'chat' && note.entry_id === current.id) {
      note.enabled = enabled;
      note.updated_at = current.updated_at;
      note.revision += 1;
    }
  }
  return ok({ entry: chatLorebookEntryDto(current), size: bookSize(chat.entries) });
};

handlers['chats.lorebook.entries.delete'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const current = chatEntryFor(ctx, chat);
  chat.entries = chat.entries.filter((e) => e !== current);
  return ok({ size: bookSize(chat.entries) });
};

// --- Starred entries ------------------------------------------------------------

/** Like the server: the indent of the first of several lines stays. */
function trimText(raw) {
  const text = String(raw).trimEnd();
  if (!text.trim().includes('\n')) return text.trim();
  const start = text.length - text.trimStart().length;
  return text.slice(text.lastIndexOf('\n', start - 1) + 1);
}

/** Notes come after normal lore, in steps of 100. */
function nextNotePriority(chat) {
  const last = (chat.starred ?? [])
    .filter((note) => note.book_scope === 'chat')
    .map((note) => chat.entries.find((entry) => entry.id === note.entry_id)?.spec.priority ?? 0);
  return Math.max(2000, 100 + Math.max(0, ...last));
}

handlers['chats.starred.list'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  return ok({ notes: sortedStarred(chat).map((n) => deriveStarred(chat, n)) });
};

handlers['chats.starred.create'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const b = ctx.body;
  if (b.position !== undefined && b.position !== null && b.position < 0) {
    throw bad('invalid starred entry', 'position must be >= 0');
  }
  const enabled =
    b.enabled !== undefined && b.enabled !== null ? b.enabled : true;
  const entryId = String(b.entry_id ?? '').trim();
  const scope = String(b.book_scope ?? '').trim();
  const bookId = scope === 'profile' || scope === 'character' ? String(b.lorebook_id ?? '').trim() : '';
  if (entryId === '') {
    const noteId = String(b.id ?? '').trim();
    if (noteId && !/^[A-Za-z0-9-]{8,64}$/.test(noteId)) {
      throw bad('invalid quick note', 'id must be 8 to 64 letters, digits or dashes');
    }
    const sent = (chat.starred ?? []).find((n) => n.id === noteId);
    if (sent) throw conflict('starred entry already exists', deriveStarred(chat, sent));
    let title = String(b.title ?? '').trim();
    const unnamed = !title;
    const text = trimText(b.text ?? '');
    if (!text) throw bad('invalid quick note', 'text is required');
    if (unnamed) title = 'Note';
    for (let n = 2; unnamed && chat.entries.some((e) => e.key === title); n++) title = `Note ${n}`;
    const entry = addChatEntry(chat, {
      key: title,
      character_id: String(b.character_id ?? '').trim(),
      spec: { enabled, description: text, transient: true, ignore_budget: true, on_turn_count: 1, priority: nextNotePriority(chat) },
    });
    const now = entry.created_at;
    const note = {
      id: noteId || allocId('sn'),
      entry_id: entry.id,
      lorebook_id: '',
      book_scope: 'chat',
      position: b.position !== undefined && b.position !== null ? b.position : nextStarredPosition(chat),
      enabled,
      comment: b.comment ?? '',
      title,
      text,
      created_at: now,
      updated_at: now,
      revision: 1,
    };
    if (!Array.isArray(chat.starred)) chat.starred = [];
    chat.starred.push(note);
    return ok({ note: deriveStarred(chat, note) });
  }
  if (!['chat', 'profile', 'universe', 'character'].includes(scope)) {
    throw bad('invalid starred entry', 'book_scope must be chat, profile, universe or character');
  }
  if ((scope === 'profile' || scope === 'character') && !bookId) throw bad('invalid starred entry', 'lorebook_id is required');
  let title = '';
  let text = '';
  if (scope === 'universe' || scope === 'character') title = entryId;
  else {
    const entry = (scope === 'chat' ? chat.entries : (state.lorebookEntries[bookId] ?? [])).find((e) => e.id === entryId);
    if (!entry) throw bad('invalid starred entry', 'entry not found');
    title = entry.key;
    text = typeof entry.spec?.description === 'string' ? entry.spec.description : '';
  }
  const dup = (chat.starred ?? []).find(
    (n) => n.book_scope === scope && n.lorebook_id === bookId && n.entry_id === entryId,
  );
  if (dup) throw conflict('starred entry already exists', deriveStarred(chat, dup));
  const now = tick();
  const note = {
    id: allocId('sn'),
    entry_id: entryId,
    lorebook_id: bookId,
    book_scope: scope,
    position: b.position !== undefined && b.position !== null ? b.position : nextStarredPosition(chat),
    enabled,
    comment: b.comment ?? '',
    title,
    text,
    created_at: now,
    updated_at: now,
    revision: 1,
  };
  (chat.starred ??= []).push(note);
  return ok({ note: deriveStarred(chat, note) });
};

handlers['chats.starred.update'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const note = (chat.starred ?? []).find((n) => n.id === ctx.params.noteID);
  if (!note) throw notFound('starred entry not found');
  const derivedCurrent = deriveStarred(chat, note);
  if (ctx.body.expected_revision !== note.revision) {
    throw conflict('starred entry revision conflict', derivedCurrent);
  }
  if (derivedCurrent.missing) {
    throw bad('invalid starred entry', 'missing starred entry is remove-only');
  }
  const b = ctx.body;
  if (b.position !== undefined && b.position !== null && b.position < 0) {
    throw bad('invalid starred entry', 'position must be >= 0');
  }
  const titlePatch = b.title !== undefined && b.title !== null ? b.title : null;
  const textPatch = b.text !== undefined && b.text !== null ? b.text : null;
  if ((titlePatch !== null || textPatch !== null) && note.book_scope !== 'chat') {
    throw bad('invalid starred entry', 'title/text can only be patched for chat-scope notes');
  }
  const now = tick();
  if (note.book_scope === 'chat') {
    const entry = chat.entries.find((e) => e.id === note.entry_id);
    if (!entry) throw notFound('chat lorebook entry not found');
    let entryChanged = false;
    if (titlePatch !== null) {
      const newTitle = titlePatch.trim();
      if (!newTitle) throw bad('invalid starred entry', 'title must not be blank');
      if (newTitle !== entry.key) {
        const dup = chat.entries.find((e) => e.id !== entry.id && e.key === newTitle);
        if (dup) throw conflict(`chat lorebook entry "${newTitle}" already exists`, chatLorebookEntryDto(dup));
        entry.key = newTitle;
        entryChanged = true;
      }
    }
    if (textPatch !== null) {
      const newText = trimText(textPatch);
      if (!newText) throw bad('invalid starred entry', 'text must not be blank');
      const spec = cloneJson(entry.spec);
      spec.description = newText;
      entry.spec = validateLoreSpec(entry.key, spec);
      entryChanged = true;
    }
    if (b.enabled !== undefined && b.enabled !== null) {
      const spec = cloneJson(entry.spec);
      spec.enabled = b.enabled;
      entry.spec = validateLoreSpec(entry.key, spec);
      entryChanged = true;
    }
    if (entryChanged) {
      entry.updated_at = now;
      entry.revision += 1;
    }
  }
  if (b.comment !== undefined && b.comment !== null) note.comment = String(b.comment);
  if (b.position !== undefined && b.position !== null) note.position = b.position;
  if (b.enabled !== undefined && b.enabled !== null) note.enabled = b.enabled;
  note.updated_at = now;
  note.revision += 1;
  return ok({ note: deriveStarred(chat, note) });
};

handlers['chats.starred.delete'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const note = (chat.starred ?? []).find((n) => n.id === ctx.params.noteID);
  if (!note) throw notFound('starred entry not found');
  if (ctx.body.expected_revision !== note.revision) {
    throw conflict('starred entry revision conflict', deriveStarred(chat, note));
  }
  if (ctx.body.with_entry) {
    if (note.book_scope !== 'chat') throw bad('invalid starred entry', 'only an entry of the chat can be deleted with its note');
    chat.entries = chat.entries.filter((e) => e.id !== note.entry_id);
  }
  chat.starred = chat.starred.filter((n) => n.id !== note.id);
  return empty();
};

handlers['chats.starred.reorder'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const ids = ctx.body.ids ?? [];
  const seen = new Set();
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (!id) throw bad('invalid starred reorder', 'note id must not be blank');
    if (seen.has(id)) throw bad('invalid starred reorder', `duplicate note id: ${id}`);
    seen.add(id);
  }
  const notes = sortedStarred(chat);
  const byId = new Map(notes.map((n) => [n.id, n]));
  for (const id of seen) {
    if (!byId.has(id)) throw bad('invalid starred reorder', `unknown note id: ${id}`);
  }
  const ordered = [];
  const placed = new Set();
  for (const raw of ids) {
    const id = String(raw).trim();
    ordered.push(byId.get(id));
    placed.add(id);
  }
  for (const note of notes) if (!placed.has(note.id)) ordered.push(note);
  const now = tick();
  ordered.forEach((note, index) => {
    if (note.position !== index) {
      note.position = index;
      note.updated_at = now;
      note.revision += 1;
    }
  });
  ordered.sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ok({ notes: ordered.map((n) => deriveStarred(chat, n)) });
};

// --- Chat party / extensions / images ----------------------------------------

handlers['chats.party.get'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  return ok({ party: partyDto(chat) });
};

// Named by the user, then whoever waited longest; the server weighs more.
handlers['chats.party.next'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const values = chat.settings.values;
  if (values.chat_type !== 'party') throw bad('only a party chat picks its next speaker', 'chat');
  const rows = deriveChatRows(chat);
  const newest = rows.at(-1);
  if (!newest) throw bad('nothing to answer yet', 'chat');
  const passed = ctx.body.passed ?? {};
  const members = values['party.enabled'] === false ? [] : chat.party.members.filter((member) => member.enabled && (member.trigger_mode === 'sticky' ? member.present : member.triggers.length > 0));
  const waited = (index) => rows.length - 1 - index;
  const last = (member) => rows.findLastIndex((row) => row.member_id === member.id);
  const line = members
    .filter((member) => passed[member.id] !== newest.id && waited(last(member)) > 0)
    .sort((a, b) => last(a) - last(b))
    .map((member) => ({ member_id: member.id, reason: 'waited', waited: waited(last(member)) }));
  if (newest.role === 'user') {
    const named = line.findIndex((one) => {
      const name = members.find((member) => member.id === one.member_id).name.split(' ')[0].toLowerCase();
      return newest.text.toLowerCase().includes(name);
    });
    if (named >= 0) line.unshift({ ...line.splice(named, 1)[0], reason: 'named_by_user' });
  }
  const sinceWorld = waited(rows.findLastIndex((row) => row.origin === 'universe'));
  const [, basis, count] = /^turn:(\w+):(\d+)$/.exec(values['party.chat.world_triggers']?.[0] ?? 'turn:party:1') ?? [];
  const every = Number(count) * (basis === 'party' ? Math.max(2, members.length) : 1);
  if (values['party.chat.world'] === true && sinceWorld >= every && passed.world !== newest.id) {
    line.unshift({ member_id: 'world', reason: 'triggered', waited: sinceWorld });
  }
  const next = line[0]?.member_id ?? '';
  const name = members.find((member) => member.id === next)?.name ?? '';
  return ok({ after_row_id: newest.id, member_id: next, name, line });
};

handlers['chats.party.rename'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  if (ctx.body.expected_revision !== chat.party.revision) throw conflict('party revision conflict', partyDto(chat));
  const member = chat.party.members.find((m) => m.id === ctx.params.memberID);
  if (!member) throw notFound('party member not found');
  const to = String(ctx.body.name ?? '').trim();
  if (!to) throw bad('invalid party member update', 'name is required');
  const from = member.name;
  member.name = to;
  chat.party.revision += 1;
  const rows = deriveChatRows(chat);
  if (ctx.body.tell && rows.length > 0) {
    const last = rows.at(-1);
    const lines = (last.meta?.renames ?? []).filter((line) => line.member_id !== member.id);
    last.meta = { ...last.meta, renames: [...lines, { member_id: member.id, from, to }] };
    last.revision += 1;
  } else {
    for (const row of rows) {
      if (row.member_id !== member.id || row.author !== from) continue;
      row.author = to;
      row.revision += 1;
    }
  }
  touchChat(chat);
  return ok({ party: partyDto(chat) });
};

handlers['chats.rows.renames.delete'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const rows = deriveChatRows(chat);
  const at = rows.findIndex((row) => row.id === chatParamsRow(ctx));
  const line = rows[at]?.meta?.renames?.find((one) => one.member_id === ctx.params.memberID);
  if (!line) throw notFound('the line about the new name is no longer there');
  rows[at].meta = { ...rows[at].meta, renames: rows[at].meta.renames.filter((one) => one !== line) };
  rows[at].revision += 1;
  for (const row of rows.slice(at + 1)) {
    if (row.member_id === line.member_id && row.author === line.to) row.author = line.from;
  }
  const member = chat.party.members.find((m) => m.id === line.member_id);
  if (member) member.name = line.from;
  chat.party.revision += 1;
  touchChat(chat);
  return ok({ row: chatRowDto(rows[at]) });
};

const PARTY_ORDERS = new Set(['roster', 'random']);
const PARTY_FALLBACKS = new Set(['none', 'longest_waiting']);
const PARTY_RESPONSE_MODES = new Set(['parallel', 'sequential', 'grouped']);
const PARTY_UNIVERSE_REACTIONS = new Set(['off', 'user', 'grouped', 'individual']);
const PARTY_TRIGGER_MODES = new Set(['normal', 'sticky']);
const PARTY_OVERRIDE_KEYS = new Set(['response_connection_id', 'generation_connection_id', 'instruction_append']);

function partyConnectionOrThrow(id, label) {
  const ref = String(id ?? '').trim();
  if (!ref) return '';
  const conn = state.connections.find((c) => c.id === ref);
  if (!conn) throw bad('invalid party', `${label}: connection not found`);
  if (conn.type !== 'chat') throw bad('invalid party', `${label}: must reference a chat connection`);
  return ref;
}

function validatePartyTriggerToken(token, label) {
  if (typeof token !== 'string') throw bad('invalid party', `${label}: trigger must be a string`);
  const text = token.trim();
  if (!text) throw bad('invalid party', `${label}: trigger must not be blank`);
  const colon = text.indexOf(':');
  if (colon === -1) throw bad('invalid party', `${label}: unknown trigger "${text}"`);
  const prefix = text.slice(0, colon);
  const rest = text.slice(colon + 1);
  if (prefix === 'keyword') {
    if (!rest.split(',').some((part) => part.trim() !== '')) throw bad('invalid party', `${label}: keyword trigger requires a keyword`);
    return text;
  }
  if (prefix === 'turn') {
    const parts = rest.split(':');
    if (parts.length !== 2 || !['universe', 'round', 'any'].includes(parts[0])) {
      throw bad('invalid party', `${label}: invalid turn trigger "${text}"`);
    }
    if (!/^\d+$/.test(parts[1]) || Number.parseInt(parts[1], 10) < 1) {
      throw bad('invalid party', `${label}: invalid turn interval "${text}"`);
    }
    return text;
  }
  if (prefix === 'probability') {
    const n = Number(rest);
    if (rest.trim() === '' || !Number.isFinite(n) || n < 0 || n > 1) {
      throw bad('invalid party', `${label}: probability trigger must be 0..1`);
    }
    return text;
  }
  throw bad('invalid party', `${label}: unknown trigger prefix "${prefix}"`);
}

handlers['chats.party.put'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  if (ctx.body.expected_revision !== chat.party.revision) {
    throw conflict('party revision conflict', partyDto(chat));
  }
  const b = ctx.body;
  const order = String(b.order ?? '').trim();
  const fallback = String(b.fallback ?? '').trim() || 'none';
  const responseMode = String(b.response_mode ?? '').trim();
  const universeReaction = String(b.universe_reaction ?? '').trim();
  if (!PARTY_ORDERS.has(order)) throw bad('invalid party', 'order must be roster or random');
  if (!PARTY_FALLBACKS.has(fallback)) throw bad('invalid party', 'fallback must be none or longest_waiting');
  if (!PARTY_RESPONSE_MODES.has(responseMode)) {
    throw bad('invalid party', 'response_mode must be parallel, sequential, or grouped');
  }
  if (!PARTY_UNIVERSE_REACTIONS.has(universeReaction)) {
    throw bad('invalid party', 'universe_reaction must be off, user, grouped, or individual');
  }
  const now = tick();
  const existingById = new Map((chat.party.members ?? []).map((m) => [m.id, m]));
  chat.partyIds = [...new Set([...(chat.partyIds ?? []), ...existingById.keys()])];
  const submittedIds = new Set();
  let userName = String(b.user?.name ?? '').trim();
  const userCharacterId = String(b.user?.character_id ?? '').trim();
  if (userCharacterId) {
    const sheet = findCharacter(userCharacterId);
    if (!sheet) throw bad('invalid party', 'user character not found');
    if (!userName) userName = sheet.display_name;
  }
  const members = (b.members ?? []).map((m, index) => {
    const memberId = String(m.id ?? '').trim();
    let prev = null;
    if (memberId) {
      prev = existingById.get(memberId) ?? null;
      // A member taken out comes back under the id it had, as on the server.
      if (!prev && !(chat.partyIds ?? []).includes(memberId)) throw bad('invalid party', `unknown party member id "${memberId}"`);
    }
    let id = memberId;
    if (!id) {
      do {
        id = allocId('pm');
      } while (existingById.has(id) || submittedIds.has(id));
    }
    if (submittedIds.has(id)) throw bad('invalid party', `duplicate party member id "${id}"`);
    submittedIds.add(id);
    const characterId = String(m.character_id ?? '').trim();
    let name = String(m.name ?? '').trim();
    if (characterId) {
      const sheet = findCharacter(characterId);
      if (!sheet) throw bad('invalid party', `member[${index}]: character not found`);
      if (!name) name = sheet.display_name;
    }
    // Only a rename gives the same member another name.
    if (prev?.name && prev.character_id === characterId) name = prev.name;
    const connectionId = partyConnectionOrThrow(m.connection_id, `member[${index}].connection_id`);
    const triggerModeRaw = String(m.trigger_mode ?? '').trim();
    const triggerMode = triggerModeRaw === '' ? 'normal' : triggerModeRaw;
    if (!PARTY_TRIGGER_MODES.has(triggerMode)) {
      throw bad('invalid party', `member[${index}]: trigger_mode must be normal or sticky`);
    }
    const triggers = (Array.isArray(m.triggers) ? m.triggers : []).map((token, j) =>
      validatePartyTriggerToken(token, `member[${index}].triggers[${j}]`),
    );
    const overrides = {};
    for (const [rawKey, value] of Object.entries(m.overrides ?? {})) {
      const key = String(rawKey).trim();
      if (!PARTY_OVERRIDE_KEYS.has(key)) throw bad('invalid party', `member[${index}]: unknown override "${key}"`);
      if (typeof value !== 'string') throw bad('invalid party', `member[${index}]: override "${key}" must be a string`);
      if (key === 'response_connection_id' || key === 'generation_connection_id') {
        overrides[key] = partyConnectionOrThrow(value, `member[${index}].overrides.${key}`);
      } else {
        overrides[key] = value.trim();
      }
    }
    return {
      id,
      name,
      character_id: characterId,
      enabled: m.enabled !== undefined && m.enabled !== null ? m.enabled : prev?.enabled ?? true,
      present: m.present !== undefined && m.present !== null ? m.present : prev?.present ?? false,
      trigger_mode: triggerMode,
      triggers,
      match_turns: m.match_turns ?? prev?.match_turns ?? 1,
      fuzzy: m.fuzzy ?? prev?.fuzzy ?? true,
      word_order: m.word_order ?? prev?.word_order ?? 'any_word',
      cooldown: m.cooldown ?? prev?.cooldown ?? 0,
      connection_id: connectionId,
      overrides,
      created_at: prev?.created_at ?? now,
      updated_at: now,
      revision: prev ? (prev.revision ?? 1) + 1 : 1,
    };
  });
  chat.party = {
    user: { name: userName, character_id: userCharacterId },
    members,
    fallback,
    order,
    response_mode: responseMode,
    universe_reaction: universeReaction,
    created_at: chat.party.created_at ?? now,
    updated_at: now,
    revision: chat.party.revision + 1,
  };
  touchChat(chat);
  return ok({ party: partyDto(chat) });
};

function expressionSpeakers(chat) {
  const speaker = (memberId, kind, id) => ({
    member_id: memberId,
    entity_kind: kind,
    entity_id: id,
    pictures: (state.media[kind][id] ?? []).flatMap((asset) =>
      asset.tags
        .filter((tag) => /^expression:\S/i.test(tag))
        .map((tag) => ({
          name: tag.slice('expression:'.length).trim().toLowerCase().replace(/\s+/g, '_'),
          media_id: asset.id,
        })),
    ),
  });
  const out = [];
  const universeId = chat.settings?.values?.universe_id;
  if (universeId && entityExists('universe', universeId)) out.push(speaker('', 'universe', universeId));
  for (const member of chat.party.members ?? []) {
    if (member.character_id && entityExists('character', member.character_id)) {
      out.push(speaker(member.id, 'character', member.character_id));
    }
  }
  return out;
}

handlers['chats.expressions.list'] = (ctx) => ok({ speakers: expressionSpeakers(requireChat(ctx.params.id)), chosen: [], random: false, background: shownBackground(requireChat(ctx.params.id)) });

function cardPictures(chat) {
  const id = chat.settings?.values?.universe_id;
  return (state.media.universe[id] ?? []).map((asset) => ({ entity_kind: 'universe', entity_id: id, media_id: asset.id, tags: asset.tags }));
}

function shownBackground(chat) {
  for (const row of [...chat.rows].reverse()) {
    const shown = row.meta?.background;
    if (!shown) continue;
    const found = cardPictures(chat).find((picture) => picture.media_id === shown.picture);
    if (!found) return null;
    const { tags: _tags, ...picture } = found;
    return { row_id: row.id, name: shown.picture, opacity: shown.opacity, fit: shown.fit, ...picture };
  }
  return null;
}

/** `/background` and `/scene`; the mock makes no pictures, it only finds them. */
function executeBackgroundCommand(chat, args) {
  const words = [];
  const next = {};
  for (const word of args) {
    const [key, value] = word.split('=');
    if (key === 'opacity') next.opacity = Number(value);
    else if (key === 'fit') next.fit = value;
    else if (key !== 'pick' && key !== 'turn') words.push(word);
  }
  const tags = words.join(' ').toLowerCase().split(',').map((tag) => tag.trim()).filter(Boolean);
  const row = [...chat.rows].reverse().find((r) => r.role === 'assistant');
  if (!row) throw notFound('reply not found');
  if (tags.length === 0) throw bad('invalid /background command', 'usage: /background <picture id or tags> | none');
  const found = cardPictures(chat).find((p) => tags.every((tag) => p.media_id === tag || p.tags.includes(tag)));
  if (tags[0] !== 'none' && !found) throw bad('no picture found', `no picture has this id or these tags: ${tags.join(', ')}`);
  const background = { ...next, picture: found?.media_id ?? '' };
  row.meta = { ...row.meta, background };
  row.updated_at = tick();
  row.revision += 1;
  touchChat(chat);
  return chatCommandResult('row_change', 'background set', { row_id: row.id, background });
}

function executeExpressionCommand(chat, args) {
  const turn = args[0]?.startsWith('turn=') ? args[0].slice('turn='.length) : '';
  const name = args.slice(turn ? 1 : 0).join('_').toLowerCase();
  if (!name) throw bad('invalid /expression command', 'usage: /expression [turn=<id>] <name>|none');
  const row = [...chat.rows].reverse().find((r) => r.role === 'assistant' && (!turn || r.id === turn));
  if (!row) throw notFound('reply not found');
  const memberId = row.origin === 'party' ? row.member_id : '';
  const speaker = expressionSpeakers(chat).find((s) => s.member_id === memberId);
  if (name !== 'none' && !speaker?.pictures.some((p) => p.name === name)) {
    throw bad(`unknown expression "${name}"`, "the speaker's gallery has no picture tagged expression:<name>");
  }
  const { expression: _old, ...meta } = row.meta ?? {};
  row.meta = name === 'none' ? meta : { ...meta, expression: name };
  row.updated_at = tick();
  row.revision += 1;
  touchChat(chat);
  return chatCommandResult('row_change', 'expression set', {
    row_id: row.id,
    expression: name === 'none' ? '' : name,
  });
}

function executeChoicesCommand(chat, argText) {
  const [, turn = '', text] = /^(?:turn=(\S+)\s*)?([\s\S]*)$/.exec(argText.trim());
  const row = [...chat.rows].reverse().find((r) => r.role === 'assistant' && (!turn || r.id === turn));
  if (!row) throw notFound('reply not found');
  const choices = text === 'none' ? [] : text.split(text.includes('\n') ? '\n' : '|').map((c) => c.trim()).filter(Boolean);
  if (text !== 'none' && choices.length === 0) throw bad('invalid /choices command', 'usage: /choices <choice> | <choice>');
  const { choices: _old, ...meta } = row.meta ?? {};
  row.meta = choices.length > 0 ? { ...meta, choices } : meta;
  row.updated_at = tick();
  row.revision += 1;
  touchChat(chat);
  return chatCommandResult('row_change', 'choices set', { row_id: row.id, choices });
}

/** The pictures that image fields name; the mock looks in the card's gallery only. */
function extensionPictures(definitions, records, universeId) {
  const gallery = state.media.universe[universeId] ?? [];
  const words = (name) => name.toLowerCase().split(',').map((word) => word.trim()).filter(Boolean);
  return records.flatMap((record) => {
    const fields = definitions.find((def) => def.ext_uid === record.ext_uid)?.namespaces
      ?.find((ns) => ns.name === record.namespace)?.fields ?? [];
    const names = fields.filter((field) => field.type === 'image' || field.type === 'images')
      .flatMap((field) => record.value?.[field.name] ?? []);
    return [...new Set(names)].flatMap((name) => {
      const asset = gallery.find((item) => words(name).length > 0 && words(name).every((word) =>
        item.short_id === word || item.tags.some((tag) => tag.toLowerCase() === word)));
      return asset
        ? [{ ext_uid: record.ext_uid, namespace: record.namespace, entry: record.entry, name,
          entity_kind: 'universe', entity_id: universeId, media_id: asset.id }]
        : [];
    });
  });
}

handlers['chats.extensions.list'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const definitions = extensionDefinitionsForChat(chat);
  const records = [...(chat.extensionRecords ?? [])]
    .sort(
      (a, b) =>
        (a.ext_uid < b.ext_uid ? -1 : a.ext_uid > b.ext_uid ? 1 : 0) ||
        (a.namespace < b.namespace ? -1 : a.namespace > b.namespace ? 1 : 0) ||
        (a.entry < b.entry ? -1 : a.entry > b.entry ? 1 : 0),
    )
    .map(extensionRecordDto);
  return ok({ definitions: cloneJson(definitions), records, layouts: [], owners: [], pictures: extensionPictures(definitions, records, chat.settings?.values?.universe_id) });
};

/** The mock reads no layouts, so a display with one shows as a plain list. */
handlers['extensions.preview'] = (ctx) => {
  const definition = ctx.body.definition;
  const error = validateExtensionDefinitions([definition]);
  if (error) throw bad('invalid extension definition', error);
  const records = Object.entries(definition.init ?? {}).flatMap(([namespace, entries]) =>
    Object.entries(entries).map(([entry, value]) => extensionRecordDto({
      ext_uid: definition.ext_uid, namespace, entry, value, revision: 1, created_at: 0, updated_at: 0,
    })),
  );
  return ok({ definitions: [cloneJson(definition)], records, layouts: [], owners: [], pictures: extensionPictures([definition], records, ctx.body.universe_id) });
};

handlers['chats.images.list'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const before = beforePositionQuery(ctx);
  const limitRaw = limitQueryOrNull(ctx, historySettings().older_images);
  const page = pageImages(chat, before, limitRaw);
  const out = { images: page.images.map(chatImageDto), has_more: page.hasMore };
  if (page.nextBefore > 0) out.next_before_position = page.nextBefore;
  return ok(out);
};

function limitQueryOrNull(ctx, def) {
  const raw = ctx.query.get('limit');
  if (raw === null || raw === undefined || String(raw).trim() === '') return Math.min(200, Math.max(1, def));
  if (!/^\d+$/.test(String(raw).trim())) {
    throw bad('invalid limit', 'limit must be a non-negative integer');
  }
  const n = Number.parseInt(String(raw).trim(), 10);
  if (n <= 0) return Math.min(200, Math.max(1, def));
  return Math.min(n, 200);
}

handlers['chats.images.bytes'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const image = (chat.images ?? []).find((img) => img.id === ctx.params.imageID);
  if (!image) throw notFound('image not found');
  if (image.status !== 'ready' || !image._bytes) {
    throw conflict('image bytes are not ready');
  }
  sendBytes(ctx.res, 200, ctx.reqId, image._bytes, image.mime || 'image/png', {
    'Cache-Control': 'private, max-age=3600',
  });
  return undefined;
};

handlers['speech.previews.bytes'] = (ctx) => {
  const preview = findSpeechPreview(ctx.params.audioID);
  if (!preview) throw notFound('voice preview not found');
  sendBytes(ctx.res, 200, ctx.reqId, makeSilentWav(), preview.mime, { 'Cache-Control': 'no-store' });
};

handlers['chats.audio.bytes'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const audio = (chat._audio ?? []).find((item) => item.id === ctx.params.audioID);
  if (!audio || !findRow(chat, audio.row_id)) throw notFound('audio not found');
  sendBytes(ctx.res, 200, ctx.reqId, makeSilentWav(), audio.mime, { 'Cache-Control': 'private, max-age=3600' });
  return undefined;
};

// --- Public picture links -------------------------------------------------

function publicLinksAllowed() {
  return getPath(applicationConfigValues(state.systemConfig.values), 'sharing.public_links') === true;
}

/** The picture a link names, or null. Its bytes object is the picture's identity. */
function linkedPicture({ kind, owner_id, media_id }) {
  const from = kind === 'chat'
    ? state.chats[owner_id]?.images
    : entityExists(kind, owner_id) && state.media[kind][owner_id];
  const picture = (from || []).find((p) => p.id === media_id);
  return picture?._bytes ? picture : null;
}

const publicLinkLives = (link) =>
  (link.dto.expires_at === 0 || link.dto.expires_at > Date.now()) && linkedPicture(link.dto)?._bytes === link.bytes;

handlers['profile.vectors'] = () =>
  ok({ allowed: false, source: 'companion', ready: false, reason: 'The administrator has not allowed matching by meaning.' });

handlers['publicLinks.list'] = (ctx) => {
  state.publicLinks = state.publicLinks.filter(publicLinkLives);
  const own = state.publicLinks.filter((l) => l.account_id === ctx.auth.account.id);
  return ok({ allowed: publicLinksAllowed(), links: own.map((l) => ({ ...l.dto })).reverse() });
};

handlers['publicLinks.create'] = (ctx) => {
  if (!publicLinksAllowed()) throw forbidden('public links are turned off on this server');
  const { kind, owner_id, media_id, expires_at = 0 } = ctx.body;
  if (!['chat', 'character', 'universe'].includes(kind)) {
    throw bad('invalid kind', 'kind must be chat, character, or universe');
  }
  const picture = linkedPicture(ctx.body);
  if (!picture) throw notFound('picture not found');
  if (expires_at !== 0 && expires_at <= Date.now()) {
    throw bad('invalid expires_at', 'expires_at must be in the future, or 0 for no end');
  }
  const token = randomBytes(32).toString('base64url');
  const dto = { id: randomBytes(16).toString('hex'), kind, owner_id, media_id, created_at: Date.now(), expires_at };
  state.publicLinks.push({ dto, token, account_id: ctx.auth.account.id, bytes: picture._bytes });
  return ok({ link: { ...dto }, path: `/public/media/${token}` });
};

handlers['publicLinks.revoke'] = (ctx) => {
  const i = state.publicLinks.findIndex((l) => l.dto.id === ctx.params.id && l.account_id === ctx.auth.account.id);
  if (i < 0) throw notFound('link not found');
  state.publicLinks.splice(i, 1);
  return ok({});
};

handlers['public.media'] = (ctx) => {
  const link = publicLinksAllowed() && state.publicLinks.find((l) => l.token === ctx.params.token);
  if (!link || !publicLinkLives(link)) throw notFound('not found');
  sendBytes(ctx.res, 200, ctx.reqId, link.bytes, linkedPicture(link.dto).mime || 'image/png', {
    'Cache-Control': 'public, max-age=60',
    'X-Robots-Tag': 'noindex',
  });
  return undefined;
};

// --- Chat image row editing --------------------------------------------

const IMAGE_MOVE_GAP = 1000;
const MAX_HISTORY_POSITION = 2 ** 62 - IMAGE_MOVE_GAP;

function chatImageById(chat, imageId) {
  return (chat.images ?? []).find((img) => img.id === imageId) ?? null;
}

function isActiveImageRow(image) {
  return image.status === 'queued' || image.status === 'generating';
}

function requireMutableImage(chat, imageId, expectedRevision) {
  const image = chatImageById(chat, imageId);
  if (!image) throw notFound('image not found');
  if (expectedRevision !== image.revision) {
    throw conflict('chat image revision conflict', chatImageDto(image));
  }
  if (isActiveImageRow(image)) {
    throw conflict('image row is still generating', chatImageDto(image));
  }
  return image;
}

function chatImageParam(ctx) {
  return chatParam(ctx, 'imageID', 'image id');
}

handlers['chats.images.update'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const imageId = chatImageParam(ctx);
  const image = requireMutableImage(chat, imageId, ctx.body.expected_revision);
  const shortId = (ctx.body.short_id ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (chat.images.some((other) => other !== image && other.short_id === shortId)) {
    throw bad('invalid picture id', `another picture here is called "${shortId}"`);
  }
  if (shortId) image.short_id = shortId;
  image.tags = [...(ctx.body.tags ?? [])];
  image.prompt = String(ctx.body.prompt ?? '').trim();
  image.negative = String(ctx.body.negative ?? '').trim();
  image.focus = String(ctx.body.focus ?? '').trim();
  image.updated_at = tick();
  image.revision += 1;
  touchChat(chat);
  return ok(chatImageDto(image));
};

handlers['chats.images.gallery'] = (ctx) => {
  const image = chatImageById(requireChat(ctx.params.id), chatImageParam(ctx));
  if (!image) throw notFound('image not found');
  const { entity_kind: kind, entity_id: id, tags = image.tags ?? [], avatar = false } = ctx.body;
  const gallery = (state.media[kind][id] ??= []);
  const now = tick();
  const asset = {
    id: allocId('ga'),
    short_id: newShortId(gallery, tags),
    mime: image.mime,
    size_bytes: image._bytes?.length ?? 0,
    tags: [...tags],
    note: '',
    made: { prompt: image.prompt, negative: image.negative, width: image.width, height: image.height, seed: image.seed, steps: image.steps, cfg: image.cfg, provider: image.provider, model: image.model },
    created_at: now,
    updated_at: now,
    revision: 1,
    _bytes: image._bytes,
  };
  if (avatar) gallery.unshift(asset);
  else gallery.push(asset);
  return ok(entityMediaAssetDto(asset));
};

handlers['chats.images.anchor'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const imageId = chatImageParam(ctx);
  const rawAnchor = ctx.body.anchor_turn_id;
  const detach = rawAnchor === undefined || rawAnchor === null;
  let explicit = '';
  if (!detach) {
    explicit = String(rawAnchor).trim();
    if (!explicit) {
      throw bad('invalid image anchor', 'anchor_turn_id must not be empty');
    }
  }
  const image = requireMutableImage(chat, imageId, ctx.body.expected_revision);
  let anchor = null;
  if (!detach) {
    const row = findRow(chat, explicit);
    if (!row) throw notFound('chat row not found');
    if (!isBoundaryRow(row)) {
      throw new HttpError(400, 'validation', 'invalid boundary row', {
        detail: 'row is not a turn boundary',
      });
    }
    anchor = row.id;
  }
  if (anchor && image.removed) Object.assign(image, { removed: false, position: nextFreePosition(chat) });
  image.anchor_turn_id = anchor;
  image.updated_at = tick();
  image.revision += 1;
  touchChat(chat);
  return ok(chatImageDto(image));
};

function normalizeImageMoveNeighbor(raw) {
  if (raw === undefined || raw === null) return null;
  const kind = String(raw.kind ?? '').trim();
  const id = String(raw.id ?? '').trim();
  if (kind !== 'row' && kind !== 'image') {
    throw bad('invalid image move', 'neighbor kind must be row or image');
  }
  if (!id) throw bad('invalid image move', 'neighbor id is required');
  return { kind, id };
}

handlers['chats.images.move'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const imageId = chatImageParam(ctx).trim();
  const before = normalizeImageMoveNeighbor(ctx.body.before);
  const after = normalizeImageMoveNeighbor(ctx.body.after);
  if (!before && !after) {
    throw bad('invalid image move', 'before or after neighbor is required');
  }
  if (before && before.kind === 'image' && before.id === imageId) {
    throw bad('invalid image move', 'neighbors must differ from the moved image');
  }
  if (after && after.kind === 'image' && after.id === imageId) {
    throw bad('invalid image move', 'neighbors must differ from the moved image');
  }
  if (before && after && before.kind === after.kind && before.id === after.id) {
    throw bad('invalid image move', 'before and after neighbors must differ');
  }
  const target = requireMutableImage(chat, imageId, ctx.body.expected_revision);
  const resolveNeighbor = (neighbor) => {
    if (neighbor.kind === 'row') {
      const row = findRow(chat, neighbor.id);
      if (!row) throw notFound('chat row not found');
      return { position: row.position, id: row.id };
    }
    const image = chatImageById(chat, neighbor.id);
    if (!image) throw notFound('image not found');
    return { position: image.position, id: image.id };
  };
  const beforeRes = before ? resolveNeighbor(before) : null;
  const afterRes = after ? resolveNeighbor(after) : null;
  let newPos;
  if (!beforeRes) {
    newPos = afterRes.position - IMAGE_MOVE_GAP;
  } else if (!afterRes) {
    newPos = beforeRes.position + IMAGE_MOVE_GAP;
  } else {
    const beforeLess =
      beforeRes.position < afterRes.position ||
      (beforeRes.position === afterRes.position && beforeRes.id < afterRes.id);
    if (!beforeLess) {
      throw bad('invalid image move', 'before neighbor must precede after neighbor');
    }
    const gap = afterRes.position - beforeRes.position;
    if (gap <= 1) throw bad('invalid image move', 'no position gap between neighbors');
    newPos = beforeRes.position + Math.floor(gap / 2);
    if (newPos <= beforeRes.position || newPos >= afterRes.position) {
      throw bad('invalid image move', 'no position gap between neighbors');
    }
  }
  if (newPos < 0) throw bad('invalid image move', 'computed position must be >= 0');
  if (newPos > MAX_HISTORY_POSITION) {
    throw bad('invalid image move', 'computed position overflow');
  }
  if (newPos === target.position) {
    throw bad('invalid image move', 'computed position equals current position');
  }
  const rowConflict = (chat.rows ?? []).find((row) => row.position === newPos);
  if (rowConflict) {
    throw new HttpError(409, 'conflict', 'stage position unavailable', {
      position: newPos,
      existing_row: rowConflict.id,
    });
  }
  const imageConflict = (chat.images ?? []).find((img) => img.position === newPos);
  if (imageConflict) {
    throw new HttpError(409, 'conflict', 'stage position unavailable', {
      position: newPos,
      existing_source: 'chat_image',
    });
  }
  target.position = newPos;
  target.updated_at = tick();
  target.revision += 1;
  touchChat(chat);
  return ok(chatImageDto(target));
};

handlers['chats.images.delete'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const imageId = chatImageParam(ctx);
  const image = requireMutableImage(chat, imageId, ctx.body.expected_revision);
  if (String(image.variant_of ?? '').trim() === '') {
    const hasVariants = (chat.images ?? []).some(
      (entry) => entry.id !== image.id && String(entry.variant_of ?? '') === image.id,
    );
    if (hasVariants) {
      throw conflict('image has variants; use group-delete', chatImageDto(image));
    }
  }
  chat.images = (chat.images ?? []).filter((entry) => entry.id !== image.id);
  touchChat(chat);
  return empty();
};

handlers['chats.images.groupDelete'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const imageId = chatImageParam(ctx);
  const target = requireMutableImage(chat, imageId, ctx.body.expected_revision);
  const root = String(target.variant_of ?? '').trim() || target.id;
  const members = (chat.images ?? [])
    .filter(
      (entry) => entry.id === root || String(entry.variant_of ?? '') === root,
    )
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (members.length === 0) throw notFound('image not found');
  for (const member of members) {
    if (isActiveImageRow(member)) {
      throw conflict('image row is still generating', chatImageDto(member));
    }
  }
  const deletedIds = members.map((member) => member.id);
  const removed = new Set(deletedIds);
  chat.images = (chat.images ?? []).filter((entry) => !removed.has(entry.id));
  touchChat(chat);
  return ok({ deleted_ids: deletedIds });
};

// --- Prompt context / payload / commands / compression -----------------------

function promptBlock(section, source, name, role, text, extra = {}) {
  const out = { section, source };
  if (name) out.name = name;
  if (role) out.role = role;
  if (extra.turn_id) out.turn_id = extra.turn_id;
  if (extra.member) out.member = extra.member;
  if (extra.compressed === true) out.compressed = true;
  out.tokens = countTokens(text);
  out.text = text;
  return out;
}

function buildContextBlocks(chat, mainText) {
  const blocks = [];
  const values = chat.settings.values ?? {};
  const universe = state.universes.find((u) => u.id === values.universe_id);
  if (universe) {
    for (const set of universe.data?.instructions ?? []) {
      if (set.enabled === false) continue;
      blocks.push(promptBlock('static', 'card-instruction', set.name, 'system', set.instructions ?? ''));
    }
    const scenarioName = values.scenario;
    const scenario = (universe.data?.scenarios ?? []).find((sc) => sc.name === scenarioName);
    if (scenario) {
      if (scenario.instruction) {
        blocks.push(promptBlock('static', 'scenario-instruction', scenario.name, 'system', scenario.instruction));
      }
      if (scenario.post_instruction) {
        blocks.push(promptBlock('static', 'scenario-post-instruction', scenario.name, 'system', scenario.post_instruction));
      }
    }
  }
  for (const ref of values['promptbook.refs'] ?? []) {
    const entry = state.promptbook.find((e) => e.id === ref);
    if (!entry) continue;
    blocks.push(
      promptBlock(
        'static',
        entry.placement === 'post' ? 'user-post-supplement' : 'user-supplement',
        entry.name,
        'system',
        entry.text,
      ),
    );
  }
  const loreOn = values['toggles.lorebook'] ?? {};
  if (loreOn.universe !== false) {
    for (const entry of universe?.data?.lorebook ?? []) {
      const change = values['lorebook.changes']?.[`card:${entry.id || entry.key}`];
      if (change?.removed) continue;
      const text = change?.spec?.description ?? entry.spec?.description ?? '';
      blocks.push(promptBlock('scroll', 'lorebook-baked', entry.key, 'system', String(text)));
    }
  }
  if (loreOn.chat !== false) {
    for (const entry of sortedChatEntries(chat)) {
      const text = typeof entry.spec?.description === 'string' ? entry.spec.description : '';
      if (!text) continue;
      blocks.push(promptBlock('scroll', 'lorebook-baked', entry.key, 'system', text));
    }
  }
  const rows = deriveChatRows(chat).filter((row) => row.role !== 'system').slice(-50);
  let lastBlock = null;
  for (const row of rows) {
    const compressed = typeof row._compressed_text === 'string' && row._compressed_text !== '';
    const text = compressed ? row._compressed_text : row.text;
    const block = promptBlock('scroll', 'chat-turn', row.id, row.role, text, {
      turn_id: row.id,
      member: row.member_id || undefined,
      compressed,
    });
    blocks.push(block);
    lastBlock = block;
  }
  // Recall quotes an old turn ahead of the newest message while it is on.
  if (getPath(effectiveProfileValues(), 'scroll.recall.max_tokens') > 0 && rows.length > 2) {
    const quote = promptBlock('volatile', 'chat-recall', 'recall:mock', 'system', `Earlier in this story (turn 1): ${rows[0].text}`);
    blocks.splice(blocks.length - 1, 0, quote);
  }
  let main = [];
  if (typeof mainText === 'string' && mainText !== '') {
    const block = promptBlock('scroll', 'chat-turn', 'main', 'user', mainText);
    blocks.push(block);
    main = [block];
  } else if (lastBlock) {
    main = [cloneJson(lastBlock)];
  }
  const total = blocks.reduce((sum, block) => sum + block.tokens, 0);
  return { blocks, main, total };
}

const isLoreBlock = (block) => block.source === 'lorebook-baked';

// The numbers follow from the blocks, split as a large context is by default.
function budgetReportFor(blocks, mcw) {
  const tokens = (match) => blocks.filter(match).reduce((sum, block) => sum + block.tokens, 0);
  const lore = tokens(isLoreBlock);
  const turns = tokens((block) => block.source === 'chat-turn');
  const instructions = tokens(() => true) - lore - turns;
  const sent = blocks.filter((block) => block.source === 'chat-turn' && block.role === 'user').length;
  const available = Math.max(0, mcw - instructions - lore);
  const part = (share) => Math.floor(available * share);
  return {
    mcw,
    mode: 'simple',
    preset: 'balanced',
    compression: 'balanced',
    summary_on: true,
    hard: { current_turn: 0, instructions, lore, recent_rounds: 0 },
    available,
    at: available,
    targets: { compression: part(0.25), reserved: part(0.2), summary: part(0.1), verbatim: part(0.45) },
    used: { compression: 0, lore, summary: 0, verbatim: turns },
    history: {
      cot: { turns: 0, tokens: 0 },
      compressed: { turns: 0, tokens: 0 },
      verbatim: { turns: sent, tokens: turns },
      without_cot: 0,
      first_turn: 0,
      last_turn: Math.max(0, sent - 1),
    },
  };
}

function loreActivationFor(blocks) {
  const lore = blocks.filter(isLoreBlock);
  return {
    appends: [],
    baked: lore.map((block) => block.name),
    budget: 1200,
    deferred: [],
    dropped: [],
    transient: [],
    used: lore.reduce((sum, block) => sum + block.tokens, 0),
    warnings: [],
  };
}

handlers['chats.context.get'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const connId = String(chat.settings.values?.connection_id ?? '').trim();
  const conn = state.connections.find((c) => c.id === connId) ?? null;
  const mcw = conn?.context_size ?? 0;
  const { blocks, main, total } = buildContextBlocks(chat, null);
  return ok({
    chat_id: chat.id,
    blocks,
    main,
    budget: budgetReportFor(blocks, mcw),
    lore_activation: loreActivationFor(blocks),
    prefix_hash: `mock-prefix-${simpleFingerprint(blocks.map((b) => b.text))}`,
    prompt_cache_key: `mock-cache-${chat.id}`,
    previous_response_id: '',
    token_estimate: total,
    warnings: [],
    party_prompts: {},
  });
};

// The mock runs no model, so its usage ledger is always empty.
function emptyUsageTotals() {
  return Object.fromEntries(
    [
      'calls', 'errors', 'canceled', 'reported_calls', 'prompt_tokens', 'completion_tokens',
      'cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens', 'cache_prompt_tokens',
      'est_prompt_tokens', 'est_completion_tokens', 'images', 'input_chars', 'audio_seconds',
      'cost_usd', 'cost_calls', 'est_cost_usd',
      'priced_calls', 'duration_ms', 'first_token_ms', 'first_token_calls',
    ].map((key) => [key, 0]),
  );
}

function emptyPromptBuilds() {
  const time = { build_ms: 0, first_token_ms: 0, first_token_turns: 0 };
  return { turns: 0, rebuilds: 0, appends: 0, reasons: [], rebuild_time: time, append_time: time };
}

handlers['chats.usage.get'] = (ctx) => {
  requireChat(ctx.params.id);
  return ok({ totals: emptyUsageTotals(), by_purpose: [], by_model: [], builds: emptyPromptBuilds(), calls: [] });
};

handlers['chats.usage.call'] = (ctx) => {
  requireChat(ctx.params.id);
  throw notFound('call not found');
};

handlers['usage.summary'] = () => ok({ totals: emptyUsageTotals(), chats: [], other: emptyUsageTotals() });

handlers['usage.other'] = () => ok({ totals: emptyUsageTotals(), by_purpose: [], by_model: [], builds: emptyPromptBuilds(), calls: [] });

handlers['usage.other.call'] = () => {
  throw notFound('call not found');
};

handlers['report.write'] = (ctx) => {
  const b = ctx.body;
  const lines = ['# Problem report', '', 'Keys, addresses, account names and file paths are always left out.', '', '## App', '', '- Version: mock', ''];
  if (b.problem) lines.push('## Message shown', '', String(b.problem), '');
  lines.push('## Model call', '', b.include_texts ? 'user: "Hello there"' : 'user: "[text, 11 characters]"', '');
  return ok({ text: lines.join('\n') });
};

handlers['chats.payload.preview'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const b = ctx.body;
  if (b.surface !== undefined && b.surface !== null && b.surface !== '') {
    if (!['user', 'party', 'universe'].includes(b.surface)) {
      throw bad('invalid surface', 'surface must be user, party, or universe');
    }
  }
  if (b.grouping !== undefined && b.grouping !== null && b.grouping !== '') {
    if (!['full_round', 'party_rows'].includes(b.grouping)) {
      throw bad('invalid grouping', 'grouping must be full_round or party_rows');
    }
  }
  if (b.profile !== undefined && b.profile !== null && typeof b.profile !== 'string') {
    throw bad('invalid profile', 'profile must be a string');
  }
  let mainText = null;
  if (b.main !== undefined && b.main !== null) {
    if (!isPlainObject(b.main)) throw bad('invalid main', 'main must be an object');
    if (b.main.kind !== undefined && !['continue', 'text', 'turn_refs'].includes(b.main.kind)) {
      throw bad('invalid main', 'kind must be continue, text, or turn_refs');
    }
    if (b.main.text !== undefined && b.main.text !== null) {
      if (typeof b.main.text !== 'string') throw bad('invalid main', 'text must be a string');
      mainText = b.main.text;
    }
    if (b.main.turn_ids !== undefined && b.main.turn_ids !== null) {
      if (!Array.isArray(b.main.turn_ids) || b.main.turn_ids.some((t) => typeof t !== 'string')) {
        throw bad('invalid main', 'turn_ids must be an array of strings');
      }
      const ref = b.main.turn_ids[b.main.turn_ids.length - 1];
      const row = ref ? findRow(chat, ref) : null;
      if (!row) throw notFound('turn not found');
      mainText = row._compressed_text || row.text;
    }
  }
  const connOverride = typeof b.conn_id === 'string' && b.conn_id.trim() ? b.conn_id.trim() : '';
  if (connOverride && !state.connections.some((c) => c.id === connOverride)) {
    throw notFound('connection not found');
  }
  const connId = connOverride || String(chat.settings.values?.connection_id ?? '').trim() || '';
  const conn = state.connections.find((c) => c.id === connId) ?? null;
  if (!conn) throw notFound('connection not found');
  const profile = typeof b.profile === 'string' && b.profile.trim() ? b.profile.trim() : 'scene';
  const surface = typeof b.surface === 'string' && b.surface.trim() ? b.surface.trim() : 'user';
  const grouping = typeof b.grouping === 'string' && b.grouping.trim() ? b.grouping.trim() : 'full_round';
  const scopeId = typeof b.scope_id === 'string' && b.scope_id.trim() ? b.scope_id.trim() : 'main';
  const maxWindow = conn.context_size;
  if (!maxWindow) return bad('invalid connection', 'context_size must be > 0');
  const { blocks, main, total } = buildContextBlocks(chat, mainText);
  const prefixHash = `mock-prefix-${simpleFingerprint(blocks.map((block) => block.text))}`;
  return ok({
    chat_id: chat.id,
    profile,
    surface,
    grouping,
    scope_id: scopeId,
    blocks,
    main,
    budget: budgetReportFor(blocks, maxWindow),
    lore_activation: loreActivationFor(blocks),
    prefix_hash: prefixHash,
    prompt_cache_key: `mock-cache-${chat.id}`,
    previous_response_id: '',
    main_key: `mock-main-${simpleFingerprint(mainText ?? '')}`,
    token_estimate: total,
    total_tokens: total,
    context_size: maxWindow,
    rebuild_turns: 8,
    turns_since_rebuild: 0,
    warnings: [],
    cached: false,
    rebuilt: false,
  });
};

// --- Chat commands ------------------------------------------------------------

function collapseWhitespace(text) {
  return String(text ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
}

function parseCommandText(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed.startsWith('/')) {
    throw bad('not a command', 'input does not start with /');
  }
  const rest = trimmed.slice(1);
  const match = /^(\S*)(?:\s+([\s\S]*))?$/.exec(rest);
  const rawName = match?.[1] ?? '';
  if (!rawName) throw bad('invalid command', 'command name is required');
  const argText = match?.[2] ?? '';
  return {
    rawName,
    name: rawName.toLowerCase(),
    argText,
    args: argText ? argText.split(/\s+/).filter(Boolean) : [],
  };
}

function parseRowSelector(entry) {
  const sel = { turn_id: '', back: null, role: '', origin: '', owner: '', newest_reply: false };
  const seen = new Set();
  const mark = (key) => {
    if (seen.has(key)) throw bad('invalid row selector', `duplicate ${key} selector`);
    seen.add(key);
  };
  for (const raw of String(entry ?? '').split(',')) {
    const token = raw.trim();
    if (!token) throw bad('invalid row selector', 'selector token cannot be empty');
    const eq = token.indexOf('=');
    if (eq === -1) {
      const lower = token.toLowerCase();
      if (['universe', 'user', 'party'].includes(lower)) {
        mark('owner');
        sel.owner = lower;
      } else {
        mark('turn');
        sel.turn_id = token;
      }
      continue;
    }
    const key = token.slice(0, eq).trim().toLowerCase();
    const value = token.slice(eq + 1).trim();
    if (!key) throw bad('invalid row selector', `selector "${token}" is missing a key`);
    if (!value) throw bad('invalid row selector', `selector "${key}" needs a value`);
    switch (key) {
      case 'turn':
        mark('turn');
        sel.turn_id = value;
        break;
      case 'back': {
        mark('back');
        if (!/^\d+$/.test(value)) throw bad('invalid row selector', 'back must be a non-negative integer');
        sel.back = Number.parseInt(value, 10);
        break;
      }
      case 'role': {
        mark('role');
        const role = value.toLowerCase();
        if (!['user', 'assistant', 'system'].includes(role)) {
          throw bad('invalid row selector', 'role must be user, assistant, or system');
        }
        sel.role = role;
        break;
      }
      case 'origin': {
        mark('origin');
        const origin = value.toLowerCase();
        if (!['normal', 'party', 'universe'].includes(origin)) {
          throw bad('invalid row selector', 'origin must be normal, party, or universe');
        }
        sel.origin = origin;
        break;
      }
      case 'owner': {
        mark('owner');
        const lower = value.toLowerCase();
        sel.owner = ['universe', 'user', 'party'].includes(lower) ? lower : value;
        break;
      }
      case 'lastreply': {
        mark('lastreply');
        const flag = value.toLowerCase();
        if (flag !== 'true' && flag !== 'false') {
          throw bad('invalid row selector', 'lastreply must be true or false');
        }
        sel.newest_reply = flag === 'true';
        break;
      }
      default:
        throw bad('invalid row selector', `unknown selector key "${key}"`);
    }
  }
  return sel;
}

function parseDataCommand(args) {
  if (args.length < 3) {
    throw bad('invalid /db command', 'usage: /db <scope> <target> <entry> [field] <value...>');
  }
  const scope = args[0].toLowerCase();
  if (!['app', 'user', 'chat'].includes(scope)) {
    throw bad('invalid /db scope', `scope must be app, user, or chat, got "${args[0]}"`);
  }
  const target = args[1].toLowerCase().trim();
  if (!target) throw bad('invalid /db target', 'target is required');
  const entry = args[2].trim();
  if (!entry) throw bad('invalid /db entry', 'entry is required');
  const cmd = { scope, target, entry, field: '', has_field: false, value: '', selector: null };
  if (target === 'turn') cmd.selector = parseRowSelector(entry);
  const valueTokens = args.slice(3);
  if (valueTokens.length === 0) throw bad('invalid /db command', 'value is required');
  let rawValue;
  if (valueTokens.length === 1) {
    rawValue = valueTokens[0];
  } else {
    const field = valueTokens[0].toLowerCase().trim();
    if (!field) throw bad('invalid /db command', 'field is required');
    cmd.field = field;
    cmd.has_field = true;
    rawValue = valueTokens.slice(1).join(' ');
  }
  const value = collapseWhitespace(rawValue);
  if (!value) throw bad('invalid /db command', 'value is required');
  cmd.value = value;
  return cmd;
}

function ownerMatches(row, identity) {
  if (identity === 'universe') {
    if (row.origin === 'universe') return true;
    return row.role === 'assistant' && row.origin === '' && (row.member_id ?? '') === '';
  }
  if (identity === 'party') return row.origin === 'party';
  if (identity === 'user') return row.role === 'user';
  return (row.member_id ?? '') === identity;
}

function rowMatchesFilters(row, sel) {
  if (sel.role && row.role !== sel.role) return false;
  if (sel.origin) {
    if (sel.origin === 'normal') {
      if (row.origin !== '') return false;
    } else if (row.origin !== sel.origin) return false;
  }
  if (sel.owner && !ownerMatches(row, sel.owner)) return false;
  return true;
}

function selectCommittedRow(chat, cmd) {
  const sel = cmd.selector;
  const rows = deriveChatRows(chat);
  if (sel.turn_id) {
    const row = rows.find((r) => r.id === sel.turn_id);
    if (!row || !rowMatchesFilters(row, sel)) throw notFound('turn not found');
    return row;
  }
  if (sel.newest_reply) {
    const owner = sel.owner || cmd.entry;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (row.role !== 'assistant' || row.origin === 'greeting') continue;
      if (sel.role && row.role !== sel.role) continue;
      if (sel.origin) {
        if (sel.origin === 'normal' ? row.origin !== '' : row.origin !== sel.origin) continue;
      }
      if (!ownerMatches(row, owner)) continue;
      return row;
    }
    throw notFound('turn not found');
  }
  let remaining = sel.back ?? 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (!rowMatchesFilters(row, sel)) continue;
    if (remaining === 0) return row;
    remaining -= 1;
  }
  throw notFound('turn not found');
}

function writeCompressedRow(chat, row, source, text, model) {
  const nowMs = Date.now();
  if (row.text !== source || row._compressed_text !== '') return false;
  row._compressed_text = text;
  row._compressed_at = nowMs;
  row._compressed_model = model ?? '';
  row.updated_at = tick();
  row.revision += 1;
  touchChat(chat);
  return true;
}

function executeDataCommand(chat, cmd) {
  if (cmd.scope !== 'chat') {
    throw bad('unsupported data command', 'scope must be chat');
  }
  if (cmd.target !== 'turn') {
    throw bad('unsupported data command', 'target must be turn');
  }
  if (!cmd.has_field) throw bad('invalid data command', 'field is required');
  const field = cmd.field;
  if (field !== 'summary' && field !== 'compressed_text') {
    throw bad('unsupported data field', 'field must be summary or compressed_text');
  }
  const row = selectCommittedRow(chat, cmd);
  if (field === 'summary') {
    row._summary = cmd.value;
    row.updated_at = tick();
    row.revision += 1;
    touchChat(chat);
    return chatCommandResult('summary_write', 'row summary updated', {
      row_id: row.id,
      field: 'summary',
    });
  }
  const written = writeCompressedRow(chat, row, row.text, cmd.value, '');
  if (written) {
    return chatCommandResult('row_change', 'row compressed text updated', {
      row_id: row.id,
      field: 'compressed_text',
      written: true,
    });
  }
  return chatCommandResult(
    'toast',
    'compressed text not written (stale, already compressed, or leased)',
    { row_id: row.id, field: 'compressed_text', written: false },
  );
}

function parseStoreCommand(argText) {
  let rest = String(argText ?? '').trim();
  const nextToken = () => {
    rest = rest.replace(/^[ \t\r\n]+/, '');
    if (!rest) return null;
    const m = /^(\S+)/.exec(rest);
    rest = rest.slice(m[1].length);
    return m[1];
  };
  const extUID = nextToken();
  const namespace = nextToken();
  const entry = nextToken();
  const rawAction = nextToken();
  if (!extUID || !namespace || !entry || !rawAction) {
    throw bad('invalid /store command', 'usage: /store <ext_uid> <namespace> <entry> get|delete | set [--rev <n>] <json>');
  }
  const action = rawAction.toLowerCase();
  let expectedRevision = -1;
  let value;
  const parseRev = (token) => {
    if (!/^-?\d+$/.test(String(token ?? ''))) {
      throw bad('invalid /store --rev', `revision "${token}" must be an integer`);
    }
    return Number.parseInt(token, 10);
  };
  if (action === 'get') {
    if (rest.trim() !== '') throw bad('invalid /store command', 'unexpected arguments after get');
  } else if (action === 'delete') {
    rest = rest.replace(/^[ \t\r\n]+/, '');
    if (rest !== '') {
      const token = nextToken();
      if (token !== '--rev') throw bad('invalid /store command', 'unexpected arguments after delete');
      const revToken = nextToken();
      if (!revToken) throw bad('invalid /store --rev', '--rev requires an integer');
      expectedRevision = parseRev(revToken);
      if (rest.trim() !== '') throw bad('invalid /store command', 'unexpected arguments after --rev');
    }
  } else if (action === 'set') {
    rest = rest.replace(/^[ \t\r\n]+/, '');
    const saved = rest;
    const m = /^(\S+)/.exec(rest);
    if (m && m[1] === '--rev') {
      rest = rest.slice(m[1].length);
      rest = rest.replace(/^[ \t\r\n]+/, '');
      const m2 = /^(\S+)/.exec(rest);
      if (!m2) throw bad('invalid /store --rev', '--rev requires an integer');
      expectedRevision = parseRev(m2[1]);
      rest = rest.slice(m2[1].length);
    } else {
      rest = saved;
    }
    const valueText = rest.trim();
    if (!valueText) throw bad('invalid /store command', 'set requires a JSON value');
    try {
      value = JSON.parse(valueText);
    } catch (error) {
      throw bad('invalid /store value', error instanceof Error ? error.message : String(error));
    }
  } else {
    throw bad('invalid /store command', `action must be get, set, or delete, got "${rawAction}"`);
  }
  return {
    ext_uid: extUID.trim(),
    namespace: namespace.trim(),
    entry: entry.trim(),
    action,
    expected_revision: expectedRevision,
    value,
  };
}

function validateSchemaValue(schema, value, path) {
  if (!isPlainObject(schema)) return;
  const type = schema.type;
  if (type === 'object') {
    if (!isPlainObject(value)) throw bad('invalid extension value', `${path}: must be an object`);
    for (const key of schema.required ?? []) {
      if (!(key in value)) throw bad('invalid extension value', `${path}.${key}: is required`);
    }
    for (const [key, propSchema] of Object.entries(schema.properties ?? {})) {
      if (key in value) validateSchemaValue(propSchema, value[key], `${path}.${key}`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in (schema.properties ?? {}))) {
          throw bad('invalid extension value', `${path}.${key}: unknown field`);
        }
      }
    }
    return;
  }
  if (type === 'array') {
    if (!Array.isArray(value)) throw bad('invalid extension value', `${path}: must be an array`);
    if (schema.items) value.forEach((item, i) => validateSchemaValue(schema.items, item, `${path}.${i}`));
    return;
  }
  if (type === 'string' && typeof value !== 'string') {
    throw bad('invalid extension value', `${path}: must be a string`);
  }
  if (type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw bad('invalid extension value', `${path}: must be a number`);
  }
  if (type === 'integer' && !Number.isInteger(value)) {
    throw bad('invalid extension value', `${path}: must be an integer`);
  }
  if (type === 'boolean' && typeof value !== 'boolean') {
    throw bad('invalid extension value', `${path}: must be a boolean`);
  }
  if (type === 'null' && value !== null) throw bad('invalid extension value', `${path}: must be null`);
}

function extensionStoreResult(verb, rec) {
  return chatCommandResult(
    'toast',
    `${verb} ${rec.ext_uid}/${rec.namespace}/${rec.entry} revision ${rec.revision}`,
    {
      ext_uid: rec.ext_uid,
      namespace: rec.namespace,
      entry: rec.entry,
      value: cloneJson(rec.value),
      revision: rec.revision,
      created_at: rec.created_at,
      updated_at: rec.updated_at,
    },
  );
}

function executeStoreCommand(chat, cmd) {
  const defs = extensionDefinitionsForChat(chat);
  const validateTarget = () => {
    if (!cmd.ext_uid || !cmd.namespace || !cmd.entry) {
      throw bad('invalid /store target', 'ext_uid, namespace, and entry are required');
    }
    const def = defs.find((d) => d.ext_uid === cmd.ext_uid);
    if (!def) throw notFound('extension definition not found');
    const ns = (def.namespaces ?? []).find((n) => n && n.name === cmd.namespace);
    if (!ns) throw notFound('extension namespace not found');
    return { def, ns };
  };
  const records = (chat.extensionRecords ??= []);
  const findRec = () =>
    records.find(
      (r) => r.ext_uid === cmd.ext_uid && r.namespace === cmd.namespace && r.entry === cmd.entry,
    ) ?? null;
  if (cmd.action === 'get') {
    validateTarget();
    const rec = findRec();
    if (!rec) throw notFound('extension record not found');
    return extensionStoreResult('retrieved', rec);
  }
  if (cmd.action === 'set') {
    const { ns } = validateTarget();
    validateSchemaValue(ns.schema, cmd.value, 'value');
    const existing = findRec();
    if (cmd.expected_revision > 0) {
      if (!existing) throw notFound('extension record not found');
      if (existing.revision !== cmd.expected_revision) {
        throw conflict('extension record revision conflict', extensionRecordDto(existing));
      }
    } else if (cmd.expected_revision === 0) {
      if (existing) throw conflict('extension record revision conflict', extensionRecordDto(existing));
    }
    const now = tick();
    if (existing) {
      existing.value = cloneJson(cmd.value);
      existing.revision += 1;
      existing.updated_at = now;
      return extensionStoreResult('stored', existing);
    }
    const rec = {
      ext_uid: cmd.ext_uid,
      namespace: cmd.namespace,
      entry: cmd.entry,
      value: cloneJson(cmd.value),
      revision: 1,
      created_at: now,
      updated_at: now,
    };
    records.push(rec);
    return extensionStoreResult('stored', rec);
  }
  if (cmd.action === 'delete') {
    validateTarget();
    const existing = findRec();
    if (!existing) throw notFound('extension record not found');
    if (cmd.expected_revision > 0 && existing.revision !== cmd.expected_revision) {
      throw conflict('extension record revision conflict', extensionRecordDto(existing));
    }
    chat.extensionRecords = records.filter((r) => r !== existing);
    return extensionStoreResult('deleted', existing);
  }
  throw bad('invalid /store command', 'unknown store action');
}

function submitCommandAction(chatId, type, payload) {
  const dummyCtx = {
    req: {
      headers: { 'idempotency-key': `cmd-${randomHex(10)}` },
      on() {},
    },
    res: null,
    reqId: `cmd-${randomHex(8)}`,
  };
  const result = submitOwnerAction(dummyCtx, { kind: 'chat', id: chatId }, { type, payload });
  if (!result || !result.body) {
    throw new HttpError(500, 'internal', 'command action submission did not return an action');
  }
  const action = result.body;
  return chatCommandResult('job_start', undefined, {
    action_id: action.id,
    job_id: action.job_id,
    type: action.type,
    state: action.state,
  });
}

function parseTurnTextCommand(args, fieldLabel) {
  if (args.length < 2) {
    throw bad('missing command argument', 'usage: <turnID> <text>');
  }
  const turnID = args[0].trim();
  if (!turnID) throw bad('invalid command argument', 'turn id is required');
  if (/[\s,]/.test(turnID)) throw bad('invalid command argument', `turn id "${turnID}" is invalid`);
  const value = collapseWhitespace(args.slice(1).join(' '));
  if (!value) throw bad('invalid command argument', 'text cannot be empty');
  return {
    scope: 'chat',
    target: 'turn',
    entry: turnID,
    field: fieldLabel,
    has_field: true,
    value,
    selector: { turn_id: turnID, back: null, role: '', origin: '', owner: '', newest_reply: false },
  };
}

handlers['chats.cacheIntent'] = (ctx) => {
  // Ephemeral presence report: no row, no event, no response body. Recorded as
  // a mock-only diagnostic for the browser smoke (see /__mock/state).
  const chat = requireChat(ctx.params.id);
  recordMockCacheIntent(chat.id, {
    window_id: typeof ctx.body?.window_id === 'string' ? ctx.body.window_id : '',
    visible: ctx.body?.visible === true,
    interaction: typeof ctx.body?.interaction === 'string' ? ctx.body.interaction : '',
  });
  return noContent();
};

handlers['chats.commands.run'] = (ctx) => {
  const chat = requireChat(ctx.params.id);
  const cmd = parseCommandText(ctx.body.text);
  switch (cmd.name) {
    case 'search':
      return ok(chatCommandResult('ui_only', 'search is handled in the UI'));
    case 'roll':
      return ok(chatCommandResult('ui_only', 'roll resolves to text in the UI before send'));
    case 'lastreply':
      throw forbidden('/lastreply is not available in context "composer"');
    case 'image':
    case 'img': {
      let mode = 'scene';
      let rest = [...cmd.args];
      if (rest.length > 0 && ['scene', 'focus', 'raw'].includes(rest[0].toLowerCase())) {
        mode = rest[0].toLowerCase();
        rest = rest.slice(1);
      }
      const prompt = rest.join(' ').trim();
      const payload = { mode };
      if (prompt) payload.prompt = prompt;
      return ok(submitCommandAction(chat.id, 'image', payload));
    }
    case 'party':
      return ok(submitCommandAction(chat.id, 'party', {}));
    case 'db':
      return ok(executeDataCommand(chat, parseDataCommand(cmd.args)));
    case 'compress':
      return ok(executeDataCommand(chat, parseTurnTextCommand(cmd.args, 'compressed_text')));
    case 'summary':
      return ok(executeDataCommand(chat, parseTurnTextCommand(cmd.args, 'summary')));
    case 'expression':
      return ok(executeExpressionCommand(chat, cmd.args));
    case 'background':
    case 'scene':
      return ok(executeBackgroundCommand(chat, cmd.args));
    case 'reword': {
      const target = cmd.args[0]?.startsWith('turn=') ? cmd.args[0].slice(5) : '';
      const reply = chat.rows.findLast((row) => row.role === 'assistant' && row.origin !== 'greeting' && (!target || row.id === target));
      if (!reply) throw notFound('there is no reply yet');
      const direction = cmd.args.slice(target ? 1 : 0).join(' ');
      return ok(submitCommandAction(chat.id, 'reword', { row_id: reply.id, ...(direction ? { direction } : {}) }));
    }
    case 'music':
      return ok(executeMusicCommand(chat, cmd.argText.trim()));
    case 'choices':
      return ok(executeChoicesCommand(chat, cmd.argText));
    case 'store':
      return ok(executeStoreCommand(chat, parseStoreCommand(cmd.argText)));
    default:
      throw bad('unknown command', `/${cmd.rawName} is not a registered command`);
  }
};

// --- Chat state / actions / jobs / ui-state / boot ---------------------------

handlers['chats.actions.submit'] = (ctx) =>
  submitOwnerAction(ctx, { kind: 'chat', id: chatParam(ctx, 'id', 'chat id') }, ctx.body);

handlers['characters.actions.submit'] = (ctx) =>
  submitOwnerAction(ctx, { kind: 'character', id: chatParam(ctx, 'id', 'character id') }, ctx.body);

handlers['universes.actions.submit'] = (ctx) =>
  submitOwnerAction(ctx, { kind: 'universe', id: chatParam(ctx, 'id', 'universe id') }, ctx.body);

handlers['guided.actions.submit'] = (ctx) =>
  submitOwnerAction(ctx, { kind: 'guided', id: '' }, ctx.body);

handlers['jobs.get'] = (ctx) => ok(getJobView(ctx.params.jobID));

handlers['jobs.events'] = (ctx) => jobEventsSse(ctx);

handlers['uiState.events'] = (ctx) => {
  uiStateFeed(ctx);
  return undefined;
};

handlers['uiState.read'] = (ctx) => ok(uiStateRead(ctx.body));

handlers['uiState.rowGet'] = (ctx) =>
  ok(uiStateGet(ctx.params.ui, ctx.params.namespace, ctx.params.key, ctx.query.get('scope')));

handlers['uiState.rowPut'] = (ctx) =>
  ok(uiStatePut(
    ctx.params.ui,
    ctx.params.namespace,
    ctx.params.key,
    ctx.query.get('scope'),
    ctx.body,
    ctx.rawBody,
  ));

handlers['uiState.rowDelete'] = (ctx) => {
  uiStateDelete(ctx.params.ui, ctx.params.namespace, ctx.params.key, ctx.query.get('scope'));
  return empty();
};

handlers['uiState.namespaceDelete'] = (ctx) =>
  ok(uiStateDeleteNamespace(ctx.params.ui, ctx.params.namespace, ctx.query.get('scope')));

// --- Coverage check -----------------------------------------------------------

{
  const routeIds = new Set(routeTable.map((entry) => entry.id));
  const missing = [...routeIds].filter((id) => typeof handlers[id] !== 'function');
  if (missing.length > 0) {
    throw new Error(`mock-api: missing handlers for routes: ${missing.join(', ')}`);
  }
  const extra = Object.keys(handlers).filter((id) => !routeIds.has(id));
  if (extra.length > 0) {
    throw new Error(`mock-api: handlers without routes: ${extra.join(', ')}`);
  }
}

export function registeredRouteIds() {
  return Object.keys(handlers);
}

// --- Dispatcher ---------------------------------------------------------------

function checkOrigin(req) {
  const method = String(req.method ?? '').toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method)) return;
  for (const raw of [req.headers?.origin, req.headers?.referer]) {
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    let u;
    try {
      u = new URL(String(raw));
    } catch {
      throw forbidden('cross-origin request rejected');
    }
    const host = String(req.headers?.host ?? '').toLowerCase();
    if (u.host.toLowerCase() !== host) {
      throw forbidden('cross-origin request rejected');
    }
  }
}

function updateSubscriptionCleanup(job, sub, req) {
  // handled in mock-chat attach
}

function isExtensionlessPath(pathname) {
  const trimmed = String(pathname ?? '').replace(/^\/+|\/+$/g, '');
  if (!trimmed) return true;
  const last = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return !last.includes('.');
}

// acceptsHTML reports whether an Accept header explicitly accepts text/html
// with a non-zero quality value (mirrors statichost.AcceptsHTML).
function acceptsHTML(accept) {
  const raw = Array.isArray(accept) ? accept.join(',') : String(accept ?? '');
  for (const item of raw.split(',')) {
    const parts = item.split(';');
    if (parts[0].trim().toLowerCase() !== 'text/html') continue;
    let q = 1.0;
    for (const param of parts.slice(1)) {
      const eq = param.indexOf('=');
      if (eq === -1) continue;
      if (param.slice(0, eq).trim().toLowerCase() !== 'q') continue;
      const parsed = Number.parseFloat(param.slice(eq + 1).trim());
      if (Number.isFinite(parsed)) q = parsed;
    }
    if (q > 0) return true;
  }
  return false;
}

function isHTMLNavigation(req, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (!isExtensionlessPath(pathname)) return false;
  return acceptsHTML(req.headers?.accept);
}

// --- Mock-only control endpoints (Playwright smoke) ---------------------------
// Dev mock server controls only: `/__mock/reset`, `/__mock/stream`,
// `/__mock/saves`, and `/__mock/state` live in scripts/ and are never registered in the contract
// route table or the route-id handler map (the production server has no such
// routes). They intentionally bypass contract validation and cookie auth.

/** While set, record saves (PATCH/PUT except UI state) wait for the release. */
let heldSaves = null;

function holdSaves() {
  releaseSaves();
  let open;
  const released = new Promise((resolve) => {
    open = resolve;
  });
  heldSaves = { released, open };
}

function releaseSaves(fail = false) {
  heldSaves?.open(fail);
  heldSaves = null;
}

async function waitForSaveRelease(req, pathname) {
  if (!heldSaves || pathname.startsWith('/ui-state')) return;
  if (req.method !== 'PATCH' && req.method !== 'PUT') return;
  if (await heldSaves.released) throw new HttpError(400, 'validation', 'Mock save refused');
}

function writeControlJson(res, status, body, allow) {
  if (allow) res.setHeader('Allow', allow);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

function controlBadRequest(res, message) {
  writeControlJson(res, 400, { error: message, code: 'validation' });
}

async function readControlBody(req) {
  const raw = await readRawBody(req, MAX_BODY);
  if (raw.length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'validation', 'invalid JSON body');
  }
  if (!isPlainObject(parsed)) throw new HttpError(400, 'validation', 'body must be a JSON object');
  return parsed;
}

function rejectUnknownControlFields(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new HttpError(400, 'validation', `unknown field "${key}" in ${label}`);
    }
  }
}

function normalizeMockStreamScript(raw) {
  if (!isPlainObject(raw)) throw new HttpError(400, 'validation', 'script must be a JSON object');
  rejectUnknownControlFields(raw, ['throttled', 'retract', 'transportFailure', 'silent'], 'script');
  const out = {};
  if (raw.throttled !== undefined) {
    const value = raw.throttled;
    if (!isPlainObject(value)) throw new HttpError(400, 'validation', 'script.throttled must be an object');
    rejectUnknownControlFields(value, ['attempt', 'retry_after', 'network'], 'script.throttled');
    const attempt = value.attempt === undefined ? 1 : value.attempt;
    if (!Number.isInteger(attempt) || attempt < 1) {
      throw new HttpError(400, 'validation', 'script.throttled.attempt must be a positive integer');
    }
    const retryAfter = value.retry_after === undefined ? 1 : value.retry_after;
    if (!Number.isInteger(retryAfter) || retryAfter < 0) {
      throw new HttpError(400, 'validation', 'script.throttled.retry_after must be a non-negative integer');
    }
    const network = value.network === undefined ? false : value.network;
    if (typeof network !== 'boolean') {
      throw new HttpError(400, 'validation', 'script.throttled.network must be a boolean');
    }
    out.throttled = { attempt, retry_after: retryAfter, network };
  }
  if (raw.retract !== undefined) {
    const value = raw.retract;
    if (!isPlainObject(value)) throw new HttpError(400, 'validation', 'script.retract must be an object');
    rejectUnknownControlFields(value, ['afterChunks', 'runes'], 'script.retract');
    const afterChunks = value.afterChunks === undefined ? 1 : value.afterChunks;
    if (!Number.isInteger(afterChunks) || afterChunks < 1 || afterChunks > 64) {
      throw new HttpError(400, 'validation', 'script.retract.afterChunks must be an integer between 1 and 64');
    }
    if (!Number.isInteger(value.runes) || value.runes < 1) {
      throw new HttpError(400, 'validation', 'script.retract.runes must be a positive integer');
    }
    out.retract = { afterChunks, runes: value.runes };
  }
  if (raw.transportFailure !== undefined) {
    const value = raw.transportFailure;
    if (!isPlainObject(value)) {
      throw new HttpError(400, 'validation', 'script.transportFailure must be an object');
    }
    rejectUnknownControlFields(value, ['afterChunks'], 'script.transportFailure');
    const afterChunks = value.afterChunks === undefined ? 1 : value.afterChunks;
    if (!Number.isInteger(afterChunks) || afterChunks < 1 || afterChunks > 64) {
      throw new HttpError(
        400,
        'validation',
        'script.transportFailure.afterChunks must be an integer between 1 and 64',
      );
    }
    out.transportFailure = { afterChunks };
  }
  if (raw.silent !== undefined) {
    if (typeof raw.silent !== 'boolean') {
      throw new HttpError(400, 'validation', 'script.silent must be a boolean');
    }
    out.silent = raw.silent;
  }
  return out;
}

function handleMockControl(req, res, pathname) {
  (async () => {
    try {
      if (pathname === '/__mock/reset') {
        if (req.method !== 'POST') {
          writeControlJson(res, 405, { error: 'method not allowed', code: 'validation' }, 'POST');
          return;
        }
        const body = await readControlBody(req);
        rejectUnknownControlFields(body, ['long', 'pictures', 'fresh'], 'reset');
        releaseSaves();
        resetMockState({ long: body.long === true, pictures: body.pictures === true, fresh: body.fresh === true });
        entitySources.clear();
        writeControlJson(res, 200, { ok: true });
        return;
      }
      if (pathname === '/__mock/saves') {
        if (req.method !== 'POST') {
          writeControlJson(res, 405, { error: 'method not allowed', code: 'validation' }, 'POST');
          return;
        }
        const body = await readControlBody(req);
        rejectUnknownControlFields(body, ['hold', 'release', 'fail'], 'saves');
        if (body.hold === true) holdSaves();
        else if (body.release === true) releaseSaves(body.fail === true);
        else {
          controlBadRequest(res, 'expected {hold:true} or {release:true,fail?}');
          return;
        }
        writeControlJson(res, 200, { ok: true });
        return;
      }
      if (pathname === '/__mock/stream') {
        if (req.method !== 'POST') {
          writeControlJson(res, 405, { error: 'method not allowed', code: 'validation' }, 'POST');
          return;
        }
        const body = await readControlBody(req);
        if (body.release === true) {
          for (const key of Object.keys(body)) {
            if (key !== 'release') {
              controlBadRequest(res, `unknown field "${key}"`);
              return;
            }
          }
          releaseMockStream();
          const diag = mockStreamDiagnostics();
          writeControlJson(res, 200, { ok: true, hold: diag.hold, afterChunks: diag.afterChunks });
          return;
        }
        if (body.hold === true || Object.prototype.hasOwnProperty.call(body, 'script')) {
          const hasHold = Object.prototype.hasOwnProperty.call(body, 'hold');
          const hasScript = Object.prototype.hasOwnProperty.call(body, 'script');
          if (hasHold && body.hold !== true) {
            controlBadRequest(res, 'hold must be true');
            return;
          }
          for (const key of Object.keys(body)) {
            if (key === 'script') continue;
            if (hasHold && (key === 'hold' || key === 'afterChunks')) continue;
            controlBadRequest(res, `unknown field "${key}"`);
            return;
          }
          let afterChunks = null;
          if (hasHold) {
            afterChunks = body.afterChunks === undefined ? 1 : body.afterChunks;
            if (!Number.isInteger(afterChunks) || afterChunks < 1 || afterChunks > 64) {
              controlBadRequest(res, 'afterChunks must be an integer between 1 and 64');
              return;
            }
            configureMockStreamHold(afterChunks);
          } else if (body.afterChunks !== undefined) {
            controlBadRequest(res, 'unknown field "afterChunks"');
            return;
          }
          if (hasScript) {
            const script = normalizeMockStreamScript(body.script);
            configureMockStreamScript(Object.keys(script).length > 0 ? script : null);
          }
          const diag = mockStreamDiagnostics();
          writeControlJson(res, 200, {
            ok: true,
            hold: diag.hold,
            afterChunks: diag.afterChunks,
            script: diag.script,
          });
          return;
        }
        controlBadRequest(
          res,
          'expected {hold:true,afterChunks}, {release:true}, or {script:{...}}',
        );
        return;
      }
      if (pathname === '/__mock/state') {
        if (req.method !== 'GET') {
          writeControlJson(res, 405, { error: 'method not allowed', code: 'validation' }, 'GET');
          return;
        }
        writeControlJson(res, 200, { ok: true, ...mockStreamDiagnostics(), cacheIntents: mockCacheIntentDiagnostics() });
        return;
      }
      writeControlJson(res, 404, { error: 'not found', code: 'not_found' });
    } catch (error) {
      if (error instanceof HttpError) {
        controlBadRequest(res, error.message);
        return;
      }
      writeControlJson(res, 500, { error: 'internal error', code: 'internal' });
    }
  })();
  return true;
}

export function createMockHandler() {
  return function handleMockApi(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://mock.local');
    } catch {
      return false;
    }
    let pathname = url.pathname || '/';
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '') || '/';
    if (pathname === '/__mock' || pathname.startsWith('/__mock/')) {
      return handleMockControl(req, res, pathname);
    }
    if (isHTMLNavigation(req, pathname)) {
      // Browser navigation: let Vite/static SPA fallback serve index.html.
      return false;
    }
    // Origin check precedes route matching / dispatch (server middleware), so
    // cross-origin unsafe requests to unknown paths still get 403.
    try {
      checkOrigin(req);
    } catch (error) {
      const reqId = randomHex(16);
      res.setHeader('X-Request-ID', reqId);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Frame-Options', 'DENY');
      if (error instanceof HttpError) {
        sendError(res, error.status, reqId, error.message, error.code, error.extras ?? {});
      } else {
        sendError(res, 500, reqId, 'internal error', 'internal');
      }
      return true;
    }
    const first = firstSegment(pathname);
    if (!apiFirstSegments.has(first)) {
      // Not an API prefix: let the caller serve static assets.
      return false;
    }
    const reqId = randomHex(16);
    res.setHeader('X-Request-ID', reqId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');

    (async () => {
      try {
        const match = matchRoute(req.method, pathname);
        if (!match.route) {
          if (match.knownPath) {
            const allow = match.allowed.join(', ');
            if (allow) res.setHeader('Allow', allow);
            sendError(res, 405, reqId, 'method not allowed', 'validation', {}, allow ? { Allow: allow } : {});
            return;
          }
          sendError(res, 404, reqId, 'not found', 'not_found');
          return;
        }
        const route = match.route;

        const cookies = parseCookies(req);
        let rawBody = Buffer.alloc(0);
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          rawBody = await readRawBody(req, MAX_BODY);
        }
        await waitForSaveRelease(req, pathname);
        const contentType = req.headers['content-type'];
        const ctx = {
          req,
          res,
          reqId,
          route,
          params: match.params ?? {},
          query: url.searchParams,
          cookies,
          rawBody,
          contentType: contentType === undefined ? '' : String(contentType),
          body: undefined,
          auth: null,
          stepUpRequired: false,
        };

        const access = routeAccess(route);
        if (access === 'public') {
          if (route.id === 'auth.status') {
            tryStatusSession(ctx);
            if (!ctx.auth && !ctx.stepUpRequired) tryAutoEnter(ctx);
          } else {
            tryPublicAuthenticate(ctx);
          }
        } else {
          // Step-up is the only session route that resolves a drifted session
          // (so it can verify the password and rebind signals); other session
          // and admin routes reject drift with step_up_required.
          const allowSignalDrift = route.id === 'auth.stepUp';
          let resolved = null;
          let authError = null;
          try {
            resolved = authenticateRequest(ctx, allowSignalDrift);
          } catch (error) {
            if (!(error instanceof HttpError) || error.status !== 401) throw error;
            authError = error;
          }
          if (!resolved) {
            resolved = tryAutoEnter(ctx);
            if (!resolved) throw authError ?? unauthorized('authentication required');
          }
          ctx.auth = resolved;
          if (access === 'admin' && resolved.account.is_admin !== true) {
            throw forbidden('admin required');
          }
        }

        ctx.body =
          route.id === 'uiState.rowPut'
            ? decodeUiStatePutRequest(route, rawBody, ctx.contentType)
            : decodeJsonRequest(route, rawBody, ctx.contentType);

        const handler = handlers[route.id];
        const result = await handler(ctx);
        if (result === undefined) {
          if (!res.writableEnded && !res.headersSent) {
            sendError(res, 500, reqId, 'internal error', 'internal');
          }
          return;
        }
        const status = result && typeof result.status === 'number' ? result.status : 200;
        const body = result ? result.body : undefined;
        if (status === 204) {
          if (!res.writableEnded && !res.headersSent) {
            res.writeHead(204, reqId ? { 'X-Request-ID': reqId } : {});
            res.end();
          }
          return;
        }
        const violation = validateResponse(route, body);
        if (violation) {
          console.error(`[mock-api] response contract violation for ${route.id}: ${violation}`);
          sendError(res, 500, reqId, 'invalid mock response', 'internal', { detail: violation });
          return;
        }
        writeJson(res, status, body, reqId);
      } catch (error) {
        if (res.headersSent) {
          try {
            if (!res.writableEnded && !res.destroyed) res.end();
          } catch {
            // ignore
          }
          return;
        }
        if (error instanceof HttpError) {
          let headers = { ...(error.headers ?? {}) };
          if (error.status === 429 && error.extras?.retry_after) {
            headers['Retry-After'] = String(error.extras.retry_after);
          }
          sendError(res, error.status, reqId, error.message, error.code, error.extras, headers);
          return;
        }
        console.error('[mock-api] internal error:', error);
        sendError(res, 500, reqId, 'internal error', 'internal');
      }
    })();

    return true;
  };
}

export function mockApiPlugin() {
  let handler = null;
  const ensure = () => {
    if (!handler) handler = createMockHandler();
    return handler;
  };
  return {
    name: 'chronicles-mock-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (ensure()(req, res)) return;
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (ensure()(req, res)) return;
        next();
      });
    },
  };
}

export { resetMockState, schemaExportCount };

