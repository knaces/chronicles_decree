// Transport health for the composer (ui-composer-jobs.md 5.9.1, C-8, C-9).
// Reconnect is baseline, so the composer only needs a boolean: may a commit
// leave the browser right now? Two inputs, in order:
// - `navigator.onLine === false` (the OS/browser link is down);
// - the chat sync overlay's own `health === "offline"` (the stream dropped).
// Both are passive reads: no polling, no timer, no new dependency, and no
// server write. A hidden tab may resume with a stale `navigator.onLine`, so
// `visibilitychange` re-reads the same value.
//
// Chat scoping is load-bearing: the overlay health is read for `chatId`, so a
// health value observed for chat A never disables the composer of chat B.

import { useSyncExternalStore } from "react";
import { useChatHealth } from "../data/use-chat-queries";

function readOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** One stable subscription for the whole document (never per render). */
function subscribeOnline(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  window.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
    window.removeEventListener("visibilitychange", listener);
  };
}

const readServerOnline = (): boolean => true;

/** `true` unless the browser link or this chat's sync overlay says otherwise. */
export function useTransportUp(chatId: number): boolean {
  const online = useSyncExternalStore(subscribeOnline, readOnline, readServerOnline);
  const health = useChatHealth(chatId);
  return online && health !== "offline";
}
