/** What an input hands over, as text; an emptied number field gives nothing. */
export function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}
