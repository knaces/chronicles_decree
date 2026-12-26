// Package storage owns SQLite handles, transaction rules, and schema
// migrations for the three tiers (system, profile, chat). It is the only
// package that imports database/sql or the sqlite driver; callers use the
// storage-owned Tx/Result/Row/Rows interfaces.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"

	sqlite "modernc.org/sqlite" // registers the "sqlite" database/sql driver
)

// Tier names one isolated SQLite database family.
type Tier string

const (
	System  Tier = "system"
	Profile Tier = "profile"
	Chat    Tier = "chat"
)

// Sentinel errors returned by storage operations. SQL failures are mapped to
// these so callers never depend on driver-specific error values.
var (
	ErrNoRows       = errors.New("storage: no rows")
	ErrBusy         = errors.New("storage: database busy")
	ErrConstraint   = errors.New("storage: constraint violation")
	ErrSchemaTooNew = errors.New("storage: database schema is newer than this binary")
	ErrSchemaTooOld = errors.New("storage: database is from an older version that this binary does not read")
	ErrClosed       = errors.New("storage: database is closed")
)

// SQLite primary result codes used for error classification.
const (
	sqliteBusy       = 5
	sqliteLocked     = 6
	sqliteConstraint = 19
)

// DSN pragmas applied on every connection. order is preserved by url.Values
// per key; the driver executes busy_timeout first regardless.
var dsnPragmas = []string{
	"journal_mode(WAL)",
	"foreign_keys(1)",
	"busy_timeout(5000)",
	"synchronous(NORMAL)",
}

// DB is an open, migrated database handle. One connection is used per handle
// so pragmas and transaction state never leak across pooled connections.
type DB struct {
	sql  *sql.DB
	path string
	tier Tier

	// mu coordinates lifecycle: Read/Write hold RLock for their whole
	// transaction; Close takes the write lock so it waits for in-flight
	// operations and blocks new ones.
	mu     sync.RWMutex
	closed bool
}

// Tx is a storage transaction handle. It is valid only for the duration of
// the Write/Read callback that receives it.
type Tx interface {
	Exec(ctx context.Context, query string, args ...any) (Result, error)
	Query(ctx context.Context, query string, args ...any) (Rows, error)
	QueryRow(ctx context.Context, query string, args ...any) Row
}

// CommitHooks is an optional interface implemented by write transactions.
// AfterCommit callbacks run synchronously in registration order after COMMIT
// succeeds; AfterRollback callbacks run in reverse registration order after
// rollback (callback error, panic, or commit failure) and are discarded on
// commit. Read transactions accept registrations as no-ops.
type CommitHooks interface {
	AfterCommit(fn func())
	AfterRollback(fn func())
}

// Result reports the effect of a write statement.
type Result interface {
	RowsAffected() (int64, error)
}

// Row is a single-row query result. Scan returns ErrNoRows when empty.
type Row interface {
	Scan(dest ...any) error
}

// Rows is a multi-row query result.
type Rows interface {
	Next() bool
	Scan(dest ...any) error
	Err() error
	Close() error
}

// Open opens or creates the database at path for tier, creates parent
// directories, applies DSN pragmas, and migrates the schema to the binary's
// maximum version. It fails with ErrSchemaTooNew when the stored schema is
// newer than this binary supports, and with ErrSchemaTooOld, before writing
// anything, when it is from before oldestReadable.
func Open(ctx context.Context, path string, tier Tier) (*DB, error) {
	migs, ok := tierMigrations[tier]
	if !ok {
		return nil, fmt.Errorf("storage: unknown tier %q", tier)
	}
	if err := checkNotTooOld(ctx, path, tier); err != nil {
		return nil, err
	}
	sqlDB, err := newSQLDB(ctx, path)
	if err != nil {
		return nil, err
	}
	if err := migrate(ctx, sqlDB, migs); err != nil {
		sqlDB.Close()
		return nil, err
	}
	return &DB{sql: sqlDB, path: path, tier: tier}, nil
}

// Path returns the filesystem path this handle was opened with.
func (db *DB) Path() string { return db.path }

// Tier returns the tier this handle was opened for.
func (db *DB) Tier() Tier { return db.tier }

// Close checkpoints the WAL with TRUNCATE and closes the handle. It waits for
// in-flight Read/Write transactions to finish, blocks new ones, and is
// idempotent.
func (db *DB) Close() error {
	db.mu.Lock()
	defer db.mu.Unlock()
	if db.closed {
		return nil
	}
	db.closed = true

	var cpErr error
	if err := db.checkpointLocked(context.Background()); err != nil {
		cpErr = err
	}
	closeErr := db.sql.Close()
	if cpErr != nil && closeErr != nil {
		return errors.Join(cpErr, closeErr)
	}
	if cpErr != nil {
		return cpErr
	}
	return closeErr
}

