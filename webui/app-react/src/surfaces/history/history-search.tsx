// History search mode (ui-remaining-surfaces.md 13 P5.4a row 11, 9.6). One hook
// runs the 300 ms debounced `GET /search` over the chat scope, keeps the hit
// pages, and resolves a click to an opener before the jump (D-4a-3). Results
// replace the index in place; the browser renders hits through the same
// `IndexList`, so this module owns no list, no scroller, and no virtualizer.
//
// No turns request is issued here: when a hit's owning boundary is older than
// the loaded turn pages, `openHit` pages the one `chatKeys.turns` infinite query
// through the source the browser hands it, then resolves again.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@mantine/hooks";
import { announce } from "../../a11y/announcer";
import type { ChatTurn, SearchHit } from "../../chat/data/wire";
import { fetchChatSearch, MAX_SEARCH_OFFSET, SEARCH_PAGE_SIZE } from "../../chat/data/search";
import { chatKeys } from "../../chat/data/keys";
import { jumpToTurn, resolveHitTurnKey } from "./jump";
import { formatHistoryTime } from "./turn-index";

/** Search-as-you-type debounce (9.6 locked 300 ms). */
export const SEARCH_DEBOUNCE_MS = 300;

/** The notice a hit with no loadable owner reports (local surface text). */
export const TURN_NOT_LOADED = "Turn not loaded";

export interface HistorySearchFilters {
  role?: string;
  origin?: string;
  member?: number;
}

/**
 * The browser's one turn-page source: the loaded rows, whether an older page
 * remains, and a fetch that answers with the freshly loaded rows and the new
 * continuation state (a click's closure must not read a stale render).
 */
export interface TurnPageSource {
  rows: readonly ChatTurn[];
  hasNextPage: boolean;
  fetchOlder(): Promise<{ rows: readonly ChatTurn[]; hasNextPage: boolean } | null>;
}

export interface HistorySearchArgs {
  chatId: number;
  /** Raw input text; the hook trims and debounces it. */
  query: string;
  filters: HistorySearchFilters;
  turns: TurnPageSource;
  /** Bumped by the header Refresh so the same term is asked again. */
  refreshToken: number;
}

export interface HistorySearchResult {
  /** The debounced term the current hits belong to; "" before the first fetch. */
  term: string;
  hits: SearchHit[];
  /** Waiting for the current term's first page (the index stays visible). */
  pending: boolean;
  isError: boolean;
  refetch(): void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  notice: string | null;
  /** Resolves the hit's owner (paging the turn query when needed) then jumps. */
  openHit(hit: SearchHit): void;
}

/**
 * The one search cache: the `chatKeys.search` prefix plus term + filters +
 * refresh token. The prefix lives in `chat/data/keys.ts` so an invalidation can
 * name every search page for the chat; no other module names a search key.
 */
function searchKey(
  chatId: number,
  term: string,
  filters: HistorySearchFilters,
  token: number,
): readonly unknown[] {
  return [
    ...chatKeys.search(chatId),
    term,
    filters.role ?? "",
    filters.origin ?? "",
    filters.member ?? 0,
    token,
  ];
}

