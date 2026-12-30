package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// Default timeout bounds. The header and idle bounds find a provider that hangs;
// the overall one only stops a stream that never ends, so a long reply fits.
const (
	DefaultHeaderTimeout  = 120 * time.Second
	DefaultIdleTimeout    = 180 * time.Second
	DefaultOverallTimeout = time.Hour
	// localSilence replaces the header and idle bounds of generation calls to
	// the user's own network: a model on local hardware can read a long prompt
	// for many minutes before it sends anything.
	localSilence = 20 * time.Minute
)

// Options configures outbound transport timeouts and the HTTP client.
type Options struct {
	HTTP           *http.Client
	HeaderTimeout  time.Duration
	IdleTimeout    time.Duration
	OverallTimeout time.Duration
}

// Client is the single outbound provider transport. Protocols share it.
type Client struct {
	HTTP           *http.Client
	HeaderTimeout  time.Duration
	IdleTimeout    time.Duration
	OverallTimeout time.Duration

	local *http.Client // for local generation calls; nil uses HTTP
}

// NewClient builds a transport with bounded header/idle/overall timeouts.
func NewClient(opts Options) *Client {
	header := durationOrDefault(opts.HeaderTimeout, DefaultHeaderTimeout)
	idle := durationOrDefault(opts.IdleTimeout, DefaultIdleTimeout)
	overall := durationOrDefault(opts.OverallTimeout, DefaultOverallTimeout)
	httpClient := opts.HTTP
	var local *http.Client
	if httpClient == nil {
		transport := &http.Transport{
			Proxy: http.ProxyFromEnvironment,
			DialContext: (&net.Dialer{
				Timeout:   30 * time.Second,
				KeepAlive: 30 * time.Second,
			}).DialContext,
			ForceAttemptHTTP2:     true,
			MaxIdleConns:          100,
			MaxIdleConnsPerHost:   10,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   10 * time.Second,
			ExpectContinueTimeout: 1 * time.Second,
			ResponseHeaderTimeout: header,
		}
		httpClient = &http.Client{Transport: transport}
		if opts.HeaderTimeout <= 0 && opts.IdleTimeout <= 0 {
			patient := transport.Clone()
			patient.ResponseHeaderTimeout = localSilence
			local = &http.Client{Transport: patient}
		}
	}
	return &Client{
		HTTP:           httpClient,
		HeaderTimeout:  header,
		IdleTimeout:    idle,
		OverallTimeout: overall,
		local:          local,
	}
}

