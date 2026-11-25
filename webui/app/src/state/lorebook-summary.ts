// Human-readable lorebook trigger summaries shared by the entry editor and
// the character Content sheet (which lifts the badges into its section head).
import type { LorebookMatch, LorebookSpec } from "../api/types";

/** Canonical matcher view: matcher config lives only under `match`. */
export function lorebookMatch(spec: LorebookSpec): LorebookMatch {
  return spec.match ?? {};
}

/** Human summary of the configured trigger methods, in engine priority order. */
export function lorebookTriggerSummary(spec: LorebookSpec): string[] {
  const match = lorebookMatch(spec);
  const parts: string[] = [];
  const cadence = spec.on_turn_count ?? 0;
  if (cadence === 1) parts.push("every turn");
  else if (cadence > 1) parts.push(`every ${cadence} turns`);
  const keywords = match.keyword?.list ?? [];
  if (keywords.length > 0) {
    parts.push(`${keywords.length} keyword${keywords.length === 1 ? "" : "s"}`);
  }
  if ((spec.probability ?? 0) > 0) parts.push(`${spec.probability}% chance`);
  return parts.length > 0 ? parts : ["always on (no trigger)"];
}
