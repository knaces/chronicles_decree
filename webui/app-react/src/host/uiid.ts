// The ui id grammar lives on the server (server/src/themeid, consumed by the
// static host and uistate). This copy is a boot-time sanity check for the
// static host segment only; it is never a second source of truth. The reserved
// segment set is deliberately absent here -- resolution, not validation, is
// the only thing the client does with an id it fetched or parsed.

export const UI_ID_MAX_LEN = 32;

export const UI_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isValidUiId(value: string): boolean {
  return UI_ID_PATTERN.test(value);
}

/** First non-empty path segment of a base url: "/react/" -> "react". */
export function resolveUiId(baseUrl: string): string {
  const path = baseUrl.split(/[?#]/, 1)[0] ?? "";
  const segment = path.split("/").find((part) => part.length > 0) ?? "";
  if (!isValidUiId(segment)) {
    throw new Error(`host: cannot resolve a ui id from base url "${baseUrl}"`);
  }
  return segment;
}
