package httpapi

import (
	"encoding/json"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/secrets"
	vals "chronicles-decree/server/internal/values"
)

// SecretDTO is the metadata-only secret view. Plaintext is never serialized.
type SecretDTO struct {
	Name      string `json:"name"`
	Account   string `json:"account"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
	Revision  int64  `json:"revision"`
}

// SecretsResponse is GET /secrets.
type SecretsResponse struct {
	Secrets []SecretDTO `json:"secrets"`
}

// SecretResponse is PUT /secrets/{name}.
type SecretResponse struct {
	Secret SecretDTO `json:"secret"`
}

// PutSecretRequest is PUT /secrets/{name}.
type PutSecretRequest struct {
	Value   string `json:"value"`
	Account string `json:"account,omitempty"`
}

func secretDTOFrom(info secrets.SecretInfo) SecretDTO {
	return SecretDTO{
		Name:      info.Name,
		Account:   info.Account,
		CreatedAt: info.CreatedAt,
		UpdatedAt: info.UpdatedAt,
		Revision:  info.Revision,
	}
}

// APIDTO is the api_config response shape.
type APIDTO struct {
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

// APIInput is POST /apis.
type APIInput struct {
	Name           string            `json:"name"`
	Protocol       string            `json:"protocol"`
	BaseURL        string            `json:"base_url"`
	EndpointMode   string            `json:"endpoint_mode"`
	FixedHost      string            `json:"fixed_host,omitempty"`
	FixedPort      int               `json:"fixed_port,omitempty"`
	AuthMode       string            `json:"auth_mode"`
	AuthHeader     string            `json:"auth_header,omitempty"`
	SecretName     string            `json:"secret_name,omitempty"`
	ExtraHeaders   map[string]string `json:"extra_headers,omitempty"`
	MaxConcurrency int               `json:"max_concurrency"`
}

// APIPatchRequest is PATCH /apis/{id}.
type APIPatchRequest struct {
	ExpectedRevision int64             `json:"expected_revision"`
	Name             *string           `json:"name,omitempty"`
	Protocol         *string           `json:"protocol,omitempty"`
	BaseURL          *string           `json:"base_url,omitempty"`
	EndpointMode     *string           `json:"endpoint_mode,omitempty"`
	FixedHost        *string           `json:"fixed_host,omitempty"`
	FixedPort        *int              `json:"fixed_port,omitempty"`
	AuthMode         *string           `json:"auth_mode,omitempty"`
	AuthHeader       *string           `json:"auth_header,omitempty"`
	SecretName       *string           `json:"secret_name,omitempty"`
	ExtraHeaders     map[string]string `json:"extra_headers,omitempty"`
	MaxConcurrency   *int              `json:"max_concurrency,omitempty"`
}

// APIsResponse is GET /apis.
type APIsResponse struct {
	APIs []APIDTO `json:"apis"`
}

// APIResponse is POST /apis, GET /apis/{id}, PATCH /apis/{id}.
type APIResponse struct {
	API APIDTO `json:"api"`
}

// DeleteRequest is DELETE /apis/{id} and DELETE /connections/{id}.
type DeleteRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
}

// ConnectionDuplicateRequest is POST /connections/{id}/duplicate.
type ConnectionDuplicateRequest struct {
	Name string `json:"name,omitempty"`
}

// ConnectionUsesResponse is GET /connections/{id}/uses and POST
// /connections/{id}/replace: what names the connection, or named it before.
type ConnectionUsesResponse struct {
	// Defaults are profile keys, such as image.connection_id.
	Defaults []string            `json:"defaults"`
	Chats    []ConnectionUseChat `json:"chats"`
}

// ConnectionImagesTodayResponse is GET /connections/{id}/images-today: the
// pictures made since midnight where the server runs, by hand or not.
type ConnectionImagesTodayResponse struct {
	Count int `json:"count"`
}

// ConnectionUseChat is one chat that uses a connection.
type ConnectionUseChat struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ConnectionReplaceRequest is POST /connections/{id}/replace.
type ConnectionReplaceRequest struct {
	With string `json:"with"`
}

// ProviderConfigDTO is the connection provider_config JSON shape.
type ProviderConfigDTO struct {
	Allow          []string `json:"allow,omitempty"`
	Order          []string `json:"order,omitempty"`
	Fallback       []string `json:"fallback,omitempty"`
	AllowFallbacks *bool    `json:"allow_fallbacks,omitempty"`
	Sticky         *bool    `json:"sticky,omitempty"`
}

// ConnectionDTO is the connection response shape. ListedContext is what the
// provider's model list said the model takes; absent when it was not listed.
type ConnectionDTO struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Type           string            `json:"type"`
	APIID          string            `json:"api_id"`
	Model          string            `json:"model"`
	Tokenizer      string            `json:"tokenizer"`
	ContextSize    int               `json:"context_size"`
	ListedContext  int               `json:"listed_context,omitempty"`
	Options        map[string]any    `json:"options"`
	ProviderConfig ProviderConfigDTO `json:"provider_config"`
	ExtraHeaders   map[string]string `json:"extra_headers"`
	MaxConcurrency int               `json:"max_concurrency"`
	Scroll         map[string]any    `json:"scroll"`
	Party          map[string]any    `json:"party"`
	// CacheIdentity is the derived provider cache identity (base URL + secret
	// account + model + cache-affecting variant); empty when unresolved.
	CacheIdentity string `json:"cache_identity,omitempty"`
	// ModelContextWindow and ModelMaxOutput are what the model can take and
	// answer with; absent when not known. The listed window goes before the
	// model catalog's.
	ModelContextWindow int `json:"model_context_window,omitempty"`
	ModelMaxOutput     int `json:"model_max_output,omitempty"`
	// TakesPDF says a PDF file can be sent to this chat connection.
	TakesPDF bool `json:"takes_pdf,omitempty"`
	// ReasoningEfforts are the levels the provider's list says the model has.
	ReasoningEfforts []string `json:"reasoning_efforts,omitempty"`
	// ModelSettings are the generation settings the model takes, by their option
	// names; absent when not known.
	ModelSettings []string `json:"model_settings,omitempty"`
	CreatedAt     int64    `json:"created_at"`
	UpdatedAt     int64    `json:"updated_at"`
	Revision      int64    `json:"revision"`
}

// ConnectionInput is POST /connections. Raw JSON fields are validated by the
// provider manager with strict envelope decoding.
type ConnectionInput struct {
	Name           string            `json:"name,omitempty"`
	Type           string            `json:"type"`
	APIID          string            `json:"api_id"`
	Model          string            `json:"model"`
	Tokenizer      string            `json:"tokenizer,omitempty"`
	ContextSize    int               `json:"context_size"`
	ListedContext  int               `json:"listed_context,omitempty"`
	Options        json.RawMessage   `json:"options,omitempty"`
	ProviderConfig json.RawMessage   `json:"provider_config,omitempty"`
	ExtraHeaders   map[string]string `json:"extra_headers,omitempty"`
	MaxConcurrency int               `json:"max_concurrency"`
	Scroll         json.RawMessage   `json:"scroll,omitempty"`
	Party          json.RawMessage   `json:"party,omitempty"`
}

// ConnectionPatchRequest is PATCH /connections/{id}. ListedContext left out is
// kept while the API and model stay, else cleared.
type ConnectionPatchRequest struct {
	ExpectedRevision int64             `json:"expected_revision"`
	Name             *string           `json:"name,omitempty"`
	Type             *string           `json:"type,omitempty"`
	APIID            *string           `json:"api_id,omitempty"`
	Model            *string           `json:"model,omitempty"`
	Tokenizer        *string           `json:"tokenizer,omitempty"`
	ContextSize      *int              `json:"context_size,omitempty"`
	ListedContext    *int              `json:"listed_context,omitempty"`
	Options          json.RawMessage   `json:"options,omitempty"`
	ProviderConfig   json.RawMessage   `json:"provider_config,omitempty"`
	ExtraHeaders     map[string]string `json:"extra_headers,omitempty"`
	MaxConcurrency   *int              `json:"max_concurrency,omitempty"`
	Scroll           json.RawMessage   `json:"scroll,omitempty"`
	Party            json.RawMessage   `json:"party,omitempty"`
}

// ConnectionsResponse is GET /connections and GET /apis/{id}/connections.
type ConnectionsResponse struct {
	Connections []ConnectionDTO `json:"connections"`
}

// ConnectionResponse is POST /connections, GET/PATCH /connections/{id}.
type ConnectionResponse struct {
	Connection ConnectionDTO `json:"connection"`
}

// ModelInfoDTO is one enriched model row. ListedContext is ContextWindow when
// the provider itself gave it.
type ModelInfoDTO struct {
	ID                   string  `json:"id"`
	OwnedBy              string  `json:"owned_by,omitempty"`
	ContextWindow        int64   `json:"context_window,omitempty"`
	ListedContext        int64   `json:"listed_context,omitempty"`
	MaxOutputTokens      int64   `json:"max_output_tokens,omitempty"`
	InputCostPerMillion  float64 `json:"input_cost_per_million,omitempty"`
	OutputCostPerMillion float64 `json:"output_cost_per_million,omitempty"`
	// Prices and the plan come from the provider's list only; absent means not told.
	CachedInputCostPerMillion   float64  `json:"cached_input_cost_per_million,omitempty"`
	SubscriptionIncluded        *bool    `json:"subscription_included,omitempty"`
	SubscriptionInputMultiplier float64  `json:"subscription_input_multiplier,omitempty"`
	Mode                        string   `json:"mode,omitempty"`
	SupportsVision              bool     `json:"supports_vision,omitempty"`
	SupportsReasoning           bool     `json:"supports_reasoning,omitempty"`
	TakesPDF                    *bool    `json:"takes_pdf,omitempty"`
	ReferenceImages             *int     `json:"reference_images,omitempty"`
	RetiresOn                   string   `json:"retires_on,omitempty"`
	ReasoningEfforts            []string `json:"reasoning_efforts,omitempty"`
	Settings                    []string `json:"settings,omitempty"`
	MetadataSource              string   `json:"metadata_source,omitempty"`
}

// ModelsResponse is GET /apis/{id}/models.
type ModelsResponse struct {
	Models   []ModelInfoDTO `json:"models"`
	Warnings []string       `json:"warnings"`
	// PlanPays: calls of the models the subscription includes are charged to it now.
	PlanPays bool `json:"plan_pays,omitempty"`
}

// ProviderInfoDTO is one upstream provider row.
type ProviderInfoDTO struct {
	ID          string `json:"id"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	Available   *bool  `json:"available,omitempty"`
	// What this provider lists for the model; absent means not told.
	ContextWindow        int64   `json:"context_window,omitempty"`
	InputCostPerMillion  float64 `json:"input_cost_per_million,omitempty"`
	OutputCostPerMillion float64 `json:"output_cost_per_million,omitempty"`
	// PromptCache tells whether this provider keeps prompts; nil = not told.
	PromptCache               *bool   `json:"prompt_cache,omitempty"`
	CachedInputCostPerMillion float64 `json:"cached_input_cost_per_million,omitempty"`
}

