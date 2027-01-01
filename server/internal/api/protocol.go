// Package api owns the closed provider protocol registry and the single
// outbound HTTP transport path: endpoint resolution, auth, header handling,
// request body merge order, tolerant SSE parsing, and typed upstream errors.
//
// It depends only on the standard library and apperr. No storage or prompting
// package is imported here.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Protocol keys of the closed provider registry.
const (
	ProtocolOpenAI     = "openai"
	ProtocolOpenRouter = "openrouter"
	ProtocolNanoGPT    = "nanogpt"
	ProtocolKoboldCpp  = "koboldcpp"
	// The programs below make pictures only.
	ProtocolA1111   = "a1111"
	ProtocolComfyUI = "comfyui"
	ProtocolSwarmUI = "swarmui"
)

// Message is one provider chat message.
type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
	// CacheBreaks are ascending byte offsets into Content where a reusable
	// prompt prefix ends. They reach the wire only when the request carries a
	// CacheControl; otherwise the message stays a plain string.
	CacheBreaks []int `json:"-"`
	// Files are PDFs sent along with Content, to a provider that reads them.
	Files []File `json:"-"`
}

// File is one PDF, its bytes in base64.
type File struct {
	Name string
	Data string
}

// Endpoint is the resolved dial target of an API row.
type Endpoint struct {
	Mode    string // api | fixed
	BaseURL string
	Host    string
	Port    int
}

// Auth is the resolved auth instruction for one outbound call. Value is the
// plaintext secret supplied by the caller at call time.
type Auth struct {
	Mode   string // bearer | x-api-key | header
	Header string
	Value  string
}

// Request is one protocol request. Kind selects chat, images, models, health,
// or providers. Typed holds normalized typed options, Params the explicit
// passthrough extension, ProviderRouting the protocol-owned routing object,
// RawRequest the final raw JSON body fragment, and Overrides the per-call
// option overrides applied last (they win over typed, params, and raw for
// their field and are translated by the protocol like typed keys).
type Request struct {
	Kind            string // chat | images | models | health | providers
	Stream          bool
	Model           string
	Messages        []Message
	Typed           map[string]any
	Params          map[string]any
	ProviderRouting map[string]any
	// Session is a stable id of the conversation, for a router that keeps one
	// on the same upstream provider ("" = the call belongs to none).
	Session    string
	RawRequest json.RawMessage
	Overrides  map[string]any
	// ReplyRoom is how many tokens the prompt leaves for the answer (0 = not
	// known). Only a protocol that needs a limit, or whose server cuts an answer
	// at a default of its own, sends it when no limit is named.
	ReplyRoom int
	// CacheControl turns message CacheBreaks into explicit cache breakpoints
	// (nil = none sent).
	CacheControl *CacheControl
	// NoStreamOptions leaves stream_options out, for a host that refuses it.
	NoStreamOptions bool
	// References are pictures an image request goes by, in the order its prompt
	// names them. Only a ReferenceProtocol sends them.
	References []ImageReference
	// OnBody, when set, receives the exact request body about to be sent.
	OnBody func([]byte)
	// OnProgress, when set, hears how far a picture is, from a program that
	// tells.
	OnProgress func(ImageProgress)
}

// ImageReference is one picture sent along with an image request, its bytes in
// base64.
type ImageReference struct {
	MIME string
	Data string
}

// DataURL is the reference as the data URL the OpenAI-shaped addresses take.
func (r ImageReference) DataURL() string { return "data:" + r.MIME + ";base64," + r.Data }

// ImageData is one image payload returned by a provider: inline base64
// (b64_json), a URL or data URL, an optional declared MIME type, and an
// optional revised prompt.
type ImageData struct {
	B64JSON       string `json:"b64_json,omitempty"`
	URL           string `json:"url,omitempty"`
	MimeType      string `json:"mime_type,omitempty"`
	RevisedPrompt string `json:"revised_prompt,omitempty"`
}

// ImageResult is the normalized result of one image generation request.
type ImageResult struct {
	Images     []ImageData
	Usage      *Usage
	ResponseID string
}

