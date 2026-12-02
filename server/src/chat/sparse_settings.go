// Package-internal generic layer for the sparse chat settings (image,
// history, party).
//
// Every layered chat setting follows the same resolution order:
//
//	defaults -> profile value (user.config.<key>) ->
//	domain layers -> sparse chat patch (universe_settings.<key>)
//
// The profile domain is a materialized full value, so its hook may replace
// instead of inheriting. The chat patch keeps the sparse apply rule.
// The domain-specific parts stay in each setting's apply/profileApply/customize
// hooks. Everything else — one profile read, the decode rule, the stored-patch
// application, the merge/clear call — lives here once.
package chat

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/user"
)

// settingsLayer describes one layered setting. T is the effective value,
// P the sparse patch type.
type settingsLayer[T any, P any] struct {
	// profileKey is the user.config domain key; chatKey is the
	// universe_settings key holding the sparse chat override.
	profileKey string
	chatKey    string
	// defaults is the built-in baseline (party seeds prompt text here).
	defaults func(*Manager) T
	// apply overlays one sparse patch (nil = inherited). It is the chat
	// patch rule.
	apply func(T, *P) T
	// profileApply overlays the stored user.config.<profileKey> value. Nil
	// uses apply. Materialized domains set this to a replacing hook because
	// the stored object is the full profile value, not a sparse override.
	profileApply func(T, *P) T
	// customize applies domain layers between the profile and the chat
	// patch (scenario style, connection defaults, ...).
	customize func(ctx context.Context, m *Manager, settings map[string]string, profile *user.Profile, v T) T
}

// profile loads the profile once per resolution; errors behave like the old
// per-domain code (ignored).
func (m *Manager) profile(ctx context.Context) *user.Profile {
	if m.users == nil {
		return nil
	}
	profile, err := m.users.Get(ctx)
	if err != nil {
		return nil
	}
	return &profile
}

// decodeProfilePatch decodes a profile config value into a patch.
func decodeProfilePatch[P any](raw any) *P {
	if raw == nil {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	return decodeStoredPatch[P](string(b))
}

// decodeStoredPatch decodes a stored JSON patch; garbage is inherited.
func decodeStoredPatch[P any](raw string) *P {
	if raw == "" {
		return nil
	}
	var p P
	if json.Unmarshal([]byte(raw), &p) != nil {
		return nil
	}
	return &p
}

// profileValue resolves the inherited value before domain customization:
// defaults plus the stored profile domain. profileApply draws the replacement
// boundary for materialized domains; without it the profile object is treated
// as a sparse patch.
func (l settingsLayer[T, P]) profileValue(m *Manager, profile *user.Profile) T {
	value := l.defaults(m)
	apply := l.profileApply
	if apply == nil {
		apply = l.apply
	}
	if profile != nil {
		if raw, ok := profile.Config[l.profileKey]; ok {
			value = apply(value, decodeProfilePatch[P](raw))
		}
	}
	return value
}

// layers resolves the inherited value (defaults + profile + domain layers)
// and the effective value (plus the chat patch) from one settings map.
func (l settingsLayer[T, P]) layers(ctx context.Context, m *Manager, settings map[string]string) (T, T) {
	profile := m.profile(ctx)
	inherited := l.profileValue(m, profile)
	if l.customize != nil {
		inherited = l.customize(ctx, m, settings, profile, inherited)
	}
	effective := inherited
	if raw := settings[l.chatKey]; raw != "" {
		effective = l.apply(effective, decodeStoredPatch[P](raw))
	}
	return inherited, effective
}

// resolve loads the session settings and resolves both layers.
func (l settingsLayer[T, P]) resolve(ctx context.Context, m *Manager, chatID int64) (T, T, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		var zero T
		return zero, zero, err
	}
	inherited, effective := l.layers(ctx, m, settings)
	return inherited, effective, nil
}

// storePatch merges a sparse patch over the stored chat override,
// returning the JSON to persist. Validation stays with the domain; clear
// handling lives in chatsettings.MergeJSON.
func (l settingsLayer[T, P]) storePatch(ctx context.Context, m *Manager, chatID int64, patch *P, clear []string) (string, error) {
	if patch == nil {
		return "", nil
	}
	stored := ""
	if settings, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
		stored = settings[l.chatKey]
	}
	return chatsettings.MergeJSON(stored, patch, clear)
}