// ProvidersResponse is GET /apis/{id}/providers.
type ProvidersResponse struct {
	Providers []ProviderInfoDTO `json:"providers"`
}

// VoiceDTO is one voice a provider lists; id is the name to send.
type VoiceDTO struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// VoicesResponse is GET /apis/{id}/voices.
type VoicesResponse struct {
	Voices []VoiceDTO `json:"voices"`
}

// TestConnectionResponse is POST /connections/{id}/test and
// POST /apis/{id}/test.
type TestConnectionResponse struct {
	OK        bool   `json:"ok"`
	LatencyMS int64  `json:"latency_ms"`
	Error     string `json:"error,omitempty"`
	// Note says how the connection will be used, such as where a ComfyUI
	// workflow takes the prompt.
	Note string `json:"note,omitempty"`
}

// ImageChoiceDTO is one sampler or scheduler; id is the name to send.
type ImageChoiceDTO struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// ImageChoicesResponse is GET /apis/{id}/image-choices. Width and height are the
// size the program states for the asked model.
type ImageChoicesResponse struct {
	Samplers   []ImageChoiceDTO `json:"samplers"`
	Schedulers []ImageChoiceDTO `json:"schedulers"`
	Width      int              `json:"width,omitempty"`
	Height     int              `json:"height,omitempty"`
}

