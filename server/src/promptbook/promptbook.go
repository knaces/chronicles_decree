// Package promptbook owns user-defined shareable instruction
// supplements — the promptbook, named to match the lorebook.
//
// Contract:
//   - User-authored text bundles that supplement universe lore,
//     shareable across universes (referenced into a universe rather
//     than copied).
//   - Supplement, not override: fills gaps in universe instructions;
//     the universe's own instructions win on conflict.
//   - Referenced from the static block of the Scroll payload via
//     promptbook references baked at rebuild time.
//   - Referenced by NAME from universe cards (universe.json
//     "promptbook" array) and the user profile (config.promptbook).
//     Per-chat toggles (toggles.promptbook) turn references on/off.
//
// Dependency rule: consumed by scroll (static block) and universe
// (reference attachment).
package promptbook

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// Entry is one promptbook supplement bundle.
type Entry struct {
	// Name is the unique reference key used by universes/user config.
	Name string `json:"name"`
	// Note is meta text for UI/pickers; never prompt text.
	Note string `json:"note,omitempty"`
	// Text is the supplement prompt text.
	Text string `json:"text"`
	// Owner is '' for shared/public entries, 'local' for user-scoped.
	Owner     string  `json:"owner,omitempty"`
	Position  float64 `json:"position"`
	CreatedAt int64   `json:"created_at"`
	UpdatedAt int64   `json:"updated_at"`
}

// Manager owns promptbook CRUD over App_Core.db.
type Manager struct {
	store *storage.Manager
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager { return &Manager{store: store} }

// List returns all entries in display order.
func (m *Manager) List(ctx context.Context) ([]Entry, error) {
	recs, err := m.store.ListPromptbook(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(recs))
	for _, rec := range recs {
		out = append(out, fromRecord(rec))
	}
	return out, nil
}

// Get returns one entry by name; missing -> storage.ErrNotFound.
func (m *Manager) Get(ctx context.Context, name string) (Entry, error) {
	rec, err := m.store.GetPromptbook(ctx, strings.TrimSpace(name))
	if err != nil {
		return Entry{}, err
	}
	return fromRecord(rec), nil
}

// Upsert validates and stores one entry (PUT-by-name semantics: an
// existing entry is updated, not duplicated).
func (m *Manager) Upsert(ctx context.Context, entry Entry) (Entry, error) {
	entry.Name = strings.TrimSpace(entry.Name)
	entry.Text = strings.TrimSpace(entry.Text)
	entry.Owner = strings.TrimSpace(entry.Owner)
	if entry.Name == "" {
		return Entry{}, fmt.Errorf("%w: promptbook name is required", apperr.ErrValidation)
	}
	if entry.Text == "" {
		return Entry{}, fmt.Errorf("%w: promptbook text is required", apperr.ErrValidation)
	}
	rec, err := m.store.UpsertPromptbook(ctx, storage.PromptbookRecord{
		Name:  entry.Name,
		Note:  entry.Note,
		Text:  entry.Text,
		Owner: entry.Owner,
	})
	if err != nil {
		return Entry{}, err
	}
	return fromRecord(rec), nil
}

// Delete removes one entry by name. References left behind are
// tolerated and skipped at rebuild time (decision: dangling refs are
// allowed; the library is separate from the cards that cite it).
func (m *Manager) Delete(ctx context.Context, name string) error {
	return m.store.DeletePromptbook(ctx, strings.TrimSpace(name))
}

// Resolve maps reference names to entries in reference order. Missing
// entries are skipped (a card may cite an entry the library lacks
// yet); duplicate references are included once (first wins).
func (m *Manager) Resolve(ctx context.Context, names []string) ([]Entry, error) {
	out := make([]Entry, 0, len(names))
	seen := make(map[string]bool, len(names))
	for _, raw := range names {
		name := strings.TrimSpace(raw)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		entry, err := m.Get(ctx, name)
		if errors.Is(err, storage.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	return out, nil
}

func fromRecord(rec storage.PromptbookRecord) Entry {
	return Entry{
		Name: rec.Name, Note: rec.Note, Text: rec.Text, Owner: rec.Owner,
		Position: rec.Position, CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
	}
}
