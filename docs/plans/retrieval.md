# Retrieval and websearch

Open work for D-031 and deferred lead D-119. Owners: `server/src/textmatch/`, `server/src/lorebooks/`, `server/src/httpapi/`, and `server/src/scroll/`.

## D-031 - retrieval and websearch

- Implement BM25 corpus/IDF, vector search, RRF fusion, and a websearch tool.
- `textmatch` supplies the term-frequency scorer; per-entry `score_match.vector{st,tk,k}` is parsed, validated, and persisted.
- There is no corpus/IDF, embedding generation, vector search, or RRF fusion today; `textmatch.BM25` is a single-document term-frequency gate with no corpus/IDF, `b` is inert.
- Low priority until long-chat recall or web research is scheduled.

## D-119 - retrieval scoring (deferred lead)

- Implement the deferred BM25/RRF/vector path and expose its configuration.
- The entry editor already persists `score_match` (BM25 `k`/`b`/`tk`, the RRF constant, and reserved vector fields), and `lorebooks.Evaluate` uses it.
- Define the corpus that supplies `df`/`avgdl` (for example the entry set or the chat's lore context).
- Decide the boolean trigger semantics (score threshold or top-N); keep keyword/BM25/probability as independent trigger methods.
- Foundation/refactor first; scoring without a corpus definition is cosmetic.
