// Bounded session id dedupe sets: insertion-ordered Sets used as LRU caps so
// announcement/toast acknowledgment sets stay bounded for long sessions.

export const DEDUPE_CAP = 100;

/** Add/refresh an id as most-recent and evict oldest ids beyond the cap. */
export function markBounded(set: Set<string>, id: string, cap: number = DEDUPE_CAP): void {
  if (set.has(id)) set.delete(id);
  set.add(id);
  while (set.size > cap) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/** Drop every id not present in `keep` (job disappearance/chat switch cleanup). */
export function pruneAbsent(set: Set<string>, keep: ReadonlySet<string>): void {
  for (const id of [...set]) {
    if (!keep.has(id)) set.delete(id);
  }
}
