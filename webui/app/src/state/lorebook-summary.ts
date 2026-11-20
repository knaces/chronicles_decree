// Human-readable lorebook trigger summaries shared by the entry editor and
// the character Content sheet (which lifts the badges into its section head).
import type { LorebookMatch, LorebookSpec } from "../api/types";

/** Canonical matcher view: nested `match` first, flat fields as fallback. */
export function lorebookMatch(spec: LorebookSpec): LorebookMatch {
  const match = spec.match ?? {};
  return {
    match_turns: match.match_turns ?? spec.match_turns,
    match_token_window: match.match_token_window ?? spec.match_token_window,
    keyword: match.keyword ?? spec.keyword,
    score_match: match.score_match ?? spec.score_match,
  };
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
