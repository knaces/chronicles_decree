// Chat state notes: named per-chat text entries injected into the
// prompt (default volatile placement). This is the small, generic
// substrate future state trackers (dice, inventory, goals, scene) reuse.
package chat

import (
	"context"
	"fmt"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/scroll"
)

const (
	maxStateEntries = 512
	maxStateNameLen = 120
	maxStateTextLen = 8000
	stateOrderLimit = 10000
)

// StateEntry is the public chat-state note shape (owned by
// chatsettings so scroll renders the same contract).
type StateEntry = chatsettings.StateEntry

// ListState returns the chat's state notes in stored order.
func (m *Manager) ListState(ctx context.Context, chatID int64) ([]StateEntry, error) {
	records, err := m.store.ListChatState(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return chatsettings.FromRecords(records), nil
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
	if err := m.store.ReplaceChatState(ctx, chatID, chatsettings.ToRecords(normalized)); err != nil {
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

// PutStateEntry upserts one note by name (per-row write used by trackers).
func (m *Manager) PutStateEntry(ctx context.Context, chatID int64, entry StateEntry) (StateEntry, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	normalized, err := normalizeState([]StateEntry{entry})
	if err != nil {
		return StateEntry{}, err
	}
	if err := m.store.PutChatState(ctx, chatID, chatsettings.ToRecord(normalized[0])); err != nil {
		return StateEntry{}, err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return StateEntry{}, err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeState})
	return normalized[0], nil
}

// DeleteStateEntry removes one note by name.
func (m *Manager) DeleteStateEntry(ctx context.Context, chatID int64, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return fmt.Errorf("%w: state entry name is required", apperr.ErrValidation)
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.store.DeleteChatState(ctx, chatID, name); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeState})
	return nil
}

// ActionEnabled reports one chat-level action toggle (default off).
func (m *Manager) ActionEnabled(ctx context.Context, chatID int64, name string) (bool, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return false, err
	}
	return chatsettings.ActionEnabled(settings, name), nil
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
			Writable: entry.Writable,
		})
	}
	return out, nil
}

// extractReplyBlocks strips the model's registered reply blocks (<db>,
// <state>) from a final reply. <state> updates are applied to the writable
// notes only for main replies (main=true); party variants never write state.
// <db> bodies are returned in the result for execution after draft creation.
func (m *Manager) extractReplyBlocks(ctx context.Context, chatID int64, final string, main bool, replyCtx action.ReplyContext) action.Result {
	return m.runReplyActions(ctx, chatID, final, main, replyCtx)
}

// applyStateWrites merges model note updates into the chat's writable
// notes. Unknown names, disabled notes, empty updates, and over-long text
// are ignored; notes are never created or cleared here.
func (m *Manager) applyStateWrites(ctx context.Context, chatID int64, updates map[string]string) error {
	if len(updates) == 0 {
		return nil
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return err
	}
	if !chatsettings.StateEnabled(settings) {
		return nil
	}
	records, err := m.store.ListChatState(ctx, chatID)
	if err != nil {
		return err
	}
	changed := false
	for i := range records {
		record := &records[i]
		if !record.Writable || !record.Enabled {
			continue
		}
		text, ok := updates[record.Name]
		if !ok {
			continue
		}
		text = strings.TrimSpace(text)
		if text == "" || utf8.RuneCountInString(text) > maxStateTextLen {
			continue
		}
		if text == strings.TrimSpace(record.Text) {
			continue
		}
		record.Text = text
		changed = true
	}
	if !changed {
		return nil
	}
	if err := m.store.ReplaceChatState(ctx, chatID, records); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeState})
	return nil
}
