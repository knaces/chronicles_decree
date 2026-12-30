// Shared helpers for the dev-only in-memory mock API (ui/nuxtui/scripts).
// Tooling only: never imported by src/.

import { randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';

export class HttpError extends Error {
  constructor(status, code, message, extras = {}, headers = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extras = extras;
    this.headers = headers;
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function randomHex(bytes = 16) {
  return randomBytes(bytes).toString('hex');
}

/** Marker for pre-encoded JSON literal text embedded in a mock response body. */
export class RawJson {
  constructor(text) {
    this.text = String(text);
  }
}

function stringifyJsonValue(value, inArray = false) {
  if (value instanceof RawJson) return value.text;
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'undefined' || type === 'function' || type === 'symbol') {
    return inArray ? 'null' : undefined;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stringifyJsonValue(item, true)).join(',')}]`;
  }
  if (type === 'object') {
    const parts = [];
    for (const [key, item] of Object.entries(value)) {
      const serialized = stringifyJsonValue(item, false);
      if (serialized === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${serialized}`);
    }
    return `{${parts.join(',')}}`;
  }
  return undefined;
}

function skipJsonWhitespace(text, index) {
  while (index < text.length && /\s/.test(text[index])) index += 1;
  return index;
}

function skipJsonString(text, index) {
  let i = index + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      if (text[i] === 'u') i += 5;
      else i += 1;
      continue;
    }
    i += 1;
    if (ch === '"') break;
  }
  return i;
}

export function topLevelJsonRawValues(text) {
  const source = String(text ?? '');
  const out = new Map();
  let i = skipJsonWhitespace(source, 0);
  if (source[i] !== '{') return out;
  i += 1;
  i = skipJsonWhitespace(source, i);
  if (source[i] === '}') return out;
  const skipValue = () => {
    i = skipJsonWhitespace(source, i);
    const ch = source[i];
    if (ch === '"') {
      i = skipJsonString(source, i);
      return;
    }
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      i += 1;
      i = skipJsonWhitespace(source, i);
      if (source[i] === close) {
        i += 1;
        return;
      }
      for (;;) {
        i = skipJsonWhitespace(source, i);
        if (ch === '{') {
          if (source[i] !== '"') return;
          i = skipJsonString(source, i);
          i = skipJsonWhitespace(source, i);
          if (source[i] === ':') i += 1;
        }
        skipValue();
        i = skipJsonWhitespace(source, i);
        if (source[i] === ',') {
          i += 1;
          continue;
        }
        if (source[i] === close) {
          i += 1;
          return;
        }
        return;
      }
    }
    while (i < source.length && !/[\s,\]}]/.test(source[i])) i += 1;
  };
  for (;;) {
    i = skipJsonWhitespace(source, i);
    if (source[i] !== '"') break;
    const keyStart = i;
    i = skipJsonString(source, i);
    let key;
    try {
      key = JSON.parse(source.slice(keyStart, i));
    } catch {
      break;
    }
    i = skipJsonWhitespace(source, i);
    if (source[i] !== ':') break;
    i += 1;
    i = skipJsonWhitespace(source, i);
    const valueStart = i;
    skipValue();
    const rawValue = source.slice(valueStart, i).trim();
    const list = out.get(key);
    if (list) list.push(rawValue);
    else out.set(key, [rawValue]);
    i = skipJsonWhitespace(source, i);
    if (source[i] === ',') {
      i += 1;
      continue;
    }
    break;
  }
  return out;
}

