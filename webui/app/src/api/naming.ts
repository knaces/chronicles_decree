// Entity names carry a creation-day prefix ("7L7_Mira", "7L70_Mira").
// The prefix is storage identity; every user-facing label shows the
// display part. Keep the canonical name for API calls and selections.
const PREFIX = /^[0-9@A-Z]{3,4}_/;

export function displayName(name: string | null | undefined): string {
  if (!name) return "";
  return name.replace(PREFIX, "");
}

/** Human label for a character's source (`universe:7L7_Harbor` -> "Harbor"). */
export function characterSourceLabel(source?: string | null): string {
  if (!source) return "user";
  return source.startsWith("universe:")
    ? displayName(source.slice("universe:".length))
    : source;
}

/** Stable filter/sort key for a character source. */
export function characterSourceKey(source?: string | null): string {
  return `source:${source || "user"}`;
}

/**
 * Human display label for a stored scenario id (`late_shift_slow_burn` ->
 * "Late Shift Slow Burn"). Stored ids are never changed.
 */
export function scenarioLabel(name: string | null | undefined): string {
  const cleaned = displayName(name).replace(/[_-]+/g, " ").trim();
  if (!cleaned) return "";
  const small = new Set([
    "a", "an", "and", "as", "at", "but", "by", "for", "in", "of",
    "on", "or", "the", "to", "via", "vs",
  ]);
  return cleaned
    .split(/\s+/)
    .map((word, index) =>
      index > 0 && small.has(word.toLowerCase())
        ? word.toLowerCase()
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}
