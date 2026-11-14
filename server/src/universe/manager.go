// Manager: scans a root folder (one subfolder per universe), parses
// each universe.json, validates, and serves Get/List. Read/ingest
// only — folders are the source of truth, this never writes.
package universe

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/lorebooks"
)

// ErrExists reports a universe name that already exists when overwrite
// was not requested.
var ErrExists = errors.New("universe: already exists")

// ErrNotFound reports a missing universe name.
var ErrNotFound = errors.New("universe: not found")

// Manager holds the loaded universe set.
type Manager struct {
	root string

	mu      sync.RWMutex
	byName  map[string]Universe // universe name -> card
	folders map[string]string   // universe name -> owning folder
}

// DefaultRoot is the default scan root, resolved relative to the
// executable (spec: templates live next to the binary; the build
// step copies templates/ into builds/).
func DefaultRoot() string {
	exe, err := os.Executable()
	if err != nil {
		return filepath.Join(".", "templates", "universe")
	}
	return filepath.Join(filepath.Dir(exe), "templates", "universe")
}

// New creates a manager over an explicit root (empty = DefaultRoot).
// Call Load before Get/List.
func New(root string) *Manager {
	if strings.TrimSpace(root) == "" {
		root = DefaultRoot()
	}
	return &Manager{
		root: root, byName: map[string]Universe{}, folders: map[string]string{},
	}
}

// Root reports the scan root.
func (m *Manager) Root() string { return m.root }

// Load scans root and replaces the in-memory set. A missing root is
// not an error (empty set) so a bare binary still boots. Invalid
// folders are skipped and reported in the returned error; valid
// universes still load.
func (m *Manager) Load() error {
	entries, err := os.ReadDir(m.root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			m.mu.Lock()
			m.byName = map[string]Universe{}
			m.folders = map[string]string{}
			m.mu.Unlock()
			return nil
		}
		return fmt.Errorf("universe: scan %q: %w", m.root, err)
	}

	loaded := map[string]Universe{}
	folders := map[string]string{}
	seen := map[string]string{} // universe name -> owning folder
	var errs []error
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		folder := e.Name()
		u, charErrs, err := loadFolder(m.root, folder)
		errs = append(errs, charErrs...)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if prev, ok := seen[u.Name]; ok {
			errs = append(errs, fmt.Errorf(
				"universe: %s: name %q already defined by %s", folder, u.Name, prev))
			continue
		}
		seen[u.Name] = folder
		folders[u.Name] = folder
		loaded[u.Name] = *u
	}

	m.mu.Lock()
	m.byName = loaded
	m.folders = folders
	m.mu.Unlock()
	return errors.Join(errs...)
}

// Reload re-scans (same as Load; kept for clarity at call sites).
func (m *Manager) Reload() error { return m.Load() }

// Save validates and writes one universe card to its folder (creating
// the folder when new), then reloads. Existing names require overwrite.
// Character cards are folder-managed and are not written to universe.json.
func (m *Manager) Save(u Universe, overwrite bool) (Universe, error) {
	if err := u.Validate(); err != nil {
		return Universe{}, err
	}
	name := strings.TrimSpace(u.Name)
	if strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return Universe{}, vf("universe: invalid name %q", name)
	}
	m.mu.RLock()
	_, exists := m.byName[name]
	folder := m.folders[name]
	m.mu.RUnlock()
	if exists && !overwrite {
		return Universe{}, ErrExists
	}
	if folder == "" {
		folder = name
	}
	u.Characters = nil
	raw, err := json.MarshalIndent(u, "", "  ")
	if err != nil {
		return Universe{}, fmt.Errorf("universe: encode %q: %w", name, err)
	}
	dir := filepath.Join(m.root, folder)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Universe{}, fmt.Errorf("universe: create %q: %w", dir, err)
	}
	if err := os.WriteFile(filepath.Join(dir, fileName), raw, 0o644); err != nil {
		return Universe{}, fmt.Errorf("universe: write %q: %w", name, err)
	}
	_ = m.Load() // unrelated folder warnings must not fail the save
	card, ok := m.Get(name)
	if !ok {
		return Universe{}, fmt.Errorf("universe: saved %q but reload failed", name)
	}
	return card, nil
}

