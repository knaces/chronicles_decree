package api

import (
	"fmt"
	"net/url"
	"strings"

	"chronicles-decree/server/src/apperr"
)

const (
	ProviderOpenAI     = "openai"
	ProviderKoboldCpp  = "koboldcpp"
	ProviderOpenRouter = "openrouter"
	ProviderNanoGPT    = "nanogpt"
)

// ProviderSpec describes one registered provider adapter and the
// connection capabilities exposed to the UI.
type ProviderSpec struct {
	Key               string   `json:"key"`
	Label             string   `json:"label"`
	ConnectionTypes   []string `json:"connection_types"`
	EndpointModes     []string `json:"endpoint_modes"`
	DefaultLocalPort  int      `json:"default_local_port,omitempty"`
	DefaultBaseURL    string   `json:"default_base_url,omitempty"`
	DefaultChatPath   string   `json:"default_chat_path,omitempty"`
	DefaultModelsPath string   `json:"default_models_path,omitempty"`
	DefaultImagePath  string   `json:"default_image_path,omitempty"`
	// ModelsPaths overrides DefaultModelsPath per connection type. Providers
	// with separate catalogs (NanoGPT: /api/v1/models for text,
	// /api/v1/image-models for images) use this so an image connection never
	// lists chat models. A path may carry a query string (?detailed=true).
	ModelsPaths    map[string]string `json:"models_paths,omitempty"`
	Note           string            `json:"note,omitempty"`
	DocsURL        string            `json:"docs_url,omitempty"`
	SupportsStream bool              `json:"supports_stream"`
	SupportsModels bool              `json:"supports_models"`
}

var providerSpecs = []ProviderSpec{
	{
		Key:   ProviderOpenAI,
		Label: "OpenAI-compatible",
		ConnectionTypes: []string{
			"chat", "image", "multimodal", "image_textgen",
		},
		EndpointModes:     []string{"api", "client", "fixed"},
		DefaultChatPath:   "/chat/completions",
		DefaultModelsPath: "/models",
		DefaultImagePath:  "/images/generations",
		SupportsStream:    true,
		SupportsModels:    true,
	},
	{
		Key:               ProviderKoboldCpp,
		Label:             "KoboldCpp (native)",
		ConnectionTypes:   []string{"chat"},
		EndpointModes:     []string{"api", "client", "fixed"},
		DefaultLocalPort:  5001,
		DefaultChatPath:   "/chat/completions",
		DefaultModelsPath: "/models",
		SupportsStream:    true,
		SupportsModels:    true,
	},
	{
		Key:   ProviderOpenRouter,
		Label: "OpenRouter",
		ConnectionTypes: []string{
			"chat", "image", "multimodal", "image_textgen",
		},
		EndpointModes:     []string{"api", "client", "fixed"},
		DefaultBaseURL:    "https://openrouter.ai/api/v1",
		DefaultChatPath:   "/chat/completions",
		DefaultModelsPath: "/models",
		DefaultImagePath:  "/images/generations",
		Note:              "OpenAI-compatible. Model slugs use a vendor prefix (openai/gpt-4o, anthropic/claude-...).",
		DocsURL:           "https://openrouter.ai/docs",
		SupportsStream:    true,
		SupportsModels:    true,
	},
	{
		Key:   ProviderNanoGPT,
		Label: "NanoGPT",
		ConnectionTypes: []string{
			"chat", "image", "multimodal", "image_textgen",
		},
		EndpointModes:     []string{"api", "client", "fixed"},
		DefaultBaseURL:    "https://api.nano-gpt.com",
		DefaultChatPath:   "/api/v1/chat/completions",
		DefaultModelsPath: "/api/v1/models?detailed=true",
		DefaultImagePath:  "/api/v1/images/generations",
		ModelsPaths: map[string]string{
			// Text catalogs: text chat models (detailed adds
			// context/pricing/capabilities).
			"chat":          "/api/v1/models?detailed=true",
			"multimodal":    "/api/v1/models?detailed=true",
			"image_textgen": "/api/v1/models?detailed=true",
			// NanoGPT keeps image models on their own catalog.
			"image": "/api/v1/image-models",
		},
		Note:           "OpenAI-compatible. Chat/models use /api/v1; image models and generation use their own /api/v1 endpoints.",
		DocsURL:        "https://docs.nano-gpt.com",
		SupportsStream: true,
		SupportsModels: true,
	},
}

