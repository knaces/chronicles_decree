// Full-text history search wire shapes (GET /search).

export interface SearchHighlight {
  /** Rune index where the highlight starts in `snippet`. */
  start: number;
  /** Rune index (exclusive) where the highlight ends. */
  end: number;
}

export interface SearchHit {
  chat_id: number;
  chat_name: string;
  turn_id: number;
  role: string;
  member?: number | null;
  owner: string;
  origin?: string;
  position: number;
  created_at: number;
  score: number;
  snippet: string;
  highlights?: SearchHighlight[];
}

export interface SearchResponse {
  hits: SearchHit[];
  chats_searched: number;
  truncated: boolean;
}

export interface SearchQuery {
  /** FTS5 query syntax; empty lists recent turns. */
  q?: string;
  /** profile (default) or chat. */
  scope?: "profile" | "chat";
  chat?: number;
  role?: string;
  member?: string | number;
  origin?: string;
  /** Unix seconds. */
  before?: number;
  after?: number;
  limit?: number;
  offset?: number;
}
