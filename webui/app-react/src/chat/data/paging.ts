// Turn paging for `onRequestTurn` (ui-chat-stream.md 6.4). Pages live in the
// Query cache as one infinite, newest-first list; this module only appends,
// never replaces, and stops as soon as the requested opener is loaded. A
// concurrent request for the same turn joins the in-flight scan, and a page
// cursor already in flight is fetched once. `mergeTurnHistory` is the one
// in-place updater: the sync snapshot's newest window refreshes loaded rows by
// id without touching a page cursor.
//
// The media gallery reuses the same shape (ui-remaining-surfaces.md 13 P5.3b,
// D-A): `ImagePages` is the one infinite list behind `chatKeys.images`, so the
// stream's inline block and the media panel read one cache, page cursor, and
// `has_more` signal.

import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { chatKeys } from "./keys";
import type { ChatImage, ChatTurn, ImagesWindow, TurnWindowPage } from "./wire";

/** Page param: the `before` cursor; `undefined` is the first (newest) page. */
export type TurnPages = InfiniteData<TurnWindowPage, number | undefined>;

export function fetchTurnPage(chatId: number, before?: number): Promise<TurnWindowPage> {
  const query = before === undefined ? "" : `?before=${before}`;
  return apiJSON<TurnWindowPage>(`/chats/${chatId}/turns${query}`);
}

/**
 * One committed turn row (`GET /chats/{id}/turns/{turnID}`, turn_routes.go:145):
 * a bare `ChatTurn` with no page envelope, so a window opened for an old turn
 * reads exactly that row instead of walking the pages.
 */
export function fetchTurn(chatId: number, turnId: number): Promise<ChatTurn> {
  return apiJSON<ChatTurn>(`/chats/${chatId}/turns/${turnId}`);
}

/** `has_more`/`next_before` are the only continuation signal (6.4). */
export function nextTurnPageParam(last: TurnWindowPage): number | undefined {
  return last.has_more ? last.next_before : undefined;
}

/** A row that opens a turn: a user row or a greeting (server turnoverlay.go:15). */
export function isBoundaryRow(row: ChatTurn): boolean {
  return row.role === "user" || row.origin === "greeting" || row.meta?.owner_kind === "greeting";
}

/** Appends one page; an existing cursor is never appended twice. */
export function appendTurnPage(
  queryClient: QueryClient,
  chatId: number,
  page: TurnWindowPage,
  cursor: number | undefined,
): void {
  queryClient.setQueryData<TurnPages>(chatKeys.turns(chatId), (current) => {
    if (!current) return { pages: [page], pageParams: [cursor] };
    if (current.pageParams.includes(cursor)) return current;
    return { pages: [...current.pages, page], pageParams: [...current.pageParams, cursor] };
  });
}

/**
 * Merges the sync snapshot's history window into the loaded pages by id: a
 * known row is replaced, an id in no page is appended to page 0, and every page
 * re-sorts newest-first. Page cursors and `has_more`/`next_before` stay, so the
 * pager's continuation state survives. Without loaded pages the infinite query
 * owns page 0 and nothing merges; an unchanged merge returns the same object.
 */
export function mergeTurnHistory(
  queryClient: QueryClient,
  chatId: number,
  history: readonly ChatTurn[],
): void {
  const current = queryClient.getQueryData<TurnPages>(chatKeys.turns(chatId));
  if (!current || current.pages.length === 0) return;
  const fresh = new Map<number, ChatTurn>();
  for (const row of history) {
    if (row.id > 0) fresh.set(row.id, row);
  }
  if (fresh.size === 0) return;
  const known = new Set<number>();
  for (const page of current.pages) {
    for (const row of page.turns) known.add(row.id);
  }

  let changed = false;
  const pages = current.pages.map((page, index) => {
    const merged = new Map<number, ChatTurn>();
    for (const row of page.turns) {
      const snapshot = fresh.get(row.id);
      if (snapshot !== undefined && snapshot !== row) changed = true;
      merged.set(row.id, snapshot ?? row);
    }
    if (index === 0) {
      for (const [id, row] of fresh) {
        if (known.has(id) || merged.has(id)) continue;
        merged.set(id, row);
        changed = true;
      }
    }
    const turns = [...merged.values()].sort(
      (left, right) => right.position - left.position || right.id - left.id,
    );
    const same =
      turns.length === page.turns.length && turns.every((row, at) => row === page.turns[at]);
    if (same) return page;
    changed = true;
    return { ...page, turns };
  });
  if (!changed) return;
  queryClient.setQueryData<TurnPages>(chatKeys.turns(chatId), {
    pages,
    pageParams: current.pageParams,
  });
}

