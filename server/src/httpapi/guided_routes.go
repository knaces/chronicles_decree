package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/guided"
	"chronicles-decree/server/src/tokenizer"
)

// guidedOutputTokens is the completion reserve used by guided drafts and by
// the payload-fit check.
const guidedOutputTokens = 4096

type guidedCardRequest struct {
	Kind         string                 `json:"kind"`
	Input        string                 `json:"input"`
	ConnectionID int64                  `json:"connection_id"`
	Scenario     *guided.ScenarioSource `json:"scenario,omitempty"`
}

type guidedPreviewSection struct {
	Role   string `json:"role"`
	Tokens int    `json:"tokens"`
}

type guidedPreviewResponse struct {
	Tokens      int                    `json:"tokens"`
	Encoding    string                 `json:"encoding"`
	ContextSize int                    `json:"context_size,omitempty"`
	Sections    []guidedPreviewSection `json:"sections"`
}

// guidedMessages resolves the prompt surface and builds the exact messages
// used by both generation and the read-only preview.
func (h *handlers) guidedMessages(kind guided.Kind, req guidedCardRequest) ([]api.Message, error) {
	switch kind {
	case guided.KindUniverse:
		return guided.Build(kind, req.Input, h.deps.Defaults.User.Guided.Universe)
	case guided.KindCharacter:
		return guided.Build(kind, req.Input, h.deps.Defaults.User.Guided.Character)
	case guided.KindScenario:
		if req.Scenario == nil {
			return nil, fmt.Errorf("%w: scenario context is required", apperr.ErrValidation)
		}
		return guided.BuildScenario(req.Input, h.deps.Defaults.User.Guided.Scenario, *req.Scenario)
	default:
		return nil, fmt.Errorf("%w: unknown kind %q", apperr.ErrValidation, kind)
	}
}

// generateGuidedCard asks one chat connection for a draft universe, character,
// or scenario, validates it through the normal save contracts, and returns it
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
	messages, err := h.guidedMessages(kind, req)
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
	// Refuse a payload that cannot fit the connection's window with the
	// output reserve. The UI warns before this point; this is the guard.
	if size := chatContextSize(rc); size > 0 {
		counter, countErr := tokenizer.ForConnection(rc)
		if countErr == nil {
			if tokens := countMessages(counter, messages); tokens+guidedOutputTokens > size {
				writeJSON(w, http.StatusBadRequest, errorBody{
					Error: fmt.Sprintf(
						"guided payload is %d tokens; reduce the references or choose a larger connection (context %d, output reserve %d)",
						tokens, size, guidedOutputTokens,
					),
					Code: "validation",
				})
				return
			}
		}
	}
	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error(), Code: "not_configured"})
		return
	}
	text, err := h.client().Stream(r.Context(), rc, secret, messages,
		api.ChatOptions{MaxTokens: guidedOutputTokens, Temperature: 0.7, Stream: false, TimeoutSecs: 120},
		func(api.Delta) error { return nil })
	if err != nil {
		writeJSON(w, http.StatusBadGateway, errorBody{Error: err.Error(), Code: "provider_error"})
		return
	}
	var result guided.Result
	if kind == guided.KindScenario {
		result, err = guided.ParseScenario(text, req.Scenario.TakenNames)
	} else {
		result, err = guided.Parse(kind, text)
	}
	if err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
			"error": err.Error(), "code": "guided_invalid",
			"raw": truncateText(text, 4000),
		})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// previewGuidedDraft builds the same messages as generation and counts them
// with the selected connection's tokenizer. No provider call, nothing saved.
func (h *handlers) previewGuidedDraft(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req guidedCardRequest) (any, error) {
		kind, err := guided.ParseKind(req.Kind)
		if err != nil {
			return nil, err
		}
		messages, err := h.guidedMessages(kind, req)
		if err != nil {
			return nil, err
		}
		rc := api.ResolvedConnection{}
		contextSize := 0
		if req.ConnectionID > 0 {
			conn, err := h.deps.APIs.GetConnection(ctx, req.ConnectionID)
			if err != nil {
				return nil, err
			}
			if conn.Config != nil {
				rc.Model = conn.Config.Model
				rc.Tokenizer = conn.Config.Tokenizer
				contextSize = configContextSize(conn.Config)
			}
		}
		counter, err := tokenizer.ForConnection(rc)
		if err != nil {
			return nil, err
		}
		sections := make([]guidedPreviewSection, 0, len(messages))
		total := 0
		for _, message := range messages {
			tokens := counter.Count(message.Content)
			total += tokens
			sections = append(sections, guidedPreviewSection{Role: message.Role, Tokens: tokens})
		}
		return guidedPreviewResponse{
			Tokens:      total,
			Encoding:    counter.Encoding(),
			ContextSize: contextSize,
			Sections:    sections,
		}, nil
	})
}

// chatContextSize reads the connection's chat.context_size option.
func chatContextSize(rc api.ResolvedConnection) int {
	return contextSizeFromParams(rc.Params)
}

// configContextSize reads chat.context_size from a stored connection config.
func configContextSize(cfg *api.ConnectionConfig) int {
	if cfg == nil {
		return 0
	}
	return contextSizeFromParams(cfg.Params)
}

func contextSizeFromParams(params map[string]any) int {
	raw, ok := params[api.SectionChat]
	if !ok {
		return 0
	}
	body, err := json.Marshal(raw)
	if err != nil {
		return 0
	}
	var opts api.ChatOptions
	if err := json.Unmarshal(body, &opts); err != nil {
		return 0
	}
	return opts.ContextSize
}

func countMessages(counter tokenizer.Counter, messages []api.Message) int {
	total := 0
	for _, message := range messages {
		total += counter.Count(message.Content)
	}
	return total
}
