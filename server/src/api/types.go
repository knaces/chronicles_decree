// Package api owns the api/connection system: provider rows
// ("api") and downstream definitional rows ("connections") that
// build on them, plus ResolveConnection which folds a connection
// onto its api into the effective dial target.
//
// It is also the home of the outbound transport (OpenAI-compatible
// HTTP client + SSE stream parsing) once the chat loop lands.
//
// Dependency rule: api imports storage (repo calls) and regex
// (pre/post at the transport boundary). Nothing imports httpapi.
package api

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/defaults"
)

// The provider stack has exactly two layers, and they do not overlap:
//
//	API         A provider account: protocol/transport, base URL (or
//	            endpoint policy), auth, default headers, and the absolute
//	            concurrency cap. No connection type, no model.
//	Connection  One usable configuration on that account: type
//	            (chat|image|multimodal|image_textgen), model, tokenizer,
//	            generation/image params, extra headers, concurrency.
//
// One API can back any number of connections, including different types;
// a connection type only has to be supported by the API's protocol.

// API is one provider account connection: a human label, a strict
// protocol, and the endpoint/auth used to reach it.
type API struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name,omitempty"`
	Connection string     `json:"connection"` // base URL (api endpoint mode)
	Protocol   string     `json:"protocol"`   // provider transport: openai, koboldcpp, openrouter, nanogpt
	Config     *APIConfig `json:"config,omitempty"`
	// UpdatedAt is the RFC3339Nano write token returned by every read.
	UpdatedAt string `json:"updated_at,omitempty"`
	// ExpectedUpdatedAt is request-only: the token the caller last read. A
	// non-empty value makes the write conditional.
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
}

// Connection is one downstream configuration building on an API row.
// The base URL always comes from the parent api row — connections never
// override it. Type lives here (not on the API) because one provider
// account can serve chat, image, and text-generation connections at once.
type Connection struct {
	ID       int64             `json:"id"`
	Type     string            `json:"type"` // 'chat' | 'image' | 'multimodal' | 'image_textgen'
	Name     string            `json:"name"`
	Provider string            `json:"provider,omitempty"` // upstream router/aggregator label
	APIID    int64             `json:"api_id"`
	Config   *ConnectionConfig `json:"config,omitempty"`
	// UpdatedAt is the RFC3339Nano write token returned by every read.
	UpdatedAt string `json:"updated_at,omitempty"`
	// ExpectedUpdatedAt is request-only: the token the caller last read. A
	// non-empty value makes the write conditional.
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
}

// APIConfig is the JSON blob on api.config.
type APIConfig struct {
	// Endpoint controls how the provider account is reached: static
	// base URL, requesting client IP + port, or fixed host/IP + port.
	Endpoint EndpointConfig `json:"endpoint,omitempty"`
	// SecretName references secret.name for the API key (never store
	// keys inline). Optional for local/no-auth endpoints.
	SecretName string `json:"secret_name,omitempty"`
	// AuthScheme selects how the key is attached (nil-safe accessor
	// AuthScheme(); "bearer" is the default):
	//   "bearer"    Authorization: Bearer <secret>
	//   "x-api-key" X-Api-Key header (Anthropic-style)
	//   "none"      no auth header (local llama.cpp / LM Studio / ...)
	AuthSchemeField string `json:"auth_scheme,omitempty"`
	// Headers are merged into every request (e.g. org/tenant ids).
	Headers map[string]string `json:"headers,omitempty"`
	// MaxConcurrency is the absolute concurrent-call cap for this API
	// row, across all its connections and operation types. 0 = default.
	MaxConcurrency int `json:"max_concurrency,omitempty"`
}

// AuthScheme is a nil-safe accessor: "" means default ("bearer").
func (a *APIConfig) AuthScheme() string {
	if a == nil {
		return "bearer"
	}
	s := strings.TrimSpace(a.AuthSchemeField)
	if s == "" {
		return "bearer"
	}
	return s
}

// EndpointConfig chooses how a connection reaches its provider.
type EndpointConfig struct {
	Mode   string               `json:"mode,omitempty"`   // api | client | fixed | bridge
	Scheme string               `json:"scheme,omitempty"` // http | https
	Host   string               `json:"host,omitempty"`   // fixed mode only
	Port   int                  `json:"port,omitempty"`
	Client ClientEndpointConfig `json:"client,omitempty"`
}