// Checkpoint runs PRAGMA wal_checkpoint(TRUNCATE). A checkpoint that cannot
// complete because another connection holds the database returns ErrBusy.
func (db *DB) Checkpoint(ctx context.Context) error {
	db.mu.RLock()
	defer db.mu.RUnlock()
	if db.closed {
		return ErrClosed
	}
	return db.checkpointLocked(ctx)
}

func (db *DB) checkpointLocked(ctx context.Context) error {
	var busy, logFrames, checkpointed int64
	if err := db.sql.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &logFrames, &checkpointed); err != nil {
		return classify(err)
	}
	if busy != 0 {
		return ErrBusy
	}
	return nil
}

// Write runs fn in a BEGIN IMMEDIATE transaction. The transaction commits
// when fn returns nil and rolls back when fn returns an error or panics.
func (db *DB) Write(ctx context.Context, fn func(tx Tx) error) error {
	db.mu.RLock()
	defer db.mu.RUnlock()
	if db.closed {
		return ErrClosed
	}
	return execImmediate(ctx, db.sql, fn)
}

// Read runs fn in a read transaction with PRAGMA query_only=ON. Writes are
// rejected by SQLite while fn runs; query_only is restored to OFF before the
// connection returns to the pool, even when fn fails.
func (db *DB) Read(ctx context.Context, fn func(tx Tx) error) (err error) {
	db.mu.RLock()
	defer db.mu.RUnlock()
	if db.closed {
		return ErrClosed
	}
	conn, err := db.sql.Conn(ctx)
	if err != nil {
		return classify(err)
	}
	defer conn.Close()

	// See execImmediate for why BEGIN does not take ctx.
	cleanupCtx := context.WithoutCancel(ctx)
	if _, err = conn.ExecContext(cleanupCtx, "BEGIN"); err != nil {
		return classify(err)
	}
	defer func() {
		// Surface cleanup failures: a ROLLBACK or query_only=OFF restore that
		// fails leaves this connection in a degraded state (stuck
		// transaction / write-rejected), so the result must not look like a
		// clean read. When fn itself failed, both failures are attached.
		if _, rerr := conn.ExecContext(cleanupCtx, "ROLLBACK"); rerr != nil {
			rerr = fmt.Errorf("storage: read rollback: %w", classify(rerr))
			if err == nil {
				err = rerr
			} else {
				err = errors.Join(err, rerr)
			}
		}
		if _, qerr := conn.ExecContext(cleanupCtx, "PRAGMA query_only = OFF"); qerr != nil {
			qerr = fmt.Errorf("storage: restore query_only: %w", classify(qerr))
			if err == nil {
				err = qerr
			} else {
				err = errors.Join(err, qerr)
			}
		}
	}()
	if _, err = conn.ExecContext(ctx, "PRAGMA query_only = ON"); err != nil {
		return classify(err)
	}
	if err = fn(&connTx{conn: conn}); err != nil {
		return err
	}
	return nil
}

// execImmediate opens a connection from sqlDB, starts BEGIN IMMEDIATE, runs
// fn, and commits or rolls back. Write transactions implement CommitHooks so
// owners can register post-commit and post-rollback compensation callbacks.
func execImmediate(ctx context.Context, sqlDB *sql.DB, fn func(tx Tx) error) (err error) {
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return classify(err)
	}
	defer conn.Close()

	// The driver answers a cancel during BEGIN or COMMIT with ctx.Err() although
	// the statement took effect: the connection would stay in a transaction, or
	// a committed write would be reported as failed. Only fn sees the cancel.
	steady := context.WithoutCancel(ctx)
	if _, err = conn.ExecContext(steady, "BEGIN IMMEDIATE"); err != nil {
		return classify(err)
	}
	tx := &connTx{conn: conn, writable: true}
	committed := false
	defer func() {
		if !committed {
			// SQLite COMMIT is atomic: a failed COMMIT leaves the transaction
			// open (it never half-commits), so ROLLBACK here is always safe
			// and the rollback hooks fire against uncommitted state only.
			// A ROLLBACK error still fails the call loudly instead of leaving
			// the connection silently locked in a transaction.
			if _, rerr := conn.ExecContext(context.WithoutCancel(ctx), "ROLLBACK"); rerr != nil {
				rerr = fmt.Errorf("storage: rollback after failed write: %w", classify(rerr))
				if err == nil {
					err = rerr
				} else {
					err = errors.Join(err, rerr)
				}
			}
			tx.runRollbackHooks()
		}
	}()
	if err = fn(tx); err != nil {
		return err
	}
	if _, err = conn.ExecContext(steady, "COMMIT"); err != nil {
		return classify(err)
	}
	committed = true
	tx.runCommitHooks()
	return nil
}

