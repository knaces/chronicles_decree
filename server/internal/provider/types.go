// Package provider owns API rows, connection rows, validation, CAS CRUD,
// secret reference guards, typed options, provider identity keys, connection
// snapshots, effective concurrency, and provider health/listing helpers.
package provider

import (
	"encoding/json"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/tokenizer"
)

// ProviderConfig is the JSON shape stored in connection.provider_config_json:
// aggregate-router routing fields and sticky provider selection.
type ProviderConfig struct {
	Allow          []string `json:"allow,omitempty"`
	Order          []string `json:"order,omitempty"`
	Fallback       []string `json:"fallback,omitempty"`
	AllowFallbacks *bool    `json:"allow_fallbacks,omitempty"`
	Sticky         bool     `json:"sticky,omitempty"`
}

// PartyConfig is the strict typed connection party behavior block.
type PartyConfig struct {
	Specialize bool `json:"specialize,omitempty"`
	MaxWindow  int  `json:"max_window,omitempty"`
}

// RoutingMap returns the canonical provider routing object used for body
// injection and provider identity. Empty when no routing setting is present.
func (c ProviderConfig) RoutingMap() map[string]any {
	out := map[string]any{}
	if len(c.Allow) > 0 {
		out["allow"] = append([]string(nil), c.Allow...)
	}
	if len(c.Order) > 0 {
		out["order"] = append([]string(nil), c.Order...)
	}
	if len(c.Fallback) > 0 {
		out["fallback"] = append([]string(nil), c.Fallback...)
	}
	if c.AllowFallbacks != nil {
		out["allow_fallbacks"] = *c.AllowFallbacks
	}
	if c.Sticky {
		out["sticky"] = true
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// ChatOptions is the strict typed option schema for chat connections.
type ChatOptions struct {
	Temperature         *float64       `json:"temperature,omitempty"`
	TopP                *float64       `json:"top_p,omitempty"`
	TopK                *int           `json:"top_k,omitempty"`
	MaxTokens           *int           `json:"max_tokens,omitempty"`
	MaxCompletionTokens *int           `json:"max_completion_tokens,omitempty"`
	FrequencyPenalty    *float64       `json:"frequency_penalty,omitempty"`
	PresencePenalty     *float64       `json:"presence_penalty,omitempty"`
	Seed                *int64         `json:"seed,omitempty"`
	Stop                []string       `json:"stop,omitempty"`
	Reasoning           *string        `json:"reasoning,omitempty"`
	ReasoningEffort     *string        `json:"reasoning_effort,omitempty"`
	Thinking            *bool          `json:"thinking,omitempty"`
	IncludeReasoning    *bool          `json:"include_reasoning,omitempty"`
	ExtraParams         map[string]any `json:"extra_params,omitempty"`
}

// ImageOptions is the strict typed option schema for image connections.
type ImageOptions struct {
	Size           *string        `json:"size,omitempty"`
	Width          *int           `json:"width,omitempty"`
	Height         *int           `json:"height,omitempty"`
	Steps          *int           `json:"steps,omitempty"`
	CFG            *float64       `json:"cfg,omitempty"`
	NegativePrompt *string        `json:"negative_prompt,omitempty"`
	Seed           *int64         `json:"seed,omitempty"`
	N              *int           `json:"n,omitempty"`
	Quality        *string        `json:"quality,omitempty"`
	Style          *string        `json:"style,omitempty"`
	ResponseFormat *string        `json:"response_format,omitempty"`
	ExtraParams    map[string]any `json:"extra_params,omitempty"`
}

// CacheHints is the connection cache hint override block.
type CacheHints struct {
	TTLSeconds         *int64 `json:"ttl_seconds,omitempty"`
	DeathSeconds       *int64 `json:"death_seconds,omitempty"`
	PreviousResponseID string `json:"previous_response_id,omitempty"` // auto|on|off
	PromptCacheKey     string `json:"prompt_cache_key,omitempty"`     // auto|on|off
}

// API is one provider account row (api_config).
type API struct {
	ID             string            `json:"id"`
	Protocol       string            `json:"protocol"`
	BaseURL        string            `json:"base_url"`
	EndpointMode   string            `json:"endpoint_mode"`
	FixedHost      string            `json:"fixed_host"`
	FixedPort      int               `json:"fixed_port"`
	AuthMode       string            `json:"auth_mode"`
	AuthHeader     string            `json:"auth_header"`
	SecretName     string            `json:"secret_name"`
	ExtraHeaders   map[string]string `json:"extra_headers"`
	MaxConcurrency int               `json:"max_concurrency"`
	CreatedAt      int64             `json:"created_at"`
	UpdatedAt      int64             `json:"updated_at"`
	Revision       int64             `json:"revision"`
}

// Connection is one connection row.
type Connection struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Type           string            `json:"type"`
	APIID          string            `json:"api_id"`
	Model          string            `json:"model"`
	Tokenizer      string            `json:"tokenizer"`
	ContextSize    int               `json:"context_size"`
	Options        any               `json:"options"`
	ProviderConfig ProviderConfig    `json:"provider_config"`
	ExtraHeaders   map[string]string `json:"extra_headers"`
	MaxConcurrency int               `json:"max_concurrency"`
	Scroll         map[string]any    `json:"scroll"`
	CacheHints     CacheHints        `json:"cache_hints"`
	Party          map[string]any    `json:"party"`
	CreatedAt      int64             `json:"created_at"`
	UpdatedAt      int64             `json:"updated_at"`
	Revision       int64             `json:"revision"`
}

// ConnectionSnapshot is the resolved runtime view of a connection. It never
// carries secret plaintext.
type ConnectionSnapshot struct {
	ID                  string
	Type                string
	Model               string
	ProviderIdentityKey string
	Protocol            string
	APIID               string
	Endpoint            api.Endpoint
	SecretName          string
	SecretAccount       string
	ContextSize         int
	TokenizerName       string
	Counter             tokenizer.Counter
	Options             map[string]any
	ProviderConfig      ProviderConfig
	ExtraHeaders        map[string]string
	Scroll              map[string]any
	CacheHints          CacheHints
	Party               map[string]any
	MaxConcurrency      int
}

// APIInput is the create-API input.
type APIInput struct {
	Protocol       string            `json:"protocol"`
	BaseURL        string            `json:"base_url"`
	EndpointMode   string            `json:"endpoint_mode"`
	FixedHost      string            `json:"fixed_host"`
	FixedPort      int               `json:"fixed_port"`
	AuthMode       string            `json:"auth_mode"`
	AuthHeader     string            `json:"auth_header"`
	SecretName     string            `json:"secret_name"`
	ExtraHeaders   map[string]string `json:"extra_headers"`
	MaxConcurrency int               `json:"max_concurrency"`
}

// APIPatch is the partial API update input. Nil fields are unchanged.
type APIPatch struct {
	Protocol       *string
	BaseURL        *string
	EndpointMode   *string
	FixedHost      *string
	FixedPort      *int
	AuthMode       *string
	AuthHeader     *string
	SecretName     *string
	ExtraHeaders   map[string]string
	MaxConcurrency *int
}

// ConnectionInput is the create-connection input. Raw JSON fields are strict
// envelope-decoded by the manager.
type ConnectionInput struct {
	Name           string
	Type           string
	APIID          string
	Model          string
	Tokenizer      string
	ContextSize    int
	Options        json.RawMessage
	ProviderConfig json.RawMessage
	ExtraHeaders   map[string]string
	MaxConcurrency int
	Scroll         json.RawMessage
	CacheHints     json.RawMessage
	Party          json.RawMessage
}

// ConnectionPatch is the partial connection update input. Nil pointers and
// empty raw fields are unchanged; a raw field of "null" clears the object.
type ConnectionPatch struct {
	Name           *string
	Type           *string
	APIID          *string
	Model          *string
	Tokenizer      *string
	ContextSize    *int
	Options        json.RawMessage
	ProviderConfig json.RawMessage
	ExtraHeaders   map[string]string
	MaxConcurrency *int
	Scroll         json.RawMessage
	CacheHints     json.RawMessage
	Party          json.RawMessage
}

// ModelInfo is one enriched model entry returned by ListAPIModels.
type ModelInfo = api.Model

// ModelsResult is the ListAPIModels response payload.
type ModelsResult struct {
	Models   []ModelInfo
	Warnings []string
}

// HealthResult is the TestConnection response payload.
type HealthResult = api.HealthResult
