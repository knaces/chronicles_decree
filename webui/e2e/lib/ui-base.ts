// The one UI base switch (ui-cutover.md 7.1, ui-foundation.md Phase 0 I-40).
// Every spec and fixture reads the base from here; no file hardcodes a folder
// name, so the post-cutover flip is the `UI_BASE` env var alone. The value is
// always one leading slash with exactly one trailing slash, so a caller never
// concatenates a bare base. The ui id grammar stays in the host module; no
// second grammar lives here.
import { resolveUiId } from "../../app-react/src/host/uiid";

const DEFAULT_UI_BASE = "/react/";

/** Normalizes an arbitrary base; absent/blank falls back to `UI_BASE`/default. */
export function normalizeUiBase(value?: string): string {
  const raw = (value ?? process.env.UI_BASE ?? DEFAULT_UI_BASE).trim() || DEFAULT_UI_BASE;
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

/** The boot base of every spec run: `UI_BASE` env, else `/react/` pre-cutover. */
export const UI_BASE: string = normalizeUiBase();

export function uiIdFromBase(base: string): string {
  return resolveUiId(normalizeUiBase(base));
}
