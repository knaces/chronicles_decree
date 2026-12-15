// Package user owns the user layer wrapper: the local profile
// (identity) and user-stored attachments.
//
// Boundaries (deliberate):
//   - The profile holds identity (name), meta (note), and an opaque
//     config JSON reserved for user-stored attachments/preferences.
//   - Instruction bundles are NOT here: promptbook is the app-wide
//     instructions manager (public + user-specific). The user layer
//     only ATTACHES promptbook entries to chats later; the attachment
//     references will ride in Config.
//   - Quick replies live in their own profile-scoped package
//     (server/src/quickreplies) with a profile DB table.
//
// Dependency rule: user → storage + sparse only. Consumers (scroll for the
// chat-defines block, chat for future attachments) import user.
package user

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/sparse"
	"chronicles-decree/server/src/storage"
)

// Profile is the single local user profile.
type Profile struct {
	// Name is the user identity injected into the prompt as the
	// "chat defines" static block.
	Name string `json:"name"`
	// Note is meta text; never prompt text.
	Note string `json:"note,omitempty"`
	// Config is an opaque JSON slot for user-stored attachments
	// (promptbook references) and preferences. Shape is owned by the
	// consuming systems.
	Config map[string]any `json:"config,omitempty"`
	// UpdatedAt is the row's RFC3339Nano write token, returned by every
	// readable call. Empty means the row has no token yet, so the next
	// conditional write is unconditional.
	UpdatedAt string `json:"updated_at,omitempty"`
	// ExpectedUpdatedAt is request-only: the token the caller last read. A
	// non-empty value makes the write conditional; it is never persisted or
	// echoed.
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
}

// Manager exposes the profile.
type Manager struct {
	store *storage.Manager
	notify.Publisher
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager { return &Manager{store: store} }

// decodeProfile maps one storage row to the profile shape. A malformed config
// blob is tolerated: config is optional.
func decodeProfile(rec storage.UserRecord) Profile {
	p := Profile{Name: rec.Name, Note: rec.Note, UpdatedAt: rec.UpdatedAt}
	if strings.TrimSpace(rec.Config) != "" {
		_ = json.Unmarshal([]byte(rec.Config), &p.Config)
	}
	return p
}

// encodeProfile maps the profile shape to one storage row. UpdatedAt is
// server-issued on write, so the incoming value is never persisted.
func encodeProfile(p Profile) (storage.UserRecord, error) {
	var config string
	if len(p.Config) > 0 {
		b, err := json.Marshal(p.Config)
		if err != nil {
			return storage.UserRecord{}, fmt.Errorf("user: config: %w", err)
		}
		config = string(b)
	}
	return storage.UserRecord{ID: 1, Name: p.Name, Note: p.Note, Config: config}, nil
}

// Get returns the profile; a missing profile yields an empty one.
func (m *Manager) Get(ctx context.Context) (Profile, error) {
	rec, err := m.store.GetUser(ctx)
	if err != nil {
		return Profile{}, err
	}
	return decodeProfile(rec), nil
}

// Update validates and upserts the profile.
func (m *Manager) Update(ctx context.Context, p Profile) (Profile, error) {
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" {
		return Profile{}, fmt.Errorf("%w: name is required", apperr.ErrValidation)
	}
	rec, err := encodeProfile(p)
	if err != nil {
		return Profile{}, err
	}
	if err := m.store.UpdateUser(ctx, rec, p.ExpectedUpdatedAt); err != nil {
		return Profile{}, m.conflict(ctx, err)
	}
	// Identity and promptbook refs feed the static block.
	m.Emit(notify.Change{Kind: notify.KindProfile})
	return m.Get(ctx)
}

// conflict maps a stale conditional write onto the typed conflict carrying the
// freshly read profile, so the HTTP layer can return it as `current`.
func (m *Manager) conflict(ctx context.Context, err error) error {
	if !errors.Is(err, storage.ErrConflict) {
		return err
	}
	conflict := &apperr.ConflictError{Entity: "user"}
	if current, getErr := m.Get(ctx); getErr == nil {
		conflict.Current = current
	}
	return conflict
}

// UniverseOverride returns the per-universe config overrides (nil when
// absent or malformed). Connection data stays profile-scoped.
func (m *Manager) UniverseOverride(ctx context.Context, universe string) map[string]any {
	raw, err := m.store.GetUniverseOverride(ctx, universe)
	if err != nil || strings.TrimSpace(raw) == "" {
		return nil
	}
	var cfg map[string]any
	if json.Unmarshal([]byte(raw), &cfg) != nil {
		return nil
	}
	return cfg
}

// SetUniverseOverride upserts the per-universe config overrides.
func (m *Manager) SetUniverseOverride(ctx context.Context, universe string, cfg map[string]any) error {
	raw := "{}"
	if len(cfg) > 0 {
		b, err := json.Marshal(cfg)
		if err != nil {
			return fmt.Errorf("user: universe override: %w", err)
		}
		raw = string(b)
	}
	return m.store.SetUniverseOverride(ctx, universe, raw)
}

