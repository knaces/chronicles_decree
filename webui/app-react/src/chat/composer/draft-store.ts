// Per-chat composer draft (ui-composer-jobs.md C-8, section 6 Phase 1).
// One zustand `persist` store over browser-local storage: text is short-term
// intent, never sent explicitly, never a `ui_state` row, never versioned by
// hand. `activeChat` is session-only and `partialize` excludes it.
//
// Profile scope: the React layer has no profile id (`host/ui-state-mirror.ts`
// stamps `profileName` into its envelope instead of keying by profile), so the
// default instance is `chronicles.draft.default`. `profileId` is accepted on
// the factory so boot can pass the real scope later; this key is a documented
// client derivation, not a server contract.
//
// Load-bearing rules:
// - Hydration prunes (24 h TTL, 50 newest chats) through `merge`; runtime
//   writes do not prune, so a live draft is never dropped mid-session.
// - `setText(chatId, "")` deletes the entry; an empty draft is not stored.
// - `insertComposerText` appends behind a blank line and never replaces (D-4b-1);
//   the starred panel and the `insert` intent are its only callers.
// - A quota/denied `setItem` is swallowed: the previous snapshot stays and
//   send is never blocked. No second cache, no conflict dialog.

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { StateStorage } from "zustand/middleware";

export interface DraftEntry {
  text: string;
  updatedAt: number;
}

export interface DraftStoreState {
  activeChat: number | null;
  byChat: Record<string, DraftEntry>;
}

export interface DraftStore extends DraftStoreState {
  setText(chatId: number, text: string): void;
  /**
   * Appends text to the chat's draft (D-4b-1): the current draft with trailing
   * whitespace trimmed, then a blank line, then `text`; `text` alone when there
   * is no draft yet. Never replaces, never touches a caret.
   */
  insertComposerText(chatId: number, text: string): void;
  clear(chatId: number): void;
  setActive(chatId: number | null): void;
}

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const DRAFT_MAX_CHATS = 50;
export const DEFAULT_PROFILE_ID = "default";

