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

// loadSection is one directory in the merge chain: shipped defines, shipped
// configs, then an optional deployment override.
type loadSection struct {
	dir   string
	label string // provenance prefix: defines | configs | override
	// strict fails startup on an unknown key, with the file and key.
	strict bool
	// defines marks the section whose guided_<scope>.txt templates are loaded.
	defines bool
	// configsOnly rejects defines groups (deployment overrides only).
	configsOnly bool
}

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
// document. Files are read in name order inside each section. Shipped files are
// strict: unknown keys fail with the file and key.
func LoadDir(dir string) (Defaults, error) {
	return LoadWithOverride(dir, "")
}

// LoadWithOverride loads the shipped defaults directory and then merges an
// optional deployment override directory (<data>/defaults/configs) after the
// shipped configs. Overrides may only set app.* and user.scroll.*: defines are
// shipped-only, so a deployment cannot rewrite prompt text.
func LoadWithOverride(shippedDir, overrideDir string) (Defaults, error) {
	info, err := os.Stat(shippedDir)
	switch {
	case err == nil && !info.IsDir():
		// Legacy single-file defaults: no defines/configs split to layer on.
		return loadFile(shippedDir)
	case err == nil:
		// Directory: use the section chain below.
	case errors.Is(err, fs.ErrNotExist):
		// Missing tree: fall through; the section scan finds nothing and
		// returns the built-in fallbacks (plus any deployment override).
	default:
		return Defaults{}, fmt.Errorf("defaults: stat %q: %w", shippedDir, err)
	}
	sections := []loadSection{
		{dir: filepath.Join(shippedDir, "defines"), label: "defines", strict: true, defines: true},
		{dir: filepath.Join(shippedDir, "configs"), label: "configs", strict: true},
	}
	if strings.TrimSpace(overrideDir) != "" {
		sections = append(sections, loadSection{
			dir: overrideDir, label: "override", strict: true, configsOnly: true,
		})
	}
	return loadSections(sections)
}

// loadSections merges each directory in order. Later files win for scalars and
// replace slices, while nested objects merge key by key.
func loadSections(sections []loadSection) (Defaults, error) {
	merged := map[string]any{}
	sources := map[string]string{}
	found := false
	for _, section := range sections {
		files, err := sectionFiles(section.dir)
		if err != nil {
			return Defaults{}, err
		}
		for _, file := range files {
			part, err := readFile(file)
			if err != nil {
				return Defaults{}, err
			}
			label := section.label + "/" + filepath.Base(file)
			if section.strict {
				if err := checkDocument(label, part); err != nil {
					return Defaults{}, err
				}
			}
			if section.configsOnly {
				if err := checkConfigOnly(label, part); err != nil {
					return Defaults{}, err
				}
			}
			mergeMap(merged, part)
			noteSources(sources, part, label, "")
			found = true
		}
		if section.defines {
			loaded, err := loadGuidedTemplates(section, merged, sources)
			if err != nil {
				return Defaults{}, err
			}
			found = found || loaded
		}
	}
	if !found {
		return fallbacks(), nil
	}
	raw, err := json.Marshal(merged)
	if err != nil {
		return Defaults{}, fmt.Errorf("defaults: merge sections: %w", err)
	}
	parsed, err := Parse(raw)
	if err != nil {
		return Defaults{}, fmt.Errorf("defaults: merge sections: %w", err)
	}
	parsed.Sources = sources
	return parsed, nil
}

// loadFile reads and parses one defaults file (lenient: tests and the legacy
// single-file path only).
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

// guidedTemplateScopes maps the shipped template file stem to its
// user.guided.<scope> field. A guided_*.txt with any other stem fails startup
// so a typo cannot silently do nothing.
var guidedTemplateScopes = map[string]string{
	"guided_universe": "universe",
	"guided_scenario": "scenario",
	"guided_greeting": "greeting",
}

// loadGuidedTemplates reads defaults/defines/guided_<scope>.txt into the merged
// document as user.guided.<scope>.template. The JSON schema stays in
// instructions.json so it can change without editing the prose template.
func loadGuidedTemplates(section loadSection, merged map[string]any, sources map[string]string) (bool, error) {
	entries, err := os.ReadDir(section.dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("defaults: read %q: %w", section.dir, err)
	}
	loaded := false
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasPrefix(name, "guided_") || !strings.EqualFold(filepath.Ext(name), ".txt") {
			continue
		}
		stem := strings.TrimSuffix(name, filepath.Ext(name))
		scope, ok := guidedTemplateScopes[stem]
		if !ok {
			return false, fmt.Errorf("defaults: %s/%s: unknown guided template scope", section.label, name)
		}
		raw, err := os.ReadFile(filepath.Join(section.dir, name))
		if err != nil {
			return false, fmt.Errorf("defaults: read %q: %w", name, err)
		}
		text := strings.TrimPrefix(string(raw), "\uFEFF")
		text = strings.ReplaceAll(text, "\r\n", "\n")
		if strings.TrimSpace(text) == "" {
			return false, fmt.Errorf("defaults: %s/%s: guided template is empty", section.label, name)
		}
		user, _ := merged["user"].(map[string]any)
		if user == nil {
			user = map[string]any{}
			merged["user"] = user
		}
		guided, _ := user["guided"].(map[string]any)
		if guided == nil {
			guided = map[string]any{}
			user["guided"] = guided
		}
		block, _ := guided[scope].(map[string]any)
		if block == nil {
			block = map[string]any{}
			guided[scope] = block
		}
		block["template"] = text
		sources["user.guided."+scope+".template"] = section.label + "/" + name
		loaded = true
	}
	return loaded, nil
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
	d = applyFallbacks(d)
	// idle_minutes is the one setting where an explicit 0 is meaningful
	// (disabled). An omitted key still inherits the shipped 30, so detect
	// presence instead of letting the zero value win.
	var probe map[string]any
	if err := json.Unmarshal(expanded, &probe); err == nil && !keyPresent(probe, "app", "spaces", "idle_minutes") {
		d.App.Spaces.IdleMinutes = fallbackApp.Spaces.IdleMinutes
	}
	return d, nil
}

// keyPresent reports whether every dotted step exists in the decoded object.
func keyPresent(root map[string]any, path ...string) bool {
	current := root
	for i, key := range path {
		value, ok := current[key]
		if !ok {
			return false
		}
		if i == len(path)-1 {
			return true
		}
		next, ok := value.(map[string]any)
		if !ok {
			return false
		}
		current = next
	}
	return false
}
