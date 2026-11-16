// Outbound transport: an OpenAI-compatible chat client (streaming and
// non-streaming). Auth per ResolvedConnection.AuthScheme; the caller
// resolves the secret value (secrets package) and passes it here.
package api

import (
	"bufio"
	"bytes"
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
// never mixes reasoning into the visible text.
type Delta struct {
	Text      string
	Reasoning string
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
// reasoning delta, returning the full accumulated text. opts.Stream=false
// sends one request and emits a single delta. req.JSON (opts.RequestJSON)
// is merged into the body last, then non-section Params keys.
func (c *Client) Stream(
	ctx context.Context,
	rc ResolvedConnection,
	secret string,
	msgs []Message,
	opts ChatOptions,
	onDelta func(Delta) error,
) (string, error) {
	if strings.EqualFold(rc.API, ProviderKoboldCpp) {
		return c.streamKobold(ctx, rc, secret, msgs, opts, onDelta)
	}
	body := requestBody(rc, msgs, opts)
	payload, err := json.Marshal(body)
	if err != nil {
		return "", fmt.Errorf("api: encode request: %w", err)
	}

	url := strings.TrimRight(rc.Connection, "/") + pathOr(opts.Path, "/chat/completions")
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

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("api: build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream, application/json")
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
		return "", fmt.Errorf("api: request: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return "", &HTTPError{
			StatusCode: res.StatusCode,
			Status:     res.Status,
			RetryAfter: retryAfterFrom(res),
			Body:       strings.TrimSpace(string(snippet)),
		}
	}

	if !opts.Stream {
		return readNonStreaming(res.Body, onDelta)
	}
	return readStreaming(res.Body, onDelta)
}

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

// BuildRequestBody exposes the exact provider request body construction
// for diagnostics (same merge order as Stream).
func BuildRequestBody(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any {
	if strings.EqualFold(rc.API, ProviderKoboldCpp) {
		return koboldRequestBody(rc, msgs, opts)
	}
	return requestBody(rc, msgs, opts)
}

// requestBody builds the provider request: model + messages, typed
// options (non-zero only), extension params, then request_json last.
func requestBody(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any {
	body := map[string]any{
		"model":    rc.Model,
		"messages": msgs,
		"stream":   opts.Stream,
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

	// Extension valve: params keys other than the chat/image sections
	// are merged verbatim into the request body.
	for k, v := range rc.Params {
		if k == SectionChat || k == SectionImage {
			continue
		}
		body[k] = v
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
		Choices []struct {
			Message struct {
				Content          string `json:"content"`
				ReasoningContent string `json:"reasoning_content"`
				Reasoning        string `json:"reasoning"`
				Thinking         string `json:"thinking"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.NewDecoder(r).Decode(&out); err != nil {
		return "", fmt.Errorf("api: decode response: %w", err)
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
			Choices []struct {
				Delta struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string `json:"reasoning"`
					Thinking         string `json:"thinking"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue // tolerate provider keepalives / non-chat frames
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