export function writeJson(res, status, body, reqId, extraHeaders = {}) {
  if (!res || res.writableEnded || res.destroyed) return;
  const serialized = stringifyJsonValue(body, false);
  const payload = serialized === undefined ? 'null' : serialized;
  res.writeHead(status, {
    'Content-Type': 'application/json',
    ...(reqId ? { 'X-Request-ID': reqId } : {}),
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

export function sendError(res, status, reqId, error, code, extras = {}, extraHeaders = {}) {
  const envelope = { ...extras, error, code };
  if (status === 500 && envelope.request_id === undefined && reqId) envelope.request_id = reqId;
  writeJson(res, status, envelope, reqId, extraHeaders);
}

export function sendBytes(res, status, reqId, buffer, contentType, extraHeaders = {}) {
  if (!res || res.writableEnded || res.destroyed) return;
  const body = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    ...(reqId ? { 'X-Request-ID': reqId } : {}),
    ...extraHeaders,
  });
  res.end(body);
}

export function writeSseHeaders(res, reqId, extraHeaders = {}) {
  if (!res || res.writableEnded || res.destroyed) return false;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no',
    ...(reqId ? { 'X-Request-ID': reqId } : {}),
    ...extraHeaders,
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  if (res.socket && typeof res.socket.setNoDelay === 'function') res.socket.setNoDelay(true);
  return true;
}

// SSE frame matching httpapi/sse.go: id line, optional event line (omitted
// when empty for the ui-state data-only frame shape), single-line JSON data.
export function writeSseFrame(res, id, event, data) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    const frame = event
      ? `id: ${id}\nevent: ${event}\ndata: ${payload}\n\n`
      : `id: ${id}\ndata: ${payload}\n\n`;
    res.write(frame);
    return true;
  } catch {
    return false;
  }
}

export function writeSseComment(res, text) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    res.write(`: ${text}\n\n`);
    return true;
  } catch {
    return false;
  }
}

export function parseCookies(req) {
  const out = {};
  const raw = req.headers?.cookie;
  if (!raw) return out;
  for (const part of String(raw).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) out[name] = decodeURIComponent(value);
  }
  return out;
}

// Mock cookie pair mirrors server session cookies (Path=/, HttpOnly, SameSite=Lax,
// expiry from unix ms). The real edge sets `Secure` only on TLS or trusted
// X-Forwarded-Proto=https; the dev mock is plain HTTP, so cookies stay non-Secure.
export function appendSetCookie(res, name, value, expiresAtMs, { clear = false } = {}) {
  if (!res) return;
  const existing = res.getHeader('Set-Cookie');
  const list = existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)];
  if (clear) {
    list.push(`${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`);
  } else {
    const expires = new Date(expiresAtMs).toUTCString();
    list.push(`${name}=${encodeURIComponent(value)}; Path=/; Expires=${expires}; HttpOnly; SameSite=Lax`);
  }
  res.setHeader('Set-Cookie', list);
}

export function clearCookie(res, name) {
  appendSetCookie(res, name, '', 0, { clear: true });
}

export async function readRawBody(req, cap = 64 * 1024 * 1024) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > cap) {
    req.resume();
    throw new HttpError(413, 'validation', 'request body is too large', { limit: cap });
  }
  return await new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > cap) {
        fail(new HttpError(413, 'validation', 'request body is too large', { limit: cap }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => fail(new HttpError(400, 'validation', `request body error: ${err.message}`)));
    req.on('aborted', () => fail(new HttpError(400, 'validation', 'request aborted')));
  });
}

