// Read-only snapshots for multi-statement reads.
//
// Write transactions use beginWrite (BEGIN IMMEDIATE); a read snapshot must
// instead use a deferred BEGIN so it only pins a WAL read snapshot, and it
// must be write-protected while it is open. ReadTx does both:
// `PRAGMA query_only=ON` + `BEGIN`, then COMMIT/ROLLBACK and reset.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// ReadTx is one read-only snapshot over a database connection. It is not safe
// for concurrent use; Commit or Rollback (or defer Rollback) releases it.
type ReadTx struct {
	conn *sql.Conn
	done bool
}

// BeginRead starts a read-only snapshot on the profile database.
func (m *Manager) BeginRead(ctx context.Context) (*ReadTx, error) {
	return beginRead(ctx, m.core)
}

// BeginChatRead starts a read-only snapshot on one chat database.
func (m *Manager) BeginChatRead(ctx context.Context, chatID int64) (*ReadTx, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return beginRead(ctx, db)
}

func beginRead(ctx context.Context, db *sql.DB) (*ReadTx, error) {
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, fmt.Errorf("storage: read snapshot: %w", err)
	}
	if _, err := conn.ExecContext(ctx, `PRAGMA query_only=ON`); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("storage: read snapshot query_only: %w", err)
	}
	// Deferred BEGIN: the WAL read snapshot starts at the first read and is
	// stable until COMMIT/ROLLBACK. This deliberately avoids immediate mode.
	if _, err := conn.ExecContext(ctx, `BEGIN`); err != nil {
		_, _ = conn.ExecContext(context.Background(), `PRAGMA query_only=OFF`)
		_ = conn.Close()
		return nil, fmt.Errorf("storage: read snapshot begin: %w", err)
	}
	return &ReadTx{conn: conn}, nil
}

// QueryContext runs one statement inside the snapshot.
func (tx *ReadTx) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	if tx.done {
		return nil, fmt.Errorf("storage: read snapshot is closed")
	}
	return tx.conn.QueryContext(ctx, query, args...)
}

// QueryRowContext runs one row query inside the snapshot.
func (tx *ReadTx) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	return tx.conn.QueryRowContext(ctx, query, args...)
}

// Commit releases the snapshot. Read-only COMMIT is valid in SQLite.
func (tx *ReadTx) Commit() error { return tx.finish(`COMMIT`) }

// Rollback releases the snapshot without committing.
func (tx *ReadTx) Rollback() error { return tx.finish(`ROLLBACK`) }

func (tx *ReadTx) finish(stmt string) error {
	if tx.done {
		return nil
	}
	tx.done = true
	var firstErr error
	if _, err := tx.conn.ExecContext(context.Background(), stmt); err != nil &&
		!errors.Is(err, sql.ErrTxDone) {
		firstErr = fmt.Errorf("storage: read snapshot %s: %w", stmt, err)
	}
	// query_only is per connection; never return it to the pool enabled.
	if _, err := tx.conn.ExecContext(context.Background(), `PRAGMA query_only=OFF`); err != nil &&
		firstErr == nil {
		firstErr = fmt.Errorf("storage: read snapshot query_only reset: %w", err)
	}
	if err := tx.conn.Close(); err != nil && firstErr == nil {
		firstErr = fmt.Errorf("storage: read snapshot close: %w", err)
	}
	return firstErr
}
