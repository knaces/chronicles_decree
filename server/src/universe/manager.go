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
	"chronicles-decree/server/src/notify"
)

var ErrExists = errors.New("universe: already exists")

// ErrNotFound reports a missing universe name.
var ErrNotFound = errors.New("universe: not found")

// Manager holds the loaded universe set. It merges read-only global
// templates with a writable private root (per-user spaces).
type Manager struct {
	root         string // writable private root
	templateRoot string // read-only global templates (optional)

	clock func() time.Time // creation-time source for name prefixes

	// writeMu serializes every filesystem write and the reload that follows
	// it, so two gallery uploads or a card save and a gallery op cannot
	// interleave. Reads only need mu.
	writeMu sync.Mutex

	mu      sync.RWMutex
	byName  map[string]Universe // universe name -> card
	folders map[string]string   // universe name -> owning folder
	private map[string]bool     // universe name -> writable private copy
	// templateFolders keeps the shipped name -> folder map even after a
	// private copy shadows the template in byName/folders.
	templateFolders map[string]string

	notify.Publisher
}

// DefaultRoot is the default scan root, resolved relative to the
// executable (spec: templates live next to the binary; the build
// step copies defaults/ into builds/).
func DefaultRoot() string {
	exe, err := os.Executable()
	if err != nil {
		return filepath.Join(".", "defaults", "universe")
	}
	return filepath.Join(filepath.Dir(exe), "defaults", "universe")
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
		private: map[string]bool{}, templateFolders: map[string]string{},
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
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.loadLocked()
}

// loadLocked scans the roots and replaces the in-memory set. The caller
// holds writeMu.
func (m *Manager) loadLocked() error {
	loaded := map[string]Universe{}
	folders := map[string]string{}
	private := map[string]bool{}
	templateFolders := map[string]string{}
	var errs []error
	if m.templateRoot != "" && filepath.Clean(m.templateRoot) != filepath.Clean(m.root) {
		m.scanRoot(m.templateRoot, false, loaded, folders, private, &errs)
		for name, folder := range folders {
			templateFolders[name] = folder
		}
	}
	m.scanRoot(m.root, true, loaded, folders, private, &errs)

	m.mu.Lock()
	m.byName = loaded
	m.folders = folders
	m.private = private
	m.templateFolders = templateFolders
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
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.saveLocked(u, overwrite, true)
}

// saveLocked writes a card. announce controls change-bus publication:
// lorebook writes persist the card too but publish a precise `KindLorebook`
// change from lorebookmgr instead of a whole-card invalidation. The caller
// holds writeMu.
func (m *Manager) saveLocked(u Universe, overwrite, announce bool) (Universe, error) {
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
		return Universe{}, duplicateUniverseError(name)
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
	// Edit in place: keep the folder's existing card file name (folder-named
	// or legacy universe.json); a new folder gets <folder>.json.
	if err := os.WriteFile(cardPath(m.root, folder), raw, 0o644); err != nil {
		return Universe{}, fmt.Errorf("universe: write %q: %w", name, err)
	}
	_ = m.loadLocked() // unrelated folder warnings must not fail the save
	card, ok := m.Get(name)
	if !ok {
		return Universe{}, fmt.Errorf("universe: saved %q but reload failed", name)
	}
	if announce {
		m.emitChanged()
	}
	return card, nil
}

// duplicateUniverseError wraps ErrExists with the conflicting name and its
// decoded creation date so the UI can say which entity blocked the create.
func duplicateUniverseError(name string) error {
	detail := ""
	if created, ok := identity.CreatedAt(name); ok {
		detail = fmt.Sprintf(" (created %s)", created.Format("2006-01-02"))
	}
	return fmt.Errorf("%w: %s%s", ErrExists, name, detail)
}

// Delete removes one universe folder (universe.json plus characters and
// any other assets) and reloads. The name must be currently loaded.
func (m *Manager) Delete(name string) error {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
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
	_ = m.loadLocked()
	if _, ok := m.Get(name); ok {
		return fmt.Errorf("universe: delete %q did not take effect", name)
	}
	m.emitChanged()
	return nil
}

