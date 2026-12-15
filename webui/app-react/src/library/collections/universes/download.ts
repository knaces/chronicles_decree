// Browser downloads for library exports (ui-collections-guided.md 6.7). The
// JSON export uses `GET /export`; the bundle export is a raw `.tar.zst` body
// that the JSON transport cannot decode, so it gets the one blob fetch here.
// Guarded for happy-dom: no object URL means a no-op, never a throw.

import { ApiError } from "../../../api/http";

/** One raw-body GET with the same error mapping as the JSON transport. */
export async function fetchBlob(path: string): Promise<Blob> {
  const response = await fetch(path, { credentials: "same-origin" });
  if (!response.ok) {
    let message = `GET ${path}: ${response.status}`;
    try {
      const body: unknown = await response.json();
      if (
        typeof body === "object" &&
        body !== null &&
        typeof (body as { error?: unknown }).error === "string"
      ) {
        message = (body as { error: string }).error;
      }
    } catch {
      // Non-JSON error body: the status line is all we have.
    }
    throw new ApiError(response.status, message);
  }
  return response.blob();
}

/** Triggers one browser download; a host without object URLs does nothing. */
export function downloadBlob(filename: string, blob: Blob): void {
  if (typeof document === "undefined") return;
  if (typeof URL.createObjectURL !== "function") return;
  const href = URL.createObjectURL(blob);
  if (!href) return;
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(href);
}

/** One JSON file download. */
export function downloadJson(filename: string, value: unknown): void {
  downloadBlob(
    filename,
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
}
