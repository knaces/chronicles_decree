package compress

import (
	"context"
	"errors"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// WriteCompressed conditionally writes the compressed form of a turn in one
// transaction. The write succeeds only when the lease token is valid for the
// active lease (or the lease is absent/expired and no token is supplied), the
// row text still equals source, and the row is still uncompressed or marked to be compressed again. A stale
// source, lost lease, or already-compressed row is a no-op returning false.
func WriteCompressed(ctx context.Context, db *storage.DB, turnID, source, text, leaseToken, model string, now time.Time) (bool, error) {
	if strings.TrimSpace(text) == "" {
		return false, apperr.Validation("compressed text is required", "text")
	}
	nowMs := now.UnixMilli()
	written := false
	err := db.Write(ctx, func(tx storage.Tx) error {
		var rowText string
		var open bool
		err := tx.QueryRow(ctx,
			`SELECT text, compressed_text = '' OR compressed_at = 0 FROM chat_row WHERE id = ?`, turnID).
			Scan(&rowText, &open)
		if err != nil {
			if errors.Is(err, storage.ErrNoRows) {
				return apperr.NotFound("turn not found")
			}
			return err
		}

		lease, found, err := readLease(ctx, tx, turnID)
		if err != nil {
			return err
		}
		active := found && lease.ExpiresAt > nowMs
		if active {
			if leaseToken == "" || leaseToken != lease.Token {
				return nil
			}
		} else if leaseToken != "" {
			return nil
		}

		if rowText != source || !open {
			return nil
		}

		res, err := tx.Exec(ctx,
			`UPDATE chat_row
			 SET compressed_text = ?, compressed_at = ?, compressed_model = ?,
			     revision = revision + 1, updated_at = ?
			 WHERE id = ? AND text = ? AND (compressed_text = '' OR compressed_at = 0)`,
			text, nowMs, model, nowMs, turnID, source)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		written = affected > 0
		return nil
	})
	if err != nil {
		return false, err
	}
	return written, nil
}

// SetTx stores the compressed form of a row as given, in place of any it has,
// and revokes its lease: for a text the user or a command chose.
func SetTx(ctx context.Context, tx storage.Tx, turnID, text, model string, nowMs int64) error {
	if _, err := tx.Exec(ctx,
		`UPDATE chat_row
		 SET compressed_text = ?, compressed_at = ?, compressed_model = ?,
		     revision = revision + 1, updated_at = ?
		 WHERE id = ?`, text, nowMs, model, nowMs, turnID); err != nil {
		return err
	}
	return RevokeLeaseTx(ctx, tx, turnID)
}

// ClearCompressed clears a row's compressed columns and revokes its lease in
// one transaction. It reports whether any row compression state or lease
// changed; absent rows, empty compressed rows, and absent leases are no-ops
// (no revision bump, changed=false).
func ClearCompressed(ctx context.Context, db *storage.DB, turnID string, now time.Time) (bool, error) {
	changed := false
	err := db.Write(ctx, func(tx storage.Tx) error {
		var cerr error
		changed, cerr = ClearCompressedTx(ctx, tx, turnID, now)
		return cerr
	})
	if err != nil {
		return false, err
	}
	return changed, nil
}

// ClearCompressedTx clears a row's compressed columns and revokes its lease
// inside the caller's transaction. It reports whether any row compression
// state or lease changed; an empty compressed row is not rewritten (no
// revision bump) and absent rows or leases are no-ops.
func ClearCompressedTx(ctx context.Context, tx storage.Tx, turnID string, now time.Time) (bool, error) {
	nowMs := now.UnixMilli()
	changed := false
	var compressedText, compressedModel string
	var compressedAt int64
	err := tx.QueryRow(ctx,
		`SELECT compressed_text, compressed_at, compressed_model FROM chat_row WHERE id = ?`, turnID).
		Scan(&compressedText, &compressedAt, &compressedModel)
	switch {
	case err == nil:
		if compressedText != "" || compressedAt != 0 || compressedModel != "" {
			if _, uerr := tx.Exec(ctx,
				`UPDATE chat_row
				 SET compressed_text = '', compressed_at = 0, compressed_model = '',
				     revision = revision + 1, updated_at = ?
				 WHERE id = ?`, nowMs, turnID); uerr != nil {
				return false, uerr
			}
			changed = true
		}
	case errors.Is(err, storage.ErrNoRows):
		// Absent row: only an orphan lease can change.
	default:
		return false, err
	}
	res, err := tx.Exec(ctx, `DELETE FROM compression_lease WHERE turn_id = ?`, turnID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if n > 0 {
		changed = true
	}
	return changed, nil
}

// rowExistsTx reports whether a committed chat_row exists for turnID.
func rowExistsTx(ctx context.Context, tx storage.Tx, turnID string) (bool, error) {
	var one int
	err := tx.QueryRow(ctx, `SELECT 1 FROM chat_row WHERE id = ?`, turnID).Scan(&one)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, storage.ErrNoRows) {
		return false, nil
	}
	return false, err
}