// LookupEntryDTO is the modelinfo entry returned by GET /models/lookup.
type LookupEntryDTO struct {
	Provider      string         `json:"provider,omitempty"`
	Model         string         `json:"model,omitempty"`
	ContextWindow int64          `json:"context_window,omitempty"`
	MaxOutput     int64          `json:"max_output,omitempty"`
	Capabilities  []string       `json:"capabilities,omitempty"`
	Raw           map[string]any `json:"raw,omitempty"`
}

// ModelCatalogResponse is POST /models/fallback/refresh.
type ModelCatalogResponse struct {
	Status modelinfo.Status `json:"status"`
}

// LookupResponse is GET /models/lookup.
type LookupResponse struct {
	Found bool `json:"found"`
	// Source is litellm, models.dev, a "+" join, or default (unknown model).
	Source string          `json:"source"`
	Entry  *LookupEntryDTO `json:"entry,omitempty"`
	// Settings are the generation settings the protocol sends to the model;
	// absent when only the provider knows.
	Settings []string `json:"settings,omitempty"`
	Warnings []string `json:"warnings"`
}

func apiDTOFrom(row provider.API) APIDTO {
	return APIDTO{
		ID:             row.ID,
		Name:           row.Name,
		Protocol:       row.Protocol,
		BaseURL:        row.BaseURL,
		EndpointMode:   row.EndpointMode,
		FixedHost:      row.FixedHost,
		FixedPort:      row.FixedPort,
		AuthMode:       row.AuthMode,
		AuthHeader:     row.AuthHeader,
		SecretName:     row.SecretName,
		ExtraHeaders:   vals.CloneMapNonNil(row.ExtraHeaders),
		MaxConcurrency: row.MaxConcurrency,
		CreatedAt:      row.CreatedAt,
		UpdatedAt:      row.UpdatedAt,
		Revision:       row.Revision,
	}
}

