/** A known draft send owns its prefix even without a word break. */
export function unsentSuffix(draft: string, sent: string): string | null {
  const text = draft.trimStart();
  const prefix = sent.trim();
  return prefix && text.startsWith(prefix) ? text.slice(prefix.length).trimStart() : null;
}
