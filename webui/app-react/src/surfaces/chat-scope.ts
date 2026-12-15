// Numeric chat scope for the chat-scoped rail panels (ui-remaining-surfaces.md
// 9.2-9.4, Phase 2 P5.2b). The panel body and the badge registry read the chat
// from the one instance key (`parseSurfaceInstance`), never from a second URL
// parser; a key of another kind or a non-numeric chat id (the router accepts an
// alphanumeric alphabet) has no numeric Query/job scope.
//
// The job store and the lorebook attachment hook both scope by a positive
// integer, so a string chat id is refused here instead of being coerced into a
// request the server would not answer.

import { parseSurfaceInstance } from "./instances";
import type { SurfaceKind } from "./types";

/** The numeric chat id an instance carries, or null when it has none. */
export function numericChatId(chatId: number | string | undefined): number | null {
  if (typeof chatId === "number") {
    return Number.isInteger(chatId) && chatId > 0 ? chatId : null;
  }
  if (chatId === undefined) return null;
  // The router alphabet also accepts `1e2`-like ids; only a pure digit string is
  // the same chat as the numeric server scope (no exponent/whitespace coercion).
  if (!/^\d+$/.test(chatId)) return null;
  const value = Number(chatId);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** The numeric chat id of one surface instance key of `kind`. */
export function numericChatOf(windowKey: string, kind: SurfaceKind): number | null {
  const parsed = parseSurfaceInstance(windowKey);
  if (!parsed.ok || parsed.instance.kind !== kind) return null;
  return numericChatId(parsed.instance.chatId);
}
