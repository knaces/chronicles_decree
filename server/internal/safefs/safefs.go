// Package safefs provides handle-based containment-safe file opens rooted at
// a directory, so path traversal and symlink/reparse-point swaps cannot
// redirect reads outside the root. Callers validate symlink and file metadata
// through the returned os.FileInfo and compare the Lstat metadata with the
// opened handle via SameOpenedFile.
package safefs

import (
	"errors"
	"os"
	"path/filepath"
)

// ErrNotRegular reports that the opened object is not a regular file.
var ErrNotRegular = errors.New("safefs: not a regular file")

// Lstat stats rel under rootDir without following a final symlink. Opening the
// root handle rejects a missing or non-directory root.
func Lstat(rootDir, rel string) (os.FileInfo, error) {
	root, err := os.OpenRoot(rootDir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	return root.Lstat(filepath.FromSlash(rel))
}

// Open opens rel under rootDir through a root-handle-relative open (which
// refuses escapes and symlink/reparse swaps) and returns the handle plus its
// Stat metadata. The caller closes the file.
func Open(rootDir, rel string) (*os.File, os.FileInfo, error) {
	root, err := os.OpenRoot(rootDir)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = root.Close() }()
	f, err := root.Open(filepath.FromSlash(rel))
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, nil, ErrNotRegular
	}
	return f, info, nil
}