// StreamEvent is one normalized stream event: text, reasoning, citations,
// usage, error, or done. Done events may carry the provider response id and finish reason.
type StreamEvent struct {
	Kind         string
	Text         string
	Usage        any
	Err          *UpstreamError
	Citations    []Citation `json:"citations,omitempty"`
	ResponseID   string     `json:"response_id,omitempty"`
	FinishReason string     `json:"finish_reason,omitempty"`
	// ServedModel and ServedProvider echo what the upstream says answered
	// (routers may differ from the requested model).
	ServedModel    string `json:"served_model,omitempty"`
	ServedProvider string `json:"served_provider,omitempty"`
}

// UpstreamError is a typed provider failure: non-2xx status, transport failure,
// timeout, parse failure, non-SSE chat body, or in-band error payload. Message
// and Error carry only status, sanitized code/type tokens, and a short summary;
// the provider's own words are reachable solely through ProviderText.
type UpstreamError struct {
	Status     int
	Code       string
	Message    string
	Type       string
	RetryAfter time.Duration

	// providerText is the unredacted provider reason; read via ProviderText.
	providerText string
	cause        error
}

// Error implements error.
func (e *UpstreamError) Error() string {
	if e == nil {
		return "<nil>"
	}
	msg := strings.TrimSpace(e.Message)
	if e.Status >= 400 {
		if msg != "" {
			return fmt.Sprintf("api: provider status %d: %s", e.Status, msg)
		}
		return fmt.Sprintf("api: provider status %d", e.Status)
	}
	if msg != "" {
		return "api: upstream error: " + msg
	}
	return "api: upstream error"
}

// Unwrap exposes the underlying transport/cancellation cause.
func (e *UpstreamError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.cause
}

// Retryable reports whether the failure may succeed on a new attempt. HTTP 429
// and 5xx, transport network/timeout failures, non-SSE chat bodies, and read
// failures are retryable; validation, auth, 404, cancellation, and parse
// failures are not. Status-0/200 in-band errors classify by a numeric 429/5xx
// code.
func (e *UpstreamError) Retryable() bool {
	if e == nil {
		return false
	}
	// A spent quota answers 429 like a rate limit, but waiting does not help.
	if strings.EqualFold(e.Code, "insufficient_quota") || strings.EqualFold(e.Type, "insufficient_quota") {
		return false
	}
	if e.Code == planLimitCode {
		return false
	}
	if e.Status == http.StatusTooManyRequests || (e.Status >= 500 && e.Status <= 599) {
		return true
	}
	if e.Status >= 400 && e.Status <= 499 {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(e.Type)) {
	case "network", "timeout", "non_sse", "read":
		return true
	case "validation", "auth", "canceled", "parse":
		return false
	}
	if e.Status == 0 || e.Status == http.StatusOK {
		if code, err := strconv.Atoi(strings.TrimSpace(e.Code)); err == nil {
			if code == http.StatusTooManyRequests || (code >= 500 && code <= 599) {
				return true
			}
		}
	}
	return false
}

// Usage is normalized provider token accounting.
type Usage struct {
	PromptTokens        int `json:"prompt_tokens"`
	CompletionTokens    int `json:"completion_tokens"`
	TotalTokens         int `json:"total_tokens"`
	CacheReadTokens     int `json:"cache_read_tokens,omitempty"`
	CacheCreationTokens int `json:"cache_creation_tokens,omitempty"`
	ReasoningTokens     int `json:"reasoning_tokens,omitempty"`
	// CostUSD is the charge the provider itself reported (nil = none).
	CostUSD *float64 `json:"cost_usd,omitempty"`
	// Raw is the provider's usage object as received, for comparing against
	// provider dashboards.
	Raw json.RawMessage `json:"-"`

	// cacheReadReported records that the upstream response carried a cache-read
	// token field. It is not serialized: presence matters to callers that must
	// distinguish "no cache signal" from "zero cache-read tokens".
	cacheReadReported bool
}

