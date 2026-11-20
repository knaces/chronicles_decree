package defaults

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"chronicles-decree/server/src/jsonc"
)

// Path returns the defaults file next to the executable, falling back
// to the source checkout layout (repo root or server/ as cwd).
func Path() string {
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "templates", "defaults.json"))
	}
	candidates = append(candidates,
		filepath.Join(".", "templates", "defaults.json"),
		filepath.Join("..", "templates", "defaults.json"),
	)
	for _, candidate := range candidates {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return candidates[len(candidates)-1]
}

// Load reads and parses a defaults file. Missing files are not an
// error: the built-in fallbacks are returned so the server still boots.
func Load(path string) (Defaults, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return applyFallbacks(Defaults{App: fallbackApp, User: fallbackUser}), nil
		}
		return Defaults{}, fmt.Errorf("defaults: read %q: %w", path, err)
	}
	d, err := Parse(raw)
	if err != nil {
		return Defaults{}, fmt.Errorf("defaults: %q: %w", path, err)
	}
	return d, nil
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
