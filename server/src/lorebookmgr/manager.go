// Package lorebookmgr owns lorebook books and entries across the three
// public scopes: user (G4), universe (G2), and chat (G1).
//
// A "book" is the whole entry collection for one type+id:
//   - user: id = profile name (one local user)
//   - universe: id = universe name
//   - chat: id = numeric chat id
//
// `/lorebooks` lists books and manages whole books or single entries
// through `scope`, `lorebook`, `entry`, and `chat` query arguments. The
// trigger engine stays in lorebooks; this package owns storage mapping
// and target validation.
package lorebookmgr

import (
	"context"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

type Compressor interface {
	Compress(ctx context.Context, text string, rate float64) (string, error)
}

// Manager owns cross-scope lorebook books.
type Manager struct {
	store      *storage.Manager
	universes  *universe.Manager
	compressor Compressor
	now        func() time.Time
	notify.Publisher
}

// New builds the unified manager.
func New(store *storage.Manager, universes *universe.Manager) *Manager {
	return &Manager{store: store, universes: universes, now: time.Now}
}

// SetNow injects the clock used to stamp new user book names (tests).
func (m *Manager) SetNow(now func() time.Time) {
	if now != nil {
		m.now = now
	}
}

// nowTime is the identity clock.
func (m *Manager) nowTime() time.Time {
	if m.now == nil {
		return time.Now()
	}
	return m.now()
}

// canonicalBookName resolves a user-book reference: an existing display match
// keeps its canonical name, a prefixed name is taken as-is, and a plain new
// name is allocated under today's code.
func (m *Manager) canonicalBookName(ctx context.Context, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("%w: user lorebook name is required", apperr.ErrValidation)
	}
	if identity.HasPrefix(raw) {
		return raw, nil
	}
	recs, err := m.store.ListLorebookBooks(ctx, string(TypeUser))
	if err != nil {
		return "", err
	}
	taken := make(map[string]bool, len(recs))
	for _, rec := range recs {
		taken[rec.Name] = true
		if strings.EqualFold(identity.DisplayName(rec.Name), raw) {
			return rec.Name, nil
		}
	}
	return identity.Allocate(identity.Prefix(m.nowTime()), raw, func(candidate string) bool {
		return taken[candidate]
	})
}

// newBookName allocates a fresh canonical name for a create (a same-display
// book gets the next identity slot instead of failing).
func (m *Manager) newBookName(ctx context.Context, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", fmt.Errorf("%w: user lorebook name is required", apperr.ErrValidation)
	}
	if identity.HasPrefix(raw) {
		return raw, nil
	}
	recs, err := m.store.ListLorebookBooks(ctx, string(TypeUser))
	if err != nil {
		return "", err
	}
	taken := make(map[string]bool, len(recs))
	for _, rec := range recs {
		taken[rec.Name] = true
	}
	return identity.Allocate(identity.Prefix(m.nowTime()), raw, func(candidate string) bool {
		return taken[candidate]
	})
}

// SetCompressor wires the manual compression preview provider.
func (m *Manager) SetCompressor(c Compressor) { m.compressor = c }

// PreviewCompress returns a compressed candidate for text without writing it.
func (m *Manager) PreviewCompress(ctx context.Context, text string, rate float64) (string, error) {
	if m.compressor == nil {
		return text, fmt.Errorf("%w: compressor unavailable", apperr.ErrNotConfigured)
	}
	out, err := m.compressor.Compress(ctx, text, rate)
	if err != nil {
		return text, fmt.Errorf("%w: %v", apperr.ErrNotConfigured, err)
	}
	if strings.TrimSpace(out) == "" {
		return text, fmt.Errorf("%w: compressor returned empty text", apperr.ErrValidation)
	}
	return out, nil
}