func apiInputFromDTO(req APIInput) provider.APIInput {
	return provider.APIInput{
		Name:           req.Name,
		Protocol:       req.Protocol,
		BaseURL:        req.BaseURL,
		EndpointMode:   req.EndpointMode,
		FixedHost:      req.FixedHost,
		FixedPort:      req.FixedPort,
		AuthMode:       req.AuthMode,
		AuthHeader:     req.AuthHeader,
		SecretName:     req.SecretName,
		ExtraHeaders:   req.ExtraHeaders,
		MaxConcurrency: req.MaxConcurrency,
	}
}

func apiPatchFromDTO(req APIPatchRequest) provider.APIPatch {
	return provider.APIPatch{
		Name:           req.Name,
		Protocol:       req.Protocol,
		BaseURL:        req.BaseURL,
		EndpointMode:   req.EndpointMode,
		FixedHost:      req.FixedHost,
		FixedPort:      req.FixedPort,
		AuthMode:       req.AuthMode,
		AuthHeader:     req.AuthHeader,
		SecretName:     req.SecretName,
		ExtraHeaders:   req.ExtraHeaders,
		MaxConcurrency: req.MaxConcurrency,
	}
}

func providerConfigDTOFrom(cfg provider.ProviderConfig) ProviderConfigDTO {
	return ProviderConfigDTO{
		Allow:          append([]string(nil), cfg.Allow...),
		Order:          append([]string(nil), cfg.Order...),
		Fallback:       append([]string(nil), cfg.Fallback...),
		AllowFallbacks: cfg.AllowFallbacks,
		Sticky:         cfg.Sticky,
	}
}

func connectionDTOFrom(row provider.Connection) ConnectionDTO {
	var options map[string]any
	if m, ok := row.Options.(map[string]any); ok {
		options = vals.CloneMapNonNil(m)
	} else {
		options = map[string]any{}
	}
	return ConnectionDTO{
		ID:             row.ID,
		Name:           row.Name,
		Type:           row.Type,
		APIID:          row.APIID,
		Model:          row.Model,
		Tokenizer:      row.Tokenizer,
		ContextSize:    row.ContextSize,
		ListedContext:  row.ListedContext,
		Options:        options,
		ProviderConfig: providerConfigDTOFrom(row.ProviderConfig),
		ExtraHeaders:   vals.CloneMapNonNil(row.ExtraHeaders),
		MaxConcurrency: row.MaxConcurrency,
		Scroll:         vals.CloneMapNonNil(row.Scroll),
		Party:          vals.CloneMapNonNil(row.Party),
		CreatedAt:      row.CreatedAt,
		UpdatedAt:      row.UpdatedAt,
		Revision:       row.Revision,
	}
}

