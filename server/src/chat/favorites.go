// Chat favorites: a compact, per-chat list of starred lorebook entries for
// quick edits. The entry stays in its owning book (chat, universe, or an
// attached user book); this package only stores the reference and resolves it
// for the panel.
package chat

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
)

// MaxChatFavorites keeps the star list a shortlist rather than a second book.
const MaxChatFavorites = 24

// FavoriteView is one resolved starred reference. Missing is true when the
// owning entry (or book) no longer exists; the panel still offers unstar.
type FavoriteView struct {
	ID       int64           `json:"id"`
	Scope    string          `json:"scope"`
	Book     string          `json:"book"`
	Name     string          `json:"name"`
	Position int64           `json:"position"`
	Missing  bool            `json:"missing,omitempty"`
	Spec     *lorebooks.Spec `json:"spec,omitempty"`
}

// ListFavorites returns the chat's starred entries in panel order.
func (m *Manager) ListFavorites(ctx context.Context, chatID int64) ([]FavoriteView, error) {
	records, err := m.store.ListChatFavorites(ctx, chatID)
	if err != nil {
		return nil, err
	}
	out := make([]FavoriteView, 0, len(records))
	for _, rec := range records {
		view := FavoriteView{
			ID: rec.ID, Scope: rec.Scope, Book: rec.Book, Name: rec.Name,
			Position: rec.Position,
		}
		target, err := favoriteTarget(chatID, rec.Scope, rec.Book)
		if err != nil || m.lorebooks == nil {
			view.Missing = true
			out = append(out, view)
			continue
		}
		entry, ok, err := m.lorebooks.GetEntry(ctx, target, rec.Name)
		if err != nil || !ok {
			view.Missing = true
			out = append(out, view)
			continue
		}
		spec := entry.Spec()
		view.Spec = &spec
		out = append(out, view)
	}
	return out, nil
}

// AddFavorite stars one existing lorebook entry. It is idempotent and
// enforces the shortlist cap.
func (m *Manager) AddFavorite(ctx context.Context, chatID int64, scope, book, name string) (FavoriteView, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	scope = strings.TrimSpace(scope)
	book = strings.TrimSpace(book)
	name = strings.TrimSpace(name)
	target, err := favoriteTarget(chatID, scope, book)
	if err != nil {
		return FavoriteView{}, err
	}
	if name == "" {
		return FavoriteView{}, fmt.Errorf("%w: entry name is required", apperr.ErrValidation)
	}
	if m.lorebooks == nil {
		return FavoriteView{}, fmt.Errorf("%w: lorebook manager is not wired", apperr.ErrNotConfigured)
	}
	entry, ok, err := m.lorebooks.GetEntry(ctx, target, name)
	if err != nil {
		return FavoriteView{}, err
	}
	if !ok {
		return FavoriteView{}, fmt.Errorf("%w: lorebook entry %q not found", apperr.ErrValidation, name)
	}
	existing, err := m.store.ListChatFavorites(ctx, chatID)
	if err != nil {
		return FavoriteView{}, err
	}
	already := false
	for _, rec := range existing {
		if rec.Scope == scope && rec.Book == book && rec.Name == name {
			already = true
			break
		}
	}
	if !already && len(existing) >= MaxChatFavorites {
		return FavoriteView{}, fmt.Errorf("%w: at most %d starred entries", apperr.ErrValidation, MaxChatFavorites)
	}
	rec, err := m.store.AddChatFavorite(ctx, chatID, scope, book, name)
	if err != nil {
		return FavoriteView{}, err
	}
	spec := entry.Spec()
	return FavoriteView{
		ID: rec.ID, Scope: rec.Scope, Book: rec.Book, Name: rec.Name,
		Position: rec.Position, Spec: &spec,
	}, nil
}

// RemoveFavorite unstars one reference by id (missing is a no-op).
func (m *Manager) RemoveFavorite(ctx context.Context, chatID, id int64) error {
	if id <= 0 {
		return fmt.Errorf("%w: favorite id is required", apperr.ErrValidation)
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.store.DeleteChatFavorite(ctx, chatID, id)
}

// ReorderFavorites writes the panel order; unlisted references stay after.
func (m *Manager) ReorderFavorites(ctx context.Context, chatID int64, ids []int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.store.ReorderChatFavorites(ctx, chatID, ids)
}

// favoriteTarget maps one stored reference to the lorebook target.
func favoriteTarget(chatID int64, scope, book string) (lorebookmgr.Target, error) {
	switch scope {
	case string(lorebookmgr.TypeChat):
		if chatID <= 0 {
			return lorebookmgr.Target{}, fmt.Errorf("%w: chat id is required", apperr.ErrValidation)
		}
		return lorebookmgr.Target{Type: lorebookmgr.TypeChat, ID: strconv.FormatInt(chatID, 10)}, nil
	case string(lorebookmgr.TypeUniverse):
		if book == "" {
			return lorebookmgr.Target{}, fmt.Errorf("%w: universe name is required", apperr.ErrValidation)
		}
		return lorebookmgr.Target{Type: lorebookmgr.TypeUniverse, ID: book}, nil
	case string(lorebookmgr.TypeUser):
		if book == "" {
			return lorebookmgr.Target{}, fmt.Errorf("%w: user book name is required", apperr.ErrValidation)
		}
		return lorebookmgr.Target{Type: lorebookmgr.TypeUser, ID: book}, nil
	default:
		return lorebookmgr.Target{}, fmt.Errorf("%w: favorite scope %q must be chat|universe|user", apperr.ErrValidation, scope)
	}
}
