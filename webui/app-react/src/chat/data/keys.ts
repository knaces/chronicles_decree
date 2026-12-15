// Query keys for one chat (ui-chat-stream.md 7). One prefix per domain object
// so an invalidation can name exactly what it refreshes; `chatKeys.turns` is
// also the infinite-query key whose pages the pager appends to.

export const chatKeys = {
  /** `GET /chats/{id}` + roster names, greetings. */
  session: (id: number) => ["chat", id, "session"] as const,
  /** `GET /chats/{id}/sync`; seeds the overlay once per epoch. */
  sync: (id: number) => ["chat", id, "sync"] as const,
  /** `GET /chats/{id}/turns`, newest-first infinite pages. */
  turns: (id: number) => ["chat", id, "turns"] as const,
  /** `GET /search?scope=chat`; term/filter/offset params extend this prefix. */
  search: (id: number) => ["chat", id, "search"] as const,
  /** `GET /chats/{id}/turns/{turnID}`: one row, no envelope (P5.4a D-4a-4). */
  turn: (id: number, turnId: number) => ["chat", id, "turn", turnId] as const,
  /** `GET /chats/{id}/images`. */
  images: (id: number) => ["chat", id, "images"] as const,
  /**
   * `GET /chats/{id}/party`; the party panel's only roster source (P5.2a). The id
   * keeps the router's chat-id alphabet because a rail tab is keyed from the
   * instance (`party@chat:abc`), never from this layer's numeric guard.
   */
  party: (id: number | string) => ["chat", id, "party"] as const,
  /** `GET /chats/{id}/jobs` (P3B job store; key reserved here). */
  jobs: (id: number) => ["chat", id, "jobs"] as const,
  /** `GET /chats/{id}/context`; the context inspector's one read (P5.4b). */
  context: (id: number) => ["chat", id, "context"] as const,
  /** `GET /chats/{id}/favorites`; the starred list's read (P5.4b, later step). */
  favorites: (id: number) => ["chat", id, "favorites"] as const,
};
