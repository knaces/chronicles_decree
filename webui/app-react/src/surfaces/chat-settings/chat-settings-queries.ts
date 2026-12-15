// The General tab's reads (ui-remaining-surfaces.md 13 P5.5 rows 9-10, D-5a-5).
// One key per endpoint, no second cache:
//
//   chatKeys.session(chatId)   GET /chats/{id}        (the channel's own read)
//   ["universe", name]         GET /universes/{name}  (instruction defaults)
//   composerQueryKeys.user     GET /user              (profile promptbook refs)
//   ["promptbook", "entries"]  GET /promptbook        (entry notes and placement)
//   composerQueryKeys.connections  GET /connections   (the composer's list)
//
// The session, profile, and connection keys are the composer's and the chat
// page's, so opening the tab adds no request for a row already loaded and no
// second entry for one endpoint. The channel loads the session through
// `getChatQueryClient().fetchQuery` on that same key, which is why the tab's
// `useQuery` renders from cache instead of refetching.

import { useQuery } from "@tanstack/react-query";
import { getUniverse, listPromptbook } from "../../api/entities";
import type { PromptbookEntry, UniverseCard } from "../../api/entities";
import { apiJSON } from "../../api/http";
import { composerQueryKeys, useConnections } from "../../chat/composer/use-composer-data";
import type { ConnectionOption } from "../../chat/composer/use-composer-data";
import { chatKeys } from "../../chat/data/keys";
import { getChatQueryClient } from "../../chat/data/query-client";
import { loadChatSession, useChatSession } from "../../chat/data/use-chat-queries";
import type { ChatSessionView } from "../../chat/data/use-chat-queries";

/** The tree-local keys this module owns; the shared ones are imported above. */
export const chatSettingsKeys = {
  /** One universe card per name: its instructions, post-instructions, scenarios. */
  card: (name: string) => ["universe", name] as const,
  /** The promptbook entry list the workspace and the new-chat form both read. */
  promptbook: ["promptbook", "entries"] as const,
};

/** The channel's session read, on the key the chat page already caches. A load
 * is a read of current server state, so it never answers a warm entry; the tab's
 * `useQuery` then finds that entry fresh and does not fetch again. */
export function loadChatSettingsSession(chatId: number): Promise<ChatSessionView> {
  return getChatQueryClient().fetchQuery({
    queryKey: chatKeys.session(chatId),
    queryFn: () => loadChatSession(chatId),
    staleTime: 0,
  });
}

/** The chat's session row; the channel's `fetchQuery` fills this same entry. */
export function useChatSettingsSession(chatId: number): ReturnType<typeof useChatSession> {
  return useChatSession(chatId);
}

/** One universe card; disabled until the session names a card. */
export function useChatSettingsCard(name: string | null | undefined) {
  const ready = typeof name === "string" && name !== "";
  return useQuery({
    queryKey: chatSettingsKeys.card(ready ? name : ""),
    queryFn: () => getUniverse(ready ? name : ""),
    enabled: ready,
  });
}

export type ChatSettingsCard = UniverseCard;

/** The profile row; the composer's `confirm_cancel` reader shares this entry. */
export function useChatSettingsProfile() {
  return useQuery({
    queryKey: composerQueryKeys.user,
    queryFn: async (): Promise<unknown> => apiJSON<unknown>("/user"),
  });
}

/** Every promptbook entry, on the workspace's key (`listPromptbook`). */
export function useChatSettingsPromptbook() {
  return useQuery<PromptbookEntry[]>({
    queryKey: chatSettingsKeys.promptbook,
    queryFn: () => listPromptbook(),
  });
}

/** The composer's chat-capable connection list; no second `/connections` read. */
export function useChatSettingsConnections(): ReturnType<typeof useConnections> {
  return useConnections();
}

export type ChatSettingsConnection = ConnectionOption;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `user.config.promptbook`: the profile refs that are attached to every chat
 * (`promptbook_refs` adds the chat's own). Junk reads as no refs, never an error.
 */
export function profilePromptbookRefs(user: unknown): string[] {
  if (!isRecord(user)) return [];
  const config = user.config;
  if (!isRecord(config)) return [];
  const raw = config.promptbook;
  if (!Array.isArray(raw)) return [];
  const refs: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry !== "" && !refs.includes(entry)) refs.push(entry);
  }
  return refs;
}