export function parseMultipart(raw, contentType) {
  const result = { fields: {}, files: [] };
  if (!Buffer.isBuffer(raw) || raw.length === 0) return result;
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  const boundary = match ? (match[1] || match[2]).trim() : null;
  if (!boundary) return result;
  const delimiter = Buffer.from(`--${boundary}`);
  let pos = raw.indexOf(delimiter);
  if (pos === -1) return result;
  pos += delimiter.length;
  while (pos < raw.length) {
    if (raw[pos] === 0x2d && raw[pos + 1] === 0x2d) break;
    if (raw[pos] === 0x0d && raw[pos + 1] === 0x0a) pos += 2;
    else if (raw[pos] === 0x0a) pos += 1;
    const next = raw.indexOf(delimiter, pos);
    const end = next === -1 ? raw.length : next;
    let part = raw.subarray(pos, end);
    if (part.length >= 2 && part[part.length - 2] === 0x0d && part[part.length - 1] === 0x0a) {
      part = part.subarray(0, part.length - 2);
    } else if (part.length >= 1 && part[part.length - 1] === 0x0a) {
      part = part.subarray(0, part.length - 1);
    }
    let headerEnd = part.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (headerEnd === -1) {
      headerEnd = part.indexOf('\n\n');
      sepLen = 2;
    }
    if (headerEnd !== -1) {
      const headerText = part.subarray(0, headerEnd).toString('utf8');
      const content = part.subarray(headerEnd + sepLen);
      const disp = /content-disposition:[^\r\n]*/i.exec(headerText)?.[0] ?? '';
      const nameMatch = /name="([^"]*)"/i.exec(disp);
      const fnMatch = /filename="([^"]*)"/i.exec(disp);
      const ctMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
      const fieldName = nameMatch ? nameMatch[1] : '';
      if (fnMatch) {
        result.files.push({
          field: fieldName,
          filename: fnMatch[1] || 'upload.bin',
          contentType: ctMatch ? ctMatch[1].trim() : 'application/octet-stream',
          data: content,
        });
      } else {
        result.fields[fieldName] = content.toString('utf8');
      }
    }
    if (next === -1) break;
    pos = next + delimiter.length;
  }
  return result;
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item === undefined ? null : item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/** Sparse merge: objects merge recursively, null deletes, arrays/scalars replace. */
export function mergeSparse(base, patch) {
  const out = isPlainObject(base) ? cloneJson(base) : {};
  if (!isPlainObject(patch)) return out;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete out[key];
    } else if (isPlainObject(value)) {
      out[key] = mergeSparse(isPlainObject(out[key]) ? out[key] : {}, value);
    } else {
      out[key] = cloneJson(value);
    }
  }
  return out;
}

export function applyClear(base, clear) {
  const out = isPlainObject(base) ? cloneJson(base) : {};
  if (!Array.isArray(clear)) return out;
  for (const raw of clear) {
    const parts = String(raw).split('.');
    if (parts.some((p) => p === '')) continue;
    let cur = out;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!isPlainObject(cur[parts[i]])) {
        cur = null;
        break;
      }
      cur = cur[parts[i]];
    }
    if (cur && typeof cur === 'object') delete cur[parts[parts.length - 1]];
  }
  return out;
}

export function getPath(obj, path) {
  let cur = obj;
  for (const part of path.split('.')) {
    if (!isPlainObject(cur) && !Array.isArray(cur)) return undefined;
    if (cur === null || cur === undefined || !(part in cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function deepMerge(base, patch) {
  const out = isPlainObject(base) ? cloneJson(base) : {};
  if (!isPlainObject(patch)) return out;
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = cloneJson(value);
    }
  }
  return out;
}

export function clampInt(value, def, max) {
  if (!Number.isFinite(value) || value <= 0) return def;
  return Math.min(value, max);
}

export function countTokens(text) {
  return Math.ceil(String(text ?? '').length / 4);
}

export function termsMatch(text, q) {
  const terms = String(q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return true;
  const hay = String(text ?? '').toLowerCase();
  return terms.every((term) => hay.includes(term));
}

export function slugify(input, fallback = 'item') {
  const slug = String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

export const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

export function makePngBuffer() {
  return Buffer.from(PNG_1X1_BASE64, 'base64');
}

function pngChunkBuffer(type, data) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length, 0);
  const typeBytes = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, body])) >>> 0, 0);
  return Buffer.concat([length, typeBytes, body, crc]);
}

/** Build a valid 1x1 PNG carrying one tEXt chunk with keyword + text. */
export function makePngWithTextChunk(keyword, text) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = pngChunkBuffer('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
  const textChunk = pngChunkBuffer(
    'tEXt',
    Buffer.concat([Buffer.from(String(keyword), 'latin1'), Buffer.from([0]), Buffer.from(String(text), 'utf8')]),
  );
  const iend = pngChunkBuffer('IEND', Buffer.alloc(0));
  return Buffer.concat([signature, ihdr, textChunk, iend]);
}

/** Build a SillyTavern PNG card (base64 JSON card in tEXt `chara`/`ccv3`). */
export function makeSillyTavernPng(card, keyword = 'chara') {
  const encoded = Buffer.from(JSON.stringify(card), 'utf8').toString('base64');
  return makePngWithTextChunk(keyword, encoded);
}

