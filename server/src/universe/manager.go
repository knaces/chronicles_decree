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
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/notify"
)

// ErrExists reports a universe name that already exists when overwrite
// was not requested.
var ErrExists = errors.New("universe: already exists")

// ErrNotFound reports a missing universe name.
var ErrNotFound = errors.New("universe: not found")

// Manager holds the loaded universe set. It merges read-only global
// templates with a writable private root (per-user spaces).
type Manager struct {
	root         string // writable private root
	templateRoot string // read-only global templates (optional)

	clock func() time.Time // creation-time source for name prefixes

	mu      sync.RWMutex
	byName  map[string]Universe // universe name -> card
	folders map[string]string   // universe name -> owning folder
	private map[string]bool     // universe name -> writable private copy

	notify.Publisher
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

// New creates a manager over an explicit writable root (empty = DefaultRoot).
// Call Load before Get/List.
func New(root string) *Manager {
	if strings.TrimSpace(root) == "" {
		root = DefaultRoot()
	}
	return NewOverlay("", root)
}

// NewOverlay merges read-only templates with a writable private root.
func NewOverlay(templateRoot, root string) *Manager {
	if strings.TrimSpace(root) == "" {
		root = DefaultRoot()
	}
	return &Manager{
		root: root, templateRoot: templateRoot,
		clock:  time.Now,
		byName: map[string]Universe{}, folders: map[string]string{},
		private: map[string]bool{},
	}
}

// SetClock overrides the creation-time source (tests pin the date code).
func (m *Manager) SetClock(fn func() time.Time) {
	if fn != nil {
		m.clock = fn
	}
}

func (m *Manager) now() time.Time {
	if m.clock != nil {
		return m.clock()
	}
	return time.Now()
}

// Root reports the writable private root.
func (m *Manager) Root() string { return m.root }

// TemplateRoot reports the read-only template root.
func (m *Manager) TemplateRoot() string { return m.templateRoot }

// Source reports "user" for private universes and "template" for
// read-only template universes.
func (m *Manager) Source(name string) string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.private[name] {
		return "user"
	}
	if _, ok := m.byName[name]; ok {
		return "template"
	}
	return ""
}

// Load scans the template and private roots and replaces the in-memory
// set. Missing roots are not errors; invalid folders are skipped and
// reported while valid ones load. Private universes override templates
// with the same name.
func (m *Manager) Load() error {
	loaded := map[string]Universe{}
	folders := map[string]string{}
	private := map[string]bool{}
	var errs []error
	if m.templateRoot != "" && filepath.Clean(m.templateRoot) != filepath.Clean(m.root) {
		m.scanRoot(m.templateRoot, false, loaded, folders, private, &errs)
	}
	m.scanRoot(m.root, true, loaded, folders, private, &errs)

	m.mu.Lock()
	m.byName = loaded
	m.folders = folders
	m.private = private
	m.mu.Unlock()
	return errors.Join(errs...)
}

func (m *Manager) scanRoot(root string, isPrivate bool, loaded map[string]Universe,
	folders map[string]string, private map[string]bool, errs *[]error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return
		}
		*errs = append(*errs, fmt.Errorf("universe: scan %q: %w", root, err))
		return
	}
	seen := map[string]string{}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		folder := e.Name()
		u, charErrs, err := loadFolder(root, folder)
		*errs = append(*errs, charErrs...)
		if err != nil {
			*errs = append(*errs, err)
			continue
		}
		if prev, ok := seen[u.Name]; ok {
			*errs = append(*errs, fmt.Errorf(
				"universe: %s: name %q already defined by %s", folder, u.Name, prev))
			continue
		}
		seen[u.Name] = folder
		// A private universe with the same name intentionally shadows a template.
		loaded[u.Name] = *u
		folders[u.Name] = folder
		private[u.Name] = isPrivate
	}
}

// Reload re-scans (same as Load; kept for clarity at call sites).
func (m *Manager) Reload() error { return m.Load() }

// Save validates and writes one universe card to its folder (creating
// the folder when new), then reloads. Existing names require overwrite.
// Character cards are folder-managed and are not written to universe.json.
func (m *Manager) Save(u Universe, overwrite bool) (Universe, error) {
	return m.save(u, overwrite, true)
}