// ClientEndpointConfig controls client-IP resolution for local models.
type ClientEndpointConfig struct {
	Source     string `json:"source,omitempty"` // auto | proxy | remote | hint
	TrustProxy bool   `json:"trust_proxy,omitempty"`
	UseWebRTC  bool   `json:"use_webrtc,omitempty"`
}

// ConnectionConfig is the JSON blob on connections.config: the
// *definitional layer* on the defined api row — everything the caller
// has chosen for this downstream setup, merged onto the api at
// resolve time.
//
// Extension convention: promote a knob out of Params into a typed
// field (with a json tag) once it becomes load-bearing; anything not
// yet typed rides in Params and is passed through to the provider
// request body verbatim. The whole blob round-trips through JSON on
// update, so unknown keys survive edits.
type ConnectionConfig struct {
	// Model is the provider model id (e.g. "gpt-4o-mini").
	Model string `json:"model,omitempty"`

	// ProviderConfig carries provider-specific options (for example the
	// KoboldCpp prompt template and native generation knobs). Provider
	// adapters own its shape.
	ProviderConfig json.RawMessage `json:"provider_config,omitempty"`

	// Multimodal lists capabilities for type='multimodal' connections.
	Multimodal MultimodalCapabilities `json:"multimodal,omitempty"`

	// ImageTextgenPre/Post are model-specific instructions for the text
	// connection that generates image prompts for this image model.
	ImageTextgenPre  string `json:"image_textgen_pre,omitempty"`
	ImageTextgenPost string `json:"image_textgen_post,omitempty"`
	// ImageFocusInstructions overrides the per-focus reference text for this
	// image model (free|blank|env|user|npc|active). Present keys win; missing
	// keys inherit the profile/shipped map.
	ImageFocusInstructions map[string]string `json:"image_focus_instructions,omitempty"`
	// Image generation model variables.
	ImageWidth    int     `json:"image_width,omitempty"`
	ImageHeight   int     `json:"image_height,omitempty"`
	ImageSteps    int     `json:"image_steps,omitempty"`
	ImageCFG      float64 `json:"image_cfg,omitempty"`
	ImagePrompt   string  `json:"image_prompt,omitempty"`
	ImageNegative string  `json:"image_negativeprompt,omitempty"`

	// Tokenizer overrides the token counter for this connection
	// directly. A known BPE name ("cl100k_base", "o200k_base",
	// "p50k_base", "r40k_base") counts exactly; any other non-empty
	// value (e.g. "rune", "llama3", "chars") falls back to rune
	// counting. Empty = infer from Model, then default cl100k_base.
	// Consumed by tokenizer.ForConnection via ResolvedConnection.Tokenizer.
	Tokenizer string `json:"tokenizer,omitempty"`

	// Params is the extension valve: arbitrary key/values merged
	// into the provider request body (Params wins). The chat system
	// and image pipeline each own a section under SectionChat /
	// SectionImage.
	Params map[string]any `json:"params,omitempty"`

	// ExtraHeader merges into request headers, overriding the api
	// row's headers per key.
	ExtraHeader map[string]string `json:"extra_header,omitempty"`
	// MaxConcurrency caps concurrent calls on this connection. Effective
	// limit is min(api limit, this). 0 = default.
	MaxConcurrency int `json:"max_concurrency,omitempty"`

	// PartySpecialized selects the short party payload for calls on this
	// connection. Enabled on the universe connection is the deliberate
	// cache-breaking choice; a different connection uses the short format
	// automatically.
	PartySpecialized *PartySpecializedConfig `json:"party_specialized,omitempty"`

	// Scroll owns the budget and cache lifecycle for this connection. Nil
	// means "use the shipped connection.scroll block"; there is no profile
	// budget fallback.
	Scroll *defaults.ConnectionScroll `json:"scroll,omitempty"`

	// ProviderSticky hard-pins the aggregate-router provider selector
	// (Connection.Provider): no cross-provider fallback. False keeps the
	// selector as a soft preference.
	ProviderSticky bool `json:"provider_sticky,omitempty"`
}

// PartySpecializedConfig is the connection-level party specialization
// window. The max defaults to the connection context_size when zero.
type PartySpecializedConfig struct {
	Enabled   bool `json:"enabled"`
	MinWindow int  `json:"min_window,omitempty"`
	MaxWindow int  `json:"max_window,omitempty"`
}

