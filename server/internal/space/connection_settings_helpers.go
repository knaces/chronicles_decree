package space

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

// effectiveProfileValues merges shipped profile defaults with stored profile
// config values. It is the single effective-profile read helper shared by the
// connection resolver, image settings provider, and prompt profile resolver.
func effectiveProfileValues(ctx context.Context, profile *config.ProfileConfig, defs *defaults.Manager) (map[string]any, error) {
	if profile == nil || defs == nil {
		return map[string]any{}, nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	snap, err := profile.Get(ctx)
	if err != nil {
		return nil, err
	}
	return defaults.MergeValues(defs.ProfileValues(), snap.Values), nil
}

// resolveProviderConnection resolves one provider connection snapshot from a
// trimmed non-empty connection id. Empty ids and missing provider managers are
// typed not_configured errors.
func resolveProviderConnection(ctx context.Context, providers *provider.Manager, connectionID string) (provider.ConnectionSnapshot, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if providers == nil {
		return provider.ConnectionSnapshot{}, apperr.NotConfigured("provider manager is not configured")
	}
	id := strings.TrimSpace(connectionID)
	if id == "" {
		return provider.ConnectionSnapshot{}, apperr.NotConfigured("connection is not configured")
	}
	return providers.ResolveConnection(ctx, id)
}

// resolveScrollConnection maps one provider connection snapshot to its scroll
// connection snapshot using the shipped scroll fallback. It is the single
// snapshot/scroll connection helper shared by the connection resolver, image
// hooks, and previews.
func resolveScrollConnection(ctx context.Context, providers *provider.Manager, fallback *scroll.ConnectionScroll, connectionID string) (scroll.ConnectionSnapshot, error) {
	snap, err := resolveProviderConnection(ctx, providers, connectionID)
	if err != nil {
		return scroll.ConnectionSnapshot{}, err
	}
	return provider.ScrollConnectionSnapshot(snap, fallback)
}
