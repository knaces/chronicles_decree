// Profile quick replies: one cached list plus the composer slash resolver.
// The list is small and changes rarely; screens share the cache and reload
// on a broadcast instead of polling.
import { api } from "../api/client";
import type { QuickReply } from "../api/types";
import { publishChange, subscribeChange } from "./changes";
import { PROMPT_COMMAND_NAMES } from "./commands";

type Listener = (items: QuickReply[]) => void;

const RESERVED = new Set(PROMPT_COMMAND_NAMES);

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
  // A command owns its token; never suggest a shortcut that dispatches it.
  if (RESERVED.has(prefix)) return [];
  const matches = cache.filter(
    (reply) => !!reply.shortcut && reply.shortcut.toLowerCase().startsWith(prefix),
  );
  return matches.slice(0, limit);
}

/**
 * Expands a leading slash shortcut to its snippet at send time. The rest
 * of the input is appended after the snippet text. A token owned by a prompt
 * command (`/image`, `/roll`, `/party`, ...) is left for the command parser.
 */
export function resolveQuickReply(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return text;
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return text;
  const token = match[1].toLowerCase();
  if (RESERVED.has(token)) return text;
  const reply = cache.find((item) => item.shortcut?.toLowerCase() === token);
  if (!reply) return text;
  const tail = (match[2] ?? "").trim();
  return tail ? `${reply.text} ${tail}` : reply.text;
}

function emit(): void {
  for (const listener of listeners) listener(cache);
}

subscribeChange("quick-replies", () => void loadQuickReplies(true), { remoteOnly: true });