// HasCacheReadSignal reports whether the upstream response carried a
// cache-read token field. False means the provider reported no cache usage at
// all (not "zero cache-read tokens").
func (u Usage) HasCacheReadSignal() bool { return u.cacheReadReported }

// Model is one provider-advertised model with optional wire metadata.
// ListedContext is ContextWindow when the provider itself gave it.
type Model struct {
	ID                   string  `json:"id"`
	OwnedBy              string  `json:"owned_by,omitempty"`
	ContextWindow        int64   `json:"context_window,omitempty"`
	ListedContext        int64   `json:"listed_context,omitempty"`
	MaxOutputTokens      int64   `json:"max_output_tokens,omitempty"`
	InputCostPerMillion  float64 `json:"input_cost_per_million,omitempty"`
	OutputCostPerMillion float64 `json:"output_cost_per_million,omitempty"`
	// CachedInputCostPerMillion is the price of input read from the cache.
	CachedInputCostPerMillion float64 `json:"cached_input_cost_per_million,omitempty"`
	// SubscriptionIncluded is nil when the provider says nothing about a plan.
	SubscriptionIncluded *bool `json:"subscription_included,omitempty"`
	// SubscriptionInputMultiplier is how often an input token counts in the plan.
	SubscriptionInputMultiplier float64 `json:"subscription_input_multiplier,omitempty"`
	Mode                        string  `json:"mode,omitempty"`
	SupportsVision              bool    `json:"supports_vision,omitempty"`
	SupportsReasoning           bool    `json:"supports_reasoning,omitempty"`
	// TakesPDF is what the provider says about PDF files; nil is nothing.
	TakesPDF *bool `json:"takes_pdf,omitempty"`
	// ReferenceImages is how many reference pictures the provider says an image
	// model takes; nil is nothing.
	ReferenceImages *int `json:"reference_images,omitempty"`
	// ImageSizes are the only picture sizes the provider says an image model
	// takes; none is any size in pixels, nil is nothing said. ImageAspects are
	// the shapes it takes beside a size without one.
	ImageSizes   []string `json:"-"`
	ImageAspects []string `json:"-"`
	// RetiresOn is the day the provider says it takes the model away.
	RetiresOn string `json:"retires_on,omitempty"`
	// ReasoningEfforts are the levels the provider says the model has, none
	// first; empty is not said.
	ReasoningEfforts []string `json:"reasoning_efforts,omitempty"`
	// Settings are the generation settings the model takes; empty is not said.
	Settings []string `json:"settings,omitempty"`
	// The provider's cache-write prices, for the cost estimate.
	CacheWriteCostPerMillion   float64 `json:"-"`
	CacheWrite1hCostPerMillion float64 `json:"-"`
	MetadataSource             string  `json:"metadata_source,omitempty"`
	// Track is what one track of a music model costs; nil is not said.
	Track *TrackPrice `json:"-"`
}

// TrackPrice is what a provider asks for one track of music, in dollars.
type TrackPrice struct {
	PerTrack  float64 `json:"per_track,omitempty"`
	PerSecond float64 `json:"per_second,omitempty"`
	// PerInterval is asked for every Interval seconds begun.
	PerInterval float64 `json:"per_interval,omitempty"`
	Interval    float64 `json:"interval,omitempty"`
	Minimum     float64 `json:"minimum,omitempty"`
}

// Cost is the price of a track of that many seconds.
func (p TrackPrice) Cost(seconds float64) float64 {
	cost := p.PerTrack + p.PerSecond*seconds
	if p.Interval > 0 {
		cost += p.PerInterval * math.Ceil(seconds/p.Interval)
	}
	return max(cost, p.Minimum)
}

// ProviderInfo is one selectable upstream provider of an aggregate router.
type ProviderInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	Available   *bool  `json:"available,omitempty"`
	// ContextWindow and the prices are what this provider lists; 0 = not told.
	ContextWindow        int64   `json:"context_window,omitempty"`
	InputCostPerMillion  float64 `json:"input_cost_per_million,omitempty"`
	OutputCostPerMillion float64 `json:"output_cost_per_million,omitempty"`
	// PromptCache tells whether this provider keeps prompts; nil = not told.
	PromptCache               *bool   `json:"prompt_cache,omitempty"`
	CachedInputCostPerMillion float64 `json:"cached_input_cost_per_million,omitempty"`
}

