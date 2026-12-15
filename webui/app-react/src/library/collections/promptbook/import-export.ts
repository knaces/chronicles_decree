// Promptbook JSON import/export commands (ui-collections-guided.md 6.7, 7.3).
// Both are commands on the persisted entry/list, never draft fields: export is
// the server bundle for one entry, import is the shared bundle importer in
// `skip` mode. Nothing here writes the channel or dirties the form.

import { apiJSON } from "../../../api/http";
import { displayName } from "../../../collections/identity";

/** One import report field set the toast/copy reads. */
export interface PromptbookImportReport {
  imported: number;
  skipped: number;
  duplicates?: number;
}

/** The filename one entry exports as; the identity prefix is stripped. */
export function promptbookExportName(name: string): string {
  return `chronicles-promptbook-${displayName(name)}.json`;
}

/** Saves one JSON value through a temporary anchor; a non-browser is a no-op. */
export function saveJsonFile(filename: string, value: unknown): void {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return;
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** `GET /export?kind=promptbook&name=` -> one downloadable JSON entry bundle. */
export async function exportPromptbook(name: string): Promise<void> {
  const bundle = await apiJSON<unknown>(
    `/export?kind=promptbook&name=${encodeURIComponent(name)}`,
  );
  saveJsonFile(promptbookExportName(name), bundle);
}

/** Parses one picked file and posts the shared bundle importer (skip mode). */
export async function importPromptbook(file: File): Promise<PromptbookImportReport> {
  const parsed: unknown = JSON.parse(await file.text());
  return apiJSON<PromptbookImportReport>("/import?mode=skip", {
    method: "POST",
    body: parsed,
  });
}