// LocalHost reports a host on the user's own machine or network.
func LocalHost(host string) bool {
	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || sharedAddresses.Contains(ip)
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	for _, suffix := range []string{".localhost", ".local", ".lan", ".internal"} {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return !strings.Contains(host, ".")
}

// LocalEndpoint reports an API address on the user's own machine or network.
func LocalEndpoint(baseURL string) bool {
	u, err := url.Parse(strings.TrimSpace(baseURL))
	return err == nil && u.Hostname() != "" && LocalHost(u.Hostname())
}

// SharedAddress reports an address from the range of sharedAddresses.
func SharedAddress(ip netip.Addr) bool { return sharedAddresses.Contains(ip) }

// sharedAddresses is the range VPNs such as Tailscale give their machines.
var sharedAddresses = netip.MustParsePrefix("100.64.0.0/10")

// patientWith reports whether req is a generation call to a local host.
func (c *Client) patientWith(req *http.Request) bool {
	return c != nil && c.local != nil && req != nil && req.Method == http.MethodPost && LocalHost(req.URL.Hostname())
}

func (c *Client) httpClient() *http.Client {
	if c != nil && c.HTTP != nil {
		return c.HTTP
	}
	return http.DefaultClient
}

func (c *Client) idleTimeout(res *http.Response) time.Duration {
	if c.patientWith(res.Request) {
		return localSilence
	}
	if c != nil && c.IdleTimeout > 0 {
		return c.IdleTimeout
	}
	return DefaultIdleTimeout
}

// Chat performs one chat request. Emitted events carry text, reasoning, usage,
// or error; the accumulated visible text is returned alongside any error.
func (c *Client) Chat(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, req *Request, emit func(StreamEvent) error) (string, error) {
	if protocol == nil {
		return "", &UpstreamError{Message: "protocol is not registered"}
	}
	if req == nil {
		req = &Request{}
	}
	body, err := buildBody(protocol, req)
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return "", fmt.Errorf("api: encode request: %w", err)
	}
	path, err := protocol.ChatPath(req)
	if err != nil {
		return "", err
	}
	reqCtx, cancel := c.requestContext(ctx)
	defer cancel()

	res, err := c.do(reqCtx, protocol, ep, auth, headers, http.MethodPost, path, payload, "text/event-stream, application/json")
	if err != nil {
		return "", err
	}
	respBody := newIdleReader(res.Body, c.idleTimeout(res))
	defer func() { _ = respBody.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		bodyText := readSnippet(respBody, errorBodyLimit)
		ue := upstreamStatusErrorWithHeader(res.StatusCode, bodyText, res.Header)
		emitError(emit, ue)
		return "", ue
	}

	var accumulated strings.Builder
	sawDone := false
	wrappedEmit := func(ev StreamEvent) error {
		if ev.Kind == "text" {
			accumulated.WriteString(ev.Text)
		}
		if ev.Kind == "done" {
			sawDone = true
		}
		if emit != nil {
			return emit(ev)
		}
		return nil
	}
	if err := protocol.ParseChat(req.Stream, respBody, wrappedEmit); err != nil {
		if ue, ok := err.(*UpstreamError); ok {
			return accumulated.String(), ue
		}
		// Read/decode failures are upstream failures unless the consumer
		// callback cancelled the call.
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			ue := timeoutError(reqCtx, err)
			emitError(emit, ue)
			return accumulated.String(), ue
		}
		var ue *UpstreamError
		if errors.As(err, &ue) {
			return accumulated.String(), ue
		}
		return accumulated.String(), err
	}
	if emit != nil && !sawDone {
		if err := emit(StreamEvent{Kind: "done"}); err != nil {
			return accumulated.String(), err
		}
	}
	return accumulated.String(), nil
}

// listLimit bounds a provider catalog. Routers list hundreds of models with
// long descriptions, several MiB in all.
const listLimit = 32 << 20

// getList fetches one JSON catalog (models, providers, voices). The status is
// 0 when the provider did not answer at all.
func (c *Client) getList(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, path string) ([]byte, int, error) {
	reqCtx, cancel := c.requestContext(ctx)
	defer cancel()
	res, err := c.do(reqCtx, protocol, ep, auth, headers, http.MethodGet, path, nil, "application/json")
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = res.Body.Close() }()
	bodyReader := newIdleReader(res.Body, c.idleTimeout(res))
	defer func() { _ = bodyReader.Close() }()
	body, readErr := io.ReadAll(io.LimitReader(bodyReader, listLimit+1))
	if readErr != nil {
		return nil, res.StatusCode, timeoutError(reqCtx, readErr)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, res.StatusCode, upstreamStatusErrorWithHeader(res.StatusCode, string(body), res.Header)
	}
	if len(body) > listLimit {
		return nil, res.StatusCode, listError(fmt.Sprintf("The provider's list is larger than %d MB", listLimit>>20))
	}
	return body, res.StatusCode, nil
}

// listError is a catalog that arrived but cannot be used, in words for the user.
func listError(message string) *UpstreamError {
	return &UpstreamError{Message: message, Type: "parse"}
}

// TypedModelsProtocol is the optional protocol capability for providers that
// list image or speech models apart from the rest. The path is empty when the
// ordinary list has them.
type TypedModelsProtocol interface {
	TypedModelsPath(connectionType string) string
}

// ListModels fetches and parses the provider model list.
func (c *Client) ListModels(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string) ([]Model, error) {
	return c.ListModelsFor(ctx, protocol, ep, auth, headers, "")
}

