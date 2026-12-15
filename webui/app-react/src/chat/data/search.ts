// Chat-scoped history search read (ui-remaining-surfaces.md 13 P5.4a, row 6).
// One seam for `GET /search` with `scope=chat` (search_routes.go:13): the
// history browser debounces a call per query, replaces its rows with the hits,
// and pages them with `offset`. The index the search filters over is the stream's
// own `chatKeys.turns` query - this module reads no turns.
//
// The server owns the caps (`DefaultSearchLimit` 20, `MaxSearchLimit` 100,
// `MaxSearchOffset` 500); this module only names the default page size. Filters
// are sent only when defined: an `all` choice is the absence of the parameter,
// never the literal string.

import { apiJSON } from "../../api/http";
import type { SearchResponse } from "./wire";

/** `storage.DefaultSearchLimit` (storage/search.go:52): one request page. */
export const SEARCH_PAGE_SIZE = 20;
/**
 * `httpapi` `MaxSearchOffset` (search_routes.go:25-111): deeper offsets are
 * clamped, so a caller must stop paging here or it never terminates.
 */
export const MAX_SEARCH_OFFSET = 500;

export interface ChatSearchFilters {
  /** FTS5 text, trimmed; a blank query is refused rather than requested. */
  q: string;
  /** `user`/`assistant`/`system`; absent means every role. */
  role?: string;
  /** `party`/`universe`/`greeting`; absent means every origin. */
  origin?: string;
  /** Positive party member id; absent means every speaker. */
  member?: number;
  limit?: number;
  offset?: number;
}

/**
 * One page of ranked hits inside `chatId`. `q` is trimmed and must be non-empty:
 * an empty query would ask the server for an unranked recent listing, which is
 * browse mode and belongs to the turn index, so no request is issued.
 */
export function fetchChatSearch(
  chatId: number,
  filters: ChatSearchFilters,
): Promise<SearchResponse> {
  const q = filters.q.trim();
  if (q === "") return Promise.reject(new Error("fetchChatSearch: q must not be empty"));
  const role = filters.role === undefined ? "" : `&role=${encodeURIComponent(filters.role)}`;
  const origin =
    filters.origin === undefined ? "" : `&origin=${encodeURIComponent(filters.origin)}`;
  const member = filters.member === undefined ? "" : `&member=${filters.member}`;
  const limit = filters.limit ?? SEARCH_PAGE_SIZE;
  const offset = filters.offset ?? 0;
  const query = `?scope=chat&chat=${chatId}&q=${encodeURIComponent(q)}${role}${origin}${member}`;
  return apiJSON<SearchResponse>(`/search${query}&limit=${limit}&offset=${offset}`);
}
