// Identity display (ui-collections-guided.md 6.1). Creation is
// server-authoritative: a name may carry a 3-char base36 UTC day code and an
// optional 4th slot char (`0-9@A-Z`), then `_` and the display (`7L7_Mira`,
// `7L70_Mira`). The prefix is storage identity; labels strip it, and the browser
// never builds one.

/** The one identity prefix grammar; no `g` flag, so `.test` is stateless. */
export const IDENTITY_PREFIX = /^[0-9@A-Z]{3,4}_/;

/** Strips one leading identity code for display only; never a create name. */
export function displayName(name: string | null | undefined): string {
  if (!name) return "";
  return name.replace(IDENTITY_PREFIX, "");
}
