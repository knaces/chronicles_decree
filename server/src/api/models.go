// Model discovery for OpenAI-compatible providers (GET <base>/models).
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
)

// Model is one provider-advertised model id.
type Model struct {
	ID      string `json:"id"`
	OwnedBy string `json:"owned_by,omitempty"`
}

// ListModels fetches the provider's model list. It uses the same base
// URL, headers, and auth scheme as chat requests. Both the standard
// {"data":[...]} envelope and a bare array are accepted.
func (c *Client) ListModels(ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error) {
	if strings.TrimSpace(rc.Connection) == "" {
		return nil, fmt.Errorf("api: base URL is required")
	}
	if strings.EqualFold(rc.API, ProviderKoboldCpp) {
		return c.listModelsKobold(ctx, rc, secret)
	}
	url := strings.TrimRight(rc.Connection, "/") + "/models"
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("api: build models request: %w", err)
	}
	req.Header.Set("Accept", "application/json")
	for k, v := range rc.Headers {
		req.Header.Set(k, v)
	}
	applyAuth(req, rc.AuthScheme, secret)

	httpClient := c.HTTP
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("api: models request: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return nil, fmt.Errorf("api: read models response: %w", err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("api: provider status %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
	}

	var envelope struct {
		Data []Model `json:"data"`
	}
	// Standard envelope: accept an explicit null/empty data array as empty.
	if err := json.Unmarshal(body, &envelope); err == nil {
		return sortedModels(envelope.Data), nil
	}
	var bare []Model
	if err := json.Unmarshal(body, &bare); err != nil {
		return nil, fmt.Errorf("api: decode models: %w", err)
	}
	return sortedModels(bare), nil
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

// CheckHealth probes GET <base>/models. Any HTTP response means the
// network path is reachable; 2xx means healthy. Auth/404 responses are
// reported as reachable with the provider message.
func (c *Client) CheckHealth(ctx context.Context, rc ResolvedConnection, secret string) HealthResult {
	start := time.Now()
	result := HealthResult{}
	if strings.TrimSpace(rc.Connection) == "" {
		result.Error = "base URL is required"
		return result
	}
	if strings.EqualFold(rc.API, ProviderKoboldCpp) {
		return c.checkHealthKobold(ctx, rc, secret)
	}
	url := strings.TrimRight(rc.Connection, "/") + "/models"
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		result.Error = err.Error()
		result.LatencyMS = time.Since(start).Milliseconds()
		return result
	}
	req.Header.Set("Accept", "application/json")
	for k, v := range rc.Headers {
		req.Header.Set(k, v)
	}
	applyAuth(req, rc.AuthScheme, secret)

	httpClient := c.HTTP
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	res, err := httpClient.Do(req)
	result.LatencyMS = time.Since(start).Milliseconds()
	if err != nil {
		result.Error = err.Error()
		return result
	}
	defer func() { _ = res.Body.Close() }()
	result.Reachable = true
	result.Status = res.StatusCode
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		result.Error = fmt.Sprintf("provider status %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
		return result
	}
	result.OK = true
	var envelope struct {
		Data []Model `json:"data"`
	}
	if err := json.Unmarshal(body, &envelope); err == nil {
		result.Models = len(sortedModels(envelope.Data))
		return result
	}
	var bare []Model
	if err := json.Unmarshal(body, &bare); err == nil {
		result.Models = len(sortedModels(bare))
	}
	return result
}