export const SILLYTAVERN_CARD_FIXTURE = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: 'Mira',
    description: 'A steady scout.',
    personality: 'Calm and observant.',
    scenario: 'At the camp gate.',
    first_mes: 'Hello there.',
    alternate_greetings: ['Alt greeting.'],
    creator_notes: 'Card note.',
    mes_example: '<START> example',
    system_prompt: 'Stay in character.',
    post_history_instructions: 'Keep replies short.',
    creator: 'Alice',
    character_version: '1.2',
    tags: ['scout', 'fantasy'],
    character_book: {
      name: 'Mira Lore',
      entries: [
        { comment: 'Sword', keys: ['sword'], content: 'Sword lore', insertion_order: 1 },
        { comment: 'Camp', keys: ['camp'], content: 'Camp lore', insertion_order: 0 },
      ],
    },
  },
};

export const SILLYTAVERN_WORLDINFO_FIXTURE = {
  name: 'WInfo',
  entries: {
    0: { comment: 'North Gate', key: ['gate'], content: 'The north gate is guarded.' },
    1: { comment: 'Pier', key: ['pier'], content: 'Old timber pier.', insertion_order: -1 },
  },
};

export function detectImageMime(data) {
  if (!Buffer.isBuffer(data) || data.length === 0) return null;
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (
    data.length >= 12 &&
    data.toString('ascii', 0, 4) === 'RIFF' &&
    data.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (data.length >= 6) {
    const sig = data.toString('ascii', 0, 6);
    if (sig === 'GIF87a' || sig === 'GIF89a') return 'image/gif';
  }
  return null;
}

// --- Entity identity (mirrors server/internal/identity) ----------------------
// Canonical name: <code>[<symbol>]_<display> where code is a 3-char base36
// ((YY*366)+dayOfYear) UTC date code and symbol is an optional slot.

const IDENTITY_PREFIX_RE = /^[0-9@A-Z]{3,4}_/;
const IDENTITY_BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const IDENTITY_SYMBOLS = '0123456789@ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function identityBase36(value, width) {
  let v = value;
  if (v <= 0) return '0'.repeat(width);
  let out = '';
  while (v > 0) {
    out = IDENTITY_BASE36[v % 36] + out;
    v = Math.floor(v / 36);
  }
  return out.padStart(width, '0');
}

function identityParseBase36(text) {
  let value = 0;
  for (const ch of String(text ?? '')) {
    const index = IDENTITY_BASE36.indexOf(ch);
    if (index === -1) return null;
    value = value * 36 + index;
  }
  return value;
}

/** 3-char base36 date code ((YY*366)+dayOfYear) in UTC. */
export function identityDateCode(date = new Date()) {
  const year = date.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const dayOfYear = Math.floor((Date.UTC(year, date.getUTCMonth(), date.getUTCDate()) - start) / 86400000) + 1;
  return identityBase36((year % 100) * 366 + dayOfYear, 3);
}

