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

	"chronicles-decree/server/src/apperr"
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
	notify.Publisher
}

// New builds the unified manager.
func New(store *storage.Manager, universes *universe.Manager) *Manager {
	return &Manager{store: store, universes: universes}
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
