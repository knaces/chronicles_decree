// Per-member swipe controller: selection resets that member's autosave
// timer; commit writes its selected variant. The server also autosaves
// (30s safety net); the client commits at the same interval.
import { api } from "../api/client";
import type { SwipeState } from "../api/types";
import { sync } from "./sync";
import { store } from "./store";

export const SWIPE_AUTOSAVE_MS = 30_000;

const timers = new Map<number, ReturnType<typeof setTimeout>>();

/** (Re)arms the client-side autosave for one member. */
export function armAutosave(chatId: number, member = 0): void {
  const prev = timers.get(member);
  if (prev) clearTimeout(prev);
  timers.set(
    member,
    setTimeout(() => {
      timers.delete(member);
      void commitNow(chatId, member);
    }, SWIPE_AUTOSAVE_MS),
  );
}

/** Cancels all pending autosaves. */
export function disarmAutosave(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

/** Selects a variant for one member and resets its autosave. */
export async function selectVariant(
  chatId: number,
  member: number,
  index: number,
): Promise<SwipeState> {
  const state = await api.chats.selectSwipe(chatId, index, member);
  store.swipes = { ...store.swipes, [member]: state };
  if (member === 0) store.swipe = state;
  store.emit();
  armAutosave(chatId, member);
  sync.post({ type: "SWIPE_UPDATE", chatId, payload: { member, state } });
  return state;
}

/** Commits one member's selected variant now. */
export async function commitNow(chatId: number, member = 0): Promise<void> {
  const t = timers.get(member);
  if (t) clearTimeout(t);
  timers.delete(member);
  await api.chats.commitSwipe(chatId, member);
  const empty: SwipeState = {
    variants: [],
    index: 0,
    total: 0,
    dirty: false,
    member,
  };
  store.swipes = { ...store.swipes, [member]: empty };
  if (member === 0) store.swipe = empty;
  await store.refreshTurns();
  sync.post({ type: "SWIPE_COMMIT", chatId, payload: { member } });
}

/** Called when a new prompt starts: commit every dirty member. */
export async function commitIfDirty(chatId: number): Promise<void> {
  const dirty = Object.values(store.swipes)
    .filter((s) => s.total > 0 && s.dirty)
    .map((s) => s.member ?? 0);
  for (const member of dirty) {
    await commitNow(chatId, member);
  }
}
