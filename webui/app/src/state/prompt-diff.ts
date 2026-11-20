// Message-sequence diff for the debug payload inspector.
//
// Party prompts share the scene reply's cached prefix and diverge at the
// party-specific tail. Reporting the shared length and the first divergence
// makes a cache-hostile prompt edit visible without reading both lists.
export interface PromptMessage {
  role: string;
  content: string;
}

export interface PromptDiff {
  /** Matching messages from the start. */
  shared: number;
  /** Characters covered by the shared prefix. */
  sharedChars: number;
  baseMessages: number;
  otherMessages: number;
  /** Index of the first differing message, or null when one is a prefix. */
  firstDivergence: number | null;
  kind: "same" | "prefix" | "content";
}

export function diffPrompts(
  base: readonly PromptMessage[],
  other: readonly PromptMessage[],
): PromptDiff {
  const limit = Math.min(base.length, other.length);
  let shared = 0;
  let sharedChars = 0;
  for (let i = 0; i < limit; i += 1) {
    const a = base[i];
    const b = other[i];
    if (a.role !== b.role || a.content !== b.content) {
      return {
        shared,
        sharedChars,
        baseMessages: base.length,
        otherMessages: other.length,
        firstDivergence: i,
        kind: "content",
      };
    }
    shared += 1;
    sharedChars += a.content.length;
  }
  return {
    shared,
    sharedChars,
    baseMessages: base.length,
    otherMessages: other.length,
    firstDivergence: null,
    kind: base.length === other.length ? "same" : "prefix",
  };
}

/** One-line summary for the party diff list. */
export function describeDiff(diff: PromptDiff): string {
  if (diff.kind === "same") return `${diff.baseMessages} message(s) identical`;
  if (diff.kind === "prefix") {
    const extra = Math.abs(diff.baseMessages - diff.otherMessages);
    return `shares ${diff.shared} message(s) · ${extra} extra message(s)`;
  }
  return `shares ${diff.shared} message(s) · diverges at #${(diff.firstDivergence ?? 0) + 1}`;
}
