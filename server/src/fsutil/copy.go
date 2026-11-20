// Package fsutil owns bounded filesystem helpers shared by backup, import,
// and universe folder copy. It deliberately has no domain imports.
package fsutil

import (
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Limits bounds a tree copy (accidental zip-bomb and runaway-data defense).
type Limits struct {
	MaxFiles      int
	MaxTotalBytes int64
	MaxFileBytes  int64
	MaxPathLen    int
}

// DefaultLimits is generous for full data-directory copies (backups must not
// fail on a legitimately large profile).
func DefaultLimits() Limits {
	return Limits{
		MaxFiles:      100_000,
		MaxTotalBytes: 16 << 30, // 16 GiB
		MaxFileBytes:  1 << 30,  // 1 GiB per file
		MaxPathLen:    4096,
	}
}

// ImportLimits matches the sharing-archive bounds for universe folders.
func ImportLimits() Limits {
	return Limits{
		MaxFiles:      4096,
		MaxTotalBytes: 256 << 20, // 256 MiB
		MaxFileBytes:  64 << 20,  // 64 MiB per file
		MaxPathLen:    300,
	}
}

// CopyTree copies the regular files under src into dst, creating directories
// as needed. Non-regular entries (symlinks, devices, sockets) are skipped so a
// shared folder cannot pull data from outside the source tree. Every copied
// file path is returned relative to dst with slash separators.
//
// The copy is bounded by limits and every target is checked to stay under dst.
// A missing src is an error; a missing dst is created.
func CopyTree(src, dst string, limits Limits) ([]string, error) {
	if limits.MaxFiles <= 0 {
		limits = DefaultLimits()
	}
	src = filepath.Clean(src)
	dst = filepath.Clean(dst)
	if src == "" || dst == "" {
		return nil, fmt.Errorf("fsutil: source and destination are required")
	}
	rootAbs, err := filepath.Abs(dst)
	if err != nil {
		return nil, fmt.Errorf("fsutil: resolve destination: %w", err)
	}
	var copied []string
	var total int64
	walkErr := filepath.WalkDir(src, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return fmt.Errorf("fsutil: relative path for %q: %w", path, err)
		}
		if rel == "." {
			if entry.IsDir() {
				return os.MkdirAll(dst, 0o755)
			}
			return fmt.Errorf("fsutil: source %q is not a directory", src)
		}
		if limits.MaxPathLen > 0 && len(rel) > limits.MaxPathLen {
			return fmt.Errorf("fsutil: path %q exceeds the %d-byte limit", rel, limits.MaxPathLen)
		}
		target := filepath.Join(dst, rel)
		if err := within(rootAbs, target); err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return fmt.Errorf("fsutil: inspect %q: %w", path, err)
		}
		if entry.IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return fmt.Errorf("fsutil: create %q: %w", target, err)
			}
			return nil
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		if len(copied)+1 > limits.MaxFiles {
			return fmt.Errorf("fsutil: file count exceeds the %d limit", limits.MaxFiles)
		}
		if limits.MaxFileBytes > 0 && info.Size() > limits.MaxFileBytes {
			return fmt.Errorf("fsutil: file %q exceeds the %d-byte limit", rel, limits.MaxFileBytes)
		}
		if limits.MaxTotalBytes > 0 && total+info.Size() > limits.MaxTotalBytes {
			return fmt.Errorf("fsutil: copy exceeds the %d-byte total limit", limits.MaxTotalBytes)
		}
		written, err := copyFile(path, target, limits, total)
		if err != nil {
			return err
		}
		total += written
		copied = append(copied, filepath.ToSlash(rel))
		return nil
	})
	if walkErr != nil {
		return nil, walkErr
	}
	return copied, nil
}

// CopyFile copies one regular file with the same limits as CopyTree. dst is
// the target file path (not a directory).
func CopyFile(src, dst string, limits Limits) error {
	if limits.MaxFiles <= 0 {
		limits = DefaultLimits()
	}
	info, err := os.Stat(src)
	if err != nil {
		return fmt.Errorf("fsutil: stat %q: %w", src, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("fsutil: %q is not a regular file", src)
	}
	if limits.MaxFileBytes > 0 && info.Size() > limits.MaxFileBytes {
		return fmt.Errorf("fsutil: file %q exceeds the %d-byte limit", src, limits.MaxFileBytes)
	}
	if limits.MaxTotalBytes > 0 && info.Size() > limits.MaxTotalBytes {
		return fmt.Errorf("fsutil: file %q exceeds the %d-byte total limit", src, limits.MaxTotalBytes)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("fsutil: create parent for %q: %w", dst, err)
	}
	if _, err := copyFile(src, dst, limits, 0); err != nil {
		return err
	}
	return nil
}

// copyFile streams one regular file and returns the bytes written. The reader
// is capped so a file that grows during the copy cannot exceed the limits.
func copyFile(src, dst string, limits Limits, already int64) (int64, error) {
	in, err := os.Open(src)
	if err != nil {
		return 0, fmt.Errorf("fsutil: open %q: %w", src, err)
	}
	defer func() { _ = in.Close() }()
	info, err := in.Stat()
	if err != nil {
		return 0, fmt.Errorf("fsutil: stat %q: %w", src, err)
	}
	mode := info.Mode().Perm()
	if mode == 0 {
		mode = 0o644
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return 0, fmt.Errorf("fsutil: create %q: %w", dst, err)
	}
	allowed := int64(-1)
	if limits.MaxFileBytes > 0 {
		allowed = limits.MaxFileBytes
	}
	if limits.MaxTotalBytes > 0 {
		remaining := limits.MaxTotalBytes - already
		if remaining < 0 {
			remaining = 0
		}
		if allowed < 0 || remaining < allowed {
			allowed = remaining
		}
	}
	var reader io.Reader = in
	if allowed >= 0 {
		reader = io.LimitReader(in, allowed+1)
	}
	written, copyErr := io.Copy(out, reader)
	closeErr := out.Close()
	if copyErr == nil {
		copyErr = closeErr
	}
	if copyErr != nil {
		return 0, fmt.Errorf("fsutil: copy %q: %w", src, copyErr)
	}
	if allowed >= 0 && written > allowed {
		return 0, fmt.Errorf("fsutil: file %q grew past the copy limit", src)
	}
	return written, nil
}

// within rejects a target that escapes root.
func within(root, target string) error {
	abs, err := filepath.Abs(target)
	if err != nil {
		return fmt.Errorf("fsutil: resolve %q: %w", target, err)
	}
	rel, err := filepath.Rel(root, abs)
	if err != nil {
		return fmt.Errorf("fsutil: containment for %q: %w", target, err)
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return fmt.Errorf("fsutil: %q escapes the destination", target)
	}
	return nil
}