// HealthResult classifies a provider probe.
type HealthResult struct {
	OK        bool   `json:"ok"`
	Reachable bool   `json:"reachable"`
	Status    int    `json:"status,omitempty"`
	LatencyMS int64  `json:"latency_ms"`
	Models    int    `json:"models,omitempty"`
	Error     string `json:"error,omitempty"`
	// Note says how the connection will be used, when that is worth knowing.
	Note string `json:"note,omitempty"`

	// Upstream is the typed failure behind Error, when there is one.
	Upstream *UpstreamError `json:"-"`
}

// Protocol is one provider wire dialect. The transport owns HTTP, URL/auth,
// header handling, merge order, and timeout mechanics; a protocol owns only
// framing and response parsing.
type Protocol interface {
	Name() string
	// ChatPath returns the chat request path for req.
	ChatPath(req *Request) (string, error)
	// Frame returns protocol base fields (model/messages/prompt/stream).
	Frame(req *Request) (map[string]any, error)
	// MapTyped translates canonical typed option keys to wire fields.
	MapTyped(typed map[string]any) map[string]any
	// MapRouting translates the canonical routing object and the conversation
	// into wire fields. A nil value takes a typed field out of the request.
	MapRouting(routing map[string]any, session string) map[string]any
	// ParseChat parses a chat response (SSE when stream, JSON otherwise) and
	// emits normalized events.
	ParseChat(stream bool, r io.Reader, emit func(StreamEvent) error) error
	// ModelsPath is the model listing path relative to the base URL.
	ModelsPath() string
	ParseModels(body []byte) ([]Model, error)
	// UpstreamProvidersPath returns the provider catalog path. ok is false for
	// protocols without upstream provider selection; an empty path with ok true
	// means the request is not applicable (for example a model-scoped catalog
	// with no model).
	UpstreamProvidersPath(baseURL, model string) (path string, ok bool)
	ParseProviders(body []byte) ([]ProviderInfo, error)
}

// ImageProtocol is the optional protocol capability for image generation:
// the images endpoint path plus response parsing for both the OpenAI-style
// images envelope and native chat-completions image responses. Protocols
// without it fail image generation with a typed unsupported error.
type ImageProtocol interface {
	ImagePath(req *Request) (string, error)
	ParseImages(body []byte) (*ImageResult, error)
	ParseChatImages(body []byte) (*ImageResult, error)
}

// ReferenceProtocol is the optional capability of an ImageProtocol to send
// Request.References. MaxReferences is how many a model takes that the
// provider's list says nothing about.
type ReferenceProtocol interface {
	MaxReferences() int
}

// SupportsImageGeneration reports whether p implements the image generation
// capability.
func SupportsImageGeneration(p Protocol) bool {
	if p == nil {
		return false
	}
	_, ok := p.(ImageProtocol)
	return ok || MakesImagesLocally(p)
}

// Registry is the closed protocol registry.
type Registry struct {
	protocols map[string]Protocol
}

// NewRegistry creates an empty protocol registry.
func NewRegistry() *Registry {
	return &Registry{protocols: make(map[string]Protocol)}
}

// Register adds one protocol under its normalized name. Empty names, nil
// implementations, and duplicates are rejected.
func (r *Registry) Register(p Protocol) error {
	if p == nil {
		return errors.New("api: protocol is nil")
	}
	name := normalizeProtocol(p.Name())
	if name == "" {
		return errors.New("api: protocol name is required")
	}
	if r.protocols == nil {
		r.protocols = make(map[string]Protocol)
	}
	if _, exists := r.protocols[name]; exists {
		return fmt.Errorf("api: duplicate protocol %q", name)
	}
	r.protocols[name] = p
	return nil
}

// Get resolves a protocol by name (case-insensitive, trimmed).
func (r *Registry) Get(name string) (Protocol, bool) {
	if r == nil {
		return nil, false
	}
	p, ok := r.protocols[normalizeProtocol(name)]
	return p, ok
}