// connectionDTOWithCacheIdentity enriches a connection DTO with its derived
// cache identity from the provider manager. Unresolved identities stay empty.
func (h *handlers) connectionDTOWithCacheIdentity(c *Call, row provider.Connection) (ConnectionDTO, error) {
	dto := connectionDTOFrom(row)
	if c != nil && c.Space != nil && c.Space.Providers != nil {
		identity, err := c.Space.Providers.ConnectionCacheIdentity(c.Context, row)
		if err != nil {
			return ConnectionDTO{}, err
		}
		dto.CacheIdentity = identity
		if api, err := c.Space.Providers.GetAPI(c.Context, row.APIID); err == nil {
			dto.ModelContextWindow, dto.ModelMaxOutput = c.Space.Providers.ModelLimits(api.Protocol, row)
			dto.ContextSize = c.Space.Providers.HeldContextSize(api.Protocol, row)
			dto.ReasoningEfforts = c.Space.Providers.ListedEfforts(row.APIID, row.Model)
			if row.Type == "chat" {
				dto.ModelSettings = c.Space.Providers.ModelSettings(api, row.Model)
			}
			dto.TakesPDF = row.Type == "chat" && c.Space.Providers.TakesPDF(row.APIID, api.Protocol, row.Model, dto.Options)
		}
	}
	return dto, nil
}

func connectionInputFromDTO(req ConnectionInput) provider.ConnectionInput {
	return provider.ConnectionInput{
		Name:           req.Name,
		Type:           req.Type,
		APIID:          req.APIID,
		Model:          req.Model,
		Tokenizer:      req.Tokenizer,
		ContextSize:    req.ContextSize,
		ListedContext:  req.ListedContext,
		Options:        req.Options,
		ProviderConfig: req.ProviderConfig,
		ExtraHeaders:   req.ExtraHeaders,
		MaxConcurrency: req.MaxConcurrency,
		Scroll:         req.Scroll,
		Party:          req.Party,
	}
}

func connectionPatchFromDTO(req ConnectionPatchRequest) provider.ConnectionPatch {
	return provider.ConnectionPatch{
		Name:           req.Name,
		Type:           req.Type,
		APIID:          req.APIID,
		Model:          req.Model,
		Tokenizer:      req.Tokenizer,
		ContextSize:    req.ContextSize,
		ListedContext:  req.ListedContext,
		Options:        req.Options,
		ProviderConfig: req.ProviderConfig,
		ExtraHeaders:   req.ExtraHeaders,
		MaxConcurrency: req.MaxConcurrency,
		Scroll:         req.Scroll,
		Party:          req.Party,
	}
}

func modelInfoDTOFrom(m provider.ModelInfo) ModelInfoDTO {
	return ModelInfoDTO{
		ID:                   m.ID,
		OwnedBy:              m.OwnedBy,
		ContextWindow:        m.ContextWindow,
		ListedContext:        m.ListedContext,
		MaxOutputTokens:      m.MaxOutputTokens,
		InputCostPerMillion:  m.InputCostPerMillion,
		OutputCostPerMillion: m.OutputCostPerMillion,

		CachedInputCostPerMillion:   m.CachedInputCostPerMillion,
		SubscriptionIncluded:        m.SubscriptionIncluded,
		SubscriptionInputMultiplier: m.SubscriptionInputMultiplier,

		Mode:              m.Mode,
		SupportsVision:    m.SupportsVision,
		SupportsReasoning: m.SupportsReasoning,
		TakesPDF:          m.TakesPDF,
		ReferenceImages:   m.ReferenceImages,
		RetiresOn:         m.RetiresOn,
		ReasoningEfforts:  m.ReasoningEfforts,
		Settings:          m.Settings,
		MetadataSource:    m.MetadataSource,
	}
}

func providerInfoDTOFrom(info api.ProviderInfo) ProviderInfoDTO {
	return ProviderInfoDTO{
		ID:          info.ID,
		Name:        info.Name,
		Description: info.Description,
		Available:   info.Available,

		ContextWindow:        info.ContextWindow,
		InputCostPerMillion:  info.InputCostPerMillion,
		OutputCostPerMillion: info.OutputCostPerMillion,

		PromptCache:               info.PromptCache,
		CachedInputCostPerMillion: info.CachedInputCostPerMillion,
	}
}

func lookupEntryDTOFrom(entry modelinfo.Entry) LookupEntryDTO {
	return LookupEntryDTO{
		Provider:      entry.Provider,
		Model:         entry.Model,
		ContextWindow: entry.ContextWindow,
		MaxOutput:     entry.MaxOutput,
		Capabilities:  append([]string(nil), entry.Capabilities...),
		Raw:           entry.Raw,
	}
}
