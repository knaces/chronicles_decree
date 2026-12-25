# Retrieval: recall, vectors, web search (D-119/D-031)

**Purpose.** Long chats outgrow the context window. Retrieval brings back the few old passages that matter for the next reply, without touching the cached prefix. Ownership of lore stays in [lore](../../server/docs/prompting-lore.md); this plan adds a source of text, not a second lore system.

## Decisions

- **Placement:** recalled passages render in the transient reference section, after the cached prefix. They are never history, never baked, never appended, so prompt-cache keys do not change.
- **Candidates:** chat rows older than the first turn still in the prompt. A row that is in the prompt is never recalled.
- **Budget:** a token cap of its own (`recall.max_tokens`), counted in `LB` and trimmed before regular transient lore. No free budget means no recall; it never causes a rebuild.
- **Determinism:** the same rows and message give the same passages, so a regenerate sees the same prompt.
- **Seam:** the scroll engine knows the cutoff only after it composes history, so `PromptSource` gets one read method, `Recall(query, beforeRow, limit)`. The chat manager implements it; the engine only budgets and renders.
- **Off by default** until it is measured on long chats: a wrong passage costs more than a missing one.

## Phases

1. **Keyword recall (next).** Uses the existing `chat_row_fts` index: no new dependency, storage, or connection. Query: terms of the new message and the last reply, without stop words, ranked by `bm25()`; a passage needs at least two distinct terms. Each hit renders with its turn number and speaker. The context view lists what was recalled.
2. **Vectors.** Connection type `embedding` with the OpenAI-style `POST /embeddings` body. Table `chat_row_vector(row_id, model, source_hash, vector)` in the chat database, filled by the per-space background worker that compresses turns, with the same check against the source text. Search compares every vector of the chat in memory; an index extension is not needed at chat size. Results merge with phase 1 by reciprocal rank. The Node.js companion can offer a local model later behind the same type.
3. **Lore by meaning.** The same vectors score lorebook entries as one more trigger method beside keywords. Off per entry by default.
4. **Web search.** A command, not a tool call: its result becomes a transient chat lore entry the user can see, edit, and delete. Fetched text is data and never becomes an instruction block.

## Risks to test

- Edited, deleted, and regenerated rows must leave the vector table with the row.
- A changed embedding model must not mix vectors of two models in one search.
- Recall of a passage that a later turn contradicts: newer passages win ties, and each passage shows its turn.
