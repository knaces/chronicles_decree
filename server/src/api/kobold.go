package api

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
)

const defaultKoboldPrompt = "{{system}}\n\n{{messages}}\n\nAssistant:"

// KoboldConfig is the native KoboldCpp provider config stored in
// connections.config.provider_config.
type KoboldConfig struct {
	PromptTemplate   string  `json:"prompt_template,omitempty"`
	MaxContextLength int     `json:"max_context_length,omitempty"`
	RepPen           float64 `json:"rep_pen,omitempty"`
}

func parseKoboldConfig(raw json.RawMessage) KoboldConfig {
	cfg := KoboldConfig{PromptTemplate: defaultKoboldPrompt}
	if len(raw) == 0 {
		return cfg
	}
	_ = json.Unmarshal(raw, &cfg)
	if strings.TrimSpace(cfg.PromptTemplate) == "" {
		cfg.PromptTemplate = defaultKoboldPrompt
	}
	return cfg
}

func validateProviderConfig(providerKey string, cfg *ConnectionConfig) error {
	if cfg == nil {
		return nil
	}
	switch providerKey {
	case ProviderKoboldCpp:
		k := parseKoboldConfig(cfg.ProviderConfig)
		if k.MaxContextLength < 0 {
			return fmt.Errorf("%w: kobold max_context_length must be >= 0", apperr.ErrValidation)
		}
		if k.RepPen < 0 || k.RepPen > 2 {
			return fmt.Errorf("%w: kobold rep_pen must be 0..2", apperr.ErrValidation)
		}
	}
	return nil
}

func buildKoboldPrompt(msgs []Message, template string) string {
	if strings.TrimSpace(template) == "" {
		template = defaultKoboldPrompt
	}
	var system, body []string
	for _, msg := range msgs {
		content := strings.TrimRight(msg.Content, "\n")
		if strings.TrimSpace(content) == "" {
			continue
		}
		switch strings.ToLower(msg.Role) {
		case "system":
			system = append(system, content)
		case "assistant":
			body = append(body, "Assistant: "+content)
		case "user":
			body = append(body, "User: "+content)
		default:
			body = append(body, msg.Role+": "+content)
		}
	}
	prompt := strings.ReplaceAll(template, "{{system}}", strings.Join(system, "\n\n"))
	prompt = strings.ReplaceAll(prompt, "{{messages}}", strings.Join(body, "\n\n"))
	return strings.TrimSpace(prompt)
}

func (c *Client) streamKobold(
	ctx context.Context,
	rc ResolvedConnection,
	secret string,
	msgs []Message,
	opts ChatOptions,
	onDelta func(Delta) error,
) (string, error) {
	body := koboldRequestBody(rc, msgs, opts)
	payload, err := json.Marshal(body)
	if err != nil {
		return "", fmt.Errorf("api: encode kobold request: %w", err)
	}
	path := opts.Path
	if strings.TrimSpace(path) == "" {
		if opts.Stream {
			path = "/api/extra/generate/stream"
		} else {
			path = "/api/v1/generate"
		}
	}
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
		Path:   path,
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
		return readKoboldResult(respBody)
	}
	return readKoboldStream(respBody, onDelta)
}

