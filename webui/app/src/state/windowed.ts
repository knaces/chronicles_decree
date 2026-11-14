/** Number of turns rendered by default in the chat history tail. */
export const TURN_WINDOW = 120;

/** Index of the first visible turn when showing the newest `limit` turns. */
export function tailStart(count: number, limit: number): number {
  const total = Math.max(0, Math.floor(count));
  const size = Math.max(1, Math.floor(limit));
  return Math.max(0, total - size);
}

/** Grows a turn window by `step`, clamped to the total turn count. */
export function nextWindowLimit(limit: number, count: number, step = TURN_WINDOW): number {
  const total = Math.max(0, Math.floor(count));
  const current = Math.max(0, Math.floor(limit));
  return Math.min(total, current + Math.max(1, Math.floor(step)));
}