// ---------------------------------------------------------------------------
// Image paging (ui-remaining-surfaces.md 13 P5.3b, D-A)
// ---------------------------------------------------------------------------

/** Page param: the `before` display-position cursor; `undefined` is the newest page. */
export type ImagePages = InfiniteData<ImagesWindow, number | undefined>;

/** The server's default page size; it caps at 200 and never pages smaller. */
const IMAGE_PAGE_LIMIT = 100;

/** One gallery page: newest first, each page ascending by `(position, id)`. */
export function fetchImagePage(chatId: number, before?: number): Promise<ImagesWindow> {
  const cursor = before === undefined ? "" : `&before=${before}`;
  return apiJSON<ImagesWindow>(`/chats/${chatId}/images?limit=${IMAGE_PAGE_LIMIT}${cursor}`);
}

/** Same continuation signal as the turn pager: `has_more`/`next_before` only. */
export function nextImagePageParam(last: ImagesWindow): number | undefined {
  return last.has_more ? last.next_before : undefined;
}

/**
 * The loaded rows across every page, first page first. Two pages can name one
 * image (an invalidation can refetch an overlapping window), so the first copy
 * wins and the row order the server sent is kept: the caller sorts by
 * `(position, id)` and groups by `anchor_turn_id`.
 */
export function flattenImages(data?: ImagePages): ChatImage[] {
  if (!data) return [];
  const seen = new Set<number>();
  const out: ChatImage[] = [];
  for (const page of data.pages) {
    for (const image of page.images) {
      if (seen.has(image.id)) continue;
      seen.add(image.id);
      out.push(image);
    }
  }
  return out;
}

/** `turn:<openerId>` -> opener id; any other key is not a turn. */
export function parseTurnKey(turnKey: string): number | null {
  const match = /^turn:(\d+)$/.exec(turnKey);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export interface TurnPager {
  /** True when the opener is loaded (after fetching pages if needed). */
  requestTurn(turnKey: string): Promise<boolean>;
}

export interface TurnPagerOptions {
  queryClient: QueryClient;
  chatId: number;
}

export function createTurnPager({ queryClient, chatId }: TurnPagerOptions): TurnPager {
  const pending = new Map<string, Promise<boolean>>();
  const pages = new Map<number | undefined, Promise<TurnWindowPage>>();

  const loaded = (): TurnPages | undefined =>
    queryClient.getQueryData<TurnPages>(chatKeys.turns(chatId));

  const hasTurn = (turnId: number): boolean => {
    const data = loaded();
    if (!data) return false;
    return data.pages.some((page) =>
      page.turns.some((row) => row.id === turnId && isBoundaryRow(row)),
    );
  };

  const loadPage = (cursor: number | undefined): Promise<TurnWindowPage> => {
    const existing = pages.get(cursor);
    if (existing) return existing;
    const flight = queryClient
      .fetchQuery({
        queryKey: [...chatKeys.turns(chatId), "page", cursor ?? "first"],
        queryFn: () => fetchTurnPage(chatId, cursor),
        staleTime: 0,
      })
      .then((page) => {
        appendTurnPage(queryClient, chatId, page, cursor);
        return page;
      })
      .finally(() => {
        pages.delete(cursor);
      });
    pages.set(cursor, flight);
    return flight;
  };

  const run = async (turnId: number): Promise<boolean> => {
    if (hasTurn(turnId)) return true;
    const seen = new Set<number | undefined>();
    for (;;) {
      const data = loaded();
      let cursor: number | undefined;
      if (!data || data.pages.length === 0) {
        cursor = undefined;
      } else {
        cursor = nextTurnPageParam(data.pages[data.pages.length - 1]);
        if (cursor === undefined) return false;
      }
      if (seen.has(cursor)) return false;
      seen.add(cursor);
      await loadPage(cursor);
      if (hasTurn(turnId)) return true;
      const next = loaded();
      if (!next || next.pages.length === 0) return false;
    }
  };

  return {
    requestTurn(turnKey: string): Promise<boolean> {
      const turnId = parseTurnKey(turnKey);
      if (turnId === null) return Promise.resolve(false);
      const existing = pending.get(turnKey);
      if (existing) return existing;
      const flight = run(turnId).finally(() => {
        pending.delete(turnKey);
      });
      pending.set(turnKey, flight);
      return flight;
    },
  };
}