// Rename moves a private universe folder to a new display name. The creation
// code is preserved (renaming is not a new entity), the folder is moved to the
// new canonical name (folder == name invariant), and the card file is rewritten
// as <new-name>.json. Reference migration is the caller's next step (see
// storage.RenameUniverseReferences); it runs after this returns the new card.
func (m *Manager) Rename(oldName, newDisplay string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	oldName = strings.TrimSpace(oldName)
	newDisplay = strings.TrimSpace(newDisplay)
	if err := identity.ValidateDisplay(newDisplay); err != nil {
		return Universe{}, err
	}
	if strings.ContainsAny(newDisplay, `/\`) || newDisplay == "." || newDisplay == ".." {
		return Universe{}, vf("universe: invalid name %q", newDisplay)
	}

	m.mu.RLock()
	oldFolder, ok := m.folders[oldName]
	isPrivate := m.private[oldName]
	m.mu.RUnlock()
	if !ok {
		return Universe{}, ErrNotFound
	}
	if !isPrivate {
		return Universe{}, fmt.Errorf("%w: template universe %q is read-only; copy it first", apperr.ErrValidation, oldName)
	}
	code := identity.KeepCode(identity.CodeOf(oldName), m.now())
	newName := identity.Canonical(code, newDisplay)
	if newName == oldName {
		card, _ := m.Get(oldName)
		return card, nil
	}
	m.mu.RLock()
	_, taken := m.byName[newName]
	m.mu.RUnlock()
	if taken {
		return Universe{}, ErrExists
	}
	oldDir := filepath.Join(m.root, oldFolder)
	newDir := filepath.Join(m.root, newName)
	if _, err := os.Stat(newDir); err == nil {
		return Universe{}, ErrExists
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Universe{}, fmt.Errorf("universe: inspect %q: %w", newDir, err)
	}

	card, _, err := loadFolder(m.root, oldFolder)
	if err != nil {
		return Universe{}, err
	}
	if err := os.Rename(oldDir, newDir); err != nil {
		return Universe{}, fmt.Errorf("universe: rename %q: %w", oldName, err)
	}
	newCard := filepath.Join(newDir, cardFileName(newName))
	rollback := func() {
		// Restore the old card file name before moving the folder back so the
		// reload still resolves it.
		card.Name = oldName
		card.Characters = nil
		if oldRaw, err := json.MarshalIndent(card, "", "  "); err == nil {
			_ = os.WriteFile(filepath.Join(newDir, cardFileName(oldFolder)), oldRaw, 0o644)
		}
		_ = os.Remove(newCard)
		_ = os.Rename(newDir, oldDir)
	}
	card.Name = newName
	card.Characters = nil
	raw, err := json.MarshalIndent(card, "", "  ")
	if err != nil {
		rollback()
		return Universe{}, fmt.Errorf("universe: encode %q: %w", newName, err)
	}
	if err := os.WriteFile(newCard, raw, 0o644); err != nil {
		rollback()
		return Universe{}, fmt.Errorf("universe: write %q: %w", newName, err)
	}
	for _, oldCard := range []string{cardFileName(oldFolder), fileName} {
		path := filepath.Join(newDir, oldCard)
		if path != newCard {
			_ = os.Remove(path)
		}
	}
	_ = m.loadLocked() // unrelated folder warnings must not fail the rename
	if renamed, ok := m.Get(newName); ok {
		m.emitChanged()
		return renamed, nil
	}
	rollback()
	return Universe{}, fmt.Errorf("universe: renamed %q but reload failed", newName)
}
func (m *Manager) emitChanged() {
	m.Emit(notify.Change{Kind: notify.KindUniverses})
}

// nameTaken reports whether a canonical name is already loaded.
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
	raw, err := os.ReadFile(cardPath(root, folder))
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