// ListModelsFor lists the models for one connection type (chat, image, tts).
func (c *Client) ListModelsFor(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, connectionType string) ([]Model, error) {
	if protocol == nil {
		return nil, &UpstreamError{Message: "protocol is not registered"}
	}
	if local, ok := protocol.(LocalImageProtocol); ok && (connectionType == "image" || OnlyImages(protocol)) {
		ctx, cancel := c.requestContext(ctx)
		defer cancel()
		models, err := local.imageModels(ctx, c.imageCall(protocol, ep, auth, headers))
		return models, plainImageError(err)
	}
	if connectionType == "music" {
		music, err := c.musicProtocol(protocol)
		if err != nil {
			return nil, err
		}
		return music.musicModels(ctx, musicCall{c, protocol, ep, auth, headers})
	}
	path, typed := protocol.ModelsPath(), false
	if lister, ok := protocol.(TypedModelsProtocol); ok {
		if own := lister.TypedModelsPath(connectionType); own != "" {
			path, typed = own, true
		}
	}
	body, _, err := c.getList(ctx, protocol, ep, auth, headers, path)
	if err != nil {
		return nil, err
	}
	models, parseErr := protocol.ParseModels(body)
	if parseErr != nil {
		if ue, ok := parseErr.(*UpstreamError); ok {
			return nil, ue
		}
		return nil, &UpstreamError{Message: "provider model list could not be decoded", Type: "parse"}
	}
	if typed && connectionType == "tts" {
		// NanoGPT's audio list also has music and sound effects.
		models = slices.DeleteFunc(models, func(m Model) bool { return m.Mode != ModeSpeech })
	}
	if models == nil {
		models = []Model{}
	}
	// A local program may tell the loaded context size beside its model list.
	// Without an answer the size stays the user's to set.
	if local, ok := protocol.(loadedContextProtocol); ok && !typed {
		if base, err := endpointBase(protocol, ep); err == nil {
			if path := local.contextPath(base); path != "" {
				if body, _, err := c.getList(ctx, protocol, ep, auth, headers, path); err == nil {
					local.applyContext(body, models)
				}
			}
		}
	}
	return models, nil
}

type loadedContextProtocol interface {
	// contextPath is where to ask, a path below base or a full address; empty
	// does not ask.
	contextPath(base string) string
	applyContext(body []byte, models []Model)
}

// GenerateImage performs one non-streaming image generation request. Kind
// "images" posts to the protocol images endpoint and parses the OpenAI-style
// images envelope; Kind "chat" posts the normal chat body (with native image
// modality fields in typed params) and parses image payloads from the chat
// response. Protocols without the image capability return a typed unsupported
// error.
func (c *Client) GenerateImage(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, req *Request) (*ImageResult, error) {
	if protocol == nil {
		return nil, &UpstreamError{Message: "protocol is not registered"}
	}
	if local, ok := protocol.(LocalImageProtocol); ok && req != nil && req.Kind == "images" {
		return c.generateLocalImage(ctx, local, ep, auth, headers, req)
	}
	imageProtocol, ok := protocol.(ImageProtocol)
	if !ok {
		return nil, apperr.NotConfigured(fmt.Sprintf("protocol %q does not support image generation", protocol.Name()))
	}
	if req == nil {
		req = &Request{}
	}
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	if kind == "" {
		kind = "images"
	}
	if kind != "images" && kind != "chat" {
		return nil, &UpstreamError{
			Message: fmt.Sprintf("api: unsupported image request kind %q", req.Kind),
			Type:    "validation",
		}
	}
	body, err := buildBody(protocol, req)
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("api: encode request: %w", err)
	}
	if req.OnBody != nil {
		req.OnBody(payload)
	}
	var path string
	if kind == "images" {
		path, err = imageProtocol.ImagePath(req)
	} else {
		path, err = protocol.ChatPath(req)
	}
	if err != nil {
		return nil, err
	}
	reqCtx, cancel := c.requestContext(ctx)
	defer cancel()
	res, err := c.do(reqCtx, protocol, ep, auth, headers, http.MethodPost, path, payload, "application/json")
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	bodyReader := newIdleReader(res.Body, c.idleTimeout(res))
	defer func() { _ = bodyReader.Close() }()
	responseBody, readErr := io.ReadAll(io.LimitReader(bodyReader, 64<<20))
	if readErr != nil {
		return nil, timeoutError(reqCtx, readErr)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, upstreamStatusErrorWithHeader(res.StatusCode, string(responseBody), res.Header)
	}
	var result *ImageResult
	var parseErr error
	if kind == "images" {
		result, parseErr = imageProtocol.ParseImages(responseBody)
	} else {
		result, parseErr = imageProtocol.ParseChatImages(responseBody)
	}
	if parseErr != nil {
		if ue, ok := parseErr.(*UpstreamError); ok {
			return nil, ue
		}
		if _, ok := apperr.From(parseErr); ok {
			return nil, parseErr
		}
		return nil, &UpstreamError{Message: "provider image response could not be decoded", Type: "parse"}
	}
	if result == nil || len(result.Images) == 0 {
		return nil, emptyImagesError()
	}
	if result.Images == nil {
		result.Images = []ImageData{}
	}
	return result, nil
}

