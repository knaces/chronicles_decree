// OpenAI-compatible dialect: chat completions + /models discovery.
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// openAIProtocol is the OpenAI-compatible chat-completions dialect.
type openAIProtocol struct{}

func (openAIProtocol) Body(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any {
	return requestBody(rc, msgs, opts)
}

func (openAIProtocol) Stream(c *Client, ctx context.Context, rc ResolvedConnection, secret string,
	msgs []Message, opts ChatOptions, onDelta func(Delta) error,
) (string, error) {
	body := requestBody(rc, msgs, opts)
	payload, err := json.Marshal(body)
	if err != nil {
		return "", fmt.Errorf("api: encode request: %w", err)
	}

	// Streaming is open-ended: apply only an explicit total timeout. The
	// non-streaming path keeps the historical 120s default.
	timeout := 0
	if opts.TimeoutSecs > 0 {
		timeout = opts.TimeoutSecs
	} else if !opts.Stream {
		timeout = 120
	}
	if timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Duration(timeout)*time.Second)
		defer cancel()
	}

	res, err := DoRequest(ctx, c.HTTP, rc, secret, OutboundRequest{
		Method: http.MethodPost,
		Path:   pathOr(opts.Path, pathOr(rc.ChatPath, "/chat/completions")),
		Body:   payload,
		Accept: "text/event-stream, application/json",
	})
	if err != nil {
		return "", err
	}
	respBody := res.Body
	if opts.Stream {
		respBody = newIdleReader(res.Body, c.streamIdle())
	}
	defer func() { _ = respBody.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", StatusError(res)
	}

	if !opts.Stream {
		return readNonStreaming(respBody, onDelta)
	}
	return readStreaming(respBody, onDelta)
}

func (openAIProtocol) ListModels(c *Client, ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	body, err := DoJSON(ctx, c.HTTP, rc, secret, OutboundRequest{
		Method: http.MethodGet, Path: pathOr(rc.ModelsPath, "/models"), Accept: "application/json",
	}, 4<<20)
	if err != nil {
		return nil, err
	}

	var envelope struct {
		Data []providerModel `json:"data"`
	}
	// Standard envelope: accept an explicit null/empty data array as empty.
	if err := json.Unmarshal(body, &envelope); err == nil {
		return sortedModels(modelsFromProvider(envelope.Data)), nil
	}
	var bare []Model
	if err := json.Unmarshal(body, &bare); err != nil {
		return nil, fmt.Errorf("api: decode models: %w", err)
	}
	return sortedModels(bare), nil
}

// providerModel is the superset of OpenAI-compatible model rows: NanoGPT
// (detailed=true) and OpenRouter publish limits, pricing, and modalities
// alongside the basic id/owned_by pair. Unknown fields are ignored.
type providerModel struct {
	ID              string  `json:"id"`
	OwnedBy         string  `json:"owned_by"`
	ContextLength   flexInt `json:"context_length"`
	MaxOutputTokens flexInt `json:"max_output_tokens"`
	TopProvider     struct {
		MaxCompletionTokens flexInt `json:"max_completion_tokens"`
	} `json:"top_provider"`
	Pricing struct {
		Prompt     flexFloat `json:"prompt"`
		Completion flexFloat `json:"completion"`
		Unit       string    `json:"unit"`
	} `json:"pricing"`
	Capabilities struct {
		Vision    bool `json:"vision"`
		Reasoning bool `json:"reasoning"`
	} `json:"capabilities"`
	Architecture struct {
		OutputModalities []string `json:"output_modalities"`
	} `json:"architecture"`
	Category string `json:"category"`
}

func modelsFromProvider(rows []providerModel) []Model {
	out := make([]Model, 0, len(rows))
	for _, row := range rows {
		model := Model{
			ID:                row.ID,
			OwnedBy:           row.OwnedBy,
			ContextWindow:     int(row.ContextLength),
			MaxOutputTokens:   int(row.MaxOutputTokens),
			SupportsVision:    row.Capabilities.Vision,
			SupportsReasoning: row.Capabilities.Reasoning,
		}
		if model.MaxOutputTokens == 0 {
			model.MaxOutputTokens = int(row.TopProvider.MaxCompletionTokens)
		}
		// unit=per_million_tokens (NanoGPT) is already normalized; per-token
		// values (OpenRouter) are scaled.
		scale := 1.0
		if !strings.EqualFold(strings.TrimSpace(row.Pricing.Unit), "per_million_tokens") {
			scale = 1_000_000
		}
		model.InputCostPerMillion = float64(row.Pricing.Prompt) * scale
		model.OutputCostPerMillion = float64(row.Pricing.Completion) * scale
		model.Mode = providerModelMode(row.Category, row.Architecture.OutputModalities)
		if model.ContextWindow > 0 || model.MaxOutputTokens > 0 ||
			model.InputCostPerMillion > 0 || model.OutputCostPerMillion > 0 ||
			model.Mode != "" || model.SupportsVision || model.SupportsReasoning {
			model.MetadataSource = "provider"
		}
		out = append(out, model)
	}
	return out
}

func providerModelMode(category string, outputs []string) string {
	hasImage, hasText := false, false
	for _, modality := range outputs {
		switch strings.ToLower(strings.TrimSpace(modality)) {
		case "image":
			hasImage = true
		case "text":
			hasText = true
		}
	}
	switch {
	case strings.EqualFold(strings.TrimSpace(category), "image"):
		return "image_generation"
	case hasImage && !hasText:
		return "image_generation"
	case hasText:
		return "chat"
	}
	return strings.TrimSpace(category)
}

// flexInt/flexFloat accept JSON numbers or numeric strings and ignore
// anything else (OpenRouter quotes prices).
type flexInt int

func (v *flexInt) UnmarshalJSON(raw []byte) error {
	text := strings.Trim(strings.TrimSpace(string(raw)), `"`)
	if text == "" || text == "null" {
		return nil
	}
	if n, err := strconv.Atoi(text); err == nil {
		*v = flexInt(n)
		return nil
	}
	if f, err := strconv.ParseFloat(text, 64); err == nil {
		*v = flexInt(int(f))
	}
	return nil
}

type flexFloat float64

func (v *flexFloat) UnmarshalJSON(raw []byte) error {
	raw = []byte(strings.Trim(strings.TrimSpace(string(raw)), `"`))
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var f float64
	if err := json.Unmarshal(raw, &f); err == nil {
		*v = flexFloat(f)
	}
	return nil
}

func (openAIProtocol) CheckHealth(c *Client, ctx context.Context, rc ResolvedConnection, secret string) HealthResult {
	start := time.Now()
	result := HealthResult{}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	res, err := DoRequest(ctx, c.HTTP, rc, secret, OutboundRequest{
		Method: http.MethodGet, Path: pathOr(rc.ModelsPath, "/models"), Accept: "application/json",
	})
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