// Params section keys: the chat system and image pipeline each own a
// JSON object under these keys inside ConnectionConfig.Params. Their
// internal shape is defined by those systems, not here — storage only
// verifies the section is a JSON object.
const (
	SectionChat  = "chat"
	SectionImage = "image"
)

// ChatOptions are the common knobs for OpenAI-compatible chat
// completion endpoints (OpenAI itself, llama.cpp's /v1, vllm, LM
// Studio, Ollama's OpenAI shim, ...). Zero values are omitted from
// the request body so provider defaults apply.
//
// NOTE: reference shape only — NOT a field of ConnectionConfig. The
// chat system (Scroll/payload builder) owns this object; it rides in
// Params[SectionChat] and is typed/consumed when that system lands.
type ChatOptions struct {
	Temperature float64 `json:"temperature,omitempty"` // 0..2
	TopP        float64 `json:"top_p,omitempty"`       // 0..1 (nucleus sampling)
	TopK        int     `json:"top_k,omitempty"`       // 0 = provider default
	MinP        float64 `json:"min_p,omitempty"`       // 0..1 (min-p sampling)
	TopA        float64 `json:"top_a,omitempty"`       // 0..1 (top-a sampling)

	// RepetitionPenalty discourages repeated tokens (local-server
	// spelling; OpenAI-family uses frequency/presence instead). 1 = off.
	RepetitionPenalty float64 `json:"repetition_penalty,omitempty"` // 0..2, typ. 1.0..1.3

	// ContextSize is the model's usable context window in tokens;
	// 0 = unlimited / provider-advertised default. This is the Scroll's
	// max context window (MCW) when the chat has no context override.
	ContextSize int `json:"context_size,omitempty"` // 0 = unlimited

	// MaxTokens caps completion tokens (classic OpenAI name).
	MaxTokens int `json:"max_tokens,omitempty"`
	// MaxCompletionTokens is the o1-and-later name for the same cap;
	// set whichever the endpoint accepts, not both.
	MaxCompletionTokens int `json:"max_completion_tokens,omitempty"`

	Stop             []string `json:"stop,omitempty"`
	FrequencyPenalty float64  `json:"frequency_penalty,omitempty"` // -2..2
	PresencePenalty  float64  `json:"presence_penalty,omitempty"`  // -2..2
	Seed             *int64   `json:"seed,omitempty"`

	// Stream selects SSE streaming for this connection's requests.
	Stream bool `json:"stream,omitempty"`

	// ReasoningEffort is the reasoning knob (none|minimal|low|medium|
	// high|xhigh|max, OpenAI-style; o1/o3/gpt-5 family). Empty =
	// provider default.
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
	// ReasoningMinTokens / ReasoningMaxTokens are provider-specific
	// reasoning budget hints. 0 = unset; when both are set, min <= max.
	ReasoningMinTokens int `json:"reasoning_min_tokens,omitempty"`
	ReasoningMaxTokens int `json:"reasoning_max_tokens,omitempty"`
	// RequestReasoning asks the provider to emit reasoning alongside
	// the answer (Anthropic-style "thinking" enable). Whether it has
	// any effect depends on the endpoint.
	RequestReasoning bool `json:"request_reasoning,omitempty"`

	// TimeoutSecs caps each request; 0 = transport default.
	TimeoutSecs int `json:"timeout_secs,omitempty"`

	// Path is appended to the base URL for requests, e.g.
	// "/chat/completions" or "/v1/chat/completions". Empty =
	// provider default (derived from the api row's provider key).
	Path string `json:"path,omitempty"`

	// PromptCacheKey / PreviousResponseID are derived per ScrollCache
	// entry, never connection params. Providers that do not support them
	// ignore the fields.
	PromptCacheKey     string `json:"prompt_cache_key,omitempty"`
	PreviousResponseID string `json:"previous_response_id,omitempty"`

	// RequestJSON is a raw JSON request-body fragment the caller
	// supplies verbatim. It is merged last (wins over typed fields),
	// for anything the typed knobs above don't cover yet.
	RequestJSON json.RawMessage `json:"request_json,omitempty"`
}

