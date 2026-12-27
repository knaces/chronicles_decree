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
// aggregate-router routing fields and sticky provider selection. Sticky nil
// leaves it to what the router does by itself (api.MapRouting).
type ProviderConfig struct {
	Allow          []string `json:"allow,omitempty"`
	Order          []string `json:"order,omitempty"`
	Fallback       []string `json:"fallback,omitempty"`
	AllowFallbacks *bool    `json:"allow_fallbacks,omitempty"`
	Sticky         *bool    `json:"sticky,omitempty"`
}

// PartyConfig is the strict typed connection party behavior block.
type PartyConfig struct {
	Specialize bool `json:"specialize,omitempty"`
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
	if c.Sticky != nil {
		out["sticky"] = *c.Sticky
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// ChatOptions is the strict typed option schema for chat connections.
type ChatOptions struct {
	Temperature         *float64 `json:"temperature,omitempty"`
	TopP                *float64 `json:"top_p,omitempty"`
	TopK                *int     `json:"top_k,omitempty"`
	MaxTokens           *int     `json:"max_tokens,omitempty"`
	MaxCompletionTokens *int     `json:"max_completion_tokens,omitempty"`
	FrequencyPenalty    *float64 `json:"frequency_penalty,omitempty"`
	PresencePenalty     *float64 `json:"presence_penalty,omitempty"`
	Seed                *int64   `json:"seed,omitempty"`
	Stop                []string `json:"stop,omitempty"`
	MinP                *float64 `json:"min_p,omitempty"`
	TopA                *float64 `json:"top_a,omitempty"`
	RepetitionPenalty   *float64 `json:"repetition_penalty,omitempty"`
	Reasoning           *string  `json:"reasoning,omitempty"`
	ReasoningEffort     *string  `json:"reasoning_effort,omitempty"`
	Thinking            *bool    `json:"thinking,omitempty"`
	IncludeReasoning    *bool    `json:"include_reasoning,omitempty"`
	// PDFInput overrides whether the model takes a PDF file: "on" or "off".
	PDFInput    *string        `json:"pdf_input,omitempty"`
	ExtraParams map[string]any `json:"extra_params,omitempty"`
}

// ImageOptions is the strict typed option schema for image connections.
type ImageOptions struct {
	Size           *string  `json:"size,omitempty"`
	Width          *int     `json:"width,omitempty"`
	Height         *int     `json:"height,omitempty"`
	Steps          *int     `json:"steps,omitempty"`
	CFG            *float64 `json:"cfg,omitempty"`
	NegativePrompt *string  `json:"negative_prompt,omitempty"`
	Seed           *int64   `json:"seed,omitempty"`
	N              *int     `json:"n,omitempty"`
	Quality        *string  `json:"quality,omitempty"`
	Style          *string  `json:"style,omitempty"`
	ResponseFormat *string  `json:"response_format,omitempty"`
	// DailyMax stops pictures nobody asked for by hand once this many were
	// made in a day (0 = no limit). It is never sent.
	DailyMax *int `json:"daily_max,omitempty"`
	// Sampler, Scheduler and Workflow are for programs such as Automatic1111 and
	// ComfyUI. Workflow is a ComfyUI workflow in API format.
	Sampler   *string        `json:"sampler,omitempty"`
	Scheduler *string        `json:"scheduler,omitempty"`
	Workflow  map[string]any `json:"workflow,omitempty"`
	// SendAvatars sends the avatars of the characters a prompt names along as
	// reference pictures. It is never sent itself.
	SendAvatars *bool          `json:"send_avatars,omitempty"`
	ExtraParams map[string]any `json:"extra_params,omitempty"`
}

// SpeechOptions is the strict typed option schema for tts connections.
type SpeechOptions struct {
	Voice          *string        `json:"voice,omitempty"`
	ResponseFormat *string        `json:"response_format,omitempty"`
	Speed          *float64       `json:"speed,omitempty"`
	Instructions   *string        `json:"instructions,omitempty"`
	ExtraParams    map[string]any `json:"extra_params,omitempty"`
}

// API is one provider account row (api_config).
type API struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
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

// Connection is one connection row. ListedContext is the most the provider's
// model list said the model takes when it was picked (0 = not listed).
type Connection struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Type           string            `json:"type"`
	APIID          string            `json:"api_id"`
	Model          string            `json:"model"`
	Tokenizer      string            `json:"tokenizer"`
	ContextSize    int               `json:"context_size"`
	ListedContext  int               `json:"listed_context,omitempty"`
	Options        any               `json:"options"`
	ProviderConfig ProviderConfig    `json:"provider_config"`
	ExtraHeaders   map[string]string `json:"extra_headers"`
	MaxConcurrency int               `json:"max_concurrency"`
	Scroll         map[string]any    `json:"scroll"`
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
	// ModelWindow is the most the model takes (0 = not known).
	ModelWindow    int
	Counter        tokenizer.Counter
	Options        map[string]any
	ProviderConfig ProviderConfig
	ExtraHeaders   map[string]string
	Scroll         map[string]any
	Party          map[string]any
	// MaxConcurrency is the connection's own cap; APIMaxConcurrency is the cap
	// all connections of the API share. 0 is no cap.
	MaxConcurrency    int
	APIMaxConcurrency int
}

// APIInput is the create-API input.
type APIInput struct {
	Name           string            `json:"name"`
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
	Name           *string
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
	ListedContext  int
	Options        json.RawMessage
	ProviderConfig json.RawMessage
	ExtraHeaders   map[string]string
	MaxConcurrency int
	Scroll         json.RawMessage
	Party          json.RawMessage
}

// ConnectionPatch is the partial connection update input. Nil pointers and
// empty raw fields are unchanged; a raw field of "null" clears the object.
// ListedContext left out is kept while the API and model stay, else cleared.
type ConnectionPatch struct {
	Name           *string
	Type           *string
	APIID          *string
	Model          *string
	Tokenizer      *string
	ContextSize    *int
	ListedContext  *int
	Options        json.RawMessage
	ProviderConfig json.RawMessage
	ExtraHeaders   map[string]string
	MaxConcurrency *int
	Scroll         json.RawMessage
	Party          json.RawMessage
}

// ModelInfo is one enriched model entry returned by ListAPIModels.
type ModelInfo = api.Model

// ModelsResult is the ListAPIModels response payload.
type ModelsResult struct {
	Models   []ModelInfo
	Warnings []string
	// PlanPays says that calls of the models a subscription includes are
	// charged to it now. False also when the service did not tell.
	PlanPays bool
}

// HealthResult is the TestConnection response payload.
type HealthResult = api.HealthResult