// DefaultRegistry builds the closed default registry: openai,
// openrouter, nanogpt, anthropic, chatgpt, koboldcpp, and the picture programs a1111, comfyui and
// swarmui.
func DefaultRegistry() *Registry {
	r := NewRegistry()
	for _, p := range []Protocol{
		&openAIProtocol{kind: openAIOpenAI},
		&openAIProtocol{kind: openAIOpenRouter},
		&openAIProtocol{kind: openAINanoGPT},
		anthropicProtocol{},
		chatGPTProtocol{},
		&koboldProtocol{sdImages: sdImages{kobold: true}},
		&sdProtocol{},
		&comfyProtocol{},
		&swarmProtocol{},
	} {
		if err := r.Register(p); err != nil {
			panic(err)
		}
	}
	return r
}

func normalizeProtocol(name string) string {
	return strings.ToLower(strings.TrimSpace(name))
}

// validateHeaderName checks an HTTP header field-name token.
func validateHeaderName(name string) error {
	if strings.TrimSpace(name) == "" {
		return errors.New("header name is required")
	}
	if name != strings.TrimSpace(name) {
		return fmt.Errorf("header name %q has surrounding whitespace", name)
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		if !(c >= 'a' && c <= 'z') && !(c >= 'A' && c <= 'Z') &&
			!(c >= '0' && c <= '9') && !strings.ContainsRune("!#$%&'*+-.^_`|~", rune(c)) {
			return fmt.Errorf("header name %q contains invalid character", name)
		}
	}
	return nil
}

// forbiddenHeaders are never accepted from configuration or auth headers.
var forbiddenHeaders = map[string]bool{
	"host":                true,
	"content-length":      true,
	"connection":          true,
	"keep-alive":          true,
	"proxy-connection":    true,
	"proxy-authenticate":  true,
	"proxy-authorization": true,
	"te":                  true,
	"trailer":             true,
	"transfer-encoding":   true,
	"upgrade":             true,
}

// CanonicalHeaderName is the one spelling a header is stored and sent under
// ("x-api-key" becomes "X-Api-Key").
func CanonicalHeaderName(name string) string { return http.CanonicalHeaderKey(name) }

// ValidateHeaders validates configured extra headers: names must be HTTP
// tokens, values must not contain CR/LF or control bytes, and forbidden
// (Host, Content-Length, hop-by-hop) headers are rejected, and so is one header
// in two spellings: only one of the values could be sent.
func ValidateHeaders(headers map[string]string) error {
	seen := make(map[string]bool, len(headers))
	for name, value := range headers {
		key := strings.ToLower(name)
		if seen[key] {
			return fmt.Errorf("header %q is given twice", key)
		}
		seen[key] = true
		if err := validateHeaderName(name); err != nil {
			return err
		}
		if forbiddenHeaders[strings.ToLower(strings.TrimSpace(name))] {
			return fmt.Errorf("header %q is not allowed", name)
		}
		for i := 0; i < len(value); i++ {
			c := value[i]
			if c == '\r' || c == '\n' || c == 0 || c == 0x7f || (c < 0x20 && c != '\t') {
				return fmt.Errorf("header %q contains an invalid character", name)
			}
		}
	}
	return nil
}

// fixedBaseProtocol is a protocol whose servers keep their API below a path
// that a bare host and port does not name.
type fixedBaseProtocol interface{ FixedBasePath() string }

// headerProtocol is a protocol whose API wants headers of its own on every
// request.
type headerProtocol interface{ RequestHeaders() map[string]string }

