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
  /** `GET /chats/{id}/images`. */
  images: (id: number) => ["chat", id, "images"] as const,
  /** `GET /chats/{id}/jobs` (P3B job store; key reserved here). */
  jobs: (id: number) => ["chat", id, "jobs"] as const,
};
