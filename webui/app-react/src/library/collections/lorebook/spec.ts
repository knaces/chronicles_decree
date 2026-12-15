// Lorebook entry spec vocabulary (ui-collections-guided.md 6.5). Verbatim ports
// of the Lit editor's pure helpers (`lorebook-entry-editor.ts`,
// `state/lorebook-summary.ts`, `state/lorebook-filter.ts`) so the React editor
// and the row list agree on the canonical nested `match` shape.
//
// Types only touch the wire DTOs; nothing here reads a store, a form, or the
// network. `withMatch`/`canonicalScore` rewrite the whole `match` object rather
// than a dotted path so a draft patch can never leave a half-nested matcher.

import type {
  LorebookBM25,
  LorebookMatch,
  LorebookScope,
  LorebookScoreMatch,
  LorebookSpec,
  LorebookVector,
} from "../../../api/entities";

/** The editable entry channel value: the spec plus the identity it is saved under. */
export interface LorebookEntryValue extends LorebookSpec {
  name: string;
}

/** One entry channel value from a stored spec and its name. */
export function entryValueOf(name: string, spec: LorebookSpec): LorebookEntryValue {
  return { ...spec, name };
}

/** The write body: the spec without the channel's own identity field. */
export function entrySpecOf(value: LorebookEntryValue): LorebookSpec {
  const { name: _name, ...spec } = value;
  return spec;
}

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

/** Trigger methods present on one entry (filter tags). */
export function entryTags(spec: LorebookSpec): string[] {
  const tags: string[] = [];
  if ((spec.on_turn_count ?? 0) > 0) tags.push("turn");
  const match = spec.match ?? {};
  const keyword = match.keyword;
  const score = match.score_match;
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
  const keyword = match.keyword;
  const score = match.score_match;
  const words = keyword?.list?.length ?? 0;
  if (words > 0) parts.push(`${words} keyword${words === 1 ? "" : "s"}`);
  if (score?.enabled === true) parts.push("BM25");
  if ((spec.probability ?? 0) > 0) parts.push(`${spec.probability}% chance`);
  return parts.length > 0 ? parts.join(" · ") : "always on (no trigger)";
}

/** Applies a matcher patch and rewrites the canonical nested shape. */
export function withMatch(spec: LorebookSpec, patch: Partial<LorebookMatch>): LorebookSpec {
  return { ...spec, match: { ...lorebookMatch(spec), ...patch } };
}

/** Canonical score block: nested BM25 knobs only. */
export function canonicalScore(score: LorebookScoreMatch): LorebookScoreMatch {
  return {
    ...score,
    BM25: {
      k: score.BM25?.k,
      b: score.BM25?.b,
      tk: score.BM25?.tk,
    },
  };
}

/** Turn-cadence control state: 0/absent = off, 1 = every turn, N = cadence. */
export type CadenceMode = "off" | "every" | "custom";

/** The cadence select's value for one spec. */
export function cadenceMode(spec: LorebookSpec): CadenceMode {
  const count = spec.on_turn_count ?? 0;
  if (count <= 0) return "off";
  return count === 1 ? "every" : "custom";
}

/** The stored count one cadence mode writes, preserving a custom N. */
export function cadenceCount(mode: CadenceMode, current: number | undefined): number {
  if (mode === "off") return 0;
  if (mode === "every") return 1;
  return current !== undefined && current > 1 ? current : 2;
}

/** A new entry's editor defaults (the Lit `blankSpec`, unchanged). */
export function blankSpec(): LorebookSpec {
  return {
    description: "",
    enabled: true,
    match: { keyword: { list: [], fuzzy: true }, score_match: { enabled: true } },
    scope: { chat: true, active_party: true },
  };
}

/** The keyword block defaults, so a first edit never writes `undefined`. */
export function keywordBlock(spec: LorebookSpec): { list: string[]; fuzzy: boolean } {
  const keyword = lorebookMatch(spec).keyword;
  return { list: keyword?.list ?? [], fuzzy: keyword?.fuzzy !== false };
}

/** One scope patch with the spec's existing flags preserved. */
export function withScope(spec: LorebookSpec, patch: Partial<LorebookScope>): LorebookSpec {
  return { ...spec, scope: { ...(spec.scope ?? {}), ...patch } };
}

/** One BM25 patch, canonicalized like the Lit `setBM25`. */
export function withBM25(spec: LorebookSpec, patch: Partial<LorebookBM25>): LorebookSpec {
  const score = lorebookMatch(spec).score_match ?? {};
  return withMatch(spec, {
    score_match: canonicalScore({ ...score, BM25: { ...score.BM25, ...patch } }),
  });
}

/** One vector patch, canonicalized like the Lit `setVector`. */
export function withVector(spec: LorebookSpec, patch: Partial<LorebookVector>): LorebookSpec {
  const score = lorebookMatch(spec).score_match ?? {};
  return withMatch(spec, {
    score_match: canonicalScore({ ...score, vector: { ...score.vector, ...patch } }),
  });
}
