package defaults

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"chronicles-decree/server/src/jsonc"
)

// Sections are merged in this order; later files win for scalars and replace
// slices, while nested objects merge key by key.
var sections = []string{"defines", "configs"}

// Path returns the shipped defaults directory next to the executable, falling
// back to the source checkout layout (repo root or server/ as cwd).
func Path() string {
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "defaults"))
	}
	candidates = append(candidates,
		filepath.Join(".", "defaults"),
		filepath.Join("..", "defaults"),
	)
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && info.IsDir() {
			return candidate
		}
	}
	return candidates[len(candidates)-1]
}

// Load reads a defaults directory (defines + configs) or, for tests and
// one-off fixtures, a single JSONC file. Missing paths are not an error: the
// built-in fallbacks are returned so the server still boots.
func Load(path string) (Defaults, error) {
	info, err := os.Stat(path)
	switch {
	case err == nil && info.IsDir():
		return LoadDir(path)
	case err == nil:
		return loadFile(path)
	case errors.Is(err, fs.ErrNotExist):
		return fallbacks(), nil
	default:
		return Defaults{}, fmt.Errorf("defaults: stat %q: %w", path, err)
	}
}

// LoadDir merges defaults/defines/*.json then defaults/configs/*.json into one
// document. Files are read in name order inside each section.
func LoadDir(dir string) (Defaults, error) {
	merged := map[string]any{}
	found := false
	for _, section := range sections {
		files, err := sectionFiles(filepath.Join(dir, section))
		if err != nil {
			return Defaults{}, err
		}
		for _, file := range files {
			part, err := readFile(file)
			if err != nil {
				return Defaults{}, err
			}
			mergeMap(merged, part)
			found = true
		}
	}
	if !found {
		return fallbacks(), nil
	}
	raw, err := json.Marshal(merged)
	if err != nil {
		return Defaults{}, fmt.Errorf("defaults: merge %q: %w", dir, err)
	}
	return Parse(raw)
}

// loadFile reads and parses one defaults file.
func loadFile(path string) (Defaults, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return Defaults{}, fmt.Errorf("defaults: read %q: %w", path, err)
	}
	d, err := Parse(raw)
	if err != nil {
		return Defaults{}, fmt.Errorf("defaults: %q: %w", path, err)
	}
	return d, nil
}

// sectionFiles lists the JSON/JSONC files in one section directory.
func sectionFiles(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("defaults: read %q: %w", dir, err)
	}
	var files []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		switch strings.ToLower(filepath.Ext(entry.Name())) {
		case ".json", ".jsonc":
			files = append(files, filepath.Join(dir, entry.Name()))
		}
	}
	sort.Strings(files)
	return files, nil
}

// readFile expands JSONC and decodes one partial defaults document.
func readFile(path string) (map[string]any, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("defaults: read %q: %w", path, err)
	}
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return nil, fmt.Errorf("defaults: %q: %w", path, err)
	}
	var part map[string]any
	if err := json.Unmarshal(expanded, &part); err != nil {
		return nil, fmt.Errorf("defaults: %q: %w", path, err)
	}
	return part, nil
}

// mergeMap deep-merges src into dst: objects merge recursively, everything else
// (scalars, arrays, nulls) replaces.
func mergeMap(dst, src map[string]any) {
	for key, value := range src {
		next, ok := value.(map[string]any)
		if !ok {
			dst[key] = value
			continue
		}
		existing, ok := dst[key].(map[string]any)
		if !ok {
			existing = map[string]any{}
			dst[key] = existing
		}
		mergeMap(existing, next)
	}
}

// fallbacks is the built-in defaults used when no shipped directory exists.
func fallbacks() Defaults {
	return applyFallbacks(Defaults{App: fallbackApp, User: fallbackUser})
}

// Parse decodes JSONC bytes and applies fallbacks for omitted values.
func Parse(raw []byte) (Defaults, error) {
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return Defaults{}, fmt.Errorf("parse: %w", err)
	}
	var d Defaults
	if err := json.Unmarshal(expanded, &d); err != nil {
		return Defaults{}, fmt.Errorf("parse: %w", err)
	}
	return applyFallbacks(d), nil
}
