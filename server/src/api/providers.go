package api

import (
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
)

const (
	ProviderOpenAI    = "openai"
	ProviderKoboldCpp = "koboldcpp"
)

// ProviderSpec describes one registered provider adapter and the
// connection capabilities exposed to the UI.
type ProviderSpec struct {
	Key              string   `json:"key"`
	Label            string   `json:"label"`
	ConnectionTypes  []string `json:"connection_types"`
	EndpointModes    []string `json:"endpoint_modes"`
	DefaultLocalPort int      `json:"default_local_port,omitempty"`
	SupportsStream   bool     `json:"supports_stream"`
	SupportsModels   bool     `json:"supports_models"`
}

var providerSpecs = []ProviderSpec{
	{
		Key:   ProviderOpenAI,
		Label: "OpenAI-compatible",
		ConnectionTypes: []string{
			"chat", "image", "multimodal", "image_textgen",
		},
		EndpointModes:  []string{"api", "client", "fixed"},
		SupportsStream: true,
		SupportsModels: true,
	},
	{
		Key:              ProviderKoboldCpp,
		Label:            "KoboldCpp (native)",
		ConnectionTypes:  []string{"chat"},
		EndpointModes:    []string{"api", "client", "fixed"},
		DefaultLocalPort: 5001,
		SupportsStream:   true,
		SupportsModels:   true,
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

func providerSupportsEndpoint(spec ProviderSpec, mode string) bool {
	for _, candidate := range spec.EndpointModes {
		if candidate == mode {
			return true
		}
	}
	return false
}
