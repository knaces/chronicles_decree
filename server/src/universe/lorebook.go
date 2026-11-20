package universe

import (
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/lorebooks"
)

// LorebookEntries returns the normalized lorebook entries for a card.
func (m *Manager) LorebookEntries(name string) ([]lorebooks.Entry, bool, error) {
	card, ok := m.Get(name)
	if !ok {
		return nil, false, nil
	}
	entries, err := card.LorebookEntries()
	if err != nil {
		return nil, true, err
	}
	return entries, true, nil
}

// PutLorebook upserts one rule in a universe card and persists the card.
func (m *Manager) PutLorebook(universeName, rule string, spec lorebooks.Spec) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	universeName = strings.TrimSpace(universeName)
	rule = strings.TrimSpace(rule)
	if universeName == "" || rule == "" {
		return fmt.Errorf("%w: universe and rule name are required", apperr.ErrValidation)
	}
	m.mu.RLock()
	card, ok := m.byName[universeName]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	if card.Lorebook == nil {
		card.Lorebook = map[string]lorebooks.Spec{}
	}
	card.Lorebook[rule] = spec
	_, err := m.saveLocked(card, true, false)
	return err
}

// DeleteLorebook removes one rule from a universe card and persists it.
func (m *Manager) DeleteLorebook(universeName, rule string) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	universeName = strings.TrimSpace(universeName)
	rule = strings.TrimSpace(rule)
	if universeName == "" || rule == "" {
		return fmt.Errorf("%w: universe and rule name are required", apperr.ErrValidation)
	}
	m.mu.RLock()
	card, ok := m.byName[universeName]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	if card.Lorebook != nil {
		delete(card.Lorebook, rule)
	}
	_, err := m.saveLocked(card, true, false)
	return err
}

// ReplaceLorebook replaces a universe card's entire lorebook map.
func (m *Manager) ReplaceLorebook(universeName string, entries map[string]lorebooks.Spec) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	universeName = strings.TrimSpace(universeName)
	if universeName == "" {
		return fmt.Errorf("%w: universe name is required", apperr.ErrValidation)
	}
	m.mu.RLock()
	card, ok := m.byName[universeName]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	card.Lorebook = entries
	_, err := m.saveLocked(card, true, false)
	return err
}

// Get returns one universe by name.
