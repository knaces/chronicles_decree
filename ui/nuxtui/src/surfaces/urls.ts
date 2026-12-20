// Pure URL / window-name builders for the surface hosts. No stores, no DOM.
import type { SurfaceContext } from './types';

export type QueryPrimitive = string | number | boolean | null | undefined;

/** Base URL normalized to end with a slash (`/` default; `/<theme>/` under a prefix). */
export function normalizeBase(base?: string | null): string {
  const raw = base && base.length > 0 ? base : '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

/** Join a serving base with an app-relative path (leading slash on path ignored). */
export function joinBase(base: string | null | undefined, path: string): string {
  return `${normalizeBase(base)}${path.replace(/^\/+/, '')}`;
}

/** URL query value shape accepted by the popout route decoder. */
export type SurfaceQueryParam = string | null | undefined;
export type SurfaceQuery = Record<string, SurfaceQueryParam | SurfaceQueryParam[]>;

const CANONICAL_QUERY_KEYS: ReadonlySet<string> = new Set([
  'chat',
  'tab',
  'turn',
  'entity_kind',
  'entity_id',
]);

/** True when a flat extra key collides with a canonical query/context field. */
function isCanonicalQueryKey(key: string): boolean {
  return CANONICAL_QUERY_KEYS.has(key);
}

/** Preserve a non-empty string (whitespace-only values count as absent). */
export function nonEmptyTrimmed(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * Copy flat extras, dropping canonical context keys and empty values.
 * Canonical fields always win; returns undefined when nothing survives.
 */
export function stripCanonicalExtras(
  extra?: Record<string, unknown> | null,
): Record<string, string> | undefined {
  if (!extra) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(extra)) {
    if (key.length === 0 || isCanonicalQueryKey(key)) continue;
    if (typeof value !== 'string' || value.length === 0) continue;
    out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** First non-empty string in a route query value (arrays take the first non-empty item). */
function firstQueryString(value: SurfaceQueryParam | SurfaceQueryParam[]): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && item.length > 0) return item;
    }
    return undefined;
  }
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Decode `/popout/:surface` query params into a pinned surface context.
 * Canonical keys stay typed fields (whitespace-only entity fields are absent);
 * every other non-empty non-canonical key becomes a flat extra.
 */
export function surfaceContextFromQuery(surfaceId: string, query: SurfaceQuery): SurfaceContext {
  const ctx: SurfaceContext = { surfaceId };
  const chatId = firstQueryString(query.chat);
  if (chatId) ctx.chatId = chatId;
  const tab = firstQueryString(query.tab);
  if (tab) ctx.tab = tab;
  const turnRaw = firstQueryString(query.turn);
  if (turnRaw !== undefined) {
    const turn = Number(turnRaw);
    if (Number.isFinite(turn)) ctx.turn = turn;
  }
  const entityKind = nonEmptyTrimmed(firstQueryString(query.entity_kind));
  if (entityKind) ctx.entityKind = entityKind;
  const entityId = nonEmptyTrimmed(firstQueryString(query.entity_id));
  if (entityId) ctx.entityId = entityId;

  const rawExtra: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    const first = firstQueryString(value);
    if (first !== undefined) rawExtra[key] = first;
  }
  const extra = stripCanonicalExtras(rawExtra);
  if (extra) ctx.extra = extra;
  return ctx;
}

/**
 * Convert a surface context into the `/popout/<surface>` query parameter map.
 * Canonical fields always win; canonical keys and empty values in `extra` are
 * dropped so extras can never override route/context params.
 */
export function contextQuery(ctx?: SurfaceContext): Record<string, string> {
  const out: Record<string, string> = {};
  if (!ctx) return out;
  if (ctx.chatId) out.chat = ctx.chatId;
  if (ctx.tab) out.tab = ctx.tab;
  if (ctx.turn !== undefined && Number.isFinite(ctx.turn)) out.turn = String(ctx.turn);
  const entityKind = nonEmptyTrimmed(ctx.entityKind);
  if (entityKind) out.entity_kind = entityKind;
  const entityId = nonEmptyTrimmed(ctx.entityId);
  if (entityId) out.entity_id = entityId;
  const extra = stripCanonicalExtras(ctx.extra);
  if (extra) Object.assign(out, extra);
  return out;
}

/** Build a deterministic query string (sorted extra keys keep URLs stable). */
export function buildQueryString(query: Record<string, QueryPrimitive | QueryPrimitive[]>): string {
  const params = new URLSearchParams();
  const keys = Object.keys(query).sort();
  for (const key of keys) {
    const value = query[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined || item === null) continue;
        params.append(key, String(item));
      }
      continue;
    }
    if (value === '') continue;
    params.append(key, String(value));
  }
  return params.toString();
}

/** App-relative popout path + query string (no serving base). */
export function buildPopoutPath(surfaceId: string, ctx?: SurfaceContext): string {
  const path = `/popout/${encodeURIComponent(surfaceId)}`;
  const qs = buildQueryString(contextQuery(ctx));
  return qs ? `${path}?${qs}` : path;
}

/** Full popout URL including the serving base. */
export function buildPopoutUrl(
  surfaceId: string,
  ctx?: SurfaceContext,
  base?: string | null,
): string {
  return joinBase(base, buildPopoutPath(surfaceId, ctx));
}

/** Browser window target name for a surface instance (re-open focuses it). */
export function windowNameForSurface(surfaceId: string, instanceKey: string): string {
  return `surface:${surfaceId}:${instanceKey}`.replace(/\s+/g, '_');
}
