// Package image owns the image generation pipeline: prompt composition
// helpers, provider adapters, and the native/two-step generator skeleton.
//
// The queue and chat orchestration live in the chat package; this package
// only knows provider requests and results.
package image

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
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
	// TrustProxy lets the result-URL fetch use the configured HTTP proxy and
	// trust it as the egress boundary (profile image setting, default off).
	TrustProxy bool `json:"-"`
}

// Result is generated image data.
type Result struct {
	Bytes  []byte
	MIME   string
	Width  int
	Height int
	Seed   int64
}

// Provider is one two-step image backend adapter.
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
	path := strings.TrimSpace(opts.Path)
	if path == "" {
		path = strings.TrimSpace(rc.ImagePath)
	}
	if path == "" {
		path = "/images/generations"
	}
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
	res, err := api.DoRequest(ctx, p.HTTP, rc, secret, api.OutboundRequest{
		Method: http.MethodPost, Path: path, Body: payload,
	})
	if err != nil {
		return Result{}, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return Result{}, api.StatusError(res)
	}
	client := p.HTTP
	if client == nil {
		client = http.DefaultClient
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
	var mime string
	if decoded.Data[0].B64 != "" {
		data, err = base64.StdEncoding.DecodeString(decoded.Data[0].B64)
		if err != nil {
			return Result{}, fmt.Errorf("image: decode b64: %w", err)
		}
		mime = http.DetectContentType(data)
		if !strings.HasPrefix(mime, "image/") {
			return Result{}, fmt.Errorf("image: result is not an image (%s)", mime)
		}
	} else if decoded.Data[0].URL != "" {
		data, mime, err = fetchImageURL(ctx, client, decoded.Data[0].URL, 32<<20, allowLocalResult(rc), req.TrustProxy)
		if err != nil {
			return Result{}, err
		}
	} else {
		return Result{}, fmt.Errorf("image: provider returned no data")
	}
	return Result{Bytes: data, MIME: mime, Width: req.Width, Height: req.Height, Seed: req.Seed}, nil
}

// allowLocalResult reports whether a provider whose own endpoint is local may
// return loopback/private result URLs. Self-hosted image servers commonly do;
// a remote provider pointing at a private address is an SSRF attempt.
func allowLocalResult(rc api.ResolvedConnection) bool {
	base, err := url.Parse(strings.TrimSpace(rc.Connection))
	if err != nil || base.Hostname() == "" {
		return false
	}
	host := base.Hostname()
	return host == "localhost" || api.IsLocalAddress(host)
}

// fetchImageURL downloads one provider-returned image URL. It enforces
// http(s), blocks loopback/private targets unless the provider itself is
// local, caps the body, and trusts the sniffed type over the header. A
// proxied fetch trusts the configured proxy (trustProxy) instead of
// bypassing it and validating every hop/IP.
func fetchImageURL(ctx context.Context, client *http.Client, raw string, maxBytes int64, allowLocal, trustProxy bool) ([]byte, string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return nil, "", fmt.Errorf("image: unsupported result URL")
	}
	if !allowLocal {
		if err := rejectLocalResultHost(ctx, u.Hostname()); err != nil {
			return nil, "", err
		}
	}
	client = guardedImageClient(ctx, client, allowLocal, trustProxy)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, "", fmt.Errorf("image: build fetch request: %w", err)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("image: fetch result: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, "", fmt.Errorf("image: fetch result status %d", res.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	if err != nil {
		return nil, "", fmt.Errorf("image: read result: %w", err)
	}
	if int64(len(data)) > maxBytes {
		return nil, "", fmt.Errorf("image: result exceeds %d bytes", maxBytes)
	}
	mime := http.DetectContentType(data)
	if !strings.HasPrefix(mime, "image/") {
		return nil, "", fmt.Errorf("image: result is not an image (%s)", mime)
	}
	return data, mime, nil
}

// guardedImageClient returns a client for provider result URLs. With
// trustProxy the configured client (and proxy) is trusted as the egress
// boundary; otherwise proxies are bypassed, every redirect hop is re-checked,
// and the transport dials only an address vetted at connection time (closing
// the resolve-twice/DNS-rebinding gap).
func guardedImageClient(ctx context.Context, base *http.Client, allowLocal, trustProxy bool) *http.Client {
	if base == nil {
		base = http.DefaultClient
	}
	clone := *base
	prevRedirect := clone.CheckRedirect
	if trustProxy {
		clone.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return fmt.Errorf("image: too many result redirects")
			}
			if prevRedirect != nil {
				return prevRedirect(req, via)
			}
			return nil
		}
		return &clone
	}
	var t *http.Transport
	if existing, ok := base.Transport.(*http.Transport); ok && existing != nil {
		t = existing.Clone()
	} else {
		t = http.DefaultTransport.(*http.Transport).Clone()
	}
	t.Proxy = nil
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	t.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, fmt.Errorf("image: resolve result host: %w", err)
		}
		var chosen net.IP
		for _, ip := range addrs {
			if isLocalIP(ip.IP) {
				if !allowLocal {
					return nil, fmt.Errorf("image: refusing local result address")
				}
				if chosen == nil {
					chosen = ip.IP
				}
				continue
			}
			if chosen == nil || isLocalIP(chosen) {
				chosen = ip.IP
			}
		}
		if chosen == nil {
			return nil, fmt.Errorf("image: refusing local result address")
		}
		return dialer.DialContext(ctx, network, net.JoinHostPort(chosen.String(), port))
	}
	clone.Transport = t
	clone.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return fmt.Errorf("image: too many result redirects")
		}
		if !allowLocal {
			if err := rejectLocalResultHost(ctx, req.URL.Hostname()); err != nil {
				return err
			}
		}
		if prevRedirect != nil {
			return prevRedirect(req, via)
		}
		return nil
	}
	return &clone
}

// isLocalIP reports api.IsLocalAddress plus the unspecified address
// (0.0.0.0/::): a provider-resolved result must never reach either.
func isLocalIP(ip net.IP) bool {
	return ip.IsUnspecified() || api.IsLocalAddress(ip.String())
}

// rejectLocalResultHost refuses literal or resolved local addresses.
func rejectLocalResultHost(ctx context.Context, host string) error {
	if ip := net.ParseIP(host); ip != nil {
		if isLocalIP(ip) {
			return fmt.Errorf("image: refusing local result address")
		}
		return nil
	}
	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return fmt.Errorf("image: resolve result host: %w", err)
	}
	for _, addr := range addrs {
		if isLocalIP(addr.IP) {
			return fmt.Errorf("image: refusing local result address")
		}
	}
	return nil
}
