// Pure URL / window-name builders for the surface hosts. No stores, no DOM.
import type { SurfaceContext } from './types';

export type QueryPrimitive = string | number | boolean | null | undefined;
export type QueryInput = Record<string, QueryPrimitive | QueryPrimitive[]>;

/** Base URL normalized to end with a slash (`/` default; `/<theme>/` under a prefix). */
export function normalizeBase(base?: string | null): string {
  const raw = base && base.length > 0 ? base : '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

/** Join a serving base with an app-relative path (leading slash on path ignored). */
export function joinBase(base: string | null | undefined, path: string): string {
  return `${normalizeBase(base)}${path.replace(/^\/+/, '')}`;
}

/** Convert a surface context into the `/popout/<surface>` query parameter map. */
export function contextQuery(ctx?: SurfaceContext): Record<string, string> {
  const out: Record<string, string> = {};
  if (!ctx) return out;
  if (ctx.chatId) out.chat = ctx.chatId;
  if (ctx.tab) out.tab = ctx.tab;
  if (ctx.turn !== undefined && Number.isFinite(ctx.turn)) out.turn = String(ctx.turn);
  if (ctx.entityKind) out.entity_kind = ctx.entityKind;
  if (ctx.entityId) out.entity_id = ctx.entityId;
  if (ctx.extra) {
    for (const [key, value] of Object.entries(ctx.extra)) {
      if (key.length > 0 && value !== undefined && value !== '') out[key] = value;
    }
  }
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

/** Full URL for a page route opened in its own browser window. */
export function buildPageWindowUrl(
  path: string,
  query?: QueryInput | string | null,
  base?: string | null,
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const [pathname, existing = ''] = normalizedPath.split('?', 2);
  let qs = '';
  if (typeof query === 'string') qs = query.replace(/^\?/, '');
  else if (query) qs = buildQueryString(query);
  const combined = [existing, qs].filter((part) => part.length > 0).join('&');
  return joinBase(base, combined ? `${pathname}?${combined}` : (pathname ?? '/'));
}

/** Browser window target name for a surface instance (re-open focuses it). */
export function windowNameForSurface(surfaceId: string, instanceKey: string): string {
  return `surface:${surfaceId}:${instanceKey}`.replace(/\s+/g, '_');
}

/** Browser window target name for a page window (keyed by its URL). */
export function windowNameForPage(url: string): string {
  return `page:${url}`.replace(/\s+/g, '_');
}
