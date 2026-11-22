// Package media owns generated binary assets on disk: the relative path
// layout, MIME-to-extension mapping, and the data-root containment
// guard. Images use it today; audio (TTS/ASR) is expected to reuse the
// same store and layout.
package media

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"chronicles-decree/server/src/fsutil"
)

// Store writes assets under one data root.
type Store struct {
	root string
}

// New wraps a data directory (the same root storage uses).
func New(root string) *Store { return &Store{root: root} }

// Rel builds the relative slash path for one chat asset:
// <kind>/<chatID>/<name><ext>.
func Rel(kind string, chatID int64, name, ext string) string {
	return path.Join(kind, strconv.FormatInt(chatID, 10), name+ext)
}

// RelBatch builds the relative slash path for one entity/owner asset:
// <kind>/<ownerID>/<batch>/<name><ext>.
func RelBatch(kind string, ownerID, batch int64, name, ext string) string {
	return path.Join(kind, strconv.FormatInt(ownerID, 10), strconv.FormatInt(batch, 10), name+ext)
}

// WriteBatch stores an owner asset under its batch folder and returns the
// relative slash path recorded in the DB.
func (s *Store) WriteBatch(kind string, ownerID, batch int64, name, ext string, data []byte) (string, error) {
	rel := RelBatch(kind, ownerID, batch, name, ext)
	abs, err := s.Abs(rel)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return "", fmt.Errorf("media: create dir: %w", err)
	}
	if err := os.WriteFile(abs, data, 0o644); err != nil {
		return "", fmt.Errorf("media: write %s: %w", rel, err)
	}
	return rel, nil
}

// CopyTo writes srcRel's bytes under a new owner/batch path.
func (s *Store) CopyTo(srcRel, kind string, ownerID, batch int64, name, ext string) (string, error) {
	abs, err := s.Abs(srcRel)
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return "", fmt.Errorf("media: read %s: %w", srcRel, err)
	}
	return s.WriteBatch(kind, ownerID, batch, name, ext, data)
}

// Read returns the bytes of one stored relative path.
func (s *Store) Read(rel string) ([]byte, error) {
	abs, err := s.Abs(rel)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return nil, fmt.Errorf("media: read %s: %w", rel, err)
	}
	return data, nil
}

// DeleteOwner removes every asset under one kind/owner folder.
func (s *Store) DeleteOwner(kind string, ownerID int64) error {
	abs, err := s.Abs(path.Join(kind, strconv.FormatInt(ownerID, 10)))
	if err != nil {
		return err
	}
	if err := os.RemoveAll(abs); err != nil {
		return fmt.Errorf("media: delete owner assets: %w", err)
	}
	return nil
}

// Write stores bytes and returns the relative slash path recorded in the
// DB. The caller passes the asset name (usually the row id).
func (s *Store) Write(kind string, chatID int64, name, ext string, data []byte) (string, error) {
	rel := Rel(kind, chatID, name, ext)
	abs, err := s.Abs(rel)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return "", fmt.Errorf("media: create dir: %w", err)
	}
	if err := os.WriteFile(abs, data, 0o644); err != nil {
		return "", fmt.Errorf("media: write %s: %w", rel, err)
	}
	return rel, nil
}

// Delete removes one stored asset. A missing file is not an error.
func (s *Store) Delete(rel string) error {
	abs, err := s.Abs(rel)
	if err != nil {
		return err
	}
	if err := os.Remove(abs); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("media: delete %s: %w", rel, err)
	}
	return nil
}

// DeleteChat removes every asset under one chat's kind folder.
func (s *Store) DeleteChat(kind string, chatID int64) error {
	abs, err := s.Abs(path.Join(kind, strconv.FormatInt(chatID, 10)))
	if err != nil {
		return err
	}
	if err := os.RemoveAll(abs); err != nil {
		return fmt.Errorf("media: delete chat assets: %w", err)
	}
	return nil
}

// Abs resolves a stored relative path, refusing anything that escapes
// the data root (defense-in-depth against a corrupted row).
func (s *Store) Abs(rel string) (string, error) {
	if strings.TrimSpace(rel) == "" {
		return "", fmt.Errorf("media: empty asset path")
	}
	root, err := filepath.Abs(s.root)
	if err != nil {
		return "", fmt.Errorf("media: resolve root: %w", err)
	}
	abs, err := filepath.Abs(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		return "", fmt.Errorf("media: resolve %s: %w", rel, err)
	}
	if err := fsutil.Within(root, abs); err != nil {
		return "", fmt.Errorf("media: asset path escapes the data root")
	}
	return abs, nil
}

// Copy duplicates one stored asset into another chat/name slot and
// returns the new relative path. Missing sources are an error.
func (s *Store) Copy(srcRel, kind string, chatID int64, name, ext string) (string, error) {
	abs, err := s.Abs(srcRel)
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return "", fmt.Errorf("media: read %s: %w", srcRel, err)
	}
	return s.Write(kind, chatID, name, ext, data)
}

// ExtensionForMIME maps a provider MIME type to a file extension. An
// unknown type returns "" so the caller can pick its own fallback.
func ExtensionForMIME(mime string) string {
	switch strings.ToLower(strings.TrimSpace(mime)) {
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "audio/mpeg", "audio/mp3":
		return ".mp3"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	case "audio/ogg":
		return ".ogg"
	default:
		return ""
	}
}

// ExtensionForMIMEOr is ExtensionForMIME with an explicit fallback for an
// unknown or empty MIME type.
func ExtensionForMIMEOr(mime, fallback string) string {
	if ext := ExtensionForMIME(mime); ext != "" {
		return ext
	}
	return fallback
}
