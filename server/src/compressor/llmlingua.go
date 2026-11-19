// LLMLingua-2 HTTP provider: forwards text to a local/remote inference
// sidecar that hosts one of the ONNX models (quantized / mBERT base /
// TinyBERT). The server build stays pure Go (no CGo); the sidecar owns
// the model runtime and returns compressed text.
package compressor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// LLMLingua is the HTTP sidecar provider.
type LLMLingua struct {
	endpoint        string
	model           string
	quantize        string
	forceTokens     []string
	dropConsecutive bool
	client          *http.Client
}

// LLMLinguaOptions carries the per-instance sidecar settings.
type LLMLinguaOptions struct {
	Model           string
	Quantize        string
	ForceTokens     []string
	DropConsecutive bool
	Timeout         time.Duration
}

// NewLLMLingua builds a sidecar provider. A missing endpoint is handled by
// SelectProvider (heuristic fallback).
func NewLLMLingua(endpoint string, opts LLMLinguaOptions) *LLMLingua {
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	model := strings.TrimSpace(opts.Model)
	if model == "" {
		model = DefaultModel
	}
	quantize := strings.ToLower(strings.TrimSpace(opts.Quantize))
	if !validServerQuantize(quantize) {
		quantize = "auto"
	}
	return &LLMLingua{
		endpoint:        strings.TrimSpace(endpoint),
		model:           model,
		quantize:        quantize,
		forceTokens:     append([]string(nil), opts.ForceTokens...),
		dropConsecutive: opts.DropConsecutive,
		client:          &http.Client{Timeout: timeout},
	}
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

// Compress implements Provider. Errors and empty responses leave the text
// unchanged so compression never blocks or corrupts the Scroll.
func (l *LLMLingua) Compress(ctx context.Context, text string, rate float64) (string, error) {
	if l.endpoint == "" || strings.TrimSpace(text) == "" {
		return text, nil
	}
	body, err := json.Marshal(llmRequest{
		Text: text, Rate: rate, Model: l.model, Quantize: l.quantize,
		ForceTokens: l.forceTokens, DropConsecutive: l.dropConsecutive,
	})
	if err != nil {
		return text, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, l.endpoint, bytes.NewReader(body))
	if err != nil {
		return text, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	res, err := l.client.Do(req)
	if err != nil {
		return text, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		return text, fmt.Errorf("compressor: sidecar status %d: %s", res.StatusCode, strings.TrimSpace(string(snippet)))
	}
	var out llmResponse
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&out); err != nil {
		return text, err
	}
	if strings.TrimSpace(out.Text) == "" {
		return text, nil
	}
	return out.Text, nil
}
