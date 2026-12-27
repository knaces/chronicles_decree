package compressor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"
)

const (
	llmResponseLimit   = 8 << 20
	llmErrorSnippet    = 512
	compressPathSuffix = "/compress"
)

// ErrUnavailable marks a sidecar that cannot serve any request right now (not
// reachable, or answering 503 while its runtime or model is not ready). It says
// nothing about the text, so callers stop the scan instead of trying the next.
var ErrUnavailable = errors.New("compressor: sidecar unavailable")

// errNotReady is the 503 form of ErrUnavailable: the sidecar is alive and
// still loading, so it is worth asking again soon.
var errNotReady = fmt.Errorf("%w: not ready", ErrUnavailable)

// LLMLinguaOptions carries the per-instance sidecar settings.
type LLMLinguaOptions struct {
	Model           string
	Quantize        string
	ForceTokens     []string
	DropConsecutive bool
	Timeout         time.Duration
}

// LLMLingua is the HTTP sidecar provider.
type LLMLingua struct {
	endpoint        string
	model           string
	quantize        string
	forceTokens     []string
	dropConsecutive bool
	client          *http.Client
}

// NewLLMLingua builds a sidecar provider. endpoint may be either the sidecar
// base URL or its full /compress URL. A missing endpoint makes Compress return
// an error without touching caller text.
func NewLLMLingua(endpoint string, opts LLMLinguaOptions) *LLMLingua {
	tokens := make([]string, 0, len(opts.ForceTokens))
	tokens = append(tokens, opts.ForceTokens...)
	return &LLMLingua{
		endpoint:        compressEndpoint(endpoint),
		model:           opts.Model,
		quantize:        strings.TrimSpace(opts.Quantize),
		forceTokens:     tokens,
		dropConsecutive: opts.DropConsecutive,
		client:          &http.Client{Timeout: opts.Timeout},
	}
}

func compressEndpoint(endpoint string) string {
	ep := strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if ep == "" {
		return ""
	}
	if strings.HasSuffix(ep, compressPathSuffix) {
		return ep
	}
	return ep + compressPathSuffix
}

// Name implements Provider.
func (l *LLMLingua) Name() string { return "llmlingua2" }

type llmRequest struct {
	Text            string   `json:"text"`
	Rate            float64  `json:"rate"`
	Model           string   `json:"model"`
	Quantize        string   `json:"quantize,omitempty"`
	ForceTokens     []string `json:"force_tokens"`
	DropConsecutive bool     `json:"drop_consecutive"`
}

type llmResponse struct {
	Text string `json:"text"`
}

// Compress implements Provider. Empty input is unchanged without a request.
// Sidecar errors (transport, non-2xx, malformed/oversized body, empty text
// response) return an error and leave the caller's text unchanged.
func (l *LLMLingua) Compress(ctx context.Context, text string, rate float64) (string, error) {
	if l == nil {
		return text, errors.New("compressor: llmlingua provider is not configured")
	}
	if strings.TrimSpace(text) == "" {
		return text, nil
	}
	if l.endpoint == "" {
		return text, errors.New("compressor: sidecar endpoint is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	body, err := json.Marshal(llmRequest{
		Text:            expandNegations(text),
		Rate:            rate,
		Model:           l.model,
		Quantize:        l.quantize,
		ForceTokens:     append(slices.Clip(l.forceTokens), keepWords(ctx)...),
		DropConsecutive: l.dropConsecutive,
	})
	if err != nil {
		return text, fmt.Errorf("compressor: encode request: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, l.endpoint, bytes.NewReader(body))
	if err != nil {
		return text, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	res, err := l.client.Do(req)
	if err != nil {
		// A timeout can be one slow text; any other transport failure means
		// the sidecar is gone.
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return text, fmt.Errorf("compressor: sidecar request: %w", err)
		}
		return text, fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, llmErrorSnippet))
		if res.StatusCode == http.StatusServiceUnavailable {
			return text, fmt.Errorf("%w: %s", errNotReady, sidecarErrorText(snippet))
		}
		return text, fmt.Errorf("compressor: sidecar status %d: %s", res.StatusCode, strings.TrimSpace(string(snippet)))
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, llmResponseLimit+1))
	if err != nil {
		return text, fmt.Errorf("compressor: read sidecar response: %w", err)
	}
	if len(data) > llmResponseLimit {
		return text, errors.New("compressor: sidecar response too large")
	}
	var out llmResponse
	if err := json.Unmarshal(data, &out); err != nil {
		return text, fmt.Errorf("compressor: decode sidecar response: %w", err)
	}
	if strings.TrimSpace(out.Text) == "" {
		return text, errors.New("compressor: sidecar returned empty text")
	}
	return out.Text, nil
}

// sidecarErrorText extracts the sidecar's {"error": "..."} message, falling
// back to the raw body.
func sidecarErrorText(body []byte) string {
	var payload struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(body, &payload); err == nil && strings.TrimSpace(payload.Error) != "" {
		return strings.TrimSpace(payload.Error)
	}
	return strings.TrimSpace(string(body))
}