// CheckHealth reports whether the provider answers with a usable model list.
func (c *Client) CheckHealth(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string) HealthResult {
	if protocol == nil {
		return HealthResult{Error: "protocol is not registered"}
	}
	start := time.Now()
	var models []Model
	var body []byte
	var status int
	var err error
	if OnlyImages(protocol) {
		if models, err = c.ListModels(ctx, protocol, ep, auth, headers); err == nil {
			status = http.StatusOK
		} else if ue := (*UpstreamError)(nil); errors.As(err, &ue) {
			status = ue.Status
		}
	} else if body, status, err = c.getList(ctx, protocol, ep, auth, headers, protocol.ModelsPath()); err == nil {
		models, err = protocol.ParseModels(body)
	}
	result := HealthResult{Reachable: status > 0, Status: status, LatencyMS: time.Since(start).Milliseconds()}
	if err == nil {
		result.OK, result.Models = true, len(models)
		return result
	}
	result.Error = err.Error()
	var ue *UpstreamError
	if errors.As(err, &ue) {
		result.Upstream = ue
		if ue.Type == "parse" {
			result.Error = ue.Message
		}
	}
	return result
}

// ListProviders fetches the upstream provider catalog for protocols that
// support provider routing. Unsupported protocols return an empty slice.
func (c *Client) ListProviders(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, model string) ([]ProviderInfo, error) {
	if protocol == nil {
		return nil, &UpstreamError{Message: "protocol is not registered"}
	}
	base, err := endpointBase(protocol, ep)
	if err != nil {
		return nil, err
	}
	path, ok := protocol.UpstreamProvidersPath(base, model)
	if !ok || strings.TrimSpace(path) == "" {
		return []ProviderInfo{}, nil
	}
	body, _, err := c.getList(ctx, protocol, ep, auth, headers, path)
	if err != nil {
		return nil, err
	}
	providers, parseErr := protocol.ParseProviders(body)
	if parseErr != nil {
		if ue, ok := parseErr.(*UpstreamError); ok {
			return nil, ue
		}
		return nil, &UpstreamError{Message: "provider catalog could not be decoded", Type: "parse"}
	}
	if providers == nil {
		providers = []ProviderInfo{}
	}
	return providers, nil
}

func (c *Client) requestContext(ctx context.Context) (context.Context, context.CancelFunc) {
	overall := DefaultOverallTimeout
	if c != nil && c.OverallTimeout > 0 {
		overall = c.OverallTimeout
	}
	return context.WithTimeout(ctx, overall)
}