// Providers returns the registered provider catalog.
func Providers() []ProviderSpec {
	out := make([]ProviderSpec, len(providerSpecs))
	copy(out, providerSpecs)
	return out
}

// Provider looks up one registered provider.
func Provider(key string) (ProviderSpec, bool) {
	key = strings.ToLower(strings.TrimSpace(key))
	for _, spec := range providerSpecs {
		if spec.Key == key {
			return spec, true
		}
	}
	return ProviderSpec{}, false
}

func validateProvider(key string) (ProviderSpec, error) {
	spec, ok := Provider(key)
	if !ok {
		return ProviderSpec{}, fmt.Errorf("%w: unknown provider %q", apperr.ErrValidation, key)
	}
	return spec, nil
}

func providerSupportsType(spec ProviderSpec, connType string) bool {
	for _, candidate := range spec.ConnectionTypes {
		if candidate == connType {
			return true
		}
	}
	return false
}

// defaultConnectionType resolves an omitted connection type. Chat wins when
// the protocol supports it; otherwise the provider's first declared type.
func defaultConnectionType(spec ProviderSpec, requested string) string {
	requested = strings.TrimSpace(requested)
	if requested != "" {
		return requested
	}
	if providerSupportsType(spec, "chat") {
		return "chat"
	}
	if len(spec.ConnectionTypes) > 0 {
		return spec.ConnectionTypes[0]
	}
	return "chat"
}

// ModelsPathFor picks the model catalog path for a connection type.
func ModelsPathFor(spec ProviderSpec, connType string) string {
	if path := strings.TrimSpace(spec.ModelsPaths[connType]); path != "" {
		return path
	}
	return spec.DefaultModelsPath
}

// ModelsPath is the exported lookup used by model-list routes that pass an
// explicit connection type (for example an unsaved connection).
func ModelsPath(protocol, connType string) string {
	spec, ok := Provider(protocol)
	if !ok {
		return ""
	}
	return ModelsPathFor(spec, connType)
}

// ModelsPathFor resolves the catalog path for one connection type. A generic
// openai row refined to a preset by its base URL (EffectiveProvider) uses the
// preset's paths, so an explicit ?type= cannot fall back to /models.
func (rc ResolvedConnection) ModelsPathFor(connType string) string {
	key := rc.API
	if rc.EffectiveProvider != "" {
		key = rc.EffectiveProvider
	}
	return ModelsPath(key, connType)
}

// ValidConnectionType reports whether a type string is a connection type.
func ValidConnectionType(connType string) bool { return validType(connType) }

func providerSupportsEndpoint(spec ProviderSpec, mode string) bool {
	for _, candidate := range spec.EndpointModes {
		if candidate == mode {
			return true
		}
	}
	return false
}

func providerBaseURL(spec ProviderSpec, raw string) string {
	if base := strings.TrimSpace(raw); base != "" {
		return base
	}
	return strings.TrimSpace(spec.DefaultBaseURL)
}

// providerForBaseURL matches a provider preset by URL host. It exists for
// rows saved as the generic `openai` protocol before a preset existed (or
// when the user pastes a known provider URL): the preset paths still have to
// apply, otherwise a NanoGPT base URL would be probed at /models instead of
// /api/v1/models.
func providerForBaseURL(raw string) (ProviderSpec, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ProviderSpec{}, false
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return ProviderSpec{}, false
	}
	host := strings.ToLower(parsed.Hostname())
	for _, spec := range providerSpecs {
		if spec.DefaultBaseURL == "" {
			continue
		}
		preset, err := url.Parse(spec.DefaultBaseURL)
		if err != nil || preset.Host == "" {
			continue
		}
		if strings.EqualFold(preset.Hostname(), host) {
			return spec, true
		}
	}
	return ProviderSpec{}, false
}

// refineProvider upgrades a generic openai-compatible row to the preset
// matching its base URL, so chat/model/image paths come from the provider
// rather than the OpenAI defaults. Explicit preset protocols are untouched.
func refineProvider(spec ProviderSpec, base string) ProviderSpec {
	if spec.Key != ProviderOpenAI {
		return spec
	}
	if detected, ok := providerForBaseURL(base); ok {
		return detected
	}
	return spec
}

// effectiveProviderKey reports the detected preset when it differs from the
// stored protocol, so UI and model enrichment can show what is in use.
func effectiveProviderKey(spec ProviderSpec, protocol string) string {
	if spec.Key == protocol {
		return ""
	}
	return spec.Key
}