func koboldRequestBody(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any {
	cfg := parseKoboldConfig(rc.ProviderConfig)
	body := map[string]any{
		"prompt": buildKoboldPrompt(msgs, cfg.PromptTemplate),
		"stream": opts.Stream,
	}
	if cfg.MaxContextLength > 0 {
		body["max_context_length"] = cfg.MaxContextLength
	}
	if opts.MaxTokens > 0 {
		body["max_length"] = opts.MaxTokens
	}
	if opts.MaxCompletionTokens > opts.MaxTokens {
		body["max_length"] = opts.MaxCompletionTokens
	}
	if opts.Temperature != 0 {
		body["temperature"] = opts.Temperature
	}
	if opts.TopP != 0 {
		body["top_p"] = opts.TopP
	}
	if opts.TopK != 0 {
		body["top_k"] = opts.TopK
	}
	if opts.MinP != 0 {
		body["min_p"] = opts.MinP
	}
	if opts.TopA != 0 {
		body["top_a"] = opts.TopA
	}
	repPen := opts.RepetitionPenalty
	if repPen == 0 {
		repPen = cfg.RepPen
	}
	if repPen != 0 {
		body["rep_pen"] = repPen
	}
	if len(opts.Stop) > 0 {
		body["stop_sequence"] = opts.Stop
	}
	for k, v := range rc.Params {
		if k == SectionChat || k == SectionImage {
			continue
		}
		body[k] = v
	}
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

func readKoboldResult(r io.Reader) (string, error) {
	body, err := io.ReadAll(r)
	if err != nil {
		return "", fmt.Errorf("api: read kobold response: %w", err)
	}
	var envelope struct {
		Results []struct {
			Text string `json:"text"`
		} `json:"results"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return "", fmt.Errorf("api: decode kobold response: %w", err)
	}
	if len(envelope.Results) == 0 {
		return "", fmt.Errorf("api: kobold response contained no results")
	}
	return envelope.Results[0].Text, nil
}

func readKoboldStream(r io.Reader, onDelta func(Delta) error) (string, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	var out strings.Builder
	sawFrame := false
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "event:") {
			continue
		}
		if strings.HasPrefix(line, "data:") {
			line = strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		}
		if line == "" || line == "[DONE]" {
			continue
		}
		var frame map[string]any
		if err := json.Unmarshal([]byte(line), &frame); err != nil {
			continue
		}
		sawFrame = true
		if rawErr, ok := frame["error"]; ok && rawErr != nil {
			// In-band gateway failure: report it instead of returning the
			// partial text as a finished reply.
			return out.String(), fmt.Errorf("%w: stream error: %s",
				apperr.ErrUpstream, koboldFrameError(rawErr))
		}
		chunk := ""
		for _, key := range []string{"token", "text", "content"} {
			if value, ok := frame[key].(string); ok && value != "" {
				chunk = value
				break
			}
		}
		if chunk != "" {
			out.WriteString(chunk)
			if err := onDelta(Delta{Text: chunk}); err != nil {
				return out.String(), err
			}
		}
		// Some builds send the last token and finish_reason in one frame:
		// take the token before stopping.
		if reason, ok := frame["finish_reason"]; ok && reason != nil {
			break
		}
	}
	if err := scanner.Err(); err != nil {
		return out.String(), fmt.Errorf("api: read kobold stream: %w", err)
	}
	if !sawFrame {
		return out.String(), fmt.Errorf("%w: non-SSE response", apperr.ErrUpstream)
	}
	return out.String(), nil
}

// koboldFrameError renders the provider's in-band error value.
func koboldFrameError(value any) string {
	if obj, ok := value.(map[string]any); ok {
		for _, key := range []string{"message", "msg", "detail", "error"} {
			if text, ok := obj[key].(string); ok && strings.TrimSpace(text) != "" {
				return strings.TrimSpace(text)
			}
		}
	}
	if text := strings.TrimSpace(fmt.Sprint(value)); text != "" {
		return text
	}
	return "unspecified"
}

func (c *Client) listModelsKobold(ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error) {
	body, err := c.koboldGET(ctx, rc, secret, "/api/v1/model")
	if err != nil {
		return nil, err
	}
	var envelope struct {
		Result string `json:"result"`
		Model  string `json:"model"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		text := strings.TrimSpace(string(body))
		if text == "" {
			return nil, fmt.Errorf("api: kobold returned an empty model response")
		}
		return []Model{{ID: text}}, nil
	}
	name := strings.TrimSpace(envelope.Model)
	if name == "" {
		name = strings.TrimSpace(envelope.Result)
	}
	if name == "" {
		return []Model{}, nil
	}
	return []Model{{ID: name}}, nil
}

func (c *Client) checkHealthKobold(ctx context.Context, rc ResolvedConnection, secret string) HealthResult {
	start := time.Now()
	result := HealthResult{}
	body, err := c.koboldGET(ctx, rc, secret, "/api/v1/model")
	result.LatencyMS = time.Since(start).Milliseconds()
	if err != nil {
		result.Error = err.Error()
		return result
	}
	var envelope struct {
		Result string `json:"result"`
		Model  string `json:"model"`
	}
	_ = json.Unmarshal(body, &envelope)
	name := strings.TrimSpace(envelope.Model)
	if name == "" {
		name = strings.TrimSpace(envelope.Result)
	}
	if name != "" {
		result.Models = 1
	}
	result.OK = true
	result.Reachable = true
	return result
}

func (c *Client) koboldGET(ctx context.Context, rc ResolvedConnection, secret, path string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return DoJSON(ctx, c.HTTP, rc, secret, OutboundRequest{
		Method: http.MethodGet, Path: path, Accept: "application/json",
	}, 1<<20)
}

// koboldProtocol is the native KoboldCpp dialect: /api/v1/generate and
// /api/extra/generate/stream with a prompt template.
type koboldProtocol struct{}

func (koboldProtocol) Body(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any {
	return koboldRequestBody(rc, msgs, opts)
}

func (koboldProtocol) Stream(c *Client, ctx context.Context, rc ResolvedConnection, secret string,
	msgs []Message, opts ChatOptions, onDelta func(Delta) error,
) (string, error) {
	return c.streamKobold(ctx, rc, secret, msgs, opts, onDelta)
}

func (koboldProtocol) ListModels(c *Client, ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error) {
	return c.listModelsKobold(ctx, rc, secret)
}

func (koboldProtocol) CheckHealth(c *Client, ctx context.Context, rc ResolvedConnection, secret string) HealthResult {
	return c.checkHealthKobold(ctx, rc, secret)
}