// do builds and executes one provider HTTP request, applying endpoint URL
// resolution, headers, and auth.
func (c *Client) do(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, extraHeaders map[string]string, method, path string, payload []byte, accept string) (*http.Response, error) {
	target := ""
	if strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") {
		target = path
	} else {
		base, err := endpointBase(protocol, ep)
		if err != nil {
			return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
		}
		target, err = joinURL(base, path)
		if err != nil {
			return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
		}
	}
	if err := ValidateHeaders(extraHeaders); err != nil {
		return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
	}
	var body io.Reader
	if payload != nil {
		body = bytes.NewReader(payload)
	}
	hreq, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return nil, &UpstreamError{Message: fmt.Sprintf("build request: %v", err), Type: "validation"}
	}
	if payload != nil {
		hreq.Header.Set("Content-Type", "application/json")
	}
	if accept != "" {
		hreq.Header.Set("Accept", accept)
	}
	// Hosts ask clients to name themselves; a configured header still wins.
	hreq.Header.Set("User-Agent", userAgent)
	if p, ok := protocol.(headerProtocol); ok {
		for name, value := range p.RequestHeaders() {
			hreq.Header.Set(name, value)
		}
	}
	for name, value := range extraHeaders {
		hreq.Header.Set(name, value)
	}
	if err := applyAuth(hreq, auth); err != nil {
		return nil, &UpstreamError{Message: err.Error(), Type: "validation"}
	}
	client := c.httpClient()
	if c.patientWith(hreq) {
		client = c.local
	}
	res, err := client.Do(hreq)
	if err != nil {
		return nil, timeoutError(ctx, err)
	}
	return res, nil
}

// userAgent identifies this program to providers.
const userAgent = "chronicles-decree"

// applyAuth attaches the secret per the configured auth mode.
func applyAuth(req *http.Request, auth Auth) error {
	mode := strings.ToLower(strings.TrimSpace(auth.Mode))
	switch mode {
	case "", "bearer":
		if auth.Value != "" && req.Header.Get("Authorization") == "" {
			req.Header.Set("Authorization", "Bearer "+auth.Value)
		}
	case "x-api-key":
		if auth.Value != "" {
			req.Header.Set("X-Api-Key", auth.Value)
		}
	case "header":
		name := strings.TrimSpace(auth.Header)
		if err := validateHeaderName(name); err != nil {
			return err
		}
		if forbiddenHeaders[strings.ToLower(name)] {
			return fmt.Errorf("auth header %q is not allowed", name)
		}
		if auth.Value != "" {
			for i := 0; i < len(auth.Value); i++ {
				ch := auth.Value[i]
				if ch == '\r' || ch == '\n' || ch == 0 || ch == 0x7f {
					return fmt.Errorf("auth header %q value contains an invalid character", name)
				}
			}
			req.Header.Set(name, auth.Value)
		}
	default:
		return fmt.Errorf("unknown auth mode %q", auth.Mode)
	}
	return nil
}

// errorBodyLimit bounds how much of a chat error body is read. Router errors
// nest the inner provider body, so the JSON can run to several KiB.
const errorBodyLimit = 64 << 10

func readSnippet(r io.Reader, limit int64) string {
	if r == nil {
		return ""
	}
	data, _ := io.ReadAll(io.LimitReader(r, limit))
	return strings.TrimSpace(string(data))
}

// emitError emits an error event and returns the typed upstream error.
func emitError(emit func(StreamEvent) error, ue *UpstreamError) error {
	if emit != nil {
		if err := emit(StreamEvent{Kind: "error", Err: ue}); err != nil {
			return err
		}
	}
	return ue
}

// idleReader closes a response body that stays silent longer than the bound.
type idleReader struct {
	body      io.ReadCloser
	timeout   time.Duration
	timer     *time.Timer
	stalled   atomic.Bool
	err       atomic.Value // error
	closeOnce sync.Once
}

func newIdleReader(body io.ReadCloser, timeout time.Duration) *idleReader {
	if timeout <= 0 {
		timeout = DefaultIdleTimeout
	}
	r := &idleReader{body: body, timeout: timeout}
	r.timer = time.AfterFunc(timeout, r.expire)
	return r
}

