// Party roster data for the rail panel (ui-remaining-surfaces.md 9.1, Phase 2
// P5.2a). One TanStack Query keyed `['chat', id, 'party']` is the ONLY roster
// source: no Zustand copy, no optimistic clone, no second selector.
//
// This module holds only what the rail badge and the panel share: the query, the
// row selectors, and the name projection. Config merges, the three writes, and
// their invalidation live in `party-config.ts`, which only the panel chunk
// imports -- so the entry carries the query and not the editor surface.
//
// Names resolve through the one `/characters` map (`chat/data/use-chat-queries`
// `loadCharacterNames`), never a second persona-name decoder.

import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { chatKeys } from "../../chat/data/keys";
import { loadCharacterNames } from "../../chat/data/use-chat-queries";
import type { PartyMemberRow, PartyRoster } from "../../chat/data/wire";

/** A chat id as the router and the instance key accept it. */
export type ChatRef = number | string;

export function chatReady(chatId: ChatRef): boolean {
  return typeof chatId === "number" ? Number.isFinite(chatId) && chatId > 0 : chatId.length > 0;
}

/** The roster plus the persona names it renders; members are `id > 0`. */
export interface PartyRosterView {
  /** Server rows in id order, exactly as stored. */
  party: PartyMemberRow[];
  /** Persona character id -> name, from the one `/characters` map. */
  names: Map<number, string>;
}

async function loadPartyRoster(chatId: ChatRef): Promise<PartyRosterView> {
  const roster = await apiJSON<PartyRoster>(`/chats/${chatId}/party`);
  let names = new Map<number, string>();
  try {
    names = await loadCharacterNames();
  } catch {
    // Named fallback: a failed name read is decoration, never a roster failure.
    names = new Map<number, string>();
  }
  return { party: roster.party, names };
}

export function usePartyRoster(chatId: ChatRef) {
  return useQuery({
    queryKey: chatKeys.party(chatId),
    queryFn: () => loadPartyRoster(chatId),
    enabled: chatReady(chatId),
  });
}

/** Member rows only: the pinned user row (id 0) is not a member. */
export function membersOf(rows: readonly PartyMemberRow[]): PartyMemberRow[] {
  return rows.filter((row) => row.id > 0);
}

/** The pinned user placeholder row; absent until the chat seeds one. */
export function userRowOf(rows: readonly PartyMemberRow[]): PartyMemberRow | undefined {
  return rows.find((row) => row.id === 0);
}

/**
 * Display name of one roster row: its persona character, else "You" for the user
 * placeholder and `member <id>` for a dangling NPC persona.
 */
export function memberName(
  row: PartyMemberRow | undefined,
  names: ReadonlyMap<number, string>,
): string {
  if (row === undefined) return "You";
  const persona = row.persona > 0 ? names.get(row.persona) : undefined;
  if (persona !== undefined) return persona;
  return row.id === 0 ? "You" : `member ${row.id}`;
}

/** The roster row the member dialog edits, as the query cache holds it now. */
export interface PartyMemberSnapshot {
  persona: number;
  config: unknown;
}

export function readCachedPartyRow(
  client: QueryClient,
  chatId: ChatRef,
  memberId: number,
): PartyMemberSnapshot | undefined {
  const view = client.getQueryData<PartyRosterView>(chatKeys.party(chatId));
  const row = view?.party.find((entry) => entry.id === memberId);
  return row === undefined ? undefined : { persona: row.persona, config: row.config };
}
