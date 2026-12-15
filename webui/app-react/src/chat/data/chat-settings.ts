// The one chat-settings transport (ui-remaining-surfaces.md 13 P5.5 D-5a-4).
// Every one of the six tabs ends in `PATCH /chats/{id}` -- there is no second
// endpoint and no per-tab route -- and every write invalidates the session read.
//
// C-13: `PATCH /chats/{id}` answers with `SessionInfo` plus `turns`
// (`chat_routes.go:58-66` answers `ChatSessionInfo`), while `ChatSessionResource`
// requires `turns`. The echo is therefore never adopted as the session cache: one
// invalidation re-reads the row the chat page already owns.
//
// `clear` is the sparse-tab reset channel (D-5a-6): the Images, History,
// Compression, and Party blocks send the keys to reset instead of a value. The
// General block has no `clear` -- its maps carry the chat overrides directly, and
// an empty map is the legacy "reset to card defaults" answer.

import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { chatKeys } from "./keys";

/** A settings block that can name the keys it resets (`clear: [...]`). */
export type ChatSettingsResettableBlock = Record<string, unknown> & { clear?: string[] };

/**
 * The fields the six tabs write. One type, so a tab cannot invent a field the
 * others do not share and `PATCH` bodies stay comparable. Absent keys are never
 * sent: a patch is always a diff (D-5a-5/D-5a-6).
 */
export interface ChatSettingsPatch {
  /** The chat label; a blank name is never sent (fallback is the scenario). */
  name?: string;
  /** Sent ONLY when it changed: a present scenario resets `greeting_index`. */
  scenario?: string;
  connection_id?: number;
  instructions?: Record<string, boolean>;
  post_instructions?: Record<string, boolean>;
  promptbook?: Record<string, boolean>;
  promptbook_refs?: string[];
  /** The chat party override (one block, `clear` for an inherited connection). */
  party?: Record<string, unknown>;
  image?: ChatSettingsResettableBlock;
  history?: ChatSettingsResettableBlock;
  /** The browser compressor fields (profile defaults live in `/settings`). */
  compressor?: ChatSettingsResettableBlock;
  /** `context.max_tokens` / `context.rebuild_turns` window-budget overrides. */
  context?: ChatSettingsResettableBlock;
  /** Rule ids disabled for this chat; the whole array, never a delta. */
  regex_disabled?: string[];
}

/** One write; the caller owns what it sends (the tabs diff, this sends). */
export async function patchChatSettings(
  chatId: number,
  patch: ChatSettingsPatch,
): Promise<void> {
  await apiJSON<unknown>(`/chats/${chatId}`, { method: "PATCH", body: patch });
}

export interface ChatSettingsInvalidateOptions {
  /** History changed the chat shape (filter/summary): refresh the turn pages. */
  turns?: boolean;
  /** History/Images changed what renders inline: refresh the image pages. */
  images?: boolean;
}

/**
 * The one post-write refresh: `chatKeys.session` always, plus `turns`/`images`
 * only for the tabs whose payload the stream renders. General passes neither.
 */
export async function invalidateChatSettings(
  client: QueryClient,
  chatId: number,
  opts: ChatSettingsInvalidateOptions = {},
): Promise<void> {
  const keys: QueryKey[] = [chatKeys.session(chatId)];
  if (opts.turns === true) keys.push(chatKeys.turns(chatId));
  if (opts.images === true) keys.push(chatKeys.images(chatId));
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
}
