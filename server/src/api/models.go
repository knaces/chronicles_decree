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
