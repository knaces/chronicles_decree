// Lorebook entry classification shared by the entry list filters/sort.
import type { LorebookSpec } from "../api/types";

/** Trigger methods present on one entry (filter tags). */
export function entryTags(spec: LorebookSpec): string[] {
  const tags: string[] = [];
  if ((spec.on_turn_count ?? 0) > 0) tags.push("turn");
  const match = spec.match ?? {};
  const keyword = match.keyword ?? spec.keyword;
  const score = match.score_match ?? spec.score_match;
  if ((keyword?.list?.length ?? 0) > 0 || score?.enabled === true) tags.push("keyword");
  if ((spec.probability ?? 0) > 0) tags.push("probability");
  return tags;
}

/** Compact trigger summary for one entry row. */
export function entryMeta(spec: LorebookSpec): string {
  const parts: string[] = [];
  const cadence = spec.on_turn_count ?? 0;
  if (cadence === 1) parts.push("every turn");
  else if (cadence > 1) parts.push(`every ${cadence} turns`);
  const match = spec.match ?? {};
  const keyword = match.keyword ?? spec.keyword;
  const score = match.score_match ?? spec.score_match;
  const words = keyword?.list?.length ?? 0;
  if (words > 0) parts.push(`${words} keyword${words === 1 ? "" : "s"}`);
  if (score?.enabled === true) parts.push("BM25");
  if ((spec.probability ?? 0) > 0) parts.push(`${spec.probability}% chance`);
  return parts.length > 0 ? parts.join(" · ") : "always on (no trigger)";
}