// Validate rejects values no OpenAI-compatible endpoint will accept.
// Deliberately soft: unknown providers vary, so only obvious garbage
// errors out; exotic-but-valid setups pass untouched.
func (c *ChatOptions) Validate() error {
	if c == nil {
		return nil
	}
	if c.Temperature < 0 || c.Temperature > 2 {
		return fmt.Errorf("%w: chat.temperature %v out of range 0..2", apperr.ErrValidation, c.Temperature)
	}
	if c.TopP < 0 || c.TopP > 1 {
		return fmt.Errorf("%w: chat.top_p %v out of range 0..1", apperr.ErrValidation, c.TopP)
	}
	if c.MinP < 0 || c.MinP > 1 {
		return fmt.Errorf("%w: chat.min_p %v out of range 0..1", apperr.ErrValidation, c.MinP)
	}
	if c.TopA < 0 || c.TopA > 1 {
		return fmt.Errorf("%w: chat.top_a %v out of range 0..1", apperr.ErrValidation, c.TopA)
	}
	if c.TopK < 0 {
		return fmt.Errorf("%w: chat.top_k %d negative", apperr.ErrValidation, c.TopK)
	}
	if c.RepetitionPenalty < 0 || c.RepetitionPenalty > 2 {
		return fmt.Errorf("%w: chat.repetition_penalty %v out of range 0..2", apperr.ErrValidation, c.RepetitionPenalty)
	}
	if c.ContextSize < 0 {
		return fmt.Errorf("%w: chat.context_size %d negative", apperr.ErrValidation, c.ContextSize)
	}
	if c.MaxTokens < 0 {
		return fmt.Errorf("%w: chat.max_tokens %d negative", apperr.ErrValidation, c.MaxTokens)
	}
	if c.MaxCompletionTokens < 0 {
		return fmt.Errorf("%w: chat.max_completion_tokens %d negative", apperr.ErrValidation, c.MaxCompletionTokens)
	}
	if c.FrequencyPenalty < -2 || c.FrequencyPenalty > 2 {
		return fmt.Errorf("%w: chat.frequency_penalty %v out of range -2..2", apperr.ErrValidation, c.FrequencyPenalty)
	}
	if c.PresencePenalty < -2 || c.PresencePenalty > 2 {
		return fmt.Errorf("%w: chat.presence_penalty %v out of range -2..2", apperr.ErrValidation, c.PresencePenalty)
	}
	switch c.ReasoningEffort {
	case "", "none", "minimal", "low", "medium", "high", "xhigh", "max":
	default:
		return fmt.Errorf("%w: chat.reasoning_effort %q must be none|minimal|low|medium|high|xhigh|max", apperr.ErrValidation, c.ReasoningEffort)
	}
	if c.ReasoningMinTokens < 0 || c.ReasoningMaxTokens < 0 {
		return fmt.Errorf("%w: chat reasoning token bounds must be >= 0", apperr.ErrValidation)
	}
	if c.ReasoningMinTokens > 0 && c.ReasoningMaxTokens > 0 && c.ReasoningMinTokens > c.ReasoningMaxTokens {
		return fmt.Errorf("%w: chat.reasoning_min_tokens must be <= chat.reasoning_max_tokens", apperr.ErrValidation)
	}
	if c.TimeoutSecs < 0 {
		return fmt.Errorf("%w: chat.timeout_secs %d negative", apperr.ErrValidation, c.TimeoutSecs)
	}
	if c.Path != "" && !strings.HasPrefix(c.Path, "/") {
		return fmt.Errorf("%w: chat.path %q must start with /", apperr.ErrValidation, c.Path)
	}
	if len(c.RequestJSON) > 0 {
		var probe any
		if err := json.Unmarshal(c.RequestJSON, &probe); err != nil {
			return fmt.Errorf("%w: chat.request_json invalid JSON: %v", apperr.ErrValidation, err)
		}
	}
	return nil
}

// ChatOptionsFromParams decodes the ChatOptions stored under
// params[SectionChat]. Streaming defaults to true because chat connections
// stream unless the section explicitly disables it; an absent section means
// every other field is the provider default.
func ChatOptionsFromParams(params map[string]any) ChatOptions {
	opts := ChatOptions{Stream: true}
	raw, ok := params[SectionChat]
	if !ok || raw == nil {
		return opts
	}
	body, err := json.Marshal(raw)
	if err != nil {
		return opts
	}
	if err := json.Unmarshal(body, &opts); err != nil {
		return ChatOptions{Stream: true}
	}
	return opts
}

// ChatOptions returns the connection's stored chat options. One parser feeds
// chat, guided generation, and context readers, so a connection's cap,
// sampling, timeout, and request overrides cannot drift between call sites.
func (rc ResolvedConnection) ChatOptions() ChatOptions {
	return ChatOptionsFromParams(rc.Params)
}

