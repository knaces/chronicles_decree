// Single source for the `library.import` overlay flows: ids, display titles,
// and the flow union. Registry titles, Library overflow labels, and
// LibraryImportDialog flow selection all read this module; the selected flow
// travels as the non-canonical `context.extra.flow` value.

export const LIBRARY_IMPORT_FLOWS = [
  { id: 'import', title: 'Import' },
  { id: 'export', title: 'Export' },
  { id: 'templates', title: 'Templates' },
  { id: 'sillytavern', title: 'SillyTavern import' },
] as const;

export type LibraryImportFlow = (typeof LIBRARY_IMPORT_FLOWS)[number]['id'];

export const DEFAULT_LIBRARY_IMPORT_FLOW: LibraryImportFlow = 'import';

export const LIBRARY_IMPORT_FLOW_IDS: readonly LibraryImportFlow[] = LIBRARY_IMPORT_FLOWS.map(
  (flow) => flow.id,
);

const FLOW_TITLES: ReadonlyMap<string, string> = new Map(
  LIBRARY_IMPORT_FLOWS.map((flow) => [flow.id, flow.title]),
);

/** First value of an array raw query/extra; scalar strings pass through. */
function firstFlowValue(raw: unknown): unknown {
  return Array.isArray(raw) ? raw[0] : raw;
}

/** True when the raw value (or first array item) names a known import flow. */
export function isLibraryImportFlow(raw: unknown): boolean {
  const value = firstFlowValue(raw);
  return (
    typeof value === 'string' &&
    (LIBRARY_IMPORT_FLOW_IDS as readonly string[]).includes(value)
  );
}

/** Normalize a context/extra flow value to a known flow (default `import`). */
export function normalizeLibraryImportFlow(raw: unknown): LibraryImportFlow {
  const value = firstFlowValue(raw);
  return isLibraryImportFlow(value)
    ? (value as LibraryImportFlow)
    : DEFAULT_LIBRARY_IMPORT_FLOW;
}

/** Display title for a raw flow selector value; unknown/missing -> `Import`. */
export function libraryImportFlowTitle(raw: unknown): string {
  const value = firstFlowValue(raw);
  return (typeof value === 'string' && FLOW_TITLES.get(value)) || 'Import';
}
