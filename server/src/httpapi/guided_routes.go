package httpapi

import (
	"net/http"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/guided"
)

type guidedCardRequest struct {
	Kind         string `json:"kind"`
	Input        string `json:"input"`
	ConnectionID int64  `json:"connection_id"`
}

// generateGuidedCard asks one chat connection for a draft universe or
// character, validates it through the normal save contracts, and returns it
// for review in the editor. Nothing is persisted here.
func (h *handlers) generateGuidedCard(w http.ResponseWriter, r *http.Request) {
	var req guidedCardRequest
	if !decodeBody(w, r, &req) {
		return
	}
	kind, err := guided.ParseKind(req.Kind)
	if err != nil {
		writeError(w, err)
		return
	}
	prompt := h.deps.Defaults.User.Guided.Universe
	if kind == guided.KindCharacter {
		prompt = h.deps.Defaults.User.Guided.Character
	}
	messages, err := guided.Build(kind, req.Input, prompt)
	if err != nil {
		writeError(w, err)
		return
	}
	if req.ConnectionID <= 0 {
		writeJSON(w, http.StatusBadRequest, errorBody{
			Error: "choose a chat connection", Code: "not_configured",
		})
		return
	}
	rc, err := h.deps.APIs.ResolveConnection(r.Context(), req.ConnectionID)
	if err != nil {
		writeError(w, err)
		return
	}
	if rc.Type != "chat" && rc.Type != "multimodal" {
		writeJSON(w, http.StatusBadRequest, errorBody{
			Error: "connection cannot generate text", Code: "validation",
		})
		return
	}
	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: "not_configured"})
		return
	}
	text, err := h.client().Stream(r.Context(), rc, secret, messages,
		api.ChatOptions{MaxTokens: 4096, Temperature: 0.7, Stream: false, TimeoutSecs: 120},
		func(api.Delta) error { return nil })
	if err != nil {
		writeJSON(w, http.StatusBadGateway, errorBody{Error: err.Error(), Code: "provider_error"})
		return
	}
	result, err := guided.Parse(kind, text)
	if err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error": err.Error(), "code": "guided_invalid",
			"raw": truncateText(text, 4000),
		})
		return
	}
	writeJSON(w, http.StatusOK, result)
}
