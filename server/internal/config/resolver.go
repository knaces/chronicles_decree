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

// applicationRaw merges app defaults <- system overrides <- deployment
// overrides without validating the stored tree or the merged values.
func (r *Resolver) applicationRaw(ctx context.Context) (map[string]any, map[string]any, defaults.Schema, error) {
	app, ok := r.d.Catalog("app")
	if !ok {
		return nil, nil, defaults.Schema{}, apperr.Internal(fmt.Errorf("config: app catalog missing"))
	}
	sysValues := map[string]any{}
	if r.sys != nil {
		values, err := r.sys.GetAll(ctx)
		if err != nil {
			return nil, nil, defaults.Schema{}, err
		}
		sysValues = values
	}
	merged := Merge(app.Values, sysValues)
	if len(r.overrides) > 0 {
		if err := app.Schema.ValidatePatch(r.overrides, nil); err != nil {
			return nil, nil, defaults.Schema{}, apperr.Validation("invalid application config override", err.Error())
		}
		expanded, err := ExpandPatch(r.overrides)
		if err != nil {
			return nil, nil, defaults.Schema{}, err
		}
		merged = Merge(merged, expanded)
	}
	return merged, sysValues, app.Schema, nil
}

// Application resolves app catalog values <- system config <- overrides.
// Stored system overrides and the merged application values are validated;
// unknown/stale stored keys or wrong types are rejected rather than silently
// passing through. Override keys are validated against the app catalog schema.
func (r *Resolver) Application(ctx context.Context) (map[string]any, error) {
	merged, sysValues, schema, err := r.applicationRaw(ctx)
	if err != nil {
		return nil, err
	}
	if len(sysValues) > 0 {
		if err := schema.ValidatePatchKeys(sysValues); err != nil {
			return nil, apperr.Validation("invalid stored system config", err.Error())
		}
	}
	if err := schema.ValidateValue(merged); err != nil {
		return nil, apperr.Validation("invalid application config", err.Error())
	}
	return merged, nil
}

// ApplicationUnchecked returns the raw merged application values without
// validating stored overrides or the merged tree. It exists only for admin
// patch change accounting/recovery so stale stored keys can still be cleared;
// runtime feature reads must use Application.
func (r *Resolver) ApplicationUnchecked(ctx context.Context) (map[string]any, error) {
	merged, _, _, err := r.applicationRaw(ctx)
	return merged, err
}

// ApplicationValue resolves one dotted application key without validating
// unrelated stored keys. Used by the HTTP body-size cap so strict decoding
// (including admin system-config recovery patches) stays available when an
// unrelated stored key is stale. Callers validate the returned value type.
func (r *Resolver) ApplicationValue(ctx context.Context, path string) (any, bool, error) {
	merged, _, _, err := r.applicationRaw(ctx)
	if err != nil {
		return nil, false, err
	}
	v, ok := GetPath(merged, path)
	return v, ok, nil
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

// ProfileEffective resolves ProfileDefaults <- user.config. Unknown or
// invalid stored profile keys are rejected (never silently returned); stale
// stored paths can still be removed through a clear patch.
func (r *Resolver) ProfileEffective(ctx context.Context, p *ProfileConfig) (map[string]any, error) {
	merged := r.ProfileDefaults()
	if p == nil {
		return merged, nil
	}
	snap, err := p.Get(ctx)
	if err != nil {
		return nil, err
	}
	if len(snap.Values) > 0 {
		if err := r.d.ProfileSchema().ValidatePatchKeys(snap.Values); err != nil {
			return nil, apperr.Validation("invalid stored profile config", err.Error())
		}
	}
	return Merge(merged, snap.Values), nil
}
