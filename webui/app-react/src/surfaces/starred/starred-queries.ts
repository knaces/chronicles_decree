// Starred list data (ui-remaining-surfaces.md 13 P5.4b rows 10-12, D-4b-4).
// One TanStack Query keyed `chatKeys.favorites` is the only starred source: the
// key and `FavoriteView` live in `chat/data`, the surface owns the writes.
//
// Every write invalidates after it resolves (`chatKeys.favorites`; the note
// create also invalidates the shared `["lorebook","books"]` list, because a new
// chat entry changes the book the workspace shows). A failed write rejects and
// leaves the cache alone: nothing clones the list optimistically.
//
// The new-entry dialog runs outside the chat Query provider (its
// `ModalsProvider` is a sibling), so its host receives the write thunks below
// from the panel and never calls a hook itself.

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { ApiError, apiJSON } from "../../api/http";
import { createEntry } from "../../api/entities";
import type { LorebookEntry, LorebookSpec } from "../../api/entities";
import { chatKeys } from "../../chat/data/keys";
import type { FavoriteView } from "../../chat/data/wire";
import { LOREBOOK_BOOKS_KEY } from "../lore/lore-queries";

/** `chat.MaxChatFavorites` (favorites.go:19): mirrored for the locked add state. */
export const FAVORITES_CAP = 24;

/**
 * The legacy new-note body (`chat-starred-panel.ts` `defaultNoteSpec`): transient,
 * off-budget, high priority, once per turn. Only `description` is user-authored
 * in the starred flow; the rest edits in the lorebook window (9.9).
 */
export const LEGACY_NOTE_SPEC: LorebookSpec = {
  description: "New note",
  enabled: true,
  transient: true,
  ignore_budget: true,
  on_turn_count: 1,
  priority: 10000,
};

interface FavoritesReply {
  favorites: FavoriteView[];
}

/** `GET /chats/{id}/favorites` (favorite_routes.go:21): the server's panel order. */
export async function fetchFavorites(chatId: number): Promise<FavoriteView[]> {
  const reply = await apiJSON<FavoritesReply>(`/chats/${chatId}/favorites`);
  return reply.favorites;
}

/**
 * The list read. The null branch keeps one key tuple shape, issues no request,
 * and is the no-chat state's only data path.
 */
export function useFavorites(chatId: number | null) {
  const scoped = chatId !== null && Number.isInteger(chatId) && chatId > 0 ? chatId : null;
  return useQuery({
    queryKey: chatKeys.favorites(scoped ?? 0),
    queryFn: () => {
      if (scoped === null) throw new Error("favorites read requested without a chat id");
      return fetchFavorites(scoped);
    },
    enabled: scoped !== null,
  });
}

/**
 * `POST /chats/{id}/favorites` (201, favorite_routes.go:33). Chat scope only:
 * the starred panel stars entries in the chat's own book.
 */
export function addFavorite(chatId: number, name: string): Promise<FavoriteView> {
  return apiJSON<FavoriteView>(`/chats/${chatId}/favorites`, {
    method: "POST",
    body: { scope: "chat", book: String(chatId), entry: name },
  });
}

/** `DELETE /chats/{id}/favorites/{favoriteID}` (204). */
export async function removeFavorite(chatId: number, favoriteId: number): Promise<void> {
  await apiJSON<void>(`/chats/${chatId}/favorites/${favoriteId}`, { method: "DELETE" });
}

/** One move = one `reorder` POST carrying the whole new order (D-4b-7). */
export async function reorderFavorites(chatId: number, ids: readonly number[]): Promise<void> {
  await apiJSON<void>(`/chats/${chatId}/favorites/reorder`, {
    method: "POST",
    body: { ids: [...ids] },
  });
}

/** Step 1 of the new-entry dialog: the chat entry over the legacy note defaults. */
export function createNoteEntry(
  chatId: number,
  name: string,
  note: string,
): Promise<LorebookEntry> {
  return createEntry("chat", String(chatId), name, { ...LEGACY_NOTE_SPEC, description: note });
}

/** After-write invalidation: the list is server truth, never a local clone. */
export function invalidateFavorites(client: QueryClient, chatId: number): Promise<void> {
  return client.invalidateQueries({ queryKey: chatKeys.favorites(chatId) });
}

/** Step 1's invalidation: the new entry changes the chat book as well as the list. */
export function invalidateNoteCreate(client: QueryClient, chatId: number): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: chatKeys.favorites(chatId) }),
    client.invalidateQueries({ queryKey: LOREBOOK_BOOKS_KEY }),
  ]).then(() => undefined);
}

/** The four starred writes, each invalidating after it resolves. */
export interface StarredWrites {
  add(name: string): Promise<void>;
  remove(favoriteId: number): Promise<void>;
  reorder(ids: readonly number[]): Promise<void>;
  createNote(name: string, note: string): Promise<void>;
}

/** One hook per mounted panel/dialog owner; the query client is the only cache. */
export function useStarredWrites(chatId: number): StarredWrites {
  const client = useQueryClient();
  return useMemo<StarredWrites>(
    () => ({
      async add(name) {
        await addFavorite(chatId, name);
        await invalidateFavorites(client, chatId);
      },
      async remove(favoriteId) {
        await removeFavorite(chatId, favoriteId);
        await invalidateFavorites(client, chatId);
      },
      async reorder(ids) {
        await reorderFavorites(chatId, ids);
        await invalidateFavorites(client, chatId);
      },
      async createNote(name, note) {
        await createNoteEntry(chatId, name, note);
        await invalidateNoteCreate(client, chatId);
      },
    }),
    [chatId, client],
  );
}

/**
 * The first unused `note <n>` name for the dialog prefill: the legacy flow's
 * one-click default, derived from the starred names the panel already holds.
 */
export function firstFreeNoteName(names: readonly string[]): string {
  const used = new Set<number>();
  for (const name of names) {
    const match = /^note (\d+)$/.exec(name);
    if (match === null) continue;
    const value = Number(match[1]);
    if (Number.isSafeInteger(value) && value > 0) used.add(value);
  }
  let next = 1;
  while (used.has(next)) next += 1;
  return `note ${next}`;
}

/** One inline error string for a failed write: the server copy when there is one. */
export function starredErrorMessage(error: unknown): string {
  return error instanceof ApiError && error.message !== ""
    ? error.message
    : "The request failed.";
}
