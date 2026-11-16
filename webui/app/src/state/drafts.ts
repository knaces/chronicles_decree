// Client mirror/controller for transient turn groups and drafts.
import { api } from "../api/client";
import type { DraftState } from "../api/types";
import { sync } from "./sync";
import { store } from "./store";

export const DRAFT_AUTOSAVE_MS = 30_000;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function timerKey(chatId: number, groupID: string): string {
  return `${chatId}:${groupID}`;
}

/** (Re)arms auto-commit for one group; greetings commit on first prompt. */
export function armAutoCommit(chatId: number, groupID: string): void {
  if (!groupID || groupID === "greeting") return;
  const key = timerKey(chatId, groupID);
  const prev = timers.get(key);
  if (prev) clearTimeout(prev);
  timers.set(key, setTimeout(() => {
    timers.delete(key);
    void commitGroup(chatId, groupID, false);
  }, DRAFT_AUTOSAVE_MS));
}

export function disarmAutoCommit(chatId: number, groupID: string): void {
  const key = timerKey(chatId, groupID);
  const t = timers.get(key);
  if (t) clearTimeout(t);
  timers.delete(key);
}

export function disarmAll(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

export async function selectDraft(chatId: number, key: string, index: number): Promise<DraftState> {
  const state = await api.chats.selectDraft(chatId, key, index);
  store.setDraft(state);
  armAutoCommit(chatId, state.group_id);
  sync.post({ type: "DRAFT_UPDATE", chatId, payload: { draftKey: key, groupID: state.group_id } });
  return state;
}

export async function editDraft(
  chatId: number,
  key: string,
  index: number,
  text: string,
): Promise<DraftState> {
  const state = await api.chats.editDraft(chatId, key, index, text);
  store.setDraft(state);
  armAutoCommit(chatId, state.group_id);
  sync.post({ type: "DRAFT_UPDATE", chatId, payload: { draftKey: key, groupID: state.group_id } });
  return state;
}

export async function commitGroup(chatId: number, groupID: string, final: boolean): Promise<void> {
  disarmAutoCommit(chatId, groupID);
  await api.chats.commitGroup(chatId, groupID, final);
  await Promise.all([store.refreshDrafts(), store.refreshTurns()]);
  sync.post({ type: "DRAFT_COMMIT", chatId, payload: { groupID, final } });
}

/** Finalize every pending group before a real user turn / navigation. */
export async function commitIfDirty(chatId: number): Promise<void> {
  const groups = [...store.groups];
  for (const group of groups) {
    await commitGroup(chatId, group.group_id, true);
  }
}
