// Query hooks for one chat (ui-chat-stream.md 7). Query owns domain data; the
// overlay (`chat/state/chat-overlay.ts`) owns the annotation and never
// fetches. `useChatOverlay` is the only place the two meet: it creates one
// memory-only overlay per chat, seeds it from the sync snapshot, and hands it
// to the SSE subscription.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { chatKeys } from "./keys";
import {
  fetchImagePage,
  fetchTurn,
  fetchTurnPage,
  nextImagePageParam,
  nextTurnPageParam,
} from "./paging";
import type { ImagePages } from "./paging";
import { useChatSyncStream } from "./use-chat-sync";
import { createChatOverlay } from "../state/chat-overlay";
import type { ChatOverlayStore, OverlayHealth } from "../state/chat-overlay";
import type {
  CharacterList,
  ChatSessionResource,
  ChatSyncSnapshot,
  ImagesWindow,
  PartyMemberRow,
  PartyRoster,
  TurnWindowPage,
} from "./wire";

function enabled(chatId: number): boolean {
  return Number.isFinite(chatId) && chatId > 0;
}

/**
 * The one `GET /characters` id -> name map. Party names, roster names, and any
 * later persona-name reader resolve here, so the profile character list has one
 * decoder and one request shape (P5.2a).
 */
export async function loadCharacterNames(): Promise<Map<number, string>> {
  const list = await apiJSON<CharacterList>("/characters");
  return new Map(list.characters.map((character) => [character.id, character.name]));
}

/**
 * Party member id -> character name. `GET /chats/{id}` has no roster names and
 * `GET /chats/{id}/party` carries only persona ids, so names resolve through
 * `GET /characters` (one cached list request).
 */
async function loadPartyNames(rows: readonly PartyMemberRow[]): Promise<Record<number, string>> {
  const npcs = rows.filter((row) => row.id > 0 && row.persona > 0);
  if (npcs.length === 0) return {};
  let names: Map<number, string>;
  try {
    names = await loadCharacterNames();
  } catch {
    // Named fallback: names are decoration on the party badge; a failed
    // roster-name read must not fail the session (greetings and settings).
    return {};
  }
  const out: Record<number, string> = {};
  for (const row of npcs) {
    const name = names.get(row.persona);
    if (name) out[row.id] = name;
  }
  return out;
}

export interface ChatSessionView extends ChatSessionResource {
  /** Party member id -> character name; `{}` when the roster or names fail. */
  partyNames: Record<number, string>;
}

export async function loadChatSession(chatId: number): Promise<ChatSessionView> {
  const [session, roster] = await Promise.all([
    apiJSON<ChatSessionResource>(`/chats/${chatId}`),
    apiJSON<PartyRoster>(`/chats/${chatId}/party`),
  ]);
  return { ...session, partyNames: await loadPartyNames(roster.party) };
}

/** Session view: greetings, identity, and party roster names. */
export function useChatSession(chatId: number) {
  return useQuery({
    queryKey: chatKeys.session(chatId),
    queryFn: () => loadChatSession(chatId),
    enabled: enabled(chatId),
  });
}

/** The authoritative client view; seeds the overlay once per epoch. */
export function useChatSync(chatId: number) {
  return useQuery({
    queryKey: chatKeys.sync(chatId),
    queryFn: () => apiJSON<ChatSyncSnapshot>(`/chats/${chatId}/sync`),
    enabled: enabled(chatId),
  });
}

/**
 * Newest-first turn pages. `getNextPageParam` reads only `has_more` /
 * `next_before`; a page load appends, never replaces (6.4).
 */
export function useChatTurnPages(chatId: number) {
  return useInfiniteQuery({
    queryKey: chatKeys.turns(chatId),
    queryFn: ({ pageParam }: { pageParam: number | undefined }) =>
      fetchTurnPage(chatId, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last: TurnWindowPage) => nextTurnPageParam(last),
    enabled: enabled(chatId),
  });
}

/**
 * One turn row for the detail reader (P5.4a D-4a-4): `GET /chats/{id}/turns/
 * {turnID}`. Dormant until both ids are positive, and frozen once read - no
 * polling and no focus refetch, because a committed row only changes through an
 * edit the stream already invalidates.
 */
