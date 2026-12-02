// Upstream provider discovery for aggregate routers. OpenRouter exposes one
// global provider catalog; NanoGPT exposes providers per model. Protocols
// without a provider-selection concept return no list and leave routing auto.
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// UpstreamProvider is one selectable provider on an aggregate router.
type UpstreamProvider struct {
	ID        string `json:"id"`
	Name      string `json:"name,omitempty"`
	Available *bool  `json:"available,omitempty"`
}

// ListUpstreamProviders enumerates the providers an aggregate router can route
// to. Direct OpenAI/Kobold connections return no list (the selector is
// ignored); a router that cannot enumerate returns an empty list without
// making the editor unusable.
func (c *Client) ListUpstreamProviders(
	ctx context.Context, rc ResolvedConnection, secret, model string,
) ([]UpstreamProvider, error) {
	key := rc.API
	if rc.EffectiveProvider != "" {
		key = rc.EffectiveProvider
	}
	switch strings.ToLower(strings.TrimSpace(key)) {
	case ProviderOpenRouter:
		return c.listOpenRouterProviders(ctx, rc, secret)
	case ProviderNanoGPT:
		return c.listNanoGPTProviders(ctx, rc, secret, model)
	default:
		return []UpstreamProvider{}, nil
	}
}

func (c *Client) listOpenRouterProviders(
	ctx context.Context, rc ResolvedConnection, secret string,
) ([]UpstreamProvider, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	body, err := DoJSON(ctx, c.HTTP, rc, secret, OutboundRequest{
		Method: http.MethodGet, Path: openRouterProvidersPath(rc.Connection),
		Accept: "application/json",
	}, 4<<20)
	if err != nil {
		return nil, err
	}
	var envelope struct {
		Data []struct {
			Slug string `json:"slug"`
			Name string `json:"name"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil, fmt.Errorf("api: decode providers: %w", err)
	}
	out := make([]UpstreamProvider, 0, len(envelope.Data))
	for _, row := range envelope.Data {
		id := strings.TrimSpace(row.Slug)
		if id == "" {
			continue
		}
		out = append(out, UpstreamProvider{ID: id, Name: strings.TrimSpace(row.Name)})
	}
	return out, nil
}

func (c *Client) listNanoGPTProviders(
	ctx context.Context, rc ResolvedConnection, secret, model string,
) ([]UpstreamProvider, error) {
	model = strings.TrimSpace(model)
	if model == "" {
		// Provider selection is model-scoped; without a model there is
		// nothing to enumerate yet.
		return []UpstreamProvider{}, nil
	}
	origin, err := providerOrigin(rc.Connection)
	if err != nil {
		return nil, err
	}
	target := rc
	target.Connection = origin

	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	body, err := DoJSON(ctx, c.HTTP, target, secret, OutboundRequest{
		Method: http.MethodGet,
		Path:   "/api/models/" + url.PathEscape(model) + "/providers",
		Accept: "application/json",
	}, 4<<20)
	if err != nil {
		return nil, err
	}
	var envelope struct {
		SupportsProviderSelection *bool `json:"supportsProviderSelection"`
		Providers                 []struct {
			Provider  string `json:"provider"`
			Available *bool  `json:"available"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return nil, fmt.Errorf("api: decode providers: %w", err)
	}
	if envelope.SupportsProviderSelection != nil && !*envelope.SupportsProviderSelection {
		return []UpstreamProvider{}, nil
	}
	out := make([]UpstreamProvider, 0, len(envelope.Providers))
	for _, row := range envelope.Providers {
		id := strings.TrimSpace(row.Provider)
		if id == "" {
			continue
		}
		out = append(out, UpstreamProvider{ID: id, Name: id, Available: row.Available})
	}
	return out, nil
}

func openRouterProvidersPath(base string) string {
	parsed, err := url.Parse(strings.TrimSpace(base))
	if err != nil || strings.TrimSpace(parsed.Path) == "" || parsed.Path == "/" {
		return "/api/v1/providers"
	}
	return "/providers"
}

func providerOrigin(base string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(base))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return "", fmt.Errorf("api: provider base URL is required")
	}
	return parsed.Scheme + "://" + parsed.Host, nil
}
