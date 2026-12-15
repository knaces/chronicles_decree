// Package quickreplies owns profile-scoped composer snippets: named text
// with an optional slash shortcut (`/hi`) and category, ordered by
// position. Text may contain prompt macros and `/image`; expansion happens
// at send time in the composer, never at insert time.
package quickreplies

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// QuickReply is one reusable snippet.
type QuickReply struct {
	Name     string  `json:"name"`
	Text     string  `json:"text"`
	Shortcut string  `json:"shortcut,omitempty"`
	Category string  `json:"category,omitempty"`
	Position float64 `json:"position"`
	// CreatedAt/UpdatedAt are unix seconds.
	CreatedAt int64 `json:"created_at"`
	UpdatedAt int64 `json:"updated_at"`
	// UpdatedAtToken is the RFC3339Nano write token returned by every read.
	// Empty means the row predates the token column.
	UpdatedAtToken string `json:"updated_at_token,omitempty"`
	// ExpectedUpdatedAt is request-only: the token the caller last read. A
	// non-empty value makes the write conditional; it is never persisted.
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
}

// Manager owns the profile quick reply list.
type Manager struct {
	store *storage.Manager
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager {
	return &Manager{store: store}
}

// List returns entries in display order.
func (m *Manager) List(ctx context.Context) ([]QuickReply, error) {
	recs, err := m.store.ListQuickReplies(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]QuickReply, 0, len(recs))
	for _, rec := range recs {
		out = append(out, fromRecord(rec))
	}
	return out, nil
}

// Get returns one entry by name; missing -> storage.ErrNotFound.
func (m *Manager) Get(ctx context.Context, name string) (QuickReply, error) {
	rec, err := m.store.GetQuickReply(ctx, strings.TrimSpace(name))
	if err != nil {
		return QuickReply{}, err
	}
	return fromRecord(rec), nil
}

// Upsert creates or replaces one entry by name. CreatedAt and position are
// preserved across updates; new entries append to the list.
func (m *Manager) Upsert(ctx context.Context, q QuickReply) (QuickReply, error) {
	q = normalize(q)
	if err := m.validate(q); err != nil {
		return QuickReply{}, err
	}
	list, err := m.List(ctx)
	if err != nil {
		return QuickReply{}, err
	}
	if q.Shortcut != "" {
		for _, other := range list {
			if other.Name != q.Name && strings.EqualFold(other.Shortcut, q.Shortcut) {
				return QuickReply{}, fmt.Errorf("quick reply shortcut %q is already used by %q: %w",
					q.Shortcut, other.Name, storage.ErrInUse)
			}
		}
	}
	rec, err := m.store.UpsertQuickReply(ctx, storage.QuickReplyRecord{
		Name: q.Name, Text: q.Text, Shortcut: q.Shortcut, Category: q.Category,
	}, q.ExpectedUpdatedAt)
	if err != nil {
		if errors.Is(err, storage.ErrConflict) {
			conflict := &apperr.ConflictError{Entity: "quick reply"}
			if current, getErr := m.Get(ctx, q.Name); getErr == nil {
				conflict.Current = current
			}
			return QuickReply{}, conflict
		}
		return QuickReply{}, err
	}
	return fromRecord(rec), nil
}

// Delete removes one entry by name.
func (m *Manager) Delete(ctx context.Context, name string) error {
	return m.store.DeleteQuickReply(ctx, strings.TrimSpace(name))
}

// Reorder applies the given name order. Names not listed keep their
// relative order after the listed ones, so a stale client cannot drop
// entries. Unknown names are ignored rather than failing the whole list.
func (m *Manager) Reorder(ctx context.Context, names []string) ([]QuickReply, error) {
	list, err := m.List(ctx)
	if err != nil {
		return nil, err
	}
	known := make(map[string]bool, len(list))
	for _, item := range list {
		known[item.Name] = true
	}
	ordered := make([]string, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, name := range names {
		name = strings.TrimSpace(name)
		if !known[name] || seen[name] {
			continue
		}
		seen[name] = true
		ordered = append(ordered, name)
	}
	for _, item := range list {
		if !seen[item.Name] {
			ordered = append(ordered, item.Name)
		}
	}
	if err := m.store.SetQuickReplyPositions(ctx, ordered); err != nil {
		return nil, err
	}
	return m.List(ctx)
}

func (m *Manager) validate(q QuickReply) error {
	if q.Name == "" {
		return fmt.Errorf("%w: quick reply name is required", apperr.ErrValidation)
	}
	if utf8.RuneCountInString(q.Name) > 100 {
		return fmt.Errorf("%w: quick reply name is too long", apperr.ErrValidation)
	}
	if q.Text == "" {
		return fmt.Errorf("%w: quick reply %q: text is required", apperr.ErrValidation, q.Name)
	}
	if utf8.RuneCountInString(q.Shortcut) > 32 {
		return fmt.Errorf("%w: quick reply %q: shortcut is too long", apperr.ErrValidation, q.Name)
	}
	if err := validateShortcut(q.Shortcut); err != nil {
		return fmt.Errorf("%w: quick reply %q: %v", apperr.ErrValidation, q.Name, err)
	}
	if utf8.RuneCountInString(q.Category) > 64 {
		return fmt.Errorf("%w: quick reply %q: category is too long", apperr.ErrValidation, q.Name)
	}
	return nil
}

// normalize trims fields, forces a leading slash on shortcuts, and
// rejects reserved or malformed ones.
func normalize(q QuickReply) QuickReply {
	q.Name = strings.TrimSpace(q.Name)
	q.Text = strings.TrimSpace(q.Text)
	q.Category = strings.TrimSpace(q.Category)
	q.Shortcut = strings.TrimSpace(q.Shortcut)
	if q.Shortcut != "" {
		if !strings.HasPrefix(q.Shortcut, "/") {
			q.Shortcut = "/" + q.Shortcut
		}
		q.Shortcut = strings.ToLower(q.Shortcut)
	}
	return q
}

// validateShortcut reports a reserved or malformed slash token.
func validateShortcut(shortcut string) error {
	if shortcut == "" {
		return nil
	}
	if strings.ContainsAny(shortcut, " \t\r\n") {
		return fmt.Errorf("shortcut %q cannot contain spaces", shortcut)
	}
	switch shortcut {
	// Mirror webui/app/src/state/commands.ts: a shortcut that dispatches a
	// prompt command never expands, so storing one would be a dead entry.
	case "/image", "/img", "/search", "/party", "/db", "/roll":
		return fmt.Errorf("shortcut %q is reserved", shortcut)
	}
	return nil
}

func fromRecord(rec storage.QuickReplyRecord) QuickReply {
	return QuickReply{
		Name: rec.Name, Text: rec.Text, Shortcut: rec.Shortcut,
		Category: rec.Category, Position: rec.Position,
		CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
		UpdatedAtToken: rec.UpdatedAtToken,
	}
}
