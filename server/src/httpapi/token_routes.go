package httpapi

import (
	"net/http"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/tokenizer"
)

// countTokensRequest asks for prompt-text token counts using an optional
// connection's tokenizer (profile/chat resolved by the caller). Without a
// connection the default encoding (cl100k_base) is used.
type countTokensRequest struct {
	Text         string   `json:"text"`
	Texts        []string `json:"texts"`
	ConnectionID int64    `json:"connection_id"`
}

// countTokensResponse carries per-text counts plus their sum so an editor can
// show both an entry count and a book/character total from one debounced call.
type countTokensResponse struct {
	Tokens   int    `json:"tokens"`
	Counts   []int  `json:"counts,omitempty"`
	Encoding string `json:"encoding"`
}

// countTokens counts arbitrary editor text with the resolved tokenizer. It is
// read-only and never calls the provider.
func (h *handlers) countTokens(w http.ResponseWriter, r *http.Request) {
	var req countTokensRequest
	if !decodeBody(w, r, &req) {
		return
	}
	rc := api.ResolvedConnection{}
	if req.ConnectionID > 0 {
		conn, err := h.deps.APIs.GetConnection(r.Context(), req.ConnectionID)
		if err != nil {
			writeError(w, err)
			return
		}
		if conn.Config != nil {
			rc.Model = conn.Config.Model
			rc.Tokenizer = conn.Config.Tokenizer
		}
	}
	counter, err := tokenizer.ForConnection(rc)
	if err != nil {
		writeError(w, err)
		return
	}
	texts := req.Texts
	if len(texts) == 0 {
		texts = []string{req.Text}
	}
	counts := make([]int, len(texts))
	total := 0
	for i, text := range texts {
		counts[i] = counter.Count(text)
		total += counts[i]
	}
	writeJSON(w, http.StatusOK, countTokensResponse{
		Tokens:   total,
		Counts:   counts,
		Encoding: counter.Encoding(),
	})
}