// save writes a card. announce controls change-bus publication: lorebook
// writes persist the card too but publish a precise `KindLorebook` change
// from lorebookmgr instead of a whole-card invalidation.
func (m *Manager) save(u Universe, overwrite, announce bool) (Universe, error) {
	name := strings.TrimSpace(u.Name)
	if strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return Universe{}, vf("universe: invalid name %q", name)
	}
	m.mu.RLock()
	_, exists := m.byName[name]
	m.mu.RUnlock()
	if !exists {
		// Creation takes a display name and stamps the day code. An
		// already-canonical name here would be ambiguous, so reject it.
		if err := identity.ValidateDisplay(name); err != nil {
			return Universe{}, err
		}
		name = identity.Canonical(identity.Prefix(m.now()), name)
		m.mu.RLock()
		_, exists = m.byName[name]
		m.mu.RUnlock()
	}
	if exists && !overwrite {
		return Universe{}, ErrExists
	}
	u.Name = name
	// An omitted images field keeps the stored gallery; an explicit []
	// clears it. Uploads use the per-image routes.
	if u.Images == nil {
		m.mu.RLock()
		prev, ok := m.byName[name]
		m.mu.RUnlock()
		if ok {
			u.Images = prev.Images
		}
	}
	if err := u.Validate(); err != nil {
		return Universe{}, err
	}
	m.mu.RLock()
	folder := m.folders[name]
	isPrivate := m.private[name]
	m.mu.RUnlock()
	if !isPrivate || folder == "" {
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
	if announce {
		m.emitChanged()
	}
	return card, nil
}

// Delete removes one universe folder (universe.json plus characters and
// any other assets) and reloads. The name must be currently loaded.
func (m *Manager) Delete(name string) error {
	name = strings.TrimSpace(name)
	m.mu.RLock()
	folder, ok := m.folders[name]
	isPrivate := m.private[name]
	m.mu.RUnlock()
	if !ok {
		return ErrNotFound
	}
	if !isPrivate {
		return fmt.Errorf("%w: template universe %q is read-only; copy it first", apperr.ErrValidation, name)
	}
	if err := os.RemoveAll(filepath.Join(m.root, folder)); err != nil {
		return fmt.Errorf("universe: delete %q: %w", name, err)
	}
	_ = m.Load()
	if _, ok := m.Get(name); ok {
		return fmt.Errorf("universe: delete %q did not take effect", name)
	}
	m.emitChanged()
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
	// A copy is a new entity: it takes today's code, not the source's.
	if err := identity.ValidateDisplay(dst); err != nil {
		return Universe{}, err
	}
	dst = identity.Canonical(identity.Prefix(m.now()), dst)
	if src == dst {
		return Universe{}, ErrExists
	}
	m.mu.RLock()
	srcFolder, ok := m.folders[src]
	srcPrivate := m.private[src]
	_, nameTaken := m.byName[dst]
	m.mu.RUnlock()
	if !ok {
		return Universe{}, ErrNotFound
	}
	if nameTaken {
		return Universe{}, ErrExists
	}
	srcRoot := m.templateRoot
	if srcPrivate || srcRoot == "" {
		srcRoot = m.root
	}
	dstDir := filepath.Join(m.root, dst)
	if _, err := os.Stat(dstDir); err == nil {
		return Universe{}, ErrExists
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Universe{}, fmt.Errorf("universe: inspect %q: %w", dstDir, err)
	}
	if err := copyTree(filepath.Join(srcRoot, srcFolder), dstDir); err != nil {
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
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: decode copied card: %w", err)
	}
	if err := json.Unmarshal(expanded, &card); err != nil {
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
	m.emitChanged()
	return copied, nil
}

// copyTree recursively copies a directory, preserving file modes.
// ExportFolder returns the on-disk folder backing a loaded universe
// (private root preferred, read-only template as fallback). The whole
// folder is the export unit: card, characters, assets, future folders.
func (m *Manager) ExportFolder(name string) (string, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	folder, ok := m.folders[name]
	if !ok {
		return "", false
	}
	root := m.root
	if !m.private[name] && m.templateRoot != "" {
		root = m.templateRoot
	}
	return filepath.Join(root, folder), true
}

// Import installs one extracted universe folder into the writable private
// root. copy renames the card through the identity allocator. Returns the
// stored card and the action taken.
func (m *Manager) Import(folderDir string, mode library.Mode) (Universe, library.Action, error) {
	raw, err := os.ReadFile(filepath.Join(folderDir, fileName))
	if err != nil {
		return Universe{}, "", fmt.Errorf("%w: missing %s", ErrNotFound, fileName)
	}
	card, err := ParseUniverse(raw)
	if err != nil {
		return Universe{}, "", err
	}
	name := strings.TrimSpace(card.Name)
	if name == "" || strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return Universe{}, "", vf("universe: invalid name %q", name)
	}
	originalName := name
	// Hand-made folders may lack the prefix: stamp the import day.
	if identity.HasPrefix(name) {
		if err := identity.ValidateDisplay(identity.DisplayName(name)); err != nil {
			return Universe{}, "", err
		}
	} else {
		if err := identity.ValidateDisplay(name); err != nil {
			return Universe{}, "", err
		}
		name = identity.Canonical(identity.Prefix(m.now()), name)
	}
	card.Name = name

	m.mu.RLock()
	existing, exists := m.byName[name]
	m.mu.RUnlock()

	action := library.ActionAdded
	target := name
	if exists {
		incomingFP, err := cardFingerprint(*card)
		if err != nil {
			return Universe{}, "", err
		}
		existingFP, err := cardFingerprint(existing)
		if err != nil {
			return Universe{}, "", err
		}
		decision, err := library.Resolve(true, incomingFP == existingFP,
			identity.CanUpgrade(card.CreatedBy, card.Version, existing.CreatedBy, existing.Version),
			mode, func() (string, error) {
				code := identity.CodeOf(name)
				if len(code) > 3 {
					code = code[:3]
				}
				return identity.Allocate(code, identity.DisplayName(name), m.nameTaken)
			})
		if err != nil {
			return Universe{}, "", err
		}
		if decision.Action == library.ActionDuplicate || decision.Action == library.ActionSkipped {
			return existing, decision.Action, nil
		}
		action = decision.Action
		if decision.Action == library.ActionRenamed {
			target = decision.Name
		}
	}

	dstDir := filepath.Join(m.root, target)
	if err := os.MkdirAll(m.root, 0o755); err != nil {
		return Universe{}, "", fmt.Errorf("universe: create root: %w", err)
	}
	if action == library.ActionOverwritten || action == library.ActionUpdated {
		if err := os.RemoveAll(dstDir); err != nil {
			return Universe{}, "", fmt.Errorf("universe: replace %q: %w", target, err)
		}
	}
	if _, err := os.Stat(dstDir); err == nil {
		return Universe{}, "", ErrExists
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Universe{}, "", fmt.Errorf("universe: inspect %q: %w", dstDir, err)
	}
	if err := copyTree(folderDir, dstDir); err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, "", fmt.Errorf("universe: import %q: %w", target, err)
	}
	if target != originalName {
		cardPath := filepath.Join(dstDir, fileName)
		copied := *card
		copied.Name = target
		copied.Characters = nil
		encoded, err := json.MarshalIndent(copied, "", "  ")
		if err != nil {
			_ = os.RemoveAll(dstDir)
			return Universe{}, "", err
		}
		if err := os.WriteFile(cardPath, encoded, 0o644); err != nil {
			_ = os.RemoveAll(dstDir)
			return Universe{}, "", err
		}
	}
	_ = m.Load()
	stored, ok := m.Get(target)
	if !ok {
		return Universe{}, "", fmt.Errorf("universe: imported %q but reload failed", target)
	}
	m.emitChanged()
	return stored, action, nil
}