// OutputCap is the configured completion-token ceiling: the larger of the
// classic max_tokens and the newer max_completion_tokens spelling. 0 means the
// provider owns the limit. Guided fit/preview and the Kobold max_length mapping
// all read this one value.
func (c ChatOptions) OutputCap() int {
	if c.MaxCompletionTokens > c.MaxTokens {
		return c.MaxCompletionTokens
	}
	return c.MaxTokens
}

// CacheIdentity is the provider cache identity: base URL, secret account, and
// model joined by NUL. Connection row ids do not matter. The caller resolves
// the account (only the secrets owner can); party/short-format callers append
// their own suffix to the result.
func (rc ResolvedConnection) CacheIdentity(secretAccount string) string {
	return rc.Connection + "\x00" + secretAccount + "\x00" + rc.Model
}

// CacheVariant hashes the connection options that can change the provider's
// cached prefix. Sampling, decoding, and limit knobs are deliberately excluded:
// they change the request but not the prefix the provider caches. Raw JSON
// fragments are canonicalized first, so whitespace-only edits do not split a
// cache group.
func (rc ResolvedConnection) CacheVariant(opts ChatOptions) string {
	h := sha256.New()
	field := func(name, value string) {
		h.Write([]byte(name))
		h.Write([]byte{0})
		h.Write([]byte(value))
		h.Write([]byte{0})
	}
	field("reasoning_effort", opts.ReasoningEffort)
	field("reasoning_min_tokens", strconv.Itoa(opts.ReasoningMinTokens))
	field("reasoning_max_tokens", strconv.Itoa(opts.ReasoningMaxTokens))
	field("request_reasoning", strconv.FormatBool(opts.RequestReasoning))
	field("upstream_provider", rc.UpstreamProvider)
	field("provider_sticky", strconv.FormatBool(rc.ProviderSticky))
	field("request_json", canonicalJSON(opts.RequestJSON))
	field("provider_config", canonicalJSON(rc.ProviderConfig))
	return hex.EncodeToString(h.Sum(nil)[:16])
}

// CacheKey is the full provider cache key: base identity plus the variant that
// covers reasoning and router/body options. Two connections with the same base
// identity but different variants must never share a cache entry.
func (rc ResolvedConnection) CacheKey(secretAccount string, opts ChatOptions) string {
	return rc.CacheIdentity(secretAccount) + "\x00" + rc.CacheVariant(opts)
}

// CacheVariant is the package-level form of ResolvedConnection.CacheVariant.
func CacheVariant(rc ResolvedConnection, opts ChatOptions) string {
	return rc.CacheVariant(opts)
}

// CacheKey is the package-level form of ResolvedConnection.CacheKey.
func CacheKey(rc ResolvedConnection, secretAccount string, opts ChatOptions) string {
	return rc.CacheKey(secretAccount, opts)
}

// canonicalJSON rewrites a raw JSON fragment into a stable form (sorted object
// keys, preserved number spelling). Invalid fragments fall back to their
// trimmed bytes; validation rejects those before they reach a cache key.
func canonicalJSON(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return ""
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var value any
	if err := dec.Decode(&value); err != nil {
		return string(trimmed)
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return string(trimmed)
	}
	out, err := json.Marshal(value)
	if err != nil {
		return string(trimmed)
	}
	return string(out)
}

// MultimodalCapabilities names what a multimodal model supports.
type MultimodalCapabilities struct {
	Image         bool `json:"image,omitempty"`
	AudioGenerate bool `json:"audio_generate,omitempty"`
	AudioStream   bool `json:"audio_stream,omitempty"`
	Documents     bool `json:"documents,omitempty"`
}

