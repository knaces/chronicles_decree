// Composer data seam (ui-composer-jobs.md P2-1, P2-3, P2-4, A-5, C-6/C-8).
// Read-only profile/server data plus the one write this slice owns (the chat
// connection picker). Nothing here is a cache of reply state or of the draft.
//
// Connection writes: `PATCH /chats/{id} {connection_id}` is the chat settings
// patch (P2-1/A-9; there is no `/settings` route), then the session query is
// invalidated because it is the row that carries `connection_id`.
//
// Composer preferences have two owners, deliberately split:
// - `confirm_cancel` is a profile fact (C-7): `GET`/`PATCH /user` carrying
//   `user.config.composer.confirm_cancel` (httpapi.go:128-130), default `true`
//   (C-10). One Query cache entry keys it, so every window reads one value.
// - send-immediately quick-reply names are UI-only (A-5) and stay in the
//   browser-local store below; they never reach the profile.

import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { StateStorage } from "zustand/middleware";
import { apiJSON } from "../../api/http";
import { chatKeys } from "../data/keys";
import { getChatQueryClient } from "../data/query-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Connections (P2-4)
// ---------------------------------------------------------------------------

export const CHAT_CAPABLE_TYPES = ["chat", "multimodal"] as const;
export type ChatCapableType = (typeof CHAT_CAPABLE_TYPES)[number];

export interface ConnectionOption {
  id: number;
  name: string;
  type: ChatCapableType;
  /** `config.model`; `""` when the row does not declare one. */
  model: string;
  /** `config.params.chat.context_size`; absent renders no size segment. */
  contextSize?: number;
}

export function isChatCapableType(value: string): value is ChatCapableType {
  return (CHAT_CAPABLE_TYPES as readonly string[]).includes(value);
}

/**
 * One `api.Connection` behind runtime guards. `context_size` lives inside the
 * untyped `config.params.chat` block, so a non-number is simply absent.
 */
export function projectConnection(raw: unknown): ConnectionOption | null {
  if (!isRecord(raw)) return null;
  const id = raw.id;
  if (typeof id !== "number" || !Number.isFinite(id) || id <= 0) return null;
  if (typeof raw.type !== "string" || !isChatCapableType(raw.type)) return null;
  const name =
    typeof raw.name === "string" && raw.name !== "" ? raw.name : `Connection ${id}`;
  const config = isRecord(raw.config) ? raw.config : {};
  const model = typeof config.model === "string" ? config.model : "";
  const params = isRecord(config.params) ? config.params : {};
  const chat = isRecord(params.chat) ? params.chat : {};
  const size = chat.context_size;
  const option: ConnectionOption = { id, name, type: raw.type, model };
  if (typeof size === "number" && Number.isFinite(size) && size > 0) option.contextSize = size;
  return option;
}

export function projectConnections(body: unknown): ConnectionOption[] {
  if (!isRecord(body) || !Array.isArray(body.connections)) return [];
  const out: ConnectionOption[] = [];
  for (const row of body.connections) {
    const option = projectConnection(row);
    if (option) out.push(option);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Quick replies (P2-3)
// ---------------------------------------------------------------------------

export interface QuickReplyOption {
  name: string;
  text: string;
  shortcut?: string;
  category?: string;
  position: number;
}

export function projectQuickReply(raw: unknown): QuickReplyOption | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== "string" || raw.name === "") return null;
  if (typeof raw.text !== "string") return null;
  const reply: QuickReplyOption = {
    name: raw.name,
    text: raw.text,
    position: typeof raw.position === "number" ? raw.position : 0,
  };
  if (typeof raw.shortcut === "string" && raw.shortcut !== "") reply.shortcut = raw.shortcut;
  if (typeof raw.category === "string" && raw.category !== "") reply.category = raw.category;
  return reply;
}

export function projectQuickReplies(body: unknown): QuickReplyOption[] {
  if (!isRecord(body) || !Array.isArray(body.quick_replies)) return [];
  const out: QuickReplyOption[] = [];
  for (const row of body.quick_replies) {
    const reply = projectQuickReply(row);
    if (reply) out.push(reply);
  }
  return out.sort((left, right) => left.position - right.position || left.name.localeCompare(right.name));
}

// ---------------------------------------------------------------------------
// Queries and the connection write
// ---------------------------------------------------------------------------

/** Tree-local keys: one owner for the profile reads this slice performs. */
export const composerQueryKeys = {
  connections: ["connections"] as const,
  quickReplies: ["quickreplies"] as const,
  user: ["user"] as const,
};

const PROFILE_LIST_STALE_MS = 60_000;

export function useConnections() {
  return useQuery({
    queryKey: composerQueryKeys.connections,
    queryFn: async () => projectConnections(await apiJSON<unknown>("/connections")),
    staleTime: PROFILE_LIST_STALE_MS,
  });
}

export function useQuickReplies() {
  return useQuery({
    queryKey: composerQueryKeys.quickReplies,
    queryFn: async () => projectQuickReplies(await apiJSON<unknown>("/quickreplies")),
    staleTime: PROFILE_LIST_STALE_MS,
  });
}

/** `PATCH /chats/{id}` then refresh the session row that carries the id. */
export async function patchChatConnection(
  chatId: number,
  connectionId: number,
  client: QueryClient = getChatQueryClient(),
): Promise<void> {
  await apiJSON<unknown>(`/chats/${chatId}`, {
    method: "PATCH",
    body: { connection_id: connectionId },
  });
  await client.invalidateQueries({ queryKey: chatKeys.session(chatId) });
}