/** First copy of each hit wins; a hit names one row, so a chat:turn pair is its id. */
function dedupeHits(hits: readonly SearchHit[]): SearchHit[] {
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const hit of hits) {
    const key = `${hit.chat_id}:${hit.turn_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

export function useHistorySearch(args: HistorySearchArgs): HistorySearchResult {
  const { chatId, query, filters, turns, refreshToken } = args;
  const [term] = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const [notice, setNotice] = useState<string | null>(null);

  const search = useInfiniteQuery({
    queryKey: searchKey(chatId, term, filters, refreshToken),
    queryFn: ({ pageParam }: { pageParam: number }) =>
      fetchChatSearch(chatId, { ...filters, q: term, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last: { hits: SearchHit[] }, all: { hits: SearchHit[] }[]) => {
      // A short page ends the result set; so does the server's offset clamp.
      if (last.hits.length < SEARCH_PAGE_SIZE) return undefined;
      const next = all.reduce((count, page) => count + page.hits.length, 0);
      return next >= MAX_SEARCH_OFFSET ? undefined : next;
    },
    enabled: term !== "",
    placeholderData: keepPreviousData,
  });

  const hits = useMemo(
    () => dedupeHits(search.data?.pages.flatMap((page) => page.hits) ?? []),
    [search.data],
  );

  useEffect(() => {
    setNotice(null);
  }, [term]);

  // The index stays visible until the debounced term has an answer: the first
  // keystroke (term still "") and the first fetch of a term both count.
  const pending =
    query.trim() !== "" &&
    (term === "" || (search.data === undefined && search.isFetching));
  const searchActive = query.trim() !== "" && term !== "";

  // One announcement per completed term: a keystroke that leaves the term
  // unchanged never repeats the count, and a cleared query announces nothing.
  // Placeholder (previous-term) data and an error answer speak nothing.
  const announcedTerm = useRef<string | null>(null);
  useEffect(() => {
    if (!searchActive) {
      announcedTerm.current = null;
      return;
    }
    if (
      pending ||
      search.isError ||
      search.isPlaceholderData ||
      search.data === undefined
    ) {
      return;
    }
    if (announcedTerm.current === term) return;
    announcedTerm.current = term;
    const count = hits.length;
    announce(`${count} ${count === 1 ? "result" : "results"} for "${term}"`, {
      key: "history-search",
    });
  }, [
    searchActive,
    pending,
    term,
    search.isError,
    search.isPlaceholderData,
    search.data,
    hits.length,
  ]);

  const openHit = useCallback(
    (hit: SearchHit): void => {
      setNotice(null);
      void (async () => {
        let rows = turns.rows;
        let hasNext = turns.hasNextPage;
        for (;;) {
          const opener = resolveHitTurnKey(rows, hit);
          if (opener !== null) {
            jumpToTurn(chatId, opener);
            return;
          }
          if (!hasNext) {
            setNotice(TURN_NOT_LOADED);
            return;
          }
          const older = await turns.fetchOlder();
          if (older === null) {
            setNotice(TURN_NOT_LOADED);
            return;
          }
          rows = older.rows;
          hasNext = older.hasNextPage;
        }
      })();
    },
    [chatId, turns],
  );

  return {
    term,
    hits,
    pending,
    isError: search.isError,
    refetch: () => void search.refetch(),
    hasMore: search.hasNextPage === true,
    loadingMore: search.isFetchingNextPage,
    loadMore: () => void search.fetchNextPage(),
    notice,
    openHit,
  };
}

/** One highlighted or plain piece of a hit's snippet. */
export interface SnippetPart {
  text: string;
  highlight: boolean;
}

/**
 * `highlights` are rune ranges into `snippet` (`storage.SearchHighlight`), so the
 * string is split by code point (`Array.from`), never by UTF-16 unit. Out-of-range
 * spans are clamped and overlaps merge into one mark.
 */
export function snippetParts(
  snippet: string,
  highlights?: { start: number; end: number }[],
): SnippetPart[] {
  const chars = Array.from(snippet);
  const spans = (highlights ?? [])
    .map((span) => ({
      start: Math.max(0, Math.min(chars.length, span.start)),
      end: Math.max(0, Math.min(chars.length, span.end)),
    }))
    .filter((span) => span.end > span.start)
    .sort((left, right) => left.start - right.start);

  const parts: SnippetPart[] = [];
  let cursor = 0;
  for (const span of spans) {
    const start = Math.max(cursor, span.start);
    if (start > cursor) {
      parts.push({ text: chars.slice(cursor, start).join(""), highlight: false });
    }
    const end = Math.max(start, span.end);
    if (end > start) {
      const text = chars.slice(start, end).join("");
      const last = parts[parts.length - 1];
      // Contiguous/overlapping spans stay one mark instead of adjacent marks.
      if (last !== undefined && last.highlight) last.text += text;
      else parts.push({ text, highlight: true });
    }
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < chars.length) {
    parts.push({ text: chars.slice(cursor).join(""), highlight: false });
  }
  return parts;
}

const HIT_STYLE = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: 2,
  width: "100%",
  minWidth: 0,
  padding: "6px 8px",
  background: "none",
  border: 0,
  borderBottom: "1px solid var(--ui-border)",
  color: "inherit",
  font: "inherit",
  textAlign: "left",
  cursor: "pointer",
} as const;

const HIT_META_STYLE = {
  display: "flex",
  flexWrap: "wrap",
  gap: "var(--ui-space-1)",
  alignItems: "center",
  minWidth: 0,
} as const;

const SNIPPET_STYLE = {
  minWidth: 0,
  overflowWrap: "anywhere",
} as const;

export interface SearchHitRowProps {
  hit: SearchHit;
  onOpen(): void;
}

/** One search result: owner, role, origin, highlighted snippet, and time. */
export function SearchHitRow({ hit, onOpen }: SearchHitRowProps): ReactElement {
  return (
    <button
      type="button"
      data-ui-history-hit={hit.turn_id}
      onClick={onOpen}
      style={HIT_STYLE}
    >
      <span data-ui-history-hit-meta="true" style={HIT_META_STYLE}>
        <span data-ui-history-hit-owner="true">{hit.owner === "" ? "System" : hit.owner}</span>
        <span data-ui-history-hit-role="true" style={{ color: "var(--ui-text-dim)" }}>
          {hit.role}
        </span>
        {hit.origin === undefined ? null : (
          <span data-ui-history-hit-origin="true" style={{ color: "var(--ui-text-dim)" }}>
            {hit.origin}
          </span>
        )}
        <span data-ui-history-hit-time="true" style={{ color: "var(--ui-text-dim)" }}>
          {formatHistoryTime(hit.created_at)}
        </span>
      </span>
      <span data-ui-history-snippet="true" style={SNIPPET_STYLE}>
        {snippetParts(hit.snippet, hit.highlights).map((part, index) =>
          part.highlight ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
        )}
      </span>
    </button>
  );
}
