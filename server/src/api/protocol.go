// Protocol registry: one wire dialect per provider family.
//
// Adding a provider is a new file implementing protocol plus one
// registerProtocol call — Client dispatch never grows another branch.
package api

import (
	"context"
	"strings"
)

// protocol is one wire dialect. Implementations receive the Client so they
// share its HTTP transport and can use the package's request helpers.
type protocol interface {
	Stream(c *Client, ctx context.Context, rc ResolvedConnection, secret string,
		msgs []Message, opts ChatOptions, onDelta func(Delta) error) (string, error)
	ListModels(c *Client, ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error)
	CheckHealth(c *Client, ctx context.Context, rc ResolvedConnection, secret string) HealthResult
	Body(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any
}

var protocols = map[string]protocol{}

// registerProtocol adds one dialect under its provider key. It panics on a
// duplicate or empty key: a registration conflict is a programming error.
func registerProtocol(name string, p protocol) {
	key := strings.ToLower(strings.TrimSpace(name))
	if key == "" || p == nil {
		panic("api: registerProtocol requires a name and implementation")
	}
	if _, exists := protocols[key]; exists {
		panic("api: duplicate protocol registration: " + key)
	}
	protocols[key] = p
}

// protocolFor resolves the dialect for a connection. Unknown/empty protocol
// keys fall back to OpenAI-compatible, matching the historical behavior for
// rows created before the strict provider catalog existed.
func protocolFor(rc ResolvedConnection) protocol {
	if p, ok := protocols[strings.ToLower(strings.TrimSpace(rc.API))]; ok {
		return p
	}
	return protocols[ProviderOpenAI]
}

// BuildBody returns the exact provider request body for a call. Auth headers
// are not included; this is the JSON body the transport would send.
func BuildBody(rc ResolvedConnection, msgs []Message, opts ChatOptions) map[string]any {
	return protocolFor(rc).Body(rc, msgs, opts)
}

func init() {
	registerProtocol(ProviderOpenAI, openAIProtocol{})
	registerProtocol(ProviderKoboldCpp, koboldProtocol{})
	registerProtocol(ProviderOpenRouter, openAIProtocol{})
	registerProtocol(ProviderNanoGPT, openAIProtocol{})
}
