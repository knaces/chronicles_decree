// Turn paging for `onRequestTurn` (ui-chat-stream.md 6.4). Pages live in the
// Query cache as one infinite, newest-first list; this module only appends,
// never replaces, and stops as soon as the requested opener is loaded. A
// concurrent request for the same turn joins the in-flight scan, and a page
// cursor already in flight is fetched once.

import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { chatKeys } from "./keys";
import type { ChatTurn, TurnWindowPage } from "./wire";

/** Page param: the `before` cursor; `undefined` is the first (newest) page. */
export type TurnPages = InfiniteData<TurnWindowPage, number | undefined>;

export function fetchTurnPage(chatId: number, before?: number): Promise<TurnWindowPage> {
  const query = before === undefined ? "" : `?before=${before}`;
  return apiJSON<TurnWindowPage>(`/chats/${chatId}/turns${query}`);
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
