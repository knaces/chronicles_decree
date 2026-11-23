// Outbound transport: an OpenAI-compatible chat client (streaming and
// non-streaming). Auth per ResolvedConnection.AuthScheme; the caller
// resolves the secret value (secrets package) and passes it here.
package api

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Message is one provider chat message.
type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// Delta is one provider delta: visible content and/or reasoning ("thinking").
// Providers disagree on the reasoning field name (reasoning_content,
// reasoning, thinking); the transport normalizes them into Reasoning and
// never mixes reasoning into the visible text. A final frame may also carry
// token/cache usage; Usage is never mixed into text.
type Delta struct {
	Text       string
	Reasoning  string
	Usage      *Usage
	ResponseID string
}

// Usage is normalized provider token accounting. CacheReadTokens covers
// OpenAI prompt-cache reads, Anthropic cache_read_input_tokens, and DeepSeek
// prompt_cache_hit_tokens; CacheCreationTokens covers Anthropic
// cache_creation_input_tokens and DeepSeek prompt_cache_miss_tokens.
type Usage struct {
	PromptTokens        int `json:"prompt_tokens"`
	CompletionTokens    int `json:"completion_tokens"`
	TotalTokens         int `json:"total_tokens"`
	CacheReadTokens     int `json:"cache_read_tokens,omitempty"`
	CacheCreationTokens int `json:"cache_creation_tokens,omitempty"`
}

