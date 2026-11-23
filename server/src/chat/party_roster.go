package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// AddPartyMember inserts one NPC row with a monotonic id.
func (m *Manager) AddPartyMember(ctx context.Context, chatID int64, persona int64, rawConfig string) (storage.PartyMember, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	// Validate first: a rejected mutation must not finalize drafts or cancel
	// queued work.
	if persona < 1 {
		return storage.PartyMember{}, fmt.Errorf("%w: party persona must be > 0", apperr.ErrValidation)
	}
	if err := m.validatePersona(ctx, persona); err != nil {
		return storage.PartyMember{}, err
	}
	cfg, err := normalizePartyConfig(rawConfig)
	if err != nil {
		return storage.PartyMember{}, err
	}
	if err := m.commitAllDraftGroupsLocked(ctx, chatID); err != nil {
		return storage.PartyMember{}, err
	}
	m.ClearQueued(chatID)
	next, err := m.store.NextPartyID(ctx, chatID)
	if err != nil {
		return storage.PartyMember{}, err
	}
	member := storage.PartyMember{ID: next, Persona: persona, Config: cfg}
	if err := m.store.PutPartyMember(ctx, chatID, member); err != nil {
		return storage.PartyMember{}, err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return member, nil
}

// validatePersona checks a character reference when the character
// manager is wired (tests may run without it).
func (m *Manager) validatePersona(ctx context.Context, persona int64) error {
	if persona == 0 || m.characters == nil {
		return nil
	}
	if _, err := m.characters.Get(ctx, persona); err != nil {
		return fmt.Errorf("%w: character %d not found", apperr.ErrValidation, persona)
	}
	return nil
}

// normalizePartyConfig validates a raw JSON config blob and returns the
// compacted encoding ("" for an empty object). Unknown keys are
// preserved as a future escape hatch.
func normalizePartyConfig(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	var probe map[string]any
	if err := json.Unmarshal([]byte(raw), &probe); err != nil {
		return "", fmt.Errorf("%w: party config must be a JSON object", apperr.ErrValidation)
	}
	if err := validatePartyConfig(ParsePartyConfig(raw)); err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, []byte(raw)); err != nil {
		return "", fmt.Errorf("%w: party config must be a JSON object", apperr.ErrValidation)
	}
	if buf.String() == "{}" {
		return "", nil
	}
	return buf.String(), nil
}

// seedPartyRoster builds the roster rows for user.config.characters
// defaults. Missing names are skipped; the universe cast is NOT
// auto-seeded. Rows carry ID 0, assigned by storage inside the session
// transaction.
func (m *Manager) seedPartyRoster(ctx context.Context) ([]storage.PartyMember, error) {
	if m.characters == nil || m.users == nil {
		return nil, nil
	}
	profile, err := m.users.Get(ctx)
	if err != nil {
		return nil, err
	}
	names := stringList(profile.Config["characters"])
	if len(names) == 0 {
		return nil, nil
	}
	chars, err := m.characters.Resolve(ctx, names)
	if err != nil {
		return nil, err
	}
	out := make([]storage.PartyMember, 0, len(chars))
	for _, ch := range chars {
		if ch.Persona {
			continue
		}
		out = append(out, storage.PartyMember{Persona: ch.ID})
	}
	return out, nil
}

// stringList extracts a []string from an opaque config value.
func stringList(raw any) []string {
	switch v := raw.(type) {
	case []string:
		return v
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}
