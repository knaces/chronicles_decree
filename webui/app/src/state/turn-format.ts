// Small formatting helpers shared by history rows, the browser, and the
// tail surface, so one message looks identical wherever it renders.
import type { ChatTurn } from "../api/types";
import { store } from "./store";

/** You / party member name / Universe / System. */
export function ownerLabel(turn: ChatTurn): string {
  if (turn.member === null) {
    return turn.role === "assistant" ? "Universe" : turn.role === "user" ? "User" : "System";
  }
  return store.memberName(turn.member);
}

/** Local short date+time for a turn timestamp (unix seconds). */
export function formatTurnTime(ts: number): string {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
