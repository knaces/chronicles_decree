// Lorebook specs, matcher configuration, and book shapes.

export interface LorebookScope {
  chat?: boolean;
  instructions?: boolean;
  active_party?: boolean;
  lorebooks?: boolean;
  recursion_max?: number;
  recursion_only?: number;
}

export interface LorebookBM25 {
  k?: number;
  b?: number;
  tk?: number;
}

export interface LorebookVector {
  st?: number;
  tk?: number;
  k?: number;
}

export interface LorebookScoreMatch {
  enabled?: boolean;
  BM25?: LorebookBM25;
  vector?: LorebookVector;
  /** @deprecated flat BM25 knobs; read fallback only. */
  k?: number;
  /** @deprecated flat BM25 knobs; read fallback only. */
  b?: number;
  /** @deprecated flat BM25 knobs; read fallback only. */
  tk?: number;
}

/** Matcher configuration nested under `match` (canonical shape). */
export interface LorebookMatch {
  match_turns?: number;
  match_token_window?: number;
  keyword?: { list: string[]; fuzzy?: boolean };
  score_match?: LorebookScoreMatch;
}

export interface LorebookSpec {
  enabled?: boolean;
  description: string;
  /** Optional shorter rendering used for prompt text; matching still uses description. */
  compressed?: string;
  compressed_at?: number;
  compressed_model?: string;
  transient?: boolean;
  priority?: number;
  ignore_budget?: boolean;
  scope?: LorebookScope;
  turn_type?: "user" | "universe" | "any";
  on_turn_count?: number;
  probability?: number;
  match?: LorebookMatch;
  /** @deprecated flat matcher fields; read fallback only. */
  match_turns?: number;
  /** @deprecated flat matcher fields; read fallback only. */
  match_token_window?: number;
  /** @deprecated flat matcher fields; read fallback only. */
  keyword?: { list: string[]; fuzzy?: boolean };
  /** @deprecated flat matcher fields; read fallback only. */
  score_match?: LorebookScoreMatch;
}

export type LorebookType = "user" | "universe" | "chat";
export type LorebookReturn = "books" | "entries" | "complete";

export interface LorebookBook {
  type: LorebookType;
  id: string;
  name: string;
  count: number;
  /** User books only: sharing metadata (blank until an import sets it). */
  created_by?: string;
  version?: string;
  entries?: string[] | Record<string, LorebookSpec>;
}

export interface LorebookBookDetail {
  type: LorebookType;
  id: string;
  name: string;
  created_by?: string;
  version?: string;
  entries: Record<string, LorebookSpec>;
}

export interface LorebookEntry extends LorebookSpec {
  id: number;
  name: string;
  type: LorebookType;
  book: string;
}

/** One chat-scoped starred reference to a lorebook entry. */
export interface FavoriteView {
  id: number;
  scope: LorebookType;
  book: string;
  name: string;
  position: number;
  /** The owning entry/book no longer exists; the panel can only unstar it. */
  missing?: boolean;
  spec?: LorebookSpec;
}