// ImportCard installs a JSON-imported card (no folder/assets) through the
// same normalization, dedupe, upgrade, and allocation rules as folder
// imports.
func (m *Manager) ImportCard(card Universe, mode library.Mode) (Universe, library.Action, error) {
	dir, err := os.MkdirTemp("", "universe-import-*")
	if err != nil {
		return Universe{}, "", fmt.Errorf("universe: temp import dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(dir) }()
	card.Characters = nil
	raw, err := json.MarshalIndent(card, "", "  ")
	if err != nil {
		return Universe{}, "", fmt.Errorf("universe: encode import: %w", err)
	}
	if err := os.WriteFile(filepath.Join(dir, fileName), raw, 0o644); err != nil {
		return Universe{}, "", fmt.Errorf("universe: write import: %w", err)
	}
	return m.Import(dir, mode)
}

// emitChanged reports a card write. Universe cards supply instructions,
// scenario text, and the universe lorebook home, so every write rebuilds
// open sessions.
func (m *Manager) emitChanged() {
	m.Emit(notify.Change{Kind: notify.KindUniverses})
}

// nameTaken reports whether a canonical name is already loaded.
func (m *Manager) nameTaken(name string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	_, ok := m.byName[name]
	return ok
}

// cardFingerprint digests the card without its loaded character cards
// (those are folder data, not part of the universe document).
func cardFingerprint(card Universe) (string, error) {
	card.Characters = nil
	return identity.Fingerprint(card)
}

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
	_, err := m.save(card, true, false)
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
	_, err := m.save(card, true, false)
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
	_, err := m.save(card, true, false)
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
		expanded, err := jsonc.Expand(raw)
		if err != nil {
			errs = append(errs, fmt.Errorf("universe: %s: character %s: %w", folder, key, err))
			continue
		}
		if err := json.Unmarshal(expanded, &card); err != nil {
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