// ProfilePatch is a sparse profile update. Config is shallow-merged into the
// stored config and Clear removes keys, so two windows (or two settings
// screens) saving different domains can never drop each other's values the
// way a whole-object PUT can.
type ProfilePatch struct {
	Name   *string        `json:"name,omitempty"`
	Note   *string        `json:"note,omitempty"`
	Config map[string]any `json:"config,omitempty"`
	Clear  []string       `json:"clear,omitempty"`
	// ExpectedUpdatedAt is request-only: the token the caller last read. A
	// non-empty value makes the write conditional.
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
}

// ConfigDomains is the known `user.config` top-level domain set. It exists only
// to reject a clear-name typo; the merge policy itself is shape-driven
// (`sparse.MergeDeep`), so a new domain needs no code change here to be written
// or merged. Values are still open (the config is an escape hatch).
//
// Internal lifecycle markers (defaults_*, *_migrated) are deliberately absent:
// clearing one would re-run a one-time migration or re-add a shipped preset the
// user deleted, so a clear naming them is rejected.
var ConfigDomains = map[string]bool{
	"characters":          true,
	"chat":                true,
	"compressor":          true,
	"connections":         true,
	"debug":               true,
	"defaults_imported":   true,
	"defaults_seeded":     true,
	"generation":          true,
	"guided":              true,
	"history":             true,
	"image":               true,
	"instruct_grouping":   true,
	"layout":              true,
	"party":               true,
	"party_generation":    true,
	"party_prefix":        true,
	"party_suffix":        true,
	"promptbook":          true,
	"regex":               true,
	"scroll":              true,
	"ui":                  true,
	"universe_generation": true,
}

// Patch applies a sparse profile update and returns the merged profile with
// its new write token. The read, merge, and write run inside one storage
// transaction, so a concurrent patch (another window or settings screen)
// cannot interleave and drop a domain.
func (m *Manager) Patch(ctx context.Context, patch ProfilePatch) (Profile, error) {
	written, err := m.store.UpdateUserTx(ctx, patch.ExpectedUpdatedAt, func(rec storage.UserRecord) (storage.UserRecord, error) {
		current := decodeProfile(rec)
		if patch.Name != nil {
			current.Name = strings.TrimSpace(*patch.Name)
		}
		if patch.Note != nil {
			current.Note = *patch.Note
		}
		if current.Name == "" {
			return storage.UserRecord{}, fmt.Errorf("%w: name is required", apperr.ErrValidation)
		}
		if current.Config == nil {
			current.Config = map[string]any{}
		}
		cfg, err := sparse.MergeDeep(current.Config, patch.Config, patch.Clear, nil, ConfigDomains)
		if err != nil {
			return storage.UserRecord{}, err
		}
		current.Config = cfg
		return encodeProfile(current)
	})
	if err != nil {
		return Profile{}, m.conflict(ctx, err)
	}
	m.Emit(notify.Change{Kind: notify.KindProfile})
	return decodeProfile(written), nil
}

// PatchGuided stores one profile-owned guided template override. The
// read/merge/write runs in one transaction so a scope save cannot drop another
// scope's guide. Empty fields mean "inherit the profile base".
func (m *Manager) PatchGuided(ctx context.Context, scope, template, schema string) (Profile, error) {
	written, err := m.store.UpdateUserTx(ctx, "", func(rec storage.UserRecord) (storage.UserRecord, error) {
		current := decodeProfile(rec)
		if current.Config == nil {
			current.Config = map[string]any{}
		}
		guided, _ := current.Config["guided"].(map[string]any)
		if guided == nil {
			guided = map[string]any{}
		}
		guided[scope] = map[string]any{"template": template, "schema": schema}
		current.Config["guided"] = guided
		return encodeProfile(current)
	})
	if err != nil {
		return Profile{}, err
	}
	m.Emit(notify.Change{Kind: notify.KindProfile})
	return decodeProfile(written), nil
}

// ClearGuided removes one guided override so the scope falls back to the
// profile's seeded guide.
func (m *Manager) ClearGuided(ctx context.Context, scope string) (Profile, error) {
	written, err := m.store.UpdateUserTx(ctx, "", func(rec storage.UserRecord) (storage.UserRecord, error) {
		current := decodeProfile(rec)
		if guided, _ := current.Config["guided"].(map[string]any); guided != nil {
			delete(guided, scope)
			if len(guided) == 0 {
				delete(current.Config, "guided")
			} else {
				current.Config["guided"] = guided
			}
		}
		return encodeProfile(current)
	})
	if err != nil {
		return Profile{}, err
	}
	m.Emit(notify.Change{Kind: notify.KindProfile})
	return decodeProfile(written), nil
}
