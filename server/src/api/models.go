// Model discovery and health probes. The wire dialect is selected by the
// connection's protocol registration (see protocol.go).
package api

import (
	"context"
	"fmt"
	"sort"
	"strings"
)

// Model is one provider-advertised model id.
type Model struct {
	ID      string `json:"id"`
	OwnedBy string `json:"owned_by,omitempty"`
	// Metadata is informational: it never changes the request by itself.
	ContextWindow        int     `json:"context_window,omitempty"`
	MaxOutputTokens      int     `json:"max_output_tokens,omitempty"`
	InputCostPerMillion  float64 `json:"input_cost_per_million,omitempty"`
	OutputCostPerMillion float64 `json:"output_cost_per_million,omitempty"`
	Mode                 string  `json:"mode,omitempty"`
	SupportsVision       bool    `json:"supports_vision,omitempty"`
	SupportsReasoning    bool    `json:"supports_reasoning,omitempty"`
	MetadataSource       string  `json:"metadata_source,omitempty"`
}

// FilterModelsForType narrows a mixed provider catalog to a connection type.
// It is conservative on purpose: a model without any mode information is kept
// (many providers publish ids only), and an all-unknown catalog is returned
// unchanged. That keeps the picker useful instead of silently empty.
func FilterModelsForType(models []Model, connType string) []Model {
	if connType == "" || len(models) == 0 {
		return models
	}
	known := false
	out := make([]Model, 0, len(models))
	for _, m := range models {
		mode := strings.ToLower(strings.TrimSpace(m.Mode))
		if mode == "" {
			// Unknown modes are kept for text transports (most id-only
			// catalogs are chat models) but not for image pickers, which rely
			// on an explicit image catalog.
			if connType != "image" {
				out = append(out, m)
			}
			continue
		}
		known = true
		if modelModeMatches(mode, connType) {
			out = append(out, m)
		}
	}
	if !known || len(out) == 0 {
		return models
	}
	return out
}

func modelModeMatches(mode, connType string) bool {
	imageMode := mode == "image" || strings.HasPrefix(mode, "image_")
	switch connType {
	case "image":
		return imageMode
	case "chat", "multimodal", "image_textgen":
		return !imageMode &&
			mode != "embedding" && mode != "rerank" && mode != "moderation" &&
			!strings.HasPrefix(mode, "audio")
	}
	return true
}

// ListModels fetches the provider's model list. It uses the same base
// URL, headers, and auth scheme as chat requests.
func (c *Client) ListModels(ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error) {
	if strings.TrimSpace(rc.Connection) == "" {
		return nil, fmt.Errorf("api: base URL is required")
	}
	return protocolFor(rc).ListModels(c, ctx, rc, secret)
}

func sortedModels(models []Model) []Model {
	out := make([]Model, 0, len(models))
	for _, m := range models {
		if strings.TrimSpace(m.ID) == "" {
			continue
		}
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// HealthResult classifies a provider probe for the UI status bar.
type HealthResult struct {
	OK        bool   `json:"ok"`
	Reachable bool   `json:"reachable"`
	Status    int    `json:"status,omitempty"`
	LatencyMS int64  `json:"latency_ms"`
	Models    int    `json:"models,omitempty"`
	Error     string `json:"error,omitempty"`
}

// CheckHealth probes the provider. Any HTTP response means the network path
// is reachable; 2xx means healthy.
func (c *Client) CheckHealth(ctx context.Context, rc ResolvedConnection, secret string) HealthResult {
	if strings.TrimSpace(rc.Connection) == "" {
		return HealthResult{Error: "base URL is required"}
	}
	return protocolFor(rc).CheckHealth(c, ctx, rc, secret)
}
