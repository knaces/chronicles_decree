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
//   - Quick replies are user-scoped (spec §7 macro quick reply); the
//     type lives in quickreplies.go as a stub until their engine lands.
//
// Dependency rule: user → storage only. Consumers (scroll for the
// chat-defines block, chat for future attachments) import user.
package user

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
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
}

// Manager exposes the profile.
type Manager struct {
	store *storage.Manager
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager { return &Manager{store: store} }

// Get returns the profile; a missing profile yields an empty one.
func (m *Manager) Get(ctx context.Context) (Profile, error) {
	rec, err := m.store.GetUser(ctx)
	if err != nil {
		return Profile{}, err
	}
	p := Profile{Name: rec.Name, Note: rec.Note}
	if strings.TrimSpace(rec.Config) != "" {
		_ = json.Unmarshal([]byte(rec.Config), &p.Config) // tolerate bad blob: config is optional
	}
	return p, nil
}

// Update validates and upserts the profile.
func (m *Manager) Update(ctx context.Context, p Profile) (Profile, error) {
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" {
		return Profile{}, fmt.Errorf("%w: name is required", apperr.ErrValidation)
	}
	var config string
	if len(p.Config) > 0 {
		b, err := json.Marshal(p.Config)
		if err != nil {
			return Profile{}, fmt.Errorf("user: config: %w", err)
		}
		config = string(b)
	}
	if err := m.store.UpdateUser(ctx, storage.UserRecord{
		ID: 1, Name: p.Name, Note: p.Note, Config: config,
	}); err != nil {
		return Profile{}, err
	}
	return m.Get(ctx)
}
