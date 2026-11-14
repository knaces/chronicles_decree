// Package image owns the image generation pipeline: prompt composition
// helpers, provider adapters, and the native/two-step generator skeleton.
//
// The queue and chat orchestration live in the chat package; this package
// only knows provider requests and results.
package image

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
)

// Request is one image generation request.
type Request struct {
	Prompt    string  `json:"prompt"`
	Negative  string  `json:"negative,omitempty"`
	Style     string  `json:"style,omitempty"`
	Width     int     `json:"width,omitempty"`
	Height    int     `json:"height,omitempty"`
	Steps     int     `json:"steps,omitempty"`
	CFG       float64 `json:"cfg,omitempty"`
	Seed      int64   `json:"seed,omitempty"`
	Focus     string  `json:"focus,omitempty"`
	FocusText string  `json:"focus_text,omitempty"`
}

// Result is generated image data.
type Result struct {
	Bytes  []byte
	MIME   string
	Width  int
	Height int
	Seed   int64
}

// Provider is one image backend adapter.
type Provider interface {
	Generate(ctx context.Context, rc api.ResolvedConnection, secret string, req Request, opts api.ImageOptions) (Result, error)
}

// NativeProvider is a multimodal connection that generates images directly.
type NativeProvider interface {
	GenerateNative(ctx context.Context, rc api.ResolvedConnection, secret string, req Request, opts api.ImageOptions, messages []api.Message) (Result, error)
}

// OpenAIImages is a skeleton OpenAI-compatible /images/generations adapter.
type OpenAIImages struct {
	HTTP *http.Client
}

func (p *OpenAIImages) Generate(ctx context.Context, rc api.ResolvedConnection, secret string, req Request, opts api.ImageOptions) (Result, error) {
	url := strings.TrimRight(rc.Connection, "/") + pathOr(opts.Path, "/images/generations")
	body := map[string]any{
		"model":           rc.Model,
		"prompt":          req.Prompt,
		"n":               1,
		"response_format": "b64_json",
	}
	if req.Negative != "" {
		body["negative_prompt"] = req.Negative
	}
	if req.Width > 0 && req.Height > 0 {
		body["size"] = fmt.Sprintf("%dx%d", req.Width, req.Height)
	}
	if req.Steps > 0 {
		body["steps"] = req.Steps
	}
	if req.CFG > 0 {
		body["cfg_scale"] = req.CFG
	}
	if req.Seed != 0 {
		body["seed"] = req.Seed
	}
	if len(opts.RequestJSON) > 0 {
		var extra map[string]any
		if json.Unmarshal(opts.RequestJSON, &extra) == nil {
			for k, v := range extra {
				body[k] = v
			}
		}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return Result{}, fmt.Errorf("image: encode request: %w", err)
	}
	timeout := 120 * time.Second
	if opts.TimeoutSecs > 0 {
		timeout = time.Duration(opts.TimeoutSecs) * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	hreq, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return Result{}, fmt.Errorf("image: build request: %w", err)
	}
	hreq.Header.Set("Content-Type", "application/json")
	for k, v := range rc.Headers {
		hreq.Header.Set(k, v)
	}
	applyAuth(hreq, rc.AuthScheme, secret)
	client := p.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(hreq)
	if err != nil {
		return Result{}, fmt.Errorf("image: request: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return Result{}, &api.HTTPError{
			StatusCode: res.StatusCode,
			Status:     res.Status,
			RetryAfter: retryAfter(res),
			Body:       strings.TrimSpace(string(snippet)),
		}
	}
	var decoded struct {
		Data []struct {
			B64 string `json:"b64_json"`
			URL string `json:"url"`
		} `json:"data"`
	}
	if err := json.NewDecoder(res.Body).Decode(&decoded); err != nil {
		return Result{}, fmt.Errorf("image: decode response: %w", err)
	}
	if len(decoded.Data) == 0 {
		return Result{}, fmt.Errorf("image: provider returned no images")
	}
	var data []byte
	mime := "image/png"
	if decoded.Data[0].B64 != "" {
		data, err = base64.StdEncoding.DecodeString(decoded.Data[0].B64)
		if err != nil {
			return Result{}, fmt.Errorf("image: decode b64: %w", err)
		}
	} else if decoded.Data[0].URL != "" {
		imgRes, err := client.Get(decoded.Data[0].URL)
		if err != nil {
			return Result{}, fmt.Errorf("image: fetch result: %w", err)
		}
		defer func() { _ = imgRes.Body.Close() }()
		if imgRes.StatusCode < 200 || imgRes.StatusCode >= 300 {
			return Result{}, fmt.Errorf("image: fetch result status %d", imgRes.StatusCode)
		}
		data, err = io.ReadAll(io.LimitReader(imgRes.Body, 32<<20))
		if err != nil {
			return Result{}, fmt.Errorf("image: read result: %w", err)
		}
		if ct := imgRes.Header.Get("Content-Type"); ct != "" {
			mime = ct
		}
	} else {
		return Result{}, fmt.Errorf("image: provider returned no data")
	}
	return Result{Bytes: data, MIME: mime, Width: req.Width, Height: req.Height, Seed: req.Seed}, nil
}

// NativeStub reports that native multimodal image generation is not
// implemented yet. It keeps the dispatch path wired for later adapters.
type NativeStub struct{}

func (NativeStub) GenerateNative(context.Context, api.ResolvedConnection, string, Request, api.ImageOptions, []api.Message) (Result, error) {
	return Result{}, fmt.Errorf("image: native multimodal image generation is not implemented for this connection")
}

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

func pathOr(p, fallback string) string {
	if strings.TrimSpace(p) == "" {
		return fallback
	}
	return p
}

func retryAfter(res *http.Response) time.Duration {
	raw := strings.TrimSpace(res.Header.Get("Retry-After"))
	if raw == "" {
		return 0
	}
	if secs, err := time.ParseDuration(raw + "s"); err == nil {
		return secs
	}
	return 0
}
