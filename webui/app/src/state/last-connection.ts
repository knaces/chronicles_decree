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

export interface ChatConnectionChoice {
  /** Chat-capable connection ids, in list order. */
  available: readonly number[];
  /** Current form value (may be stale after a delete). */
  current?: string | number | null;
  /** True once the user picked in this form session; that choice wins. */
  touched?: boolean;
  /** user.config.connections.chat_connection. */
  profileDefault?: number;
  /** A newly added connection the explorer prefers when nothing else applies. */
  preferred?: number;
  /** The last connection used to create or open a chat. */
  remembered?: number;
}

/**
 * New-chat connection selection: an explicit user pick, then the profile
 * default, then the current valid value, then a newly added connection, then
 * the last used, then the first available. Invalid ids never win.
 */
export function chooseChatConnection(choice: ChatConnectionChoice): number {
  const available = new Set(choice.available.map((id) => Number(id)));
  const valid = (id: number | undefined | null): id is number => {
    const value = Number(id);
    return Number.isFinite(value) && value > 0 && available.has(value);
  };
  const current = Number(choice.current);
  if (choice.touched && valid(current)) return current;
  if (valid(choice.profileDefault)) return choice.profileDefault;
  if (valid(current)) return current;
  if (valid(choice.preferred)) return choice.preferred;
  if (valid(choice.remembered)) return choice.remembered;
  return choice.available[0] ?? 0;
}