// ImageOptions are the knobs for image-type connections (spec §7:
// image prompts run on their own per-universe/per-chat connections).
// Zero values are omitted; the typed prompt fields below are what the
// payload builder stitches — the user-facing "prefix/negative/scene"
// layering belongs to the template engine, which composes them into
// Prompt before send.
//
// NOTE: like ChatOptions, this is the reference shape for the
// Params[SectionImage] JSON object. The image system owns that section
// now: it consumes Path/TimeoutSecs/RequestJSON, while prompt text,
// negatives, size, steps, and CFG live on the image target connection
// and per-chat image settings. The remaining fields are reserved for
// provider-specific adapters.
type ImageOptions struct {
	// Path is appended to the base URL (e.g. "/images/generations").
	Path string `json:"path,omitempty"`
	// Provider names an explicit image driver (params.image.provider).
	// Empty selects the mode default (openai for two-step, native for
	// multimodal connections).
	Provider string `json:"provider,omitempty"`
	// TimeoutSecs caps each request; 0 = transport default.
	TimeoutSecs int `json:"timeout_secs,omitempty"`
	// RequestJSON is a raw JSON body fragment, merged last (wins).
	RequestJSON json.RawMessage `json:"request_json,omitempty"`
}

// Validate rejects obviously broken image options; soft like ChatOptions.
func (i *ImageOptions) Validate() error {
	if i == nil {
		return nil
	}
	if i.Path != "" && !strings.HasPrefix(i.Path, "/") {
		return fmt.Errorf("%w: image.path %q must start with /", apperr.ErrValidation, i.Path)
	}
	if i.TimeoutSecs < 0 {
		return fmt.Errorf("%w: image.timeout_secs %d negative", apperr.ErrValidation, i.TimeoutSecs)
	}
	if len(i.RequestJSON) > 0 {
		var probe any
		if err := json.Unmarshal(i.RequestJSON, &probe); err != nil {
			return fmt.Errorf("%w: image.request_json invalid JSON: %v", apperr.ErrValidation, err)
		}
	}
	return nil
}

// ImageOptionsFromParams decodes the ImageOptions stored under
// params[SectionImage]. An absent or malformed section falls back to the
// provider defaults so image generation still runs.
func ImageOptionsFromParams(params map[string]any) ImageOptions {
	var opts ImageOptions
	raw, ok := params[SectionImage]
	if !ok || raw == nil {
		return opts
	}
	body, err := json.Marshal(raw)
	if err != nil {
		return opts
	}
	if err := json.Unmarshal(body, &opts); err != nil {
		return ImageOptions{}
	}
	return opts
}

// ImageOptions returns the connection's stored image options. One parser feeds
// driver selection and request overrides, so the image pipeline cannot drift
// from the validated shape.
func (rc ResolvedConnection) ImageOptions() ImageOptions {
	return ImageOptionsFromParams(rc.Params)
}

// ResolvedConnection is a connection with inheritance applied: the
// definitional layer (model, params, tokenizer) merged onto the
// defined api (base URL, auth, headers). The transport (in this
// package) dials this; the chat system consumes
// Params[SectionChat] / Params[SectionImage] and owns their shape.
type ResolvedConnection struct {
	ID       int64  `json:"id"`
	Type     string `json:"type"`
	Name     string `json:"name"`
	Provider string `json:"provider,omitempty"` // account label (API row name)
	// UpstreamProvider is the optional aggregate-router provider selector
	// (OpenRouter/NanoGPT provider slug). Empty = auto routing.
	UpstreamProvider string `json:"upstream_provider,omitempty"`
	ProviderSticky   bool   `json:"provider_sticky,omitempty"`
	APIID            int64  `json:"api_id"`
	API              string `json:"api"` // provider key
	// EffectiveProvider names the preset whose paths were applied when a
	// generic openai row points at a known provider URL. Empty when the
	// stored protocol already is the preset.
	EffectiveProvider string `json:"effective_provider,omitempty"`
	Connection        string `json:"connection"` // effective base URL
	Model             string `json:"model,omitempty"`
	Tokenizer         string `json:"tokenizer,omitempty"` // direct token-counter override
	// Provider-specific default paths. Explicit params.chat.path /
	// params.image.path still win; empty falls back to these.
	ChatPath   string         `json:"chat_path,omitempty"`
	ModelsPath string         `json:"models_path,omitempty"`
	ImagePath  string         `json:"image_path,omitempty"`
	Params     map[string]any `json:"params,omitempty"`
	// PartySpecialized mirrors the connection-level specialization setting.
	PartySpecialized *PartySpecializedConfig `json:"party_specialized,omitempty"`
	// Scroll mirrors the connection-owned Scroll budget/cache block. Nil
	// leaves the shipped defaults in force.
	Scroll     *defaults.ConnectionScroll `json:"scroll,omitempty"`
	SecretName string                     `json:"secret_name,omitempty"`
	AuthScheme string                     `json:"auth_scheme,omitempty"` // "bearer" (default) | "x-api-key" | "none"
	Headers    map[string]string          `json:"headers,omitempty"`
	// EndpointMode is api|client|fixed; EndpointSource reports the
	// selected client address source when mode=client.
	EndpointMode   string          `json:"endpoint_mode,omitempty"`
	EndpointSource string          `json:"endpoint_source,omitempty"`
	ClientIP       string          `json:"client_ip,omitempty"`
	ProviderConfig json.RawMessage `json:"provider_config,omitempty"`
}