/** YYYY-MM-DD UTC date. */
export function identityFormatDate(date) {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function identityHasPrefix(name) {
  return IDENTITY_PREFIX_RE.test(String(name ?? ''));
}

export function identityCodeOf(name) {
  const m = IDENTITY_PREFIX_RE.exec(String(name ?? ''));
  return m ? m[0].slice(0, -1) : '';
}

export function identityDisplayName(name) {
  return String(name ?? '').replace(IDENTITY_PREFIX_RE, '');
}

export function identityCanonical(code, display) {
  const c = String(code ?? '').trim();
  const d = String(display ?? '').trim();
  return c ? `${c}_${d}` : d;
}

/** Decodes a 3+ char date code back to YYYY-MM-DD UTC ('' when invalid). */
export function identityCodeToDate(codeRaw) {
  const code = String(codeRaw ?? '').trim();
  if (code.length < 3) return '';
  const value = identityParseBase36(code.slice(0, 3));
  if (value === null || value <= 0) return '';
  let year = Math.floor(value / 366);
  let day = value % 366;
  if (day === 0) {
    year -= 1;
    day = 366;
  }
  if (year < 0 || year > 99 || day < 1 || day > 366) return '';
  const t = new Date(Date.UTC(2000 + year, 0, 1));
  t.setUTCDate(t.getUTCDate() + day - 1);
  if (t.getUTCFullYear() !== 2000 + year) return '';
  return identityFormatDate(t);
}

/** YYYY-MM-DD UTC date decoded from a canonical name's date code ('' if none). */
export function identityCreatedDate(name) {
  const code = identityCodeOf(name);
  if (code.length < 3) return '';
  return identityCodeToDate(code.slice(0, 3));
}

/** Validates created_date (YYYY-MM-DD, 2000..2099, representable date code). */
export function identityParseCreatedDate(raw) {
  const s = String(raw ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return { error: `created_date ${JSON.stringify(raw)} must be a real YYYY-MM-DD date` };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const t = new Date(Date.UTC(year, month - 1, day));
  if (t.getUTCFullYear() !== year || t.getUTCMonth() !== month - 1 || t.getUTCDate() !== day) {
    return { error: `created_date ${JSON.stringify(raw)} must be a real YYYY-MM-DD date` };
  }
  if (year < 2000 || year > 2099) {
    return { error: `created_date ${JSON.stringify(raw)} must be between 2000-01-01 and 2099-12-31` };
  }
  const code = identityDateCode(t);
  if (identityCodeToDate(code) !== s) {
    return { error: `created_date ${JSON.stringify(raw)} is not representable as a date code` };
  }
  return { code, date: s };
}

/** First free canonical name for display under code (plain then code+symbol). */
export function identityAllocate(code, display, taken) {
  const c = String(code ?? '').trim();
  const d = String(display ?? '').trim();
  if (!c) return null;
  if (!taken) return identityCanonical(c, d);
  const plain = identityCanonical(c, d);
  if (!taken(plain)) return plain;
  for (const sym of IDENTITY_SYMBOLS) {
    const candidate = identityCanonical(c + sym, d);
    if (!taken(candidate)) return candidate;
  }
  return null;
}

export function makeSvgBuffer(title = 'Mock image', subtitle = '', hue = 210, width = 512, height = 512) {
  const escapeXml = (text) =>
    String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const t = escapeXml(title);
  const s = escapeXml(subtitle);
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`,
    `<stop offset="0%" stop-color="hsl(${hue}, 55%, 32%)"/>`,
    `<stop offset="100%" stop-color="hsl(${(hue + 60) % 360}, 65%, 18%)"/>`,
    `</linearGradient></defs>`,
    `<rect width="${width}" height="${height}" fill="url(#g)"/>`,
    `<text x="50%" y="${Math.round(height * 0.8)}" text-anchor="middle" font-family="sans-serif" font-size="${Math.max(14, Math.round(width / 22))}" fill="#f4ead8">${t}</text>`,
    `<text x="50%" y="${Math.round(height * 0.88)}" text-anchor="middle" font-family="sans-serif" font-size="${Math.max(11, Math.round(width / 32))}" fill="#d8c9b0">${s}</text>`,
    `</svg>`,
  ].join('');
  return Buffer.from(svg, 'utf8');
}

/** A tenth of a second of silence as a playable WAV file. */
export const makeSilentWav = () => makeWav(800, () => 0);

/** A soft tone, for the tracks of the mock. */
export const makeToneWav = (hertz, seconds) =>
  makeWav(8000 * seconds, (at) => 0.2 * Math.sin((2 * Math.PI * hertz * at) / 8000));

function makeWav(samples, levelAt) {
  const out = Buffer.alloc(44 + samples);
  for (let at = 0; at < samples; at += 1) out[44 + at] = Math.round(128 + 127 * levelAt(at));
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(8000, 24);
  out.writeUInt32LE(8000, 28);
  out.writeUInt16LE(1, 32);
  out.writeUInt16LE(8, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples, 40);
  return out;
}
