# Retrieval: recall, vectors, web search

**Purpose.** Long chats outgrow the context window. Retrieval brings back the few old passages that matter for the next reply, without touching the cached prefix. Ownership of lore stays in [lore (ddecr_prompting.39)](../../.chronicles_code/designs/ddecr_prompting.md); this plan adds a source of text, not a second lore system.

## Decisions

- **One recall block:** placement, budget, and relevance are described in [scroll (ddecr_prompting.23)](../../.chronicles_code/designs/ddecr_prompting.md); later phases add candidates to it, not a second block.
- **In memory:** the prompt snapshot already holds every row of the chat, so recall scores those rows and needs no index or extra read. A chat of 3000 rows takes about 0.15 s per prompt.
- **Off by default** until it is measured on long chats: a wrong passage costs more than a missing one.

## Phases

1. **Keyword recall (built, off by default).** On generated chats of 60 to 1500 turns with ten planted facts it finds 9 of 10 or better and adds about 400 to 500 tokens; roughly two in three messages with no link to the past also bring something. Next: try it on real chats, then decide the shipped default.
2. **Vectors (optional, low priority).** They match meaning but also bring back more that does not belong; keyword recall comes first. Connection type `embedding` with the OpenAI-style `POST /embeddings` body. Table `chat_row_vector(row_id, model, source_hash, vector)` in the chat database, filled by the per-space background worker that compresses turns, with the same check against the source text. Search compares every vector of the chat in memory; an index extension is not needed at chat size. Results merge with phase 1 by reciprocal rank. The Node.js companion can offer a local model later behind the same type.
3. **Lore by meaning (built, off by default).** See [matching by meaning (ddecr_prompting.39)](../../.chronicles_code/designs/ddecr_prompting.md). Left to do: check the companion thresholds on real chats.
4. **Web search in a chat.** Guided lorebooks can already search and read pages ([guided (ddecr_library.10)](../../.chronicles_code/designs/ddecr_library.md)); its reader and search switch are the parts to reuse. Here it is a command, not a tool call: its result becomes a transient chat lore entry the user can see, edit, and delete. Fetched text is data and never becomes an instruction block.

## Risks to test

- Edited, deleted, and regenerated rows must leave the vector table with the row.
- A changed embedding model must not mix vectors of two models in one search.
- Recall of a passage that a later turn contradicts: newer passages win ties, and each passage shows its turn.