// IsChatConnectionType reports whether a connection can carry chat text.
// image_textgen is a textgen-only image stage, not a chat connection.
func IsChatConnectionType(t string) bool { return t == "chat" || t == "multimodal" }

// IsImageConnectionType reports whether a connection can be an image target.
func IsImageConnectionType(t string) bool { return t == "image" || t == "multimodal" }

// IsNativeImageConnection reports whether the connection generates the image
// in the same call as text (a multimodal connection with image capability).
func IsNativeImageConnection(conn Connection) bool {
	return conn.Type == "multimodal" && conn.Config != nil && conn.Config.Multimodal.Image
}

// Validate the type field shared by both rows.
func validType(t string) bool {
	return IsChatConnectionType(t) || IsImageConnectionType(t) || t == "image_textgen"
}

// Validate auth scheme values (see APIConfig.AuthScheme).
func validAuthScheme(s string) bool {
	switch s {
	case "", "bearer", "x-api-key", "none":
		return true
	}
	return false
}

// validateParamsSection checks that params[section] (if present) is a
// JSON object. A stringified section ("{\"temperature\":0.7}") is rejected:
// the readers unmarshal the section straight into a typed option struct, so a
// string would otherwise be dropped silently at generation time.
func validateParamsSection(params map[string]any, section string) error {
	if params == nil {
		return nil
	}
	v, ok := params[section]
	if !ok || v == nil {
		return nil
	}
	if _, ok := v.(map[string]any); !ok {
		return &TypeError{Section: section, Got: fmt.Sprintf("%T", v)}
	}
	return nil
}

// validateSectionOptions marshals one params section and runs the typed
// option validator over it, so an invalid value fails at write time instead of
// at generation time. Shape enforcement still belongs to the consuming system;
// this only covers the shared reference struct.
func validateSectionOptions[T any](params map[string]any, section string, validate func(*T) error) error {
	if params == nil {
		return nil
	}
	raw, ok := params[section].(map[string]any)
	if !ok || raw == nil {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return fmt.Errorf("%w: params.%s: %v", apperr.ErrValidation, section, err)
	}
	var opts T
	if err := json.Unmarshal(b, &opts); err != nil {
		return fmt.Errorf("%w: params.%s: %v", apperr.ErrValidation, section, err)
	}
	return validate(&opts)
}

// TypeError reports a params section that isn't a JSON object.
type TypeError struct {
	Section string
	Got     string
}

func (e *TypeError) Error() string {
	return "api: params." + e.Section + " must be a JSON object, got " + e.Got
}

// Unwrap maps the type error onto the shared validation class so the HTTP
// layer answers 400 instead of 500.
func (e *TypeError) Unwrap() error { return apperr.ErrValidation }