func (r *idleReader) expire() {
	r.err.Store(fmt.Errorf("api: provider stream idle for %s: %w", r.timeout, context.DeadlineExceeded))
	r.stalled.Store(true)
	r.closeBody()
}

func (r *idleReader) Read(p []byte) (int, error) {
	r.timer.Reset(r.timeout)
	n, err := r.body.Read(p)
	if r.stalled.Load() && n == 0 {
		if v, ok := r.err.Load().(error); ok {
			return 0, v
		}
		return 0, fmt.Errorf("api: provider stream idle: %w", context.DeadlineExceeded)
	}
	return n, err
}

func (r *idleReader) Close() error {
	r.timer.Stop()
	r.closeBody()
	return nil
}

func (r *idleReader) closeBody() {
	r.closeOnce.Do(func() { _ = r.body.Close() })
}

// usageWire accepts provider usage variants in one shape. Pointer fields keep
// absent distinct from explicit zero.
type usageWire struct {
	PromptTokens        *int `json:"prompt_tokens"`
	CompletionTokens    *int `json:"completion_tokens"`
	TotalTokens         *int `json:"total_tokens"`
	InputTokens         *int `json:"input_tokens"`
	OutputTokens        *int `json:"output_tokens"`
	PromptTokensDetails *struct {
		CachedTokens     *int `json:"cached_tokens"`
		CacheWriteTokens *int `json:"cache_write_tokens"`
	} `json:"prompt_tokens_details"`
	InputTokensDetails *struct {
		CachedTokens     *int `json:"cached_tokens"`
		CacheWriteTokens *int `json:"cache_write_tokens"`
	} `json:"input_tokens_details"`
	CompletionTokensDetails *struct {
		ReasoningTokens *int `json:"reasoning_tokens"`
	} `json:"completion_tokens_details"`
	OutputTokensDetails *struct {
		ReasoningTokens *int `json:"reasoning_tokens"`
		ThinkingTokens  *int `json:"thinking_tokens"`
	} `json:"output_tokens_details"`
	Cost usageCost `json:"cost"`
	// OpenCode adds its own billed breakdown; input there excludes cache.
	OpenCode *struct {
		ListCost *float64 `json:"list_cost"`
		Tokens   *struct {
			Input        *int `json:"input"`
			Reasoning    *int `json:"reasoning"`
			CacheRead    *int `json:"cache_read"`
			CacheWrite5m *int `json:"cache_write_5m"`
			CacheWrite1h *int `json:"cache_write_1h"`
		} `json:"tokens"`
	} `json:"opencode"`
	CachedTokens             *int `json:"cached_tokens"`
	CacheReadInputTokens     *int `json:"cache_read_input_tokens"`
	CacheCreationInputTokens *int `json:"cache_creation_input_tokens"`
	PromptCacheHitTokens     *int `json:"prompt_cache_hit_tokens"`
	PromptCacheMissTokens    *int `json:"prompt_cache_miss_tokens"`
	raw                      json.RawMessage
}

// UnmarshalJSON keeps the provider's usage object verbatim beside the typed
// fields. Usage only informs, so a field of an unexpected type is skipped and
// never fails the reply it came with.
func (w *usageWire) UnmarshalJSON(data []byte) error {
	type plain usageWire
	_ = json.Unmarshal(data, (*plain)(w))
	w.raw = append(json.RawMessage(nil), data...)
	return nil
}

// usageCost reads a cost given as a number, a numeric string, or an object
// with a total_cost; any other shape is no cost.
type usageCost struct{ usd *float64 }

