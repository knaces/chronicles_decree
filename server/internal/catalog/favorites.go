package catalog

import (
	"context"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/storage"
)

// Favorites are a per-profile mark on a library entity. They are not content:
// no version, fingerprint, revision, or bundle carries them. The catalog is the
// only writer of entity_favorite; storage triggers drop rows with their entity.

// SetFavorite marks or unmarks one universe, character, lorebook, or
// promptbook entry.
func (s *Service) SetFavorite(ctx context.Context, kind, id string, favorite bool) error {
	var err error
	switch kind {
	case bundle.KindUniverse:
		_, err = s.universes.Get(ctx, id)
	case bundle.KindCharacter:
		_, err = s.characters.Get(ctx, id)
	case bundle.KindLorebook:
		_, err = s.lorebooks.GetBook(ctx, id)
	case bundle.KindPromptbook:
		_, err = s.promptbook.Get(ctx, id)
	default:
		err = apperr.Validation("kind cannot be a favorite", kind)
	}
	if err != nil {
		return err
	}
	return s.db.Write(ctx, func(tx storage.Tx) error {
		if !favorite {
			_, err := tx.Exec(ctx, `DELETE FROM entity_favorite WHERE kind = ? AND entity_id = ?`, kind, id)
			return err
		}
		_, err := tx.Exec(ctx, `INSERT OR IGNORE INTO entity_favorite (kind, entity_id, created_at) VALUES (?, ?, ?)`,
			kind, id, s.now().UnixMilli())
		return err
	})
}

// Favorites returns the favorite ids of one kind.
func (s *Service) Favorites(ctx context.Context, kind string) (map[string]bool, error) {
	out := map[string]bool{}
	err := s.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT entity_id FROM entity_favorite WHERE kind = ?`, kind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			out[id] = true
		}
		return rows.Err()
	})
	return out, err
}
