package storage

import (
	"context"
	"errors"
	"fmt"
	"io/fs"

	sqlite "modernc.org/sqlite"
)

// SQLite primary result codes that mean the file itself is damaged.
const (
	sqliteCorrupt = 11
	sqliteNotADB  = 26
)

// maxCheckProblems bounds the problems one check reports.
const maxCheckProblems = 5

// QuickCheck runs PRAGMA quick_check on the open database and returns the
// problems found (none when intact). It reads through its own connection, so
// writers keep running (WAL); Close waits for it.
func (db *DB) QuickCheck(ctx context.Context) ([]string, error) {
	db.mu.RLock()
	defer db.mu.RUnlock()
	if db.closed {
		return nil, ErrClosed
	}
	return QuickCheckFile(ctx, db.path)
}

// QuickCheckFile is QuickCheck for a database file no handle has open. It
// never migrates or changes content. The connection is not read-only at the
// file level: that way its close removes the WAL sidecars it created. A missing
// file returns fs.ErrNotExist.
func QuickCheckFile(ctx context.Context, path string) ([]string, error) {
	sqlDB, err := openExisting(ctx, path, "rw", "busy_timeout(5000)", "query_only(1)")
	if err != nil {
		return checkFailure(err)
	}
	defer sqlDB.Close()
	rows, err := sqlDB.QueryContext(ctx, fmt.Sprintf("PRAGMA quick_check(%d)", maxCheckProblems))
	if err != nil {
		return checkFailure(err)
	}
	defer rows.Close()
	var problems []string
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			return checkFailure(err)
		}
		if line != "ok" {
			problems = append(problems, line)
		}
	}
	if err := rows.Err(); err != nil {
		return checkFailure(err)
	}
	return problems, nil
}

// IsDamaged reports whether err proves that a database file is broken, and not
// that it could not be reached.
func IsDamaged(err error) bool {
	var se *sqlite.Error
	if !errors.As(err, &se) {
		return false
	}
	code := se.Code() & 0xff
	return code == sqliteCorrupt || code == sqliteNotADB
}

// checkFailure turns an error that proves damage into a problem; any other
// error means the check could not run.
func checkFailure(err error) ([]string, error) {
	if IsDamaged(err) {
		return []string{err.Error()}, nil
	}
	if errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	return nil, fmt.Errorf("storage: quick check: %w", classify(err))
}

// ReadFile runs fn on a database file no handle has open, without migrating or
// changing it, as QuickCheckFile does. A missing file returns fs.ErrNotExist.
func ReadFile(ctx context.Context, path string, fn func(tx Tx) error) error {
	sqlDB, err := openExisting(ctx, path, "rw", "busy_timeout(5000)")
	if err != nil {
		return err
	}
	defer sqlDB.Close()
	return (&DB{sql: sqlDB, path: path}).Read(ctx, fn)
}
