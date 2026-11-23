// Connection probes: the deliberate non-fatal test completion and the
// reachability check used by the connection editor and health monitor.
package httpapi

import (
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
)

// connectionTestResult is deliberately non-fatal: provider failures
// come back as ok=false so the UI can show the reason inline.
type connectionTestResult struct {
	OK             bool   `json:"ok"`
	Model          string `json:"model,omitempty"`
	BaseURL        string `json:"base_url,omitempty"`
	EndpointSource string `json:"endpoint_source,omitempty"`
	ClientIP       string `json:"client_ip,omitempty"`
	LatencyMS      int64  `json:"latency_ms"`
	Reply          string `json:"reply,omitempty"`
	Error          string `json:"error,omitempty"`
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
	result := connectionTestResult{
		Model: rc.Model, BaseURL: rc.Connection,
		EndpointSource: rc.EndpointSource, ClientIP: rc.ClientIP,
	}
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
		func(api.Delta) error { return nil },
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
		// A missing/unreadable secret is a configuration failure, not a
		// reachable provider.
		writeJSON(w, http.StatusOK, api.HealthResult{
			Reachable: false,
			Error:     err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, h.client().CheckHealth(r.Context(), rc, secret))
}