export function useChatTurn(chatId: number | null, turnId: number | null) {
  const scopedChat = chatId !== null && enabled(chatId) ? chatId : null;
  const scopedTurn = turnId !== null && Number.isInteger(turnId) && turnId > 0 ? turnId : null;
  return useQuery({
    // A null id makes no request; the key keeps one tuple shape either way.
    queryKey: chatKeys.turn(scopedChat ?? 0, scopedTurn ?? 0),
    queryFn: async () => {
      if (scopedChat === null || scopedTurn === null) {
        throw new Error("turn read requested without a chat and a turn id");
      }
      return fetchTurn(scopedChat, scopedTurn);
    },
    enabled: scopedChat !== null && scopedTurn !== null,
    refetchOnWindowFocus: false,
  });
}

/**
 * Newest-page-first image pages behind the one `chatKeys.images` key. The media
 * panel pages it ("Load older" appends at the bottom) and the stream's inline
 * block flattens the loaded rows; `anchor_turn_id` is the turn key both use.
 * The generics are explicit so `data` is `ImagePages` (the typed page param the
 * turn hook leaves open, because nothing hands its pages to a typed helper).
 */
export function useChatImagePages(chatId: number) {
  return useInfiniteQuery<
    ImagesWindow,
    Error,
    ImagePages,
    readonly ["chat", number, "images"],
    number | undefined
  >({
    queryKey: chatKeys.images(chatId),
    queryFn: ({ pageParam }: { pageParam: number | undefined }) =>
      fetchImagePage(chatId, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last: ImagesWindow) => nextImagePageParam(last),
    enabled: enabled(chatId),
  });
}

interface OverlayEntry {
  store: ChatOverlayStore;
  refs: number;
}

const overlays = new Map<number, OverlayEntry>();
const registryListeners = new Set<() => void>();

function notifyOverlayRegistry(): void {
  for (const listener of [...registryListeners]) listener();
}

/** Read-only registry lookup; never creates an overlay. */
export function peekChatOverlay(chatId: number): ChatOverlayStore | undefined {
  return overlays.get(chatId)?.store;
}

function acquireChatOverlay(chatId: number): ChatOverlayStore {
  const existing = overlays.get(chatId);
  if (existing) return existing.store;
  const entry: OverlayEntry = { store: createChatOverlay(), refs: 0 };
  overlays.set(chatId, entry);
  return entry.store;
}

/**
 * Sync health for one chat (ui-chat-stream.md 3). Reads the overlay's own
 * `health` field, never the server's `chat_sync` capability, and re-subscribes
 * when the overlay is registered or disposed.
 */
export function useChatHealth(chatId: number): OverlayHealth {
  const overlay = peekChatOverlay(chatId);
  const subscribe = useCallback(
    (listener: () => void) => {
      registryListeners.add(listener);
      const unsubscribeStore = overlay?.subscribe(listener) ?? (() => {});
      return () => {
        registryListeners.delete(listener);
        unsubscribeStore();
      };
    },
    [overlay],
  );
  return useSyncExternalStore(
    subscribe,
    () => peekChatOverlay(chatId)?.getState().health ?? "unknown",
  );
}

/**
 * One overlay per chat, shared by every consumer of that chat and disposed
 * when the last one unmounts. No persist: an overlay is a view of the current
 * turn, not a saved row (ui-state-store.md 7).
 */
export function useChatOverlay(chatId: number): ChatOverlayStore {
  const store = useMemo(() => acquireChatOverlay(chatId), [chatId]);

  useEffect(() => {
    const entry: OverlayEntry =
      overlays.get(chatId) ?? (() => {
        const created: OverlayEntry = { store, refs: 0 };
        overlays.set(chatId, created);
        return created;
      })();
    entry.refs += 1;
    notifyOverlayRegistry();
    return () => {
      entry.refs -= 1;
      if (entry.refs <= 0 && overlays.get(chatId) === entry) {
        overlays.delete(chatId);
        notifyOverlayRegistry();
      }
    };
  }, [chatId, store]);

  const sync = useChatSync(chatId);
  useChatSyncStream({ chatId, overlay: store, snapshot: sync.data });
  return store;
}
