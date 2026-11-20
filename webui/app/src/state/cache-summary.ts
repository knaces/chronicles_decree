// Prompt-cache accounting for one generated turn.
//
// Providers report cache reads/creation in usage when they support prompt
// caching; the local tokenizer path reports neither. The ratio is the share of
// the accounted prompt that came from the cache, so it stays meaningful for
// both reads and writes.
import type { PromptMeta } from "../api/types";

export interface CacheSummary {
  readTokens: number;
  createdTokens: number;
  promptTokens: number;
  /** read / (read + created); null when the provider reported no cache use. */
  ratio: number | null;
  /** Share of the prompt tokens served from cache (0..1), when knowable. */
  promptRatio: number | null;
  reported: boolean;
  source: "usage" | "estimate" | "unknown";
}

export function cacheSummary(prompt?: PromptMeta | null): CacheSummary | null {
  if (!prompt) return null;
  const read = prompt.cache_read_tokens ?? 0;
  const created = prompt.cache_creation_tokens ?? 0;
  const promptTokens = prompt.prompt_tokens ?? 0;
  const accounted = read + created;
  const source =
    prompt.source === "usage" ? "usage" : prompt.source === "estimate" ? "estimate" : "unknown";
  return {
    readTokens: read,
    createdTokens: created,
    promptTokens,
    ratio: accounted > 0 ? read / accounted : null,
    promptRatio: promptTokens > 0 ? Math.min(1, read / promptTokens) : null,
    reported: accounted > 0,
    source,
  };
}

/** "82%" or "—" for the cache read share. */
export function formatCacheRatio(summary: CacheSummary | null): string {
  if (!summary || summary.ratio === null) return "—";
  return `${Math.round(summary.ratio * 100)}%`;
}
