package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// CopyClosedDB copies a closed SQLite database file at src to dst together
// with any present regular -wal/-shm sidecars. A missing source is not an error
// and creates nothing; a non-regular or symlink source returns an error. The
// destination parent directory is created and an existing destination is
// overwritten. Missing or non-regular sidecars are skipped.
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
	if err := copyDBFile(src, dst); err != nil {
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
		if err := copyDBFile(side, dst+suffix); err != nil {
			return fmt.Errorf("storage: copy database sidecar %q: %w", side, err)
		}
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
