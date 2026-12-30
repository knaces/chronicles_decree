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
)

// SnapshotTo writes a consistent SQLite snapshot of the open database to
// destPath. The destination must not exist; parent directories are created.
// The snapshot is produced through the existing handle so no second live
// connection is opened by callers.
func (db *DB) SnapshotTo(ctx context.Context, destPath string) error {
	if db == nil || db.sql == nil {
		return errors.New("storage: snapshot of nil database")
	}
	if strings.TrimSpace(destPath) == "" {
		return errors.New("storage: empty snapshot destination")
	}
	dir := filepath.Dir(destPath)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("storage: create snapshot directory: %w", err)
		}
	}
	if _, err := os.Stat(destPath); err == nil {
		return fmt.Errorf("storage: snapshot destination %q already exists", destPath)
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("storage: stat snapshot destination: %w", err)
	}
	if _, err := db.sql.ExecContext(ctx, "VACUUM INTO ?", destPath); err != nil {
		// Remove any partial file left by a failed vacuum.
		_ = os.Remove(destPath)
		return fmt.Errorf("storage: snapshot: %w", classify(err))
	}
	return nil
}

// MediaPaths lists the media files that the rows of the closed database at path
// name, relative to the media folder of its account. A table that an older
// database does not have yet names none.
func MediaPaths(ctx context.Context, path string, tier Tier) ([]string, error) {
	sqlDB, err := openReadOnly(ctx, path)
	if err != nil {
		return nil, err
	}
	defer sqlDB.Close()
	var out []string
	for _, table := range map[Tier][]string{Profile: {"entity_media"}, Chat: {"chat_image", "chat_audio"}}[tier] {
		var known int
		if err := sqlDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&known); err != nil {
			return nil, fmt.Errorf("storage: inspect schema: %w", classify(err))
		}
		if known == 0 {
			continue
		}
		rows, err := sqlDB.QueryContext(ctx, `SELECT storage_path FROM `+table+` WHERE storage_path <> ''`)
		if err != nil {
			return nil, fmt.Errorf("storage: read media paths: %w", classify(err))
		}
		for rows.Next() {
			var rel string
			if err := rows.Scan(&rel); err != nil {
				_ = rows.Close()
				return nil, err
			}
			out = append(out, rel)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// SchemaVersion reads the stored schema_migration max version from path
// without migrating or modifying the database. A missing schema_migration
// table reports version 0.
func SchemaVersion(ctx context.Context, path string) (int64, error) {
	sqlDB, err := openReadOnly(ctx, path)
	if err != nil {
		return 0, err
	}
	defer sqlDB.Close()

	var name string
	err = sqlDB.QueryRowContext(ctx,
		`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migration'`,
	).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("storage: inspect schema: %w", classify(err))
	}
	var version int64
	if err := sqlDB.QueryRowContext(ctx, `SELECT COALESCE(MAX(version), 0) FROM schema_migration`).Scan(&version); err != nil {
		return 0, fmt.Errorf("storage: read schema version: %w", classify(err))
	}
	return version, nil
}

// CheckCompatible verifies that this binary reads the database at path: it is
// neither newer than the tier's last migration nor older than oldestReadable. It opens the file read-only and
// never migrates, checkpoints, or creates sidecars.
func CheckCompatible(ctx context.Context, path string, tier Tier) error {
	migs, ok := tierMigrations[tier]
	if !ok {
		return fmt.Errorf("storage: unknown tier %q", tier)
	}
	version, err := SchemaVersion(ctx, path)
	if err != nil {
		return err
	}
	if version > int64(len(migs)) {
		return fmt.Errorf("%w: tier %s at version %d, binary supports %d", ErrSchemaTooNew, tier, version, len(migs))
	}
	return tooOld(version, tier)
}

func openReadOnly(ctx context.Context, path string) (*sql.DB, error) {
	return openExisting(ctx, path, "ro", "busy_timeout(5000)")
}

// openExisting opens one connection to an existing database file with the given
// SQLite URI mode and pragmas, without migrating it.
func openExisting(ctx context.Context, path, mode string, pragmas ...string) (*sql.DB, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("storage: empty database path")
	}
	if _, err := os.Stat(path); err != nil {
		return nil, fmt.Errorf("storage: stat database %q: %w", path, err)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	slash := filepath.ToSlash(abs)
	if !strings.HasPrefix(slash, "/") {
		slash = "/" + slash
	}
	q := url.Values{}
	q.Add("mode", mode)
	for _, pragma := range pragmas {
		q.Add("_pragma", pragma)
	}
	u := url.URL{Scheme: "file", Path: slash, RawQuery: q.Encode()}
	sqlDB, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)
	if err := sqlDB.PingContext(ctx); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("storage: open existing (%s): %w", mode, classify(err))
	}
	return sqlDB, nil
}
