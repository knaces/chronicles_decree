// Profile quick replies: one cached list plus the composer slash resolver.
// The list is small and changes rarely; screens share the cache and reload
// on a broadcast instead of polling.
import { api } from "../api/client";
import type { QuickReply } from "../api/types";
import { publishChange, subscribeChange } from "./changes";

type Listener = (items: QuickReply[]) => void;

let cache: QuickReply[] = [];
let loaded = false;
let inflight: Promise<QuickReply[]> | null = null;
const listeners = new Set<Listener>();

/** Loads the profile list once (or forces a reload). */
export async function loadQuickReplies(force = false): Promise<QuickReply[]> {
  if (loaded && !force) return cache;
  if (inflight) return inflight;
  inflight = api.quickReplies
    .list()
    .then((res) => {
      cache = res.quick_replies ?? [];
      loaded = true;
      emit();
      return cache;
    })
    .catch(() => cache)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Current cached list (empty until the first load). */
export function quickRepliesSnapshot(): QuickReply[] {
  return cache;
}

/** Subscribes to local list changes; fires once with the cached list. */
export function subscribeQuickReplies(cb: Listener): () => void {
  listeners.add(cb);
  cb(cache);
  return () => listeners.delete(cb);
}

/**
 * Publishes a fresh list: updates the local cache, notifies same-window
 * subscribers, and broadcasts to other windows/tabs.
 */
export function publishQuickReplies(items: QuickReply[]): void {
  cache = items ?? [];
  loaded = true;
  emit();
  publishChange("quick-replies");
}

/** Resolve a quick reply by exact (case-insensitive) name. */
export function findQuickReply(name: string): QuickReply | undefined {
  return cache.find((reply) => reply.name === name);
}

/**
 * Slash-shortcut suggestions for the composer. Suggestions only appear in
 * "command mode": the whole input is a single slash token (no trailing text),
 * so typing an argument never fights the popup. Empty prefix (`/`) lists
 * every shortcut in list order.
 */
export function quickReplySuggestions(text: string, limit = 8): QuickReply[] {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("/") || /\s/.test(trimmed)) return [];
  const prefix = trimmed.toLowerCase();
  if (prefix === "/image" || prefix.startsWith("/image ")) return [];
  const matches = cache.filter(
    (reply) => !!reply.shortcut && reply.shortcut.toLowerCase().startsWith(prefix),
  );
  return matches.slice(0, limit);
}

/**
 * Expands a leading slash shortcut to its snippet at send time. The rest
 * of the input is appended after the snippet text. Text that starts with
 * `/image` is left untouched (the image command owns it).
 */
export function resolveQuickReply(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed.toLowerCase().startsWith("/image")) return text;
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return text;
  const token = match[1].toLowerCase();
  const reply = cache.find((item) => item.shortcut?.toLowerCase() === token);
  if (!reply) return text;
  const tail = (match[2] ?? "").trim();
  return tail ? `${reply.text} ${tail}` : reply.text;
}

function emit(): void {
  for (const listener of listeners) listener(cache);
}

subscribeChange("quick-replies", () => void loadQuickReplies(true), { remoteOnly: true });
