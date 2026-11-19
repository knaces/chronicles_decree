// Package imageasset owns the shared universe/character image gallery shape.
package imageasset

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// MaxBytes caps one upload (8 MiB).
const MaxBytes = 8 << 20

// Save writes data into dir under a fresh generated name for ext and
// returns the stored file name.
func Save(dir string, data []byte, ext string) (string, error) {
	if len(data) == 0 {
		return "", fmt.Errorf("image: empty upload")
	}
	if len(data) > MaxBytes {
		return "", fmt.Errorf("image: upload exceeds %d bytes", MaxBytes)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("image: create %s: %w", dir, err)
	}
	name := NewFileName(ext)
	if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
		return "", fmt.Errorf("image: write %s: %w", name, err)
	}
	return name, nil
}

// Resolve joins a validated file name onto dir and refuses escapes.
func Resolve(dir, file string) (string, error) {
	if !ValidFile(file) {
		return "", fmt.Errorf("image: invalid file name %q", file)
	}
	root, err := filepath.Abs(dir)
	if err != nil {
		return "", fmt.Errorf("image: resolve %s: %w", dir, err)
	}
	abs, err := filepath.Abs(filepath.Join(root, file))
	if err != nil {
		return "", fmt.Errorf("image: resolve %s: %w", file, err)
	}
	rel, err := filepath.Rel(root, abs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("image: %q escapes the gallery", file)
	}
	return abs, nil
}

// Remove deletes one file from dir. A missing file is not an error.
func Remove(dir, file string) error {
	abs, err := Resolve(dir, file)
	if err != nil {
		return err
	}
	if err := os.Remove(abs); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("image: delete %s: %w", file, err)
	}
	return nil
}

// Asset is one stored image with optional expression/state tags. The first
// asset in the list is the default avatar/cover.
type Asset struct {
	File string   `json:"file"`
	Tags []string `json:"tags,omitempty"`
	Note string   `json:"note,omitempty"`
}

// Normalize trims/dedupes tags, validates file names, and drops duplicate
// files (first wins).
func Normalize(list []Asset) ([]Asset, error) {
	out := make([]Asset, 0, len(list))
	seen := map[string]bool{}
	for _, asset := range list {
		file := strings.TrimSpace(asset.File)
		if file == "" {
			continue
		}
		if !ValidFile(file) {
			return nil, fmt.Errorf("image: invalid file name %q", file)
		}
		if seen[file] {
			continue
		}
		seen[file] = true
		tags := normalizeTags(asset.Tags)
		note := strings.TrimSpace(asset.Note)
		if utf8.RuneCountInString(note) > 500 {
			return nil, fmt.Errorf("image %q: note is too long", file)
		}
		out = append(out, Asset{File: file, Tags: tags, Note: note})
	}
	return out, nil
}

// ValidFile reports whether name is a safe base file name.
func ValidFile(name string) bool {
	if name == "" || name == "." || name == ".." || len(name) > 255 {
		return false
	}
	if strings.ContainsAny(name, `/\`) || name != filepath.Base(name) {
		return false
	}
	return true
}

// NewFileName builds a unique stored name for a MIME extension.
func NewFileName(ext string) string {
	if !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	if ext == "." {
		ext = ".bin"
	}
	return "img-" + strconv.FormatInt(time.Now().UnixNano(), 10) + strings.ToLower(ext)
}

func normalizeTags(tags []string) []string {
	out := make([]string, 0, len(tags))
	seen := map[string]bool{}
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag == "" || utf8.RuneCountInString(tag) > 64 || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
		if len(out) >= 32 {
			break
		}
	}
	return out
}

// Find returns the asset with the given file.
func Find(list []Asset, file string) (Asset, bool) {
	for _, asset := range list {
		if asset.File == file {
			return asset, true
		}
	}
	return Asset{}, false
}
