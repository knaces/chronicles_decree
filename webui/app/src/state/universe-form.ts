// Universe editor helpers: JSON array parsing and cross-section name
// validation used by the structured form / advanced JSON modes.

export function parseJsonArray(text: string, label: string): unknown[] {
  if (!text.trim()) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
  if (!Array.isArray(value)) {
    throw new Error(`${label}: expected a JSON array`);
  }
  return value;
}

/** Rejects empty and duplicate names across all three arrays. */
export function validateCardNames(
  instructions: { name?: string }[],
  postInstructions: { name?: string }[],
  scenarios: { name?: string }[],
): string | null {
  const seen = new Map<string, string>();
  const groups: [string, { name?: string }[]][] = [
    ["instruction", instructions],
    ["post instruction", postInstructions],
    ["scenario", scenarios],
  ];
  for (const [label, list] of groups) {
    for (const item of list) {
      const name = (item.name ?? "").trim();
      if (!name) return `${label} name is required`;
      const previous = seen.get(name);
      if (previous) {
        return `duplicate name "${name}" (${previous} and ${label})`;
      }
      seen.set(name, label);
    }
  }
  return null;
}
