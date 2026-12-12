// Switching to another UI is a full navigation to another static host
// segment, so only the chat id is portable: `window`, `tab`, `turn`, and
// `landing` belong to the current UI's kind vocabulary and are dropped.
import { isValidUiId } from "./uiid";

export interface UiSwitchOptions {
  chatId?: string | number;
  guard?: () => boolean;
  assign?: (url: string) => void;
}

export function switchUi(target: string, opts: UiSwitchOptions = {}): boolean {
  if (!isValidUiId(target)) return false;
  // The guard is the dirty-draft check: a refused switch never navigates.
  if (opts.guard && !opts.guard()) return false;
  const assign = opts.assign ?? ((url: string) => globalThis.location.assign(url));
  const chatId = opts.chatId;
  const query = chatId === undefined || chatId === "" ? "" : `?chat=${encodeURIComponent(String(chatId))}`;
  assign(`/${target}/${query}`);
  return true;
}
