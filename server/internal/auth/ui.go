package auth

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// SetUI sets the interface the caller's account lands in. Whether there is one
// of that name is the HTTP edge's to know.
func (m *Manager) SetUI(ctx context.Context, ac AuthContext, ui string) (Account, error) {
	var out Account
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE account SET ui = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
			ui, m.nowMs(), ac.Account.ID); err != nil {
			return err
		}
		acct, err := loadAccount(ctx, tx, ac.Account.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		out = acct.Account
		return err
	})
	return out, normalizeErr(err)
}
