// UI base normalization (ui-foundation.md Phase 0, I-40): one leading slash and
// exactly one trailing slash, so a caller never concatenates a bare base.
// The ui id grammar stays in the host module; no second grammar lives here.
import { resolveUiId } from "../../app-react/src/host/uiid";

const DEFAULT_UI_BASE = "/react/";

export function normalizeUiBase(value?: string): string {
  const raw = (value ?? process.env.UI_BASE ?? DEFAULT_UI_BASE).trim() || DEFAULT_UI_BASE;
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

export function uiIdFromBase(base: string): string {
  return resolveUiId(normalizeUiBase(base));
}

/** Joins a server origin, the normalized base, and an optional relative path. */
export function joinUi(serverUrl: string, base: string, path = ""): string {
  const origin = serverUrl.replace(/\/+$/, "");
  const root = `${origin}${normalizeUiBase(base)}`;
  const trimmed = path.replace(/^\/+/, "");
  return trimmed ? `${root}${trimmed}` : root;
}