// usageWire accepts the provider variants in one shape. Pointer fields keep
// "absent" distinct from an explicit zero.
type usageWire struct {
	PromptTokens        *int `json:"prompt_tokens"`
	CompletionTokens    *int `json:"completion_tokens"`
	TotalTokens         *int `json:"total_tokens"`
	InputTokens         *int `json:"input_tokens"`
	OutputTokens        *int `json:"output_tokens"`
	PromptTokensDetails *struct {
		CachedTokens *int `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
	CachedTokens             *int `json:"cached_tokens"`
	CacheReadInputTokens     *int `json:"cache_read_input_tokens"`
	CacheCreationInputTokens *int `json:"cache_creation_input_tokens"`
	PromptCacheHitTokens     *int `json:"prompt_cache_hit_tokens"`
	PromptCacheMissTokens    *int `json:"prompt_cache_miss_tokens"`
}

func (w *usageWire) usage() *Usage {
	if w == nil {
		return nil
	}
	pick := func(values ...*int) int {
		for _, value := range values {
			if value != nil {
				return *value
			}
		}
		return 0
	}
	var detailsCached *int
	if w.PromptTokensDetails != nil {
		detailsCached = w.PromptTokensDetails.CachedTokens
	}
	u := Usage{
		PromptTokens:     pick(w.PromptTokens, w.InputTokens),
		CompletionTokens: pick(w.CompletionTokens, w.OutputTokens),
		TotalTokens:      pick(w.TotalTokens),
		CacheReadTokens: pick(
			w.CacheReadInputTokens, w.PromptCacheHitTokens, w.CachedTokens, detailsCached,
		),
		CacheCreationTokens: pick(w.CacheCreationInputTokens, w.PromptCacheMissTokens),
	}
	if u.TotalTokens == 0 {
		u.TotalTokens = u.PromptTokens + u.CompletionTokens
	}
	if u.PromptTokens == 0 && u.CompletionTokens == 0 && u.TotalTokens == 0 &&
		u.CacheReadTokens == 0 && u.CacheCreationTokens == 0 {
		return nil
	}
	return &u
}

// Client is the outbound OpenAI-compatible transport.
type Client struct {
	HTTP *http.Client
}

// NewClient builds a transport with a default HTTP client.
func NewClient() *Client {
	return &Client{HTTP: &http.Client{
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          100,
			MaxIdleConnsPerHost:   10,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   10 * time.Second,
			ExpectContinueTimeout: 1 * time.Second,
		},
	}}
}

// HTTPError reports a non-2xx provider response.
type HTTPError struct {
	StatusCode int
	Status     string
	RetryAfter time.Duration
	Body       string
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("api: provider status %d: %s", e.StatusCode, strings.TrimSpace(e.Body))
}

// RetryAfterFrom parses the Retry-After header (seconds or HTTP date).
func retryAfterFrom(res *http.Response) time.Duration {
	raw := strings.TrimSpace(res.Header.Get("Retry-After"))
	if raw == "" {
		return 0
	}
	if secs, err := time.ParseDuration(raw + "s"); err == nil {
		return secs
	}
	if t, err := http.ParseTime(raw); err == nil {
		if d := time.Until(t); d > 0 {
			return d
		}
	}
	return 0
}

// Stream sends msgs to the provider, invoking onDelta per content and/or
// reasoning delta, returning the full accumulated text. The wire dialect is
// selected by the connection's protocol registration.
func (c *Client) Stream(
	ctx context.Context,
	rc ResolvedConnection,
	secret string,
	msgs []Message,
	opts ChatOptions,
	onDelta func(Delta) error,
) (string, error) {
	return protocolFor(rc).Stream(c, ctx, rc, secret, msgs, opts, onDelta)
}

// httpClient was replaced by DoRequest, which accepts the client directly.

// applyAuth attaches the key per the connection's scheme. An explicit
// Authorization header from config wins.
func applyAuth(req *http.Request, scheme, secret string) {
	if secret == "" {
		return
	}
	switch scheme {
	case "", "bearer":
		if req.Header.Get("Authorization") == "" {
			req.Header.Set("Authorization", "Bearer "+secret)
		}
	case "x-api-key":
		req.Header.Set("X-Api-Key", secret)
	}
}

// requestBody builds the provider request: model + messages, typed
// options (non-zero only), extension params, then request_json last.
func requestBody(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any {
	body := map[string]any{
		"model":    rc.Model,
		"messages": msgs,
		"stream":   opts.Stream,
	}
	if opts.Stream {
		// Ask OpenAI-compatible providers for the final usage frame; params or
		// request_json can override this for strict endpoints.
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	put := func(key string, v any) { body[key] = v }
	if opts.Temperature != 0 {
		put("temperature", opts.Temperature)
	}
	if opts.TopP != 0 {
		put("top_p", opts.TopP)
	}
	if opts.TopK != 0 {
		put("top_k", opts.TopK)
	}
	if opts.MinP != 0 {
		put("min_p", opts.MinP)
	}
	if opts.TopA != 0 {
		put("top_a", opts.TopA)
	}
	if opts.RepetitionPenalty != 0 {
		put("repetition_penalty", opts.RepetitionPenalty)
	}
	if opts.MaxTokens != 0 {
		put("max_tokens", opts.MaxTokens)
	}
	if opts.MaxCompletionTokens != 0 {
		put("max_completion_tokens", opts.MaxCompletionTokens)
	}
	if len(opts.Stop) > 0 {
		put("stop", opts.Stop)
	}
	if opts.FrequencyPenalty != 0 {
		put("frequency_penalty", opts.FrequencyPenalty)
	}
	if opts.PresencePenalty != 0 {
		put("presence_penalty", opts.PresencePenalty)
	}
	if opts.Seed != nil {
		put("seed", *opts.Seed)
	}
	if opts.ReasoningEffort != "" {
		put("reasoning_effort", opts.ReasoningEffort)
	}
	if opts.ReasoningMinTokens != 0 {
		put("reasoning_min_tokens", opts.ReasoningMinTokens)
	}
	if opts.ReasoningMaxTokens != 0 {
		put("reasoning_max_tokens", opts.ReasoningMaxTokens)
	}
	if opts.RequestReasoning {
		put("request_reasoning", true)
	}
	if opts.PromptCacheKey != "" {
		put("prompt_cache_key", opts.PromptCacheKey)
	}
	if opts.PreviousResponseID != "" {
		put("previous_response_id", opts.PreviousResponseID)
	}

	// Extension valve: params keys other than the chat/image sections
	// are merged verbatim into the request body.
	for k, v := range rc.Params {
		if k == SectionChat || k == SectionImage {
			continue
		}
		body[k] = v
	}
	// Aggregate-router provider selection. Blank leaves routing automatic;
	// sticky hard-pins the provider (no cross-provider fallback) for cache
	// affinity, while non-sticky sends it as a soft preference.
	if rc.UpstreamProvider != "" && aggregateProvider(rc) {
		if rc.ProviderSticky {
			body["provider"] = map[string]any{
				"only": []string{rc.UpstreamProvider}, "allow_fallbacks": false,
			}
		} else {
			body["provider"] = map[string]any{
				"order": []string{rc.UpstreamProvider}, "allow_fallbacks": true,
			}
		}
	}
	// Manual JSON entry wins over everything.
	if len(opts.RequestJSON) > 0 {
		var extra map[string]any
		if err := json.Unmarshal(opts.RequestJSON, &extra); err == nil {
			for k, v := range extra {
				body[k] = v
			}
		}
	}
	return body
}

// readNonStreaming decodes a classic completion response.
func readNonStreaming(r io.Reader, onDelta func(Delta) error) (string, error) {
	var out struct {
		ID      string `json:"id"`
		Choices []struct {
			Message struct {
				Content          string `json:"content"`
				ReasoningContent string `json:"reasoning_content"`
				Reasoning        string `json:"reasoning"`
				Thinking         string `json:"thinking"`
			} `json:"message"`
		} `json:"choices"`
		Usage *usageWire `json:"usage"`
	}
	if err := json.NewDecoder(r).Decode(&out); err != nil {
		return "", fmt.Errorf("api: decode response: %w", err)
	}
	if usage := out.Usage.usage(); usage != nil {
		if err := onDelta(Delta{Usage: usage}); err != nil {
			return "", err
		}
	}
	if out.ID != "" {
		if err := onDelta(Delta{ResponseID: out.ID}); err != nil {
			return "", err
		}
	}
	text := ""
	if len(out.Choices) > 0 {
		msg := out.Choices[0].Message
		text = msg.Content
		if reasoning := firstNonEmpty(msg.ReasoningContent, msg.Reasoning, msg.Thinking); reasoning != "" {
			if err := onDelta(Delta{Reasoning: reasoning}); err != nil {
				return text, err
			}
		}
	}
	if text != "" {
		if err := onDelta(Delta{Text: text}); err != nil {
			return text, err
		}
	}
	return text, nil
}

// readStreaming parses OpenAI-style SSE frames ("data: {...}").
func readStreaming(r io.Reader, onDelta func(Delta) error) (string, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	var full strings.Builder
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}
		var chunk struct {
			ID      string `json:"id"`
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string `json:"reasoning"`
					Thinking         string `json:"thinking"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *usageWire `json:"usage"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue // tolerate provider keepalives / non-chat frames
		}
		if usage := chunk.Usage.usage(); usage != nil {
			if err := onDelta(Delta{Usage: usage}); err != nil {
				return full.String(), err
			}
		}
		if chunk.ID != "" {
			if err := onDelta(Delta{ResponseID: chunk.ID}); err != nil {
				return full.String(), err
			}
		}
		if len(chunk.Choices) == 0 {
			continue
		}
		delta := chunk.Choices[0].Delta
		if reasoning := firstNonEmpty(delta.ReasoningContent, delta.Reasoning, delta.Thinking); reasoning != "" {
			if err := onDelta(Delta{Reasoning: reasoning}); err != nil {
				return full.String(), err
			}
		}
		if delta.Content == "" {
			continue
		}
		full.WriteString(delta.Content)
		if err := onDelta(Delta{Text: delta.Content}); err != nil {
			return full.String(), err
		}
	}
	if err := scanner.Err(); err != nil {
		return full.String(), fmt.Errorf("api: stream read: %w", err)
	}
	return full.String(), nil
}

// firstNonEmpty returns the first non-empty trimmed value.
// aggregateProvider reports whether the resolved row routes through an
// aggregate provider that understands the provider selection object.
func aggregateProvider(rc ResolvedConnection) bool {
	for _, key := range []string{rc.API, rc.EffectiveProvider} {
		switch strings.ToLower(strings.TrimSpace(key)) {
		case ProviderOpenRouter, ProviderNanoGPT:
			return true
		}
	}
	return false
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func pathOr(path, def string) string {
	if strings.TrimSpace(path) == "" {
		return def
	}
	return path
}