// endpointBase resolves an endpoint mode to a base URL string.
func endpointBase(protocol Protocol, ep Endpoint) (string, error) {
	mode := strings.TrimSpace(ep.Mode)
	switch mode {
	case "api":
		base := strings.TrimSpace(ep.BaseURL)
		if base == "" {
			return "", errors.New("api: endpoint base URL is required")
		}
		return base, nil
	case "fixed":
		host := strings.TrimSpace(ep.Host)
		if host == "" {
			return "", errors.New("api: fixed endpoint host is required")
		}
		if ep.Port < 1 || ep.Port > 65535 {
			return "", fmt.Errorf("api: fixed endpoint port %d is invalid", ep.Port)
		}
		base := "http://" + net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(ep.Port))
		if p, ok := protocol.(fixedBaseProtocol); ok {
			base += p.FixedBasePath()
		}
		return base, nil
	default:
		return "", fmt.Errorf("api: unknown endpoint mode %q", ep.Mode)
	}
}

// joinURL joins a base URL with a protocol path, preserving escaped path
// segments (for example NanoGPT's percent-encoded model slug) and query
// strings.
func joinURL(base, path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	pathOnly, pathQuery, _ := strings.Cut(path, "?")
	u, err := url.Parse(base)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", fmt.Errorf("api: invalid base URL %q", base)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", fmt.Errorf("api: unsupported URL scheme %q", u.Scheme)
	}
	baseEsc := strings.TrimRight(u.EscapedPath(), "/")
	decoded, err := url.PathUnescape(pathOnly)
	if err != nil {
		return "", fmt.Errorf("api: invalid request path: %w", err)
	}
	u.Path = strings.TrimRight(u.Path, "/") + decoded
	u.RawPath = baseEsc + pathOnly
	if pathQuery != "" {
		if u.RawQuery != "" {
			u.RawQuery += "&" + pathQuery
		} else {
			u.RawQuery = pathQuery
		}
	}
	return u.String(), nil
}

// buildBody applies the frozen merge order: protocol framing, typed option
// fields, explicit params extension, provider routing object, raw request
// JSON.
func buildBody(p Protocol, req *Request) (map[string]any, error) {
	body, err := p.Frame(req)
	if err != nil {
		return nil, err
	}
	if body == nil {
		body = map[string]any{}
	}
	if len(req.Typed) > 0 {
		for k, v := range p.MapTyped(req.Typed) {
			body[k] = v
		}
	}
	for k, v := range req.Params {
		body[k] = v
	}
	for key, value := range p.MapRouting(req.ProviderRouting, req.Session) {
		// The provider object belongs to the routing settings; the other fields
		// give way to one the user set by hand.
		if _, own := req.Params[key]; own && key != "provider" {
			continue
		}
		if value == nil {
			delete(body, key)
		} else {
			body[key] = value
		}
	}
	trimmedRaw := strings.TrimSpace(string(req.RawRequest))
	if trimmedRaw != "" && trimmedRaw != "null" {
		var raw map[string]any
		dec := json.NewDecoder(strings.NewReader(trimmedRaw))
		dec.UseNumber()
		if err := dec.Decode(&raw); err != nil {
			return nil, fmt.Errorf("api: raw request must be a JSON object: %w", err)
		}
		if raw == nil {
			return nil, errors.New("api: raw request must be a JSON object")
		}
		for k, v := range raw {
			body[k] = v
		}
	}
	// Per-call overrides are applied last: for their field they win over typed
	// options, extra params, and raw body fragments, and they are translated
	// by the protocol like typed keys.
	if len(req.Overrides) > 0 {
		for k, v := range p.MapTyped(req.Overrides) {
			body[k] = v
		}
	}
	return body, nil
}

// upstreamStatusError parses a non-2xx response into a typed upstream error.
func upstreamStatusError(status int, body string) *UpstreamError {
	return upstreamStatusErrorWithHeader(status, body, nil)
}

// upstreamStatusErrorWithHeader parses a non-2xx response for classification
// (code/type and Retry-After). Message stays the status text; the provider's
// reason is kept apart for ProviderText.
// Retry-After header wins over the body payload.
func upstreamStatusErrorWithHeader(status int, body string, header http.Header) *UpstreamError {
	ue := &UpstreamError{Status: status}
	trimmed := strings.TrimSpace(body)
	if trimmed != "" {
		ue.providerText = providerErrorText(json.RawMessage(trimmed))
		if parsed, ok := parseErrorPayload(trimmed); ok {
			ue.Code = SanitizeToken(parsed.Code)
			ue.Type = SanitizeToken(parsed.Type)
			ue.RetryAfter = parsed.RetryAfter
		}
	}
	if header != nil {
		if delay := parseRetryAfterHeader(header.Get("Retry-After")); delay > 0 {
			ue.RetryAfter = delay
		}
	}
	ue.Message = strings.TrimSpace(http.StatusText(status))
	if ue.Message == "" {
		ue.Message = "upstream provider error"
	}
	return ue
}