export function useChatConnectionWriter(chatId: number): (connectionId: number) => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    (connectionId: number) => patchChatConnection(chatId, connectionId, client),
    [client, chatId],
  );
}

// ---------------------------------------------------------------------------
// Browser-local preferences (A-5: send-immediately quick replies only)
// ---------------------------------------------------------------------------

export interface ComposerPrefs {
  /** Quick-reply names whose chip commits immediately instead of inserting. */
  sendImmediately: string[];
}

export interface ComposerPrefsStore extends ComposerPrefs {
  toggleSendImmediately(name: string): void;
}

export const SEND_IMMEDIATELY_PREFS_KEY = "chronicles.composer.send-immediately";
export const COMPOSER_PREFS_DEFAULTS: ComposerPrefs = {
  sendImmediately: [],
};

function createMemoryStorage(): StateStorage {
  const values = new Map<string, string>();
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
}

function prefsStorage(): StateStorage {
  try {
    if (typeof localStorage !== "undefined") {
      const probe = `${SEND_IMMEDIATELY_PREFS_KEY}.probe`;
      localStorage.setItem(probe, "1");
      localStorage.removeItem(probe);
      return localStorage;
    }
  } catch {
    // Denied or unavailable: session-only preferences.
  }
  return createMemoryStorage();
}

function normalizeSendImmediately(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry !== "" && !out.includes(entry)) out.push(entry);
  }
  return out;
}

/** One preference store per document; the quick-action chips read it. */
export const useComposerPrefs = create<ComposerPrefsStore>()(
  persist(
    (set, get) => ({
      ...COMPOSER_PREFS_DEFAULTS,
      toggleSendImmediately(name) {
        if (name === "") return;
        const current = get().sendImmediately;
        set({
          sendImmediately: current.includes(name)
            ? current.filter((entry) => entry !== name)
            : [...current, name],
        });
      },
    }),
    {
      name: SEND_IMMEDIATELY_PREFS_KEY,
      version: 1,
      storage: createJSONStorage(prefsStorage),
      partialize: (state) => ({
        sendImmediately: state.sendImmediately,
      }),
      merge: (persisted, current) => {
        const raw = isRecord(persisted) ? persisted : {};
        return {
          ...current,
          sendImmediately: normalizeSendImmediately(raw.sendImmediately),
        };
      },
    },
  ),
);

export function useSendImmediately(): readonly string[] {
  return useComposerPrefs((state) => state.sendImmediately);
}

// ---------------------------------------------------------------------------
// Profile-owned confirm preference (C-7 checkbox, C-10 default)
// ---------------------------------------------------------------------------

/** Stop / Stop & Send asks first unless the profile says otherwise (C-10). */
export const CONFIRM_CANCEL_DEFAULT = true;

/** `user.config.composer.confirm_cancel`, guarded at every level. */
export function readConfirmCancel(body: unknown): boolean {
  if (!isRecord(body)) return CONFIRM_CANCEL_DEFAULT;
  const config = body.config;
  if (!isRecord(config)) return CONFIRM_CANCEL_DEFAULT;
  const composer = config.composer;
  if (!isRecord(composer)) return CONFIRM_CANCEL_DEFAULT;
  const value = composer.confirm_cancel;
  return typeof value === "boolean" ? value : CONFIRM_CANCEL_DEFAULT;
}

/** Sparse `PATCH /user` body; the server merges `config` keys (user.go:133). */
export function confirmCancelBody(value: boolean): Record<string, unknown> {
  return { config: { composer: { confirm_cancel: value === true } } };
}

/** The optimistic patch of the one `["user"]` entry the reader reads. */
function withConfirmCancel(body: unknown, value: boolean): Record<string, unknown> {
  const base = isRecord(body) ? body : {};
  const config = isRecord(base.config) ? base.config : {};
  const composer = isRecord(config.composer) ? config.composer : {};
  return {
    ...base,
    config: { ...config, composer: { ...composer, confirm_cancel: value === true } },
  };
}

/**
 * `confirm_cancel` from `GET /user`. A failed read or an absent field yields
 * the documented default rather than an error state: the checkbox stays usable
 * and the confirm dialogs stay on.
 */
export function useConfirmCancel(): boolean {
  const query = useQuery({
    queryKey: composerQueryKeys.user,
    queryFn: async () => apiJSON<unknown>("/user"),
    staleTime: PROFILE_LIST_STALE_MS,
  });
  return readConfirmCancel(query.data);
}

export async function patchConfirmCancel(value: boolean): Promise<unknown> {
  return apiJSON<unknown>("/user", { method: "PATCH", body: confirmCancelBody(value) });
}

/**
 * The checkbox write: one optimistic patch of the same `["user"]` cache entry,
 * rollback on error, then the merged profile the server echoes back.
 */
export function useConfirmCancelWriter(): (value: boolean) => void {
  const client = useQueryClient();
  const mutation = useMutation<unknown, Error, boolean, { previous: unknown }>({
    mutationFn: (value) => patchConfirmCancel(value),
    onMutate: async (value) => {
      await client.cancelQueries({ queryKey: composerQueryKeys.user });
      const previous = client.getQueryData<unknown>(composerQueryKeys.user);
      client.setQueryData<unknown>(
        composerQueryKeys.user,
        (current: unknown): unknown => withConfirmCancel(current, value),
      );
      return { previous };
    },
    onError: (_error, _value, context) => {
      if (context) client.setQueryData<unknown>(composerQueryKeys.user, context.previous);
    },
    onSuccess: (body) => {
      if (isRecord(body)) client.setQueryData<unknown>(composerQueryKeys.user, body);
    },
  });
  const write = mutation.mutate;
  return useCallback((value: boolean) => write(value), [write]);
}
