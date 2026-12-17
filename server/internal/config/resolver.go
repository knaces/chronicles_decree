package config

import (
	"context"
	"fmt"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/defaults"
	vals "chronicles-decree/server/internal/values"
)

// Resolver reads effective application and profile configuration from shipped
// defaults, system config, deployment overrides, and profile config.
type Resolver struct {
	d         *defaults.Manager
	sys       *SystemConfig
	overrides map[string]any
}

// NewResolver builds a resolver over shipped defaults, the system-config
// manager, and deployment overrides (flags/env).
func NewResolver(d *defaults.Manager, sys *SystemConfig, overrides map[string]any) *Resolver {
	return &Resolver{d: d, sys: sys, overrides: vals.CloneJSONMap(overrides)}
}

// Application resolves app catalog values <- system config <- overrides.
// Override keys are validated against the app catalog schema.
func (r *Resolver) Application(ctx context.Context) (map[string]any, error) {
	app, ok := r.d.Catalog("app")
	if !ok {
		return nil, apperr.Internal(fmt.Errorf("config: app catalog missing"))
	}
	sysValues := map[string]any{}
	if r.sys != nil {
		values, err := r.sys.GetAll(ctx)
		if err != nil {
			return nil, err
		}
		sysValues = values
	}
	merged := Merge(app.Values, sysValues)
	if len(r.overrides) > 0 {
		if err := app.Schema.ValidatePatch(r.overrides, nil); err != nil {
			return nil, apperr.Validation("invalid application config override", err.Error())
		}
		expanded, err := ExpandPatch(r.overrides)
		if err != nil {
			return nil, err
		}
		merged = Merge(merged, expanded)
	}
	return merged, nil
}

// ProfileDefaults returns the merged shipped values of the profile and scroll
// catalogs.
func (r *Resolver) ProfileDefaults() map[string]any {
	out := map[string]any{}
	for _, id := range []string{"profile", "scroll"} {
		if cat, ok := r.d.Catalog(id); ok {
			out = Merge(out, cat.Values)
		}
	}
	return out
}

// ProfileEffective resolves ProfileDefaults <- user.config.
func (r *Resolver) ProfileEffective(ctx context.Context, p *ProfileConfig) (map[string]any, error) {
	merged := r.ProfileDefaults()
	if p == nil {
		return merged, nil
	}
	snap, err := p.Get(ctx)
	if err != nil {
		return nil, err
	}
	return Merge(merged, snap.Values), nil
}