func (c *usageCost) UnmarshalJSON(data []byte) error {
	var object struct {
		Total json.RawMessage `json:"total_cost"`
	}
	if json.Unmarshal(data, &object) == nil && len(object.Total) > 0 {
		data = object.Total
	}
	if value, err := strconv.ParseFloat(strings.Trim(string(data), `"`), 64); err == nil {
		c.usd = &value
	}
	return nil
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
	var detailsCached, detailsWrite, reasoning *int
	if d := w.PromptTokensDetails; d != nil {
		detailsCached, detailsWrite = d.CachedTokens, d.CacheWriteTokens
	} else if d := w.InputTokensDetails; d != nil {
		detailsCached, detailsWrite = d.CachedTokens, d.CacheWriteTokens
	}
	if d := w.CompletionTokensDetails; d != nil {
		reasoning = d.ReasoningTokens
	} else if d := w.OutputTokensDetails; d != nil {
		reasoning = d.ReasoningTokens
		if reasoning == nil {
			reasoning = d.ThinkingTokens
		}
	}
	u := Usage{
		PromptTokens:     pick(w.PromptTokens, w.InputTokens),
		CompletionTokens: pick(w.CompletionTokens, w.OutputTokens),
		TotalTokens:      pick(w.TotalTokens),
		CacheReadTokens: pick(
			w.CacheReadInputTokens, w.PromptCacheHitTokens, w.CachedTokens, detailsCached,
		),
		// prompt_cache_miss_tokens is uncached input, not a cache write.
		CacheCreationTokens: pick(w.CacheCreationInputTokens, detailsWrite),
		ReasoningTokens:     pick(reasoning),
		CostUSD:             w.Cost.usd,
		Raw:                 w.raw,
		cacheReadReported: w.CacheReadInputTokens != nil || w.PromptCacheHitTokens != nil ||
			w.CachedTokens != nil || detailsCached != nil,
	}
	// Anthropic-shaped usage reports input_tokens without the cached part;
	// PromptTokens always means the whole prompt.
	if w.PromptTokens == nil && w.InputTokens != nil &&
		(w.CacheReadInputTokens != nil || w.CacheCreationInputTokens != nil) {
		u.PromptTokens += pick(w.CacheReadInputTokens) + pick(w.CacheCreationInputTokens)
		if w.TotalTokens == nil {
			u.TotalTokens = 0
		}
	}
	if o := w.OpenCode; o != nil {
		// A subscription charges 0 to the balance; the list price is what
		// compares across providers.
		if o.ListCost != nil && (u.CostUSD == nil || *u.CostUSD == 0) {
			u.CostUSD = o.ListCost
		}
		if t := o.Tokens; t != nil {
			if t.CacheRead != nil {
				u.CacheReadTokens, u.cacheReadReported = *t.CacheRead, true
			}
			if write := pick(t.CacheWrite5m) + pick(t.CacheWrite1h); write > 0 {
				u.CacheCreationTokens = write
			}
			if t.Reasoning != nil {
				u.ReasoningTokens = *t.Reasoning
			}
			if whole := pick(t.Input) + u.CacheReadTokens + u.CacheCreationTokens; whole > u.PromptTokens {
				u.PromptTokens, u.TotalTokens = whole, 0
			}
		}
	}
	// CompletionTokens always means all billed output. Some providers report
	// reasoning beside it; their total shows that.
	if u.ReasoningTokens > 0 && u.TotalTokens == u.PromptTokens+u.CompletionTokens+u.ReasoningTokens {
		u.CompletionTokens += u.ReasoningTokens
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

type streamErrorWire struct {
	Message    string `json:"message"`
	Type       string `json:"type"`
	Code       any    `json:"code"`
	Detail     string `json:"detail"`
	RetryAfter any    `json:"retry_after"`
}

func (e *streamErrorWire) upstreamError() *UpstreamError {
	ue := &UpstreamError{Status: 200, Type: "provider_error"}
	if e != nil {
		ue.Type = strings.TrimSpace(SanitizeToken(e.Type))
		if ue.Type == "" {
			ue.Type = "provider_error"
		}
		ue.Code = SanitizeToken(e.codeString())
		ue.RetryAfter = wireRetryAfter(e.RetryAfter)
	}
	ue.Message = "upstream provider error"
	return ue
}

func (e *streamErrorWire) codeString() string {
	if e == nil || e.Code == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprint(e.Code))
}
