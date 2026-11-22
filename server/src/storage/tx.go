// Write transactions: BEGIN IMMEDIATE for multi-step mutations while plain
// reads stay on the driver's default deferred BEGIN.
package storage

import (
	"context"
	"database/sql"
	"fmt"
)

// writeTx is the subset of writeTx used by the repositories and migrations.
// It is a custom connection transaction so the BEGIN mode can differ from the
// driver default: reads use BEGIN, writes use BEGIN IMMEDIATE.
type writeTx interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	PrepareContext(ctx context.Context, query string) (*sql.Stmt, error)
	Commit() error
	Rollback() error
}

type connTx struct {
	conn *sql.Conn
	ctx  context.Context
	done bool
}

// beginWrite starts a transaction with BEGIN IMMEDIATE. The caller must
// Commit or Rollback; the connection returns to the pool on either.
func beginWrite(ctx context.Context, db *sql.DB) (writeTx, error) {
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, fmt.Errorf("storage: acquire write connection: %w", err)
	}
	if _, err := conn.ExecContext(ctx, `BEGIN IMMEDIATE`); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("storage: begin immediate: %w", err)
	}
	return &connTx{conn: conn, ctx: ctx}, nil
}

func (t *connTx) ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error) {
	return t.conn.ExecContext(ctx, query, args...)
}

func (t *connTx) QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error) {
	return t.conn.QueryContext(ctx, query, args...)
}

func (t *connTx) QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row {
	return t.conn.QueryRowContext(ctx, query, args...)
}

func (t *connTx) PrepareContext(ctx context.Context, query string) (*sql.Stmt, error) {
	return t.conn.PrepareContext(ctx, query)
}

func (t *connTx) Commit() error {
	if t.done {
		return nil
	}
	t.done = true
	_, err := t.conn.ExecContext(t.ctx, `COMMIT`)
	if err != nil {
		// A canceled context can leave the transaction open; clear it before
		// returning the connection to the pool.
		_, _ = t.conn.ExecContext(context.Background(), `ROLLBACK`)
	}
	_ = t.conn.Close()
	if err != nil {
		return fmt.Errorf("storage: commit: %w", err)
	}
	return nil
}

func (t *connTx) Rollback() error {
	if t.done {
		return nil
	}
	t.done = true
	_, err := t.conn.ExecContext(context.Background(), `ROLLBACK`)
	_ = t.conn.Close()
	if err != nil {
		return fmt.Errorf("storage: rollback: %w", err)
	}
	return nil
}
