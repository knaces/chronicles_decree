// Switching to another UI is a full navigation to another static host
// segment. `window`, `tab`, `turn`, and `landing` belong to the current UI's
// route vocabulary and are dropped; other query params and the hash carry over,
// and `chat` is the one portable target (`opts.chatId` when supplied, else the
// current query's `chat`).
import { isValidUiId } from "./uiid";

const UI_QUERY_PARAMS: ReadonlySet<string> = new Set(["window", "tab", "turn", "landing"]);

export interface UiSwitchOptions {
  chatId?: string | number;
  /** The dirty-draft check; it may await a sheet (plan 4.7 path 11). */
  guard?: () => boolean | Promise<boolean>;
  assign?: (url: string) => void;
  /** Test seam: current location search; defaults to `globalThis.location`. */
  search?: string;
  /** Test seam: current location hash; defaults to `globalThis.location`. */
  hash?: string;
}

interface LocationLike {
  search?: string;
  hash?: string;
}

function currentLocation(): LocationLike {
  const candidate = (globalThis as { location?: LocationLike }).location;
  return candidate ?? {};
}

function normalizeHash(hash: string): string {
  if (hash === "") return "";
  return hash.startsWith("#") ? hash : `#${hash}`;
}

function switchUrl(target: string, opts: Pick<UiSwitchOptions, "chatId" | "search" | "hash">): string {
  const location = currentLocation();
  const search = opts.search ?? location.search ?? "";
  const hash = normalizeHash(opts.hash ?? location.hash ?? "");
  const source = new URLSearchParams(search);
  const query = new URLSearchParams();
  let existingChat: string | null = null;
  source.forEach((value, key) => {
    if (key === "chat") {
      if (existingChat === null) existingChat = value;
      return;
    }
    if (UI_QUERY_PARAMS.has(key)) return;
    query.append(key, value);
  });
  const supplied = opts.chatId === undefined || opts.chatId === "" ? null : String(opts.chatId);
  const chat = supplied ?? (existingChat !== null && existingChat !== "" ? existingChat : null);
  if (chat !== null) query.set("chat", chat);
  const suffix = query.toString();
  return `/${target}/${suffix === "" ? "" : `?${suffix}`}${hash}`;
}

/**
 * Async because the guard can be the leave sheet. A refused or failing guard
 * returns `false` and never navigates; only a resolved `true` assigns.
 */
export async function switchUi(target: string, opts: UiSwitchOptions = {}): Promise<boolean> {
  if (!isValidUiId(target)) return false;
  if (opts.guard) {
    let allowed = false;
    try {
      allowed = await opts.guard();
    } catch {
      // A guard that throws keeps the current UI: fail safe, never navigate.
      return false;
    }
    if (!allowed) return false;
  }
  const assign = opts.assign ?? ((url: string) => globalThis.location.assign(url));
  assign(switchUrl(target, opts));
  return true;
}
