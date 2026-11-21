// Viewport decisions shared by the shell: one place for the breakpoints and
// pointer type that CSS and JS must agree on. Each helper takes an optional
// matcher so tests stay independent of the browser environment.
//
// The numbers match the stylesheets: 900px is where the party/activity rails
// become drawers (chat-workspace), and a coarse pointer is a touch-first
// device where Enter should insert a newline instead of sending.

/** Rails render as overlay drawers below this width. */
export const NARROW_LAYOUT_QUERY = "(max-width: 900px)";

/** Match-media shape the helpers accept (a subset of MediaQueryList). */
export type MediaMatcher = (query: string) => boolean;

function browserMatcher(query: string): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(query).matches;
}

/** True when only one rail can be shown at a time (drawer layout). */
export function isNarrowLayout(match: MediaMatcher = browserMatcher): boolean {
  return match(NARROW_LAYOUT_QUERY);
}

/** True on touch-first devices (phones and most tablets). */
export function isCoarsePointer(match: MediaMatcher = browserMatcher): boolean {
  return match("(pointer: coarse)");
}

/**
 * Enter sends on a fine pointer (desktop); on a touch keyboard it inserts a
 * newline and the Send button is the submit path, which keeps multi-line
 * prompts writable without a Shift key.
 */
export function enterSendsPrompt(match: MediaMatcher = browserMatcher): boolean {
  return !isCoarsePointer(match);
}
