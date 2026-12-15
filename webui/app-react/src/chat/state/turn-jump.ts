// One-shot turn-jump target for "Open turn" (ui-remaining-surfaces.md 13 P5.3b,
// D-B). Memory only: no persist, no fetch, no React, no store library.
//
// A surface (or the master's `APP_INTENT` handler) writes the newest target; the
// mounted stream for that chat drains it into `stream-ui.pendingScroll`, and
// `ChatStream` turns that slot into one `scroll.scrollToTurn` call. The stream
// stays the only scroll owner: nothing here touches the DOM, and a target for a
// chat that is not mounted simply waits for that chat to mount.

interface TurnJumpTarget {
  chatId: number;
  turnKey: string;
}

let target: TurnJumpTarget | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** Writes the target; a later request replaces an unclaimed one (latest wins). */
export function requestTurnJump(chatId: number, turnKey: string): void {
  target = { chatId, turnKey };
  notify();
}

/**
 * Returns and clears the target only when `chatId` matches the one it names; a
 * target for another chat is retained for that chat's stream. One shot: a
 * second call answers null.
 */
export function takeTurnJump(chatId: number): string | null {
  if (target === null || target.chatId !== chatId) return null;
  const turnKey = target.turnKey;
  target = null;
  return turnKey;
}

/** Fires after every `requestTurnJump`; the drain decides if it applies. */
export function subscribeTurnJump(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Drops an unclaimed target without delivering it. Used by the owning module's
 * tests; a document teardown needs no reset because the module dies with it.
 */
export function clearTurnJump(): void {
  target = null;
}