// Delete removes one universe folder (universe.json plus characters and
// any other assets) and reloads. The name must be currently loaded.
func (m *Manager) Delete(name string) error {
	name = strings.TrimSpace(name)
	m.mu.RLock()
	folder, ok := m.folders[name]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	if err := os.RemoveAll(filepath.Join(m.root, folder)); err != nil {
		return fmt.Errorf("universe: delete %q: %w", name, err)
	}
	_ = m.Load()
	if _, ok := m.Get(name); ok {
		return fmt.Errorf("universe: delete %q did not take effect", name)
	}
	return nil
}

// Copy duplicates an existing universe folder under a new name. The
// whole folder is copied (universe.json, characters/, assets) and the
// card name is rewritten. The destination must not exist.
func (m *Manager) Copy(src, dst string) (Universe, error) {
	src = strings.TrimSpace(src)
	dst = strings.TrimSpace(dst)
	if dst == "" {
		return Universe{}, fmt.Errorf("%w: copy destination name is required", apperr.ErrValidation)
	}
	if strings.ContainsAny(dst, `/\`) || dst == "." || dst == ".." {
		return Universe{}, fmt.Errorf("%w: invalid copy name %q", apperr.ErrValidation, dst)
	}
	if src == dst {
		return Universe{}, ErrExists
	}
	m.mu.RLock()
	srcFolder, ok := m.folders[src]
	_, nameTaken := m.byName[dst]
	m.mu.RUnlock()
	if !ok {
		return Universe{}, ErrNotFound
	}
	if nameTaken {
		return Universe{}, ErrExists
	}
	dstDir := filepath.Join(m.root, dst)
	if _, err := os.Stat(dstDir); err == nil {
		return Universe{}, ErrExists
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Universe{}, fmt.Errorf("universe: inspect %q: %w", dstDir, err)
	}
	if err := copyTree(filepath.Join(m.root, srcFolder), dstDir); err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: copy %q -> %q: %w", src, dst, err)
	}
	// Rewrite the copied card's name to the destination.
	cardPath := filepath.Join(dstDir, fileName)
	raw, err := os.ReadFile(cardPath)
	if err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: read copied card: %w", err)
	}
	var card Universe
	if err := json.Unmarshal(raw, &card); err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: decode copied card: %w", err)
	}
	card.Name = dst
	card.Characters = nil
	encoded, err := json.MarshalIndent(card, "", "  ")
	if err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: encode copied card: %w", err)
	}
	if err := os.WriteFile(cardPath, encoded, 0o644); err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: write copied card: %w", err)
	}
	_ = m.Load()
	copied, ok := m.Get(dst)
	if !ok {
		return Universe{}, fmt.Errorf("universe: copied %q but reload failed", dst)
	}
	return copied, nil
}

// copyTree recursively copies a directory, preserving file modes.
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		mode := os.FileMode(0o644)
		if info, err := d.Info(); err == nil {
			mode = info.Mode().Perm()
		}
		return os.WriteFile(target, data, mode)
	})
}

// LorebookEntries returns the normalized lorebook entries for a card.
func (m *Manager) LorebookEntries(name string) ([]lorebooks.Entry, bool, error) {
	card, ok := m.Get(name)
	if !ok {
		return nil, false, nil
	}
	entries, err := card.LorebookEntries()
	if err != nil {
		return nil, true, err
	}
	return entries, true, nil
}

// PutLorebook upserts one rule in a universe card and persists the card.
func (m *Manager) PutLorebook(universeName, rule string, spec lorebooks.Spec) error {
	universeName = strings.TrimSpace(universeName)
	rule = strings.TrimSpace(rule)
	if universeName == "" || rule == "" {
		return fmt.Errorf("%w: universe and rule name are required", apperr.ErrValidation)
	}
	m.mu.RLock()
	card, ok := m.byName[universeName]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	if card.Lorebook == nil {
		card.Lorebook = map[string]lorebooks.Spec{}
	}
	card.Lorebook[rule] = spec
	_, err := m.Save(card, true)
	return err
}

// DeleteLorebook removes one rule from a universe card and persists it.
func (m *Manager) DeleteLorebook(universeName, rule string) error {
	universeName = strings.TrimSpace(universeName)
	rule = strings.TrimSpace(rule)
	if universeName == "" || rule == "" {
		return fmt.Errorf("%w: universe and rule name are required", apperr.ErrValidation)
	}
	m.mu.RLock()
	card, ok := m.byName[universeName]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	if card.Lorebook != nil {
		delete(card.Lorebook, rule)
	}
	_, err := m.Save(card, true)
	return err
}

// ReplaceLorebook replaces a universe card's entire lorebook map.
func (m *Manager) ReplaceLorebook(universeName string, entries map[string]lorebooks.Spec) error {
	universeName = strings.TrimSpace(universeName)
	if universeName == "" {
		return fmt.Errorf("%w: universe name is required", apperr.ErrValidation)
	}
	m.mu.RLock()
	card, ok := m.byName[universeName]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	card.Lorebook = entries
	_, err := m.Save(card, true)
	return err
}

// Get returns one universe by name.
func (m *Manager) Get(name string) (Universe, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	u, ok := m.byName[name]
	return u, ok
}

// List returns all loaded universes sorted by name.
func (m *Manager) List() []Universe {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]Universe, 0, len(m.byName))
	for _, u := range m.byName {
		out = append(out, u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// Names returns loaded universe names sorted.
func (m *Manager) Names() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]string, 0, len(m.byName))
	for name := range m.byName {
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

// loadFolder reads and validates one <root>/<folder>/universe.json,
// then loads the optional characters/ card folder. Character errors are
// reported but do not invalidate the universe card.
func loadFolder(root, folder string) (*Universe, []error, error) {
	raw, err := os.ReadFile(folderPath(root, folder))
	if err != nil {
		return nil, nil, fmt.Errorf("universe: %s: %w", folder, err)
	}
	u, err := ParseUniverse(raw)
	if err != nil {
		return nil, nil, fmt.Errorf("universe: %s: %w", folder, err)
	}
	cards, charErrs := loadCharacters(root, folder)
	u.Characters = cards
	return u, charErrs, nil
}

// loadCharacters reads <root>/<folder>/characters/*.json (one card per
// file, key = file stem). A missing folder means no cards; broken cards
// are skipped and reported while valid ones still load.
func loadCharacters(root, folder string) ([]CharacterCard, []error) {
	dir := filepath.Join(root, folder, charactersDir)
	entries, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, []error{fmt.Errorf("universe: %s: characters dir: %w", folder, err)}
	}
	var cards []CharacterCard
	var errs []error
	seen := map[string]string{} // name -> key
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		key := strings.TrimSuffix(e.Name(), ".json")
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			errs = append(errs, fmt.Errorf("universe: %s: character %s: %w", folder, key, err))
			continue
		}
		var card CharacterCard
		if err := json.Unmarshal(jsonc.Strip(raw), &card); err != nil {
			errs = append(errs, fmt.Errorf("universe: %s: character %s: %w", folder, key, err))
			continue
		}
		card.Key = key
		card.Name = strings.TrimSpace(card.Name)
		if card.Name == "" {
			errs = append(errs, fmt.Errorf("universe: %s: character %s: name is required", folder, key))
			continue
		}
		if prev, ok := seen[card.Name]; ok {
			errs = append(errs, fmt.Errorf("universe: %s: character name %q already used by %s",
				folder, card.Name, prev))
			continue
		}
		seen[card.Name] = key
		cards = append(cards, card)
	}
	return cards, errs
}
