package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/guided"
	"chronicles-decree/server/src/seed"
	"chronicles-decree/server/src/tokenizer"
)

type guidedCardRequest struct {
	Kind         string                 `json:"kind"`
	Input        string                 `json:"input"`
	ConnectionID int64                  `json:"connection_id"`
	Scenario     *guided.ScenarioSource `json:"scenario,omitempty"`
	Greeting     *guided.GreetingSource `json:"greeting,omitempty"`
	// Template/Schema are per-run unsaved overrides from the wizard. They win
	// over the profile guide for this request only.
	Template string `json:"template,omitempty"`
	Schema   string `json:"schema,omitempty"`
}

type guidedPreviewSection struct {
	Role   string `json:"role"`
	Tokens int    `json:"tokens"`
}

type guidedPreviewResponse struct {
	Tokens      int    `json:"tokens"`
	Encoding    string `json:"encoding"`
	ContextSize int    `json:"context_size,omitempty"`
	// OutputCap mirrors the selected connection's chat max_tokens /
	// max_completion_tokens so the pre-send fit guard uses the same cap as the
	// provider request. 0 = the connection sets no cap.
	OutputCap int                    `json:"output_cap,omitempty"`
	Sections  []guidedPreviewSection `json:"sections"`
}

// guidedScopeView is one editable guide and whether its stored value differs
// from the shipped guide.
type guidedScopeView struct {
	Kind     guided.Kind `json:"kind"`
	Template string      `json:"template"`
	Schema   string      `json:"schema"`
	Custom   bool        `json:"custom"`
}

type guidedView struct {
	Catalog guided.Catalog    `json:"catalog"`
	Scopes  []guidedScopeView `json:"scopes"`
}

type guidedSaveRequest struct {
	Template string `json:"template"`
	Schema   string `json:"schema"`
}

// guidedTemplateKinds are the scopes with an editable prose template.
var guidedTemplateKinds = []guided.Kind{guided.KindUniverse, guided.KindScenario, guided.KindGreeting}

// guideFor returns one shipped scope from a guided prompt set.
func guideFor(base defaults.GuidedDefaults, kind guided.Kind) defaults.GuidedPrompt {
	switch kind {
	case guided.KindUniverse:
		return base.Universe
	case guided.KindScenario:
		return base.Scenario
	case guided.KindGreeting:
		return base.Greeting
	case guided.KindCharacter:
		return base.Character
	default:
		return defaults.GuidedPrompt{}
	}
}

// shippedGuides is the untouched seed catalog. It must not come from
// h.deps.Defaults.User.Guided: a live space replaces that snapshot with the
// profile's materialized values, which would hide an edit or report a reset as
// still custom.
func (h *handlers) shippedGuides() defaults.GuidedDefaults {
	if h.deps.Seeds != nil {
		return h.deps.Seeds.GuidedDefaults()
	}
	return h.deps.Defaults.User.Guided
}

// effectiveGuide overlays user.config.guided.<scope> on the shipped base. A
// blank override field inherits the base value; Custom means the resolved
// guide differs from the shipped text, not that an override key exists.
func (h *handlers) effectiveGuide(ctx context.Context, kind guided.Kind) (defaults.GuidedPrompt, bool, error) {
	shipped := guideFor(h.shippedGuides(), kind)
	guide := shipped
	if h.deps.Users == nil {
		return guide, false, nil
	}
	profile, err := h.deps.Users.Get(ctx)
	if err != nil {
		return guide, false, err
	}
	overrides, _ := profile.Config["guided"].(map[string]any)
	raw, _ := overrides[string(kind)].(map[string]any)
	if raw == nil {
		return guide, false, nil
	}
	if template, _ := raw["template"].(string); strings.TrimSpace(template) != "" {
		guide.Template = template
	}
	if schema, _ := raw["schema"].(string); strings.TrimSpace(schema) != "" {
		guide.Schema = schema
	}
	custom := guide.Template != shipped.Template || guide.Schema != shipped.Schema
	return guide, custom, nil
}

// applyOverride applies a per-run wizard edit.
func applyOverride(guide defaults.GuidedPrompt, req guidedCardRequest) defaults.GuidedPrompt {
	if strings.TrimSpace(req.Template) != "" {
		guide.Template = req.Template
	}
	if strings.TrimSpace(req.Schema) != "" {
		guide.Schema = req.Schema
	}
	return guide
}

// guidedMessages resolves the prompt surface and builds the exact messages
// used by both generation and the read-only preview.
func (h *handlers) guidedMessages(ctx context.Context, kind guided.Kind, req guidedCardRequest) ([]api.Message, error) {
	guide, _, err := h.effectiveGuide(ctx, kind)
	if err != nil {
		return nil, err
	}
	guide = applyOverride(guide, req)
	switch kind {
	case guided.KindUniverse, guided.KindCharacter:
		return guided.Build(kind, req.Input, guide)
	case guided.KindScenario:
		if req.Scenario == nil {
			return nil, fmt.Errorf("%w: scenario context is required", apperr.ErrValidation)
		}
		return guided.BuildScenario(req.Input, guide, *req.Scenario)
	case guided.KindGreeting:
		if req.Greeting == nil {
			return nil, fmt.Errorf("%w: greeting context is required", apperr.ErrValidation)
		}
		return guided.BuildGreeting(req.Input, guide, *req.Greeting)
	default:
		return nil, fmt.Errorf("%w: unknown kind %q", apperr.ErrValidation, kind)
	}
}

