package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// CopyClosedDB writes a WAL-correct, self-contained snapshot of the closed
// SQLite database at src to dst. It copies src and any present regular
// -wal/-shm sidecars into a temporary working directory, checkpoints the copy
// with PRAGMA wal_checkpoint(TRUNCATE) so committed WAL frames are folded into
// the main file, and writes only the checkpointed main file to dst. The
// destination never has sidecars; stale dst -wal/-shm files are removed. A
// missing source is not an error and creates nothing; a non-regular or symlink
// source returns an error. Missing or non-regular sidecars are skipped.
func CopyClosedDB(ctx context.Context, src, dst string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	info, err := os.Lstat(src)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("storage: stat database %q: %w", src, err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return fmt.Errorf("storage: database %q is not a regular file", src)
	}
	tmpDir, err := os.MkdirTemp("", "cd-dbsnap-")
	if err != nil {
		return fmt.Errorf("storage: snapshot temp dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)
	tmpPath := filepath.Join(tmpDir, "db")
	if err := copyDBFile(src, tmpPath); err != nil {
		return fmt.Errorf("storage: copy database %q: %w", src, err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		side := src + suffix
		sinfo, err := os.Lstat(side)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return fmt.Errorf("storage: stat database sidecar %q: %w", side, err)
		}
		if sinfo.Mode()&os.ModeSymlink != 0 || !sinfo.Mode().IsRegular() {
			continue
		}
		if err := copyDBFile(side, tmpPath+suffix); err != nil {
			return fmt.Errorf("storage: copy database sidecar %q: %w", side, err)
		}
	}
	if err := checkpointCopy(ctx, tmpPath); err != nil {
		return fmt.Errorf("storage: checkpoint database %q: %w", src, err)
	}
	if err := copyDBFile(tmpPath, dst); err != nil {
		return fmt.Errorf("storage: write database snapshot %q: %w", dst, err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if err := os.Remove(dst + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("storage: remove stale snapshot sidecar %q: %w", dst+suffix, err)
		}
	}
	return nil
}

func checkpointCopy(ctx context.Context, path string) error {
	sqlDB, err := sql.Open("sqlite", buildDSN(path))
	if err != nil {
		return err
	}
	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)
	sqlDB.SetConnMaxLifetime(0)
	sqlDB.SetConnMaxIdleTime(0)
	if err := sqlDB.PingContext(ctx); err != nil {
		_ = sqlDB.Close()
		return classify(err)
	}
	var busy, logFrames, checkpointed int64
	err = sqlDB.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &logFrames, &checkpointed)
	closeErr := sqlDB.Close()
	if err != nil {
		return classify(err)
	}
	if busy != 0 {
		return fmt.Errorf("storage: wal checkpoint busy")
	}
	if closeErr != nil {
		return closeErr
	}
	return nil
}

func copyDBFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(dst)
		return err
	}
	return nil
}