export function draftStorageKey(profileId: string = DEFAULT_PROFILE_ID): string {
  return `chronicles.draft.${profileId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Drops entries older than `ttlMs` and keeps the `maxChats` newest chats. */
export function pruneDrafts(
  byChat: Record<string, DraftEntry>,
  now: number,
  ttlMs: number = DRAFT_TTL_MS,
  maxChats: number = DRAFT_MAX_CHATS,
): Record<string, DraftEntry> {
  const keep = Math.max(0, Math.floor(maxChats));
  const kept = Object.entries(byChat)
    .filter(([, entry]) => {
      if (!entry || typeof entry.text !== "string" || entry.text === "") return false;
      if (!Number.isFinite(entry.updatedAt)) return false;
      return now - entry.updatedAt <= ttlMs;
    })
    .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
    .slice(0, keep);
  return Object.fromEntries(kept);
}

/** Untrusted persisted payload -> validated, pruned entries. */
function readDrafts(persisted: unknown, now: number): Record<string, DraftEntry> {
  if (!isRecord(persisted) || !isRecord(persisted.byChat)) return {};
  const byChat: Record<string, DraftEntry> = {};
  for (const [chatId, entry] of Object.entries(persisted.byChat)) {
    if (!isRecord(entry)) continue;
    if (typeof entry.text !== "string" || entry.text === "") continue;
    if (typeof entry.updatedAt !== "number" || !Number.isFinite(entry.updatedAt)) continue;
    byChat[chatId] = { text: entry.text, updatedAt: entry.updatedAt };
  }
  return pruneDrafts(byChat, now);
}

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

let fallbackWarned = false;

/** `localStorage` when a synchronous round-trip succeeds, otherwise memory. */
function defaultStorage(): StateStorage {
  try {
    if (typeof window !== "undefined") {
      const storage = window.localStorage;
      const probe = `${draftStorageKey()}.probe`;
      storage.setItem(probe, "1");
      storage.removeItem(probe);
      return storage;
    }
  } catch {
    // Denied or unavailable: fall through to the session-only plane.
  }
  if (typeof window !== "undefined" && !fallbackWarned) {
    fallbackWarned = true;
    console.warn("[draft] localStorage unavailable; drafts last for this session only");
  }
  return createMemoryStorage();
}

/**
 * A failing `setItem` (quota, private mode) must not throw and must leave the
 * previous persisted snapshot in place; the in-memory store is already updated.
 */
function guardedStorage(base: StateStorage): StateStorage {
  return {
    getItem: (name) => {
      try {
        return base.getItem(name);
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      try {
        base.setItem(name, value);
      } catch {
        // Previous snapshot stays; the session keeps its in-memory draft.
      }
    },
    removeItem: (name) => {
      try {
        base.removeItem(name);
      } catch {
        // Nothing to do: the store is the authority for the session.
      }
    },
  };
}

export interface DraftStoreOptions {
  profileId?: string;
  /** Explicit storage; `null` forces the in-memory session plane. */
  storage?: StateStorage | null;
  now?: () => number;
  /** Cross-window rehydrate listener; `false` disables it. */
  listen?: boolean;
}

export function createDraftStore(options: DraftStoreOptions = {}) {
  const profileId = options.profileId ?? DEFAULT_PROFILE_ID;
  const now = options.now ?? Date.now;
  const storage = guardedStorage(
    options.storage === undefined ? defaultStorage() : (options.storage ?? createMemoryStorage()),
  );

  const store = create<DraftStore>()(
    persist(
      (set, get) => ({
        activeChat: null,
        byChat: {},
        setText(chatId, text) {
          if (!(chatId > 0)) return;
          const key = String(chatId);
          const byChat = { ...get().byChat };
          if (text === "") delete byChat[key];
          else byChat[key] = { text, updatedAt: now() };
          set({ byChat });
        },
        insertComposerText(chatId, text) {
          // D-4b-1: append only. An empty insert or a non-positive chat is a
          // no-op, so a caller never has to pre-validate before publishing.
          if (!(chatId > 0) || text === "") return;
          const key = String(chatId);
          const byChat = { ...get().byChat };
          const current = byChat[key]?.text ?? "";
          const head = current.replace(/\s+$/, "");
          byChat[key] = {
            text: head === "" ? text : `${head}\n\n${text}`,
            updatedAt: now(),
          };
          set({ byChat });
        },
        clear(chatId) {
          if (!(chatId > 0)) return;
          const key = String(chatId);
          const state = get();
          if (state.byChat[key] === undefined) return;
          const byChat = { ...state.byChat };
          delete byChat[key];
          set({ byChat });
        },
        setActive(chatId) {
          set({ activeChat: chatId });
        },
      }),
      {
        name: draftStorageKey(profileId),
        version: 1,
        storage: createJSONStorage(() => storage),
        partialize: (state) => ({ byChat: state.byChat }),
        merge: (persisted, current) => ({ ...current, byChat: readDrafts(persisted, now()) }),
      },
    ),
  );

  if (typeof window !== "undefined" && options.listen !== false) {
    bindDraftStorageListener(store, { profileId });
  }
  return store;
}

export type DraftStoreApi = ReturnType<typeof createDraftStore>;

/**
 * Cross-window: `persist` writes are last-write-wins, so a `storage` event for
 * this profile's key rehydrates the store. Returns the unsubscribe function.
 */
export function bindDraftStorageListener(
  api: DraftStoreApi,
  options: { profileId?: string } = {},
): () => void {
  if (typeof window === "undefined") return () => {};
  const key = draftStorageKey(options.profileId);
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== key) return;
    void api.persist.rehydrate();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/** One draft store per document, keyed to the documented default profile. */
export const useDraftStore: DraftStoreApi = createDraftStore();

/**
 * The composer's one insert seam (D-4b-1): the `APP_INTENT` consumer and the
 * starred panel call this, never `setText`, so a second writer cannot replace
 * the draft. Bound to the document store at call time.
 */
export function insertComposerText(chatId: number, text: string): void {
  useDraftStore.getState().insertComposerText(chatId, text);
}
