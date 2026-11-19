// Case-insensitive "any field contains" matcher shared by list filters.
// Empty/whitespace queries match everything; numbers match by their string
// form (ids). Screens keep their own filter logic and pass only the fields
// that participate in text search.
export type SearchField = string | number | null | undefined;

export function matchesSearch(fields: readonly SearchField[], query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some(
    (field) =>
      field !== null && field !== undefined && String(field).toLowerCase().includes(q),
  );
}
