// OpenAI-compatible dialect: chat completions + /models discovery.
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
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
		Path:   pathOr(opts.Path, "/chat/completions"),
		Body:   payload,
		Accept: "text/event-stream, application/json",
	})
	if err != nil {
		return "", err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", StatusError(res)
	}

	if !opts.Stream {
		return readNonStreaming(res.Body, onDelta)
	}
	return readStreaming(res.Body, onDelta)
}

func (openAIProtocol) ListModels(c *Client, ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	body, err := DoJSON(ctx, c.HTTP, rc, secret, OutboundRequest{
		Method: http.MethodGet, Path: "/models", Accept: "application/json",
	}, 4<<20)
	if err != nil {
		return nil, err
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

func (openAIProtocol) CheckHealth(c *Client, ctx context.Context, rc ResolvedConnection, secret string) HealthResult {
	start := time.Now()
	result := HealthResult{}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	res, err := DoRequest(ctx, c.HTTP, rc, secret, OutboundRequest{
		Method: http.MethodGet, Path: "/models", Accept: "application/json",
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