// generateGuidedCard asks one chat connection for a draft universe, character,
// scenario, or greeting set, validates it through the normal save contracts,
// and returns it for review in the editor. Nothing is persisted here.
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
	messages, err := h.guidedMessages(r.Context(), kind, req)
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
	if !api.IsChatConnectionType(rc.Type) {
		writeJSON(w, http.StatusBadRequest, errorBody{
			Error: "connection cannot generate text", Code: "validation",
		})
		return
	}
	// Guided generation uses the selected connection's own chat options:
	// completion cap, sampling, timeout, stream flag, and request overrides all
	// live on the connection. This route validates one complete artifact, so it
	// never invents a separate cap.
	opts := rc.ChatOptions()
	// Refuse a payload that cannot fit the connection's window with its
	// configured output cap. Without a cap the provider owns the limit, so only
	// a prompt that leaves no room at all is rejected.
	if opts.ContextSize > 0 {
		counter, countErr := tokenizer.ForConnection(rc)
		if countErr == nil {
			tokens := countMessages(counter, messages)
			cap := opts.OutputCap()
			if tokens >= opts.ContextSize || (cap > 0 && tokens+cap > opts.ContextSize) {
				detail := fmt.Sprintf("context %d", opts.ContextSize)
				if cap > 0 {
					detail += fmt.Sprintf(", output cap %d", cap)
				}
				writeJSON(w, http.StatusBadRequest, errorBody{
					Error: fmt.Sprintf(
						"guided payload is %d tokens and does not fit the connection (%s); reduce the references or choose a larger connection",
						tokens, detail,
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
	text, err := h.client().Stream(r.Context(), rc, secret, messages, opts,
		func(api.Delta) error { return nil })
	if err != nil {
		writeJSON(w, http.StatusBadGateway, errorBody{Error: err.Error(), Code: apperr.CodeUpstream})
		return
	}
	var result guided.Result
	switch kind {
	case guided.KindScenario:
		result, err = guided.ParseScenario(text, req.Scenario.TakenNames)
	case guided.KindGreeting:
		result, err = guided.ParseGreetings(text)
	default:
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
		messages, err := h.guidedMessages(ctx, kind, req)
		if err != nil {
			return nil, err
		}
		rc := api.ResolvedConnection{}
		contextSize := 0
		outputCap := 0
		if req.ConnectionID > 0 {
			conn, err := h.deps.APIs.GetConnection(ctx, req.ConnectionID)
			if err != nil {
				return nil, err
			}
			if conn.Config != nil {
				rc.Model = conn.Config.Model
				rc.Tokenizer = conn.Config.Tokenizer
				opts := api.ChatOptionsFromParams(conn.Config.Params)
				contextSize = opts.ContextSize
				outputCap = opts.OutputCap()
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
			OutputCap:   outputCap,
			Sections:    sections,
		}, nil
	})
}

// getGuided returns the effective guides plus the template reference shown in
// the editor.
func (h *handlers) getGuided(w http.ResponseWriter, r *http.Request) {
	out := guidedView{Catalog: guided.Documentation()}
	for _, kind := range guidedTemplateKinds {
		view, err := h.guidedScope(r.Context(), kind)
		if handleErr(w, err) {
			return
		}
		out.Scopes = append(out.Scopes, view)
	}
	writeJSON(w, http.StatusOK, out)
}

// putGuided saves one profile-owned guide (template and schema).
func (h *handlers) putGuided(w http.ResponseWriter, r *http.Request) {
	kind, err := guided.ParseKind(r.PathValue("kind"))
	if handleErr(w, err) {
		return
	}
	if !isGuidedTemplateKind(kind) {
		writeError(w, fmt.Errorf("%w: %s is not an editable guide", apperr.ErrValidation, kind))
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req guidedSaveRequest) (any, error) {
		if _, err := h.deps.Users.PatchGuided(ctx, string(kind), req.Template, req.Schema); err != nil {
			return nil, err
		}
		return h.guidedScope(ctx, kind)
	})
}

// deleteGuided resets one scope through seed provenance when the catalog is
// wired, so the stored leaves match the shipped guide and read as seeded. A
// stack without seeds (tests) falls back to clearing the profile override.
func (h *handlers) deleteGuided(w http.ResponseWriter, r *http.Request) {
	kind, err := guided.ParseKind(r.PathValue("kind"))
	if handleErr(w, err) {
		return
	}
	if !isGuidedTemplateKind(kind) {
		writeError(w, fmt.Errorf("%w: %s is not an editable guide", apperr.ErrValidation, kind))
		return
	}
	if h.deps.Seeds != nil {
		if _, err := h.deps.Seeds.ReimportFields(r.Context(), seed.ReimportRequest{
			IDs: []string{"guided"},
			Fields: map[string][]string{
				"guided": {string(kind) + ".template", string(kind) + ".schema"},
			},
		}, true); err != nil {
			writeError(w, err)
			return
		}
	} else if _, err := h.deps.Users.ClearGuided(r.Context(), string(kind)); handleErr(w, err) {
		return
	}
	view, err := h.guidedScope(r.Context(), kind)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (h *handlers) guidedScope(ctx context.Context, kind guided.Kind) (guidedScopeView, error) {
	guide, custom, err := h.effectiveGuide(ctx, kind)
	if err != nil {
		return guidedScopeView{}, err
	}
	return guidedScopeView{
		Kind:     kind,
		Template: guide.Template,
		Schema:   guide.Schema,
		Custom:   custom,
	}, nil
}

func isGuidedTemplateKind(kind guided.Kind) bool {
	for _, candidate := range guidedTemplateKinds {
		if kind == candidate {
			return true
		}
	}
	return false
}

func countMessages(counter tokenizer.Counter, messages []api.Message) int {
	total := 0
	for _, message := range messages {
		total += counter.Count(message.Content)
	}
	return total
}
