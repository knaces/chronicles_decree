package companion

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	healthBodyLimit       = 8 << 10
	compressResponseLimit = 8 << 20
	errorSnippetLimit     = 512
)

// Typed client errors. ErrNotReady covers a 503 from the sidecar; ErrUnavailable
// covers transport failures or a missing endpoint.
var (
	ErrNotReady    = errors.New("companion: sidecar not ready")
	ErrUnavailable = errors.New("companion: sidecar unavailable")
)

// Client talks to the sidecar's loopback HTTP protocol.
type Client struct {
	endpoint string
	http     *http.Client
}

// NewClient builds a sidecar client for a base endpoint (for example
// http://127.0.0.1:8099). timeout bounds each request; a non-positive timeout
// leaves the request timeout to the caller context.
func NewClient(endpoint string, timeout time.Duration) *Client {
	ep := strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if timeout < 0 {
		timeout = 0
	}
	return &Client{
		endpoint: ep,
		http:     &http.Client{Timeout: timeout},
	}
}

// Endpoint returns the client's normalized base endpoint.
func (c *Client) Endpoint() string {
	if c == nil {
		return ""
	}
	return c.endpoint
}

// Probe reads GET /health. A 2xx answer means alive; its JSON body decides
// readiness (missing ready defaults to true unless status is not_ready). A
// non-2xx or transport error means not alive and is returned as an error.
func (c *Client) Probe(ctx context.Context) (Health, error) {
	if c == nil || c.endpoint == "" {
		return Health{}, fmt.Errorf("%w: endpoint is not configured", ErrUnavailable)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.endpoint+"/health", nil)
	if err != nil {
		return Health{}, err
	}
	req.Header.Set("Accept", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return Health{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, errorSnippetLimit))
		return Health{}, fmt.Errorf("companion: health status %d: %s", res.StatusCode, strings.TrimSpace(string(snippet)))
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, healthBodyLimit))
	if err != nil {
		return Health{Status: "ok", Ready: false, Error: "health body read failed"}, nil
	}
	var payload struct {
		Status  string   `json:"status"`
		Ready   *bool    `json:"ready"`
		Models  []string `json:"models"`
		Default string   `json:"default"`
		Error   string   `json:"error"`
		Embed   bool     `json:"embed"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return Health{Status: "ok", Ready: false, Error: "invalid health response"}, nil
	}
	status := strings.TrimSpace(payload.Status)
	if status == "" {
		status = "ok"
	}
	ready := true
	if payload.Ready != nil {
		ready = *payload.Ready
	}
	if strings.EqualFold(status, "not_ready") {
		ready = false
	}
	health := Health{
		Status:  status,
		Ready:   ready,
		Models:  payload.Models,
		Default: payload.Default,
		Embed:   payload.Embed,
	}
	if !ready {
		health.Error = strings.TrimSpace(payload.Error)
	}
	return health, nil
}

// CompressRequest is the POST /compress body.
type CompressRequest struct {
	Text            string   `json:"text"`
	Model           string   `json:"model"`
	Quantize        string   `json:"quantize,omitempty"`
	Rate            float64  `json:"rate"`
	ForceTokens     []string `json:"force_tokens"`
	DropConsecutive bool     `json:"drop_consecutive"`
}

// Compress posts text to POST /compress and returns the compressed text. Empty
// input is returned unchanged without a request. A 503 wraps ErrNotReady;
// transport failures wrap ErrUnavailable; other non-2xx responses and malformed
// or oversized bodies return errors.
func (c *Client) Compress(ctx context.Context, req CompressRequest) (string, error) {
	if strings.TrimSpace(req.Text) == "" {
		return req.Text, nil
	}
	if c == nil || c.endpoint == "" {
		return "", fmt.Errorf("%w: endpoint is not configured", ErrUnavailable)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	body, err := json.Marshal(req)
	if err != nil {
		return "", err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint+"/compress", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	res, err := c.http.Do(httpReq)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode == http.StatusServiceUnavailable {
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, errorSnippetLimit))
		return "", fmt.Errorf("%w: %s", ErrNotReady, strings.TrimSpace(string(snippet)))
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, errorSnippetLimit))
		return "", fmt.Errorf("companion: compress status %d: %s", res.StatusCode, strings.TrimSpace(string(snippet)))
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, compressResponseLimit+1))
	if err != nil {
		return "", fmt.Errorf("companion: read compress response: %w", err)
	}
	if len(data) > compressResponseLimit {
		return "", fmt.Errorf("companion: compress response too large")
	}
	var out struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return "", fmt.Errorf("companion: invalid compress response: %w", err)
	}
	return out.Text, nil
}