// newSQLDB opens the underlying pool with one connection and the tier-independent
// pragma DSN.
func newSQLDB(ctx context.Context, path string) (*sql.DB, error) {
	if path == "" {
		return nil, errors.New("storage: empty database path")
	}
	if path != ":memory:" {
		dir := filepath.Dir(path)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return nil, fmt.Errorf("storage: create database directory: %w", err)
			}
		}
	}
	sqlDB, err := sql.Open("sqlite", buildDSN(path))
	if err != nil {
		return nil, err
	}
	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)
	sqlDB.SetConnMaxLifetime(0)
	sqlDB.SetConnMaxIdleTime(0)
	if err := sqlDB.PingContext(ctx); err != nil {
		sqlDB.Close()
		return nil, classify(err)
	}
	return sqlDB, nil
}

// buildDSN builds a file: URI with the standard pragmas attached.
func buildDSN(path string) string {
	q := url.Values{}
	for _, p := range dsnPragmas {
		q.Add("_pragma", p)
	}
	if path == ":memory:" {
		return "file::memory:?" + q.Encode()
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	slash := filepath.ToSlash(abs)
	if !strings.HasPrefix(slash, "/") {
		slash = "/" + slash
	}
	u := url.URL{Scheme: "file", Path: slash, RawQuery: q.Encode()}
	return u.String()
}

// connTx adapts a single database/sql connection to Tx.
type connTx struct {
	conn        *sql.Conn
	writable    bool
	afterCommit []func()
	afterRoll   []func()
}

// AfterCommit registers fn to run after this write transaction commits. It is
// a no-op on read transactions.
func (t *connTx) AfterCommit(fn func()) {
	if t == nil || !t.writable || fn == nil {
		return
	}
	t.afterCommit = append(t.afterCommit, fn)
}

// AfterRollback registers fn to run after this write transaction rolls back.
// It is a no-op on read transactions.
func (t *connTx) AfterRollback(fn func()) {
	if t == nil || !t.writable || fn == nil {
		return
	}
	t.afterRoll = append(t.afterRoll, fn)
}

func (t *connTx) runCommitHooks() {
	if t == nil {
		return
	}
	hooks := t.afterCommit
	t.afterCommit = nil
	t.afterRoll = nil
	for _, fn := range hooks {
		fn()
	}
}

func (t *connTx) runRollbackHooks() {
	if t == nil {
		return
	}
	hooks := t.afterRoll
	t.afterCommit = nil
	t.afterRoll = nil
	for i := len(hooks) - 1; i >= 0; i-- {
		hooks[i]()
	}
}

func (t *connTx) Exec(ctx context.Context, query string, args ...any) (Result, error) {
	res, err := t.conn.ExecContext(ctx, query, args...)
	if err != nil {
		return nil, classify(err)
	}
	return sqlResult{res: res}, nil
}

func (t *connTx) Query(ctx context.Context, query string, args ...any) (Rows, error) {
	rows, err := t.conn.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, classify(err)
	}
	return &sqlRows{rows: rows}, nil
}

func (t *connTx) QueryRow(ctx context.Context, query string, args ...any) Row {
	return sqlRow{row: t.conn.QueryRowContext(ctx, query, args...)}
}

type sqlResult struct {
	res sql.Result
}

func (r sqlResult) RowsAffected() (int64, error) {
	n, err := r.res.RowsAffected()
	if err != nil {
		return 0, classify(err)
	}
	return n, nil
}

type sqlRow struct {
	row *sql.Row
}

func (r sqlRow) Scan(dest ...any) error {
	return classify(r.row.Scan(dest...))
}

type sqlRows struct {
	rows *sql.Rows
}

func (r *sqlRows) Next() bool { return r.rows.Next() }

func (r *sqlRows) Scan(dest ...any) error {
	return classify(r.rows.Scan(dest...))
}

func (r *sqlRows) Err() error { return classify(r.rows.Err()) }

func (r *sqlRows) Close() error { return classify(r.rows.Close()) }

// classify maps database/sql and sqlite driver errors to storage sentinels.
func classify(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNoRows
	}
	if errors.Is(err, ErrNoRows) || errors.Is(err, ErrBusy) || errors.Is(err, ErrConstraint) {
		return err
	}
	var se *sqlite.Error
	if errors.As(err, &se) {
		switch se.Code() & 0xff {
		case sqliteBusy, sqliteLocked:
			return ErrBusy
		case sqliteConstraint:
			return ErrConstraint
		}
	}
	return err
}
