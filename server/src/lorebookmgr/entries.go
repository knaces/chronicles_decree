package lorebookmgr

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/storage"
)

// GetEntry returns one entry by name.
func (m *Manager) GetEntry(ctx context.Context, t Target, name string) (lorebooks.Entry, bool, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return lorebooks.Entry{}, false, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return lorebooks.Entry{}, false, fmt.Errorf("%w: entry name is required", apperr.ErrValidation)
	}
	entries, err := m.entriesFor(ctx, target)
	if err != nil {
		return lorebooks.Entry{}, false, err
	}
	for _, entry := range entries {
		if strings.EqualFold(entry.Name, name) {
			return entry, true, nil
		}
	}
	return lorebooks.Entry{}, false, nil
}

// CreateEntry adds one entry; existing names return ErrInUse.
func (m *Manager) CreateEntry(ctx context.Context, t Target, name string, spec lorebooks.Spec) (lorebooks.Entry, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	if _, exists, err := m.GetEntry(ctx, target, name); err != nil {
		return lorebooks.Entry{}, err
	} else if exists {
		return lorebooks.Entry{}, storage.ErrInUse
	}
	entry, err := m.putEntry(ctx, target, name, spec)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	m.emit(target, notify.ActionAdded, entry.ID)
	return entry, nil
}

// UpdateEntry replaces an existing entry; missing names return ErrNotFound.
func (m *Manager) UpdateEntry(ctx context.Context, t Target, name string, spec lorebooks.Spec) (lorebooks.Entry, error) {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	existing, exists, err := m.GetEntry(ctx, target, name)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	if !exists {
		return lorebooks.Entry{}, storage.ErrNotFound
	}
	entry, err := m.putEntry(ctx, target, existing.Name, spec)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	action := notify.ActionUpdated
	if strings.TrimSpace(existing.Compressed) != strings.TrimSpace(entry.Compressed) {
		action = notify.ActionCompressed
	}
	m.emit(target, action, entry.ID)
	return entry, nil
}

// DeleteEntry removes one entry; missing names return ErrNotFound.
func (m *Manager) DeleteEntry(ctx context.Context, t Target, name string) error {
	target, err := m.validateTarget(ctx, t)
	if err != nil {
		return err
	}
	entry, exists, err := m.GetEntry(ctx, target, name)
	if err != nil {
		return err
	}
	if !exists {
		return storage.ErrNotFound
	}
	h, err := m.homeFor(target)
	if err != nil {
		return err
	}
	if err := h.deleteEntry(ctx, entry.Name); err != nil {
		return err
	}
	m.emit(target, notify.ActionDeleted, entry.ID)
	return nil
}

// emit publishes one lorebook change. Entry actions carry the stored entry
// id (the scroll anchor); whole-book writes pass 0.
func (m *Manager) emit(target Target, action notify.Action, refID int64) {
	scope, chatID, ok := notifyScope(target)
	if !ok {
		return
	}
	m.Emit(notify.Change{
		Kind: notify.KindLorebook, Scope: scope, Target: target.ID,
		ChatID: chatID, RefID: refID, Action: action,
	})
}

// notifyScope maps a public target to its bus scope (chat targets also
// carry the numeric chat id).
func (m *Manager) putEntry(ctx context.Context, target Target, name string, spec lorebooks.Spec) (lorebooks.Entry, error) {
	normalized, err := spec.Normalize(name)
	if err != nil {
		return lorebooks.Entry{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	h, err := m.homeFor(target)
	if err != nil {
		return lorebooks.Entry{}, err
	}
	return h.putEntry(ctx, normalized)
}

func (m *Manager) entriesFor(ctx context.Context, target Target) ([]lorebooks.Entry, error) {
	if target.Type == TypeUser {
		name, err := m.canonicalBookName(ctx, target.ID)
		if err != nil {
			return nil, err
		}
		target.ID = name
	}
	h, err := m.homeFor(target)
	if err != nil {
		return nil, err
	}
	return h.entries(ctx)
}

func entryFromRecord(home string, id int64, name, config string, rowEnabled bool) (lorebooks.Entry, error) {
	var spec lorebooks.Spec
	if strings.TrimSpace(config) != "" {
		if err := json.Unmarshal([]byte(config), &spec); err != nil {
			return lorebooks.Entry{}, fmt.Errorf("lorebook %q config: %w", name, err)
		}
	}
	entry, err := spec.Normalize(name)
	if err != nil {
		return lorebooks.Entry{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	entry.Home = home
	entry.ID = id
	entry.Enabled = entry.Enabled && rowEnabled
	return entry, nil
}

func enabledOf(spec lorebooks.Spec) bool {
	if spec.Enabled == nil {
		return true
	}
	return *spec.Enabled
}
