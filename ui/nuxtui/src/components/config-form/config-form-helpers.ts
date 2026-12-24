// Feature-neutral helpers for config forms: string-list normalization/reading,
// missing option-id appending, and pretty-printed draft JSON. No Vue, store, or
// domain imports.

/** Normalize a multi-select value to trimmed, non-empty, deduped strings. */
export function normalizeStringListSelection(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') return null;
    const trimmed = entry.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/** Read a string array leaf (non-array -> []) for multi-select display. */
export function readStringRefList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim().length > 0 && !out.includes(entry)) {
      out.push(entry);
    }
  }
  return out;
}

/** Append missing selected ids (unknown refs) as their own id options. */
export function appendMissingOptionIds(
  options: Array<{ label: string; value: string }>,
  selectedIds: readonly string[],
): void {
  for (const id of selectedIds) {
    if (typeof id !== 'string' || id.length === 0) continue;
    if (options.some((option) => option.value === id)) continue;
    options.push({ label: id, value: id });
  }
}

/** Single-line controls that render as compact one-line option rows. */
const SIMPLE_CONFIG_CONTROLS: ReadonlySet<string> = new Set([
  'string',
  'select',
  'boolean',
  'integer',
  'number',
]);

/** True for simple single-value controls (vs grouped/text/list controls). */
export function isSimpleConfigControl(control: string): boolean {
  return SIMPLE_CONFIG_CONTROLS.has(control);
}

/** Pretty-print a sparse config draft for an Advanced JSON textarea. */
export function formatConfigDraftJson(value: Record<string, unknown>): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '{}';
  }
}
