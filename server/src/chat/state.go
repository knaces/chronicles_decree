// Chat state notes: named per-chat text entries injected into the
// prompt (default volatile placement). This is the small, generic
// substrate future state trackers (dice, inventory, goals, scene) reuse.
package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/scroll"
)

const (
	maxStateEntries = 64
	maxStateNameLen = 120
	maxStateTextLen = 8000
	stateOrderLimit = 10000
)

// StateEntry is the public chat-state note shape (owned by
// chatsettings so scroll renders the same contract).
type StateEntry = chatsettings.StateEntry

// ListState returns the chat's state notes in stored order.
func (m *Manager) ListState(ctx context.Context, chatID int64) ([]StateEntry, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return chatsettings.ParseState(settings[chatsettings.State]), nil
}

// StateEnabled reports the chat-level state toggle (default on).
func (m *Manager) StateEnabled(ctx context.Context, chatID int64) (bool, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return false, err
	}
	return chatsettings.StateEnabled(settings), nil
}

// PutState replaces the chat's state notes. Notes are cheap prompt
// input, so the scroll engine only re-renders the state blocks.
func (m *Manager) PutState(ctx context.Context, chatID int64, entries []StateEntry) ([]StateEntry, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	normalized, err := normalizeState(entries)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(normalized)
	if err != nil {
		return nil, fmt.Errorf("chat: encode state: %w", err)
	}
	if err := m.store.SetUniverseSetting(ctx, chatID, chatsettings.State, string(raw)); err != nil {
		return nil, err
	}
	// Activity bump keeps the session window alive, matching other
	// chat-level edits.
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return nil, err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeState})
	return normalized, nil
}

// SetStateEnabled flips the chat-level state toggle.
func (m *Manager) SetStateEnabled(ctx context.Context, chatID int64, enabled bool) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	value := "true"
	if !enabled {
		value = "false"
	}
	if err := m.store.SetUniverseSetting(ctx, chatID, chatsettings.StateToggle, value); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeState})
	return nil
}

// normalizeState validates and canonicalizes the note list: trimmed
// unique names, explicit placement, clamped order.
func normalizeState(entries []StateEntry) ([]StateEntry, error) {
	if len(entries) > maxStateEntries {
		return nil, fmt.Errorf("%w: at most %d state entries", apperr.ErrValidation, maxStateEntries)
	}
	out := make([]StateEntry, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for i, entry := range entries {
		name := strings.TrimSpace(entry.Name)
		if name == "" {
			return nil, fmt.Errorf("%w: state entry %d needs a name", apperr.ErrValidation, i+1)
		}
		if utf8.RuneCountInString(name) > maxStateNameLen {
			return nil, fmt.Errorf("%w: state entry name %q is too long", apperr.ErrValidation, name)
		}
		if seen[name] {
			return nil, fmt.Errorf("%w: duplicate state entry %q", apperr.ErrValidation, name)
		}
		seen[name] = true
		text := strings.TrimSpace(entry.Text)
		if utf8.RuneCountInString(text) > maxStateTextLen {
			return nil, fmt.Errorf("%w: state entry %q is too long", apperr.ErrValidation, name)
		}
		section := entry.SectionOr()
		order := entry.Order
		if order > stateOrderLimit {
			order = stateOrderLimit
		}
		if order < -stateOrderLimit {
			order = -stateOrderLimit
		}
		out = append(out, StateEntry{
			Name: name, Note: strings.TrimSpace(entry.Note), Text: text,
			Section: section, Order: order, Enabled: entry.Enabled,
		})
	}
	return out, nil
}