// SanitizeSummary returns a bounded single-line printable summary for
// diagnostics; it never returns raw control bytes or unbounded text.
func SanitizeSummary(value string) string {
	return sanitizeText(value, 200)
}

// SanitizeToken returns a bounded single-token provider identifier (code/type)
// for classification diagnostics.
func SanitizeToken(value string) string {
	return sanitizeText(value, 64)
}

func sanitizeText(value string, maxRunes int) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(trimmed))
	lastSpace := false
	for _, r := range trimmed {
		switch {
		case r == '\n' || r == '\r' || r == '\t' || r == ' ':
			if !lastSpace && b.Len() > 0 {
				b.WriteByte(' ')
				lastSpace = true
			}
		case r < 0x20 || r == 0x7f:
			// drop control bytes
		default:
			b.WriteRune(r)
			lastSpace = false
		}
	}
	out := strings.TrimSpace(b.String())
	if maxRunes > 0 {
		runes := []rune(out)
		if len(runes) > maxRunes {
			out = strings.TrimSpace(string(runes[:maxRunes])) + "..."
		}
	}
	return out
}

// IsUnsupportedFinishReason reports whether a provider finish reason asks for
// tool/function calling, which this product does not support.
func IsUnsupportedFinishReason(reason string) bool {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "tool_calls", "function_call", "tool_call":
		return true
	}
	return false
}

// HasNonEmptyRaw reports whether a JSON raw value represents a non-empty array
// or object (for detecting tool call payload fields).
func HasNonEmptyRaw(raw json.RawMessage) bool {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" || trimmed == "[]" || trimmed == "{}" {
		return false
	}
	return true
}

// UnsupportedToolCallsError is the typed failure for provider responses that
// request tool/function calls. Tool calling is not supported by design.
func UnsupportedToolCallsError() *UpstreamError {
	return &UpstreamError{
		Status:  200,
		Code:    "tool_calls",
		Type:    "unsupported",
		Message: "provider requested tool calls; tool calling is not supported",
	}
}

// parseRetryAfterHeader parses an HTTP Retry-After value: delay-seconds (a
// non-negative integer) or an HTTP-date.
func parseRetryAfterHeader(value string) time.Duration {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(value); err == nil {
		if seconds > 0 {
			return time.Duration(seconds) * time.Second
		}
		return 0
	}
	if when, err := http.ParseTime(value); err == nil {
		if delay := time.Until(when); delay > 0 {
			return delay
		}
	}
	return 0
}

// wireRetryAfter converts an optional retry_after JSON value (numeric seconds
// or numeric string) into a duration.
func wireRetryAfter(value any) time.Duration {
	switch v := value.(type) {
	case float64:
		if v > 0 {
			return time.Duration(v * float64(time.Second))
		}
	case int:
		if v > 0 {
			return time.Duration(v) * time.Second
		}
	case int64:
		if v > 0 {
			return time.Duration(v) * time.Second
		}
	case json.Number:
		if f, err := v.Float64(); err == nil && f > 0 {
			return time.Duration(f * float64(time.Second))
		}
	case string:
		trimmed := strings.TrimSpace(v)
		if f, err := strconv.ParseFloat(trimmed, 64); err == nil && f > 0 {
			return time.Duration(f * float64(time.Second))
		}
		if delay := parseRetryAfterHeader(trimmed); delay > 0 {
			return delay
		}
	}
	return 0
}

type errorPayload struct {
	Code       string
	Message    string
	Type       string
	RetryAfter time.Duration
}

