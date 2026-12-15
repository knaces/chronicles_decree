// Base access for fixtures and specs. The switch and the normalization live in
// `e2e/lib/ui-base.ts` (ui-cutover.md 7.1); this module only re-exports them and
// adds URL joining, so there is one definition of base, default, and grammar.
import { normalizeUiBase } from "../lib/ui-base";

export { UI_BASE, normalizeUiBase, uiIdFromBase } from "../lib/ui-base";

/** Joins a server origin, the normalized base, and an optional relative path. */
export function joinUi(serverUrl: string, base: string, path = ""): string {
  const origin = serverUrl.replace(/\/+$/, "");
  const root = `${origin}${normalizeUiBase(base)}`;
  const trimmed = path.replace(/^\/+/, "");
  return trimmed ? `${root}${trimmed}` : root;
}
