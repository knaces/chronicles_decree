package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
)

// --- Apis ---

func (h *handlers) listAPIs(w http.ResponseWriter, r *http.Request) {
	apis, err := h.deps.APIs.ListAPIs(r.Context(), r.URL.Query().Get("type"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"apis": apis})
}

func (h *handlers) createAPI(w http.ResponseWriter, r *http.Request) {
	var req api.API
	if !decodeBody(w, r, &req) {
		return
	}
	created, err := h.deps.APIs.CreateAPI(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (h *handlers) getAPI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	a, err := h.deps.APIs.GetAPI(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, a)
}

func (h *handlers) patchAPI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req api.API
	if !decodeBody(w, r, &req) {
		return
	}
	updated, err := h.deps.APIs.UpdateAPI(r.Context(), id, req)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (h *handlers) deleteAPI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if err := h.deps.APIs.DeleteAPI(r.Context(), id); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) listAPIConnections(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	conns, err := h.deps.APIs.ListConnectionsForAPI(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
}

// --- Connections ---

func (h *handlers) listConnections(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if raw := q.Get("api_id"); raw != "" {
		apiID, ok := parseQueryID(w, raw, "api_id")
		if !ok {
			return
		}
		conns, err := h.deps.APIs.ListConnectionsForAPI(r.Context(), apiID)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
		return
	}
	conns, err := h.deps.APIs.ListConnections(r.Context(), q.Get("type"))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
}

func (h *handlers) createConnection(w http.ResponseWriter, r *http.Request) {
	var req api.Connection
	if !decodeBody(w, r, &req) {
		return
	}
	created, err := h.deps.APIs.CreateConnection(r.Context(), req)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (h *handlers) getConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	c, err := h.deps.APIs.GetConnection(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (h *handlers) patchConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req api.Connection
	if !decodeBody(w, r, &req) {
		return
	}
	updated, err := h.deps.APIs.UpdateConnection(r.Context(), id, req)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (h *handlers) deleteConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if err := h.deps.APIs.DeleteConnection(r.Context(), id); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- Provider discovery / diagnostics ---

// client returns the outbound transport (Mount always fills it).
func (h *handlers) client() *api.Client {
	if h.deps.Client != nil {
		return h.deps.Client
	}
	return api.NewClient()
}

// secretFor resolves a resolved connection's secret value. Missing
// secrets get a UI-readable message instead of the bare storage error.
func (h *handlers) secretFor(ctx context.Context, rc api.ResolvedConnection) (string, error) {
	if rc.SecretName == "" {
		return "", nil
	}
	if h.deps.Secrets == nil {
		return "", fmt.Errorf("secret %q is unavailable", rc.SecretName)
	}
	value, err := h.deps.Secrets.Get(ctx, rc.SecretName)
	if errors.Is(err, storage.ErrNotFound) {
		return "", fmt.Errorf("secret %q is not set", rc.SecretName)
	}
	if err != nil {
		return "", err
	}
	return value, nil
}

// listAPIModels asks the provider for its model ids (GET <base>/models).
func (h *handlers) listAPIModels(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	rc, err := h.deps.APIs.ResolveAPI(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error()})
		return
	}
	models, err := h.client().ListModels(r.Context(), rc, secret)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, errorBody{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"models": models})
}

// connectionTestResult is deliberately non-fatal: provider failures
// come back as ok=false so the UI can show the reason inline.
type connectionTestResult struct {
	OK        bool   `json:"ok"`
	Model     string `json:"model,omitempty"`
	LatencyMS int64  `json:"latency_ms"`
	Reply     string `json:"reply,omitempty"`
	Error     string `json:"error,omitempty"`
}

// testConnection sends one tiny non-streaming completion ("ping").
func (h *handlers) testConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if _, err := h.deps.APIs.GetConnection(r.Context(), id); err != nil {
		writeError(w, err)
		return
	}
	rc, err := h.deps.APIs.ResolveConnection(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	result := connectionTestResult{Model: rc.Model}
	if strings.TrimSpace(rc.Model) == "" {
		result.Error = "model is required"
		writeJSON(w, http.StatusOK, result)
		return
	}
	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		result.Error = err.Error()
		writeJSON(w, http.StatusOK, result)
		return
	}
	start := time.Now()
	text, err := h.client().Stream(
		r.Context(), rc, secret,
		[]api.Message{{Role: "user", Content: "ping"}},
		api.ChatOptions{MaxTokens: 1, Stream: false, TimeoutSecs: 20},
		func(string) error { return nil },
	)
	result.LatencyMS = time.Since(start).Milliseconds()
	if err != nil {
		result.Error = err.Error()
		writeJSON(w, http.StatusOK, result)
		return
	}
	result.OK = true
	result.Reply = truncateText(text, 200)
	writeJSON(w, http.StatusOK, result)
}

func truncateText(text string, limit int) string {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) <= limit {
		return string(runes)
	}
	return string(runes[:limit]) + "…"
}

// connectionHealth probes the provider with a lightweight model-list
// request. It never errors for provider/network failures; the result
// classifies reachability for the UI.
func (h *handlers) connectionHealth(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	rc, err := h.deps.APIs.ResolveConnection(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		writeJSON(w, http.StatusOK, api.HealthResult{
			Reachable: true,
			Error:     err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, h.client().CheckHealth(r.Context(), rc, secret))
}