// parseErrorPayload extracts common error shapes: {"error":{"message",...}},
// {"error":"text"}, and flat {"message","type","code"}.
func parseErrorPayload(body string) (errorPayload, bool) {
	var envelope struct {
		Error       json.RawMessage `json:"error"`
		Message     string          `json:"message"`
		Type        string          `json:"type"`
		Code        any             `json:"code"`
		Detail      string          `json:"detail"`
		Description string          `json:"description"`
		RetryAfter  any             `json:"retry_after"`
	}
	if err := json.Unmarshal([]byte(body), &envelope); err != nil {
		return errorPayload{}, false
	}
	text := func(v any) string {
		if v == nil {
			return ""
		}
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
		return strings.TrimSpace(fmt.Sprint(v))
	}
	if len(envelope.Error) > 0 && string(envelope.Error) != "null" {
		raw := strings.TrimSpace(string(envelope.Error))
		if strings.HasPrefix(raw, "{") {
			var obj struct {
				Message    string `json:"message"`
				Type       string `json:"type"`
				Code       any    `json:"code"`
				Detail     string `json:"detail"`
				RetryAfter any    `json:"retry_after"`
			}
			if err := json.Unmarshal(envelope.Error, &obj); err == nil {
				msg := firstNonEmpty(obj.Message, obj.Detail, obj.Type, text(obj.Code))
				retry := wireRetryAfter(obj.RetryAfter)
				if retry == 0 {
					retry = wireRetryAfter(envelope.RetryAfter)
				}
				return errorPayload{
					Code:       text(obj.Code),
					Message:    strings.TrimSpace(msg),
					Type:       strings.TrimSpace(obj.Type),
					RetryAfter: retry,
				}, msg != "" || obj.Type != "" || obj.Code != nil
			}
		}
		var str string
		if err := json.Unmarshal(envelope.Error, &str); err == nil {
			return errorPayload{Message: strings.TrimSpace(str), Code: "error"}, true
		}
	}
	msg := firstNonEmpty(envelope.Message, envelope.Detail, envelope.Description)
	if msg != "" || envelope.Type != "" || envelope.Code != nil || envelope.Error != nil {
		return errorPayload{
			Code:       text(envelope.Code),
			Message:    strings.TrimSpace(msg),
			Type:       strings.TrimSpace(envelope.Type),
			RetryAfter: wireRetryAfter(envelope.RetryAfter),
		}, true
	}
	return errorPayload{}, false
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// timeoutError wraps a transport/cancellation error as a typed upstream error
// while preserving errors.Is for context deadlines and cancellation.
// readFailure classifies a response-body read failure as a typed upstream
// error (timeout when the body read hit an idle/deadline bound, otherwise a
// retryable read error).
func readFailure(err error) *UpstreamError {
	typ := "read"
	msg := "provider stream read failed"
	if errors.Is(err, context.DeadlineExceeded) {
		typ = "timeout"
		msg = "provider response timed out"
	} else if errors.Is(err, context.Canceled) {
		typ = "canceled"
		msg = "provider response canceled"
	}
	return &UpstreamError{Status: 200, Message: msg, Type: typ, cause: err}
}

// decodeFailure classifies a body decode failure: deadline/cancellation from
// the transport/idle bound maps to timeout/canceled, malformed data maps to
// parse without echoing response text.
func decodeFailure(err error) *UpstreamError {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return readFailure(err)
	}
	return &UpstreamError{Status: 200, Message: "provider response could not be decoded", Type: "parse", cause: err}
}

func timeoutError(ctx context.Context, err error) *UpstreamError {
	typ := "network"
	msg := SanitizeSummary(err.Error())
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		typ = "timeout"
		msg = "provider request timed out"
	} else if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) {
		typ = "canceled"
		msg = "provider request canceled"
	}
	if msg == "" {
		msg = "provider request failed"
	}
	return &UpstreamError{Message: msg, Type: typ, cause: err}
}

// durationOrDefault returns value when positive, else def.
func durationOrDefault(value, def time.Duration) time.Duration {
	if value > 0 {
		return value
	}
	return def
}
