// The last connection picked for a chat; the landing new-chat default and the
// editor token counter read it. One owner so the key and the try/catch stay in
// one place.

const KEY = "chronicles.lastChatConnection";

/** Last remembered connection id, or 0 when unset/unavailable. */
export function lastChatConnection(): number {
  try {
    const value = Number(localStorage.getItem(KEY) ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** Remembers `id` for the next new chat. Non-positive ids are ignored. */
export function rememberChatConnection(id: number | string): void {
  const value = Number(id);
  if (!Number.isFinite(value) || value < 1) return;
  try {
    localStorage.setItem(KEY, String(value));
  } catch {
    // storage unavailable
  }
}