// validateScroll validates the connection-owned budget/cache block. Only
// chat-capable connections consume it, but a copied config must still be
// internally valid on every type.
func validateScroll(s *defaults.ConnectionScroll) error {
	if s == nil {
		return nil
	}
	b := s.Budget
	switch strings.ToLower(strings.TrimSpace(b.Mode)) {
	case "", "simple", "advanced":
	default:
		return fmt.Errorf("%w: scroll.budget.mode %q must be simple or advanced", apperr.ErrValidation, b.Mode)
	}
	switch strings.ToLower(strings.TrimSpace(b.Preset)) {
	case "", "balanced", "traditional":
	default:
		return fmt.Errorf("%w: scroll.budget.preset %q must be balanced or traditional", apperr.ErrValidation, b.Preset)
	}
	if b.RebuildTurns < 0 || b.RebuildTurns > 256 {
		return fmt.Errorf("%w: scroll.budget.rebuild_turns %d out of range 0..256", apperr.ErrValidation, b.RebuildTurns)
	}
	if b.CurrentTurnTokens < 0 || b.CurrentTurnPercent < 0 {
		return fmt.Errorf("%w: scroll.budget current-turn reserves must be >= 0", apperr.ErrValidation)
	}
	if b.RecentRounds < 0 || b.RecentRounds > 256 {
		return fmt.Errorf("%w: scroll.budget.recent_rounds %d out of range 0..256", apperr.ErrValidation, b.RecentRounds)
	}
	if b.RampMin < 0 || b.RampMax < 0 {
		return fmt.Errorf("%w: scroll.budget ramp bounds must be >= 0", apperr.ErrValidation)
	}
	if b.RampMin > 0 && b.RampMax > 0 && b.RampMax < b.RampMin {
		return fmt.Errorf("%w: scroll.budget.ramp_max %d is below ramp_min %d", apperr.ErrValidation, b.RampMax, b.RampMin)
	}
	for name, share := range map[string]*float64{
		"verbatim": b.Shares.Verbatim, "compression": b.Shares.Compression,
		"reserved": b.Shares.Reserved, "summary": b.Shares.Summary,
	} {
		if share != nil && (*share < 0 || *share > 1) {
			return fmt.Errorf("%w: scroll.budget.shares.%s %v out of range 0..1", apperr.ErrValidation, name, *share)
		}
	}
	if strings.EqualFold(strings.TrimSpace(b.Mode), "advanced") {
		if b.Shares.Reserved == nil || b.Shares.Verbatim == nil || b.Shares.Compression == nil {
			return fmt.Errorf("%w: scroll.budget advanced requires reserved, verbatim, and compression shares", apperr.ErrValidation)
		}
		sum := *b.Shares.Reserved + *b.Shares.Verbatim + *b.Shares.Compression
		if sum > 1 {
			return fmt.Errorf("%w: scroll.budget advanced shares sum to %v, must be <= 1", apperr.ErrValidation, sum)
		}
	}
	if s.Cache.TTLSecs < 0 || s.Cache.DeathSecs < 0 {
		return fmt.Errorf("%w: scroll.cache TTLs must be >= 0", apperr.ErrValidation)
	}
	for name, mode := range map[string]string{
		"previous_response_id": s.Cache.PreviousResponseID,
		"prompt_cache_key":     s.Cache.PromptCacheKey,
	} {
		switch strings.ToLower(strings.TrimSpace(mode)) {
		case "", "auto", "on", "off":
		default:
			return fmt.Errorf("%w: scroll.cache.%s %q must be auto|on|off", apperr.ErrValidation, name, mode)
		}
	}
	return nil
}

// validateConfig dispatches per connection type. The chat/image option sets
// live in Params as JSON objects under the SectionChat / SectionImage keys;
// this rejects non-object sections and runs the shared ChatOptions/ImageOptions
// validators, so obvious garbage fails at write time. Provider-specific
// consumer behavior still belongs to those systems.
func validateConfig(connType string, cfg *ConnectionConfig) error {
	if cfg == nil {
		return nil
	}
	if cfg.PartySpecialized != nil {
		p := cfg.PartySpecialized
		if p.MinWindow < 0 || p.MaxWindow < 0 {
			return fmt.Errorf("%w: party_specialized windows must be >= 0", apperr.ErrValidation)
		}
		if p.MaxWindow > 0 && p.MinWindow > p.MaxWindow {
			return fmt.Errorf("%w: party_specialized.min_window %d exceeds max_window %d",
				apperr.ErrValidation, p.MinWindow, p.MaxWindow)
		}
	}
	if err := validateScroll(cfg.Scroll); err != nil {
		return err
	}
	switch connType {
	case "chat", "image_textgen":
		if err := validateParamsSection(cfg.Params, SectionChat); err != nil {
			return err
		}
		return validateSectionOptions(cfg.Params, SectionChat, (*ChatOptions).Validate)
	case "multimodal":
		if err := validateParamsSection(cfg.Params, SectionChat); err != nil {
			return err
		}
		if err := validateSectionOptions(cfg.Params, SectionChat, (*ChatOptions).Validate); err != nil {
			return err
		}
		if err := validateParamsSection(cfg.Params, SectionImage); err != nil {
			return err
		}
		return validateSectionOptions(cfg.Params, SectionImage, (*ImageOptions).Validate)
	case "image":
		if err := validateParamsSection(cfg.Params, SectionImage); err != nil {
			return err
		}
		return validateSectionOptions(cfg.Params, SectionImage, (*ImageOptions).Validate)
	}
	return nil
}
