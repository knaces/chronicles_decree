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

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/fsutil"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/library"
)

// Copy duplicates an existing universe folder under a new name. The whole
// folder is copied (card, characters/, assets) and the card name is rewritten;
// the destination card is normalized to <folder>.json. The destination must
// not exist.
func (m *Manager) Copy(src, dst string) (Universe, error) {
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	src = strings.TrimSpace(src)
	dst = strings.TrimSpace(dst)
	explicit := dst != ""
	if dst == "" {
		// A copy advances the date and appends COPY; a second copy gets
		// "COPY 2", and so on. The user can rename it afterwards.
		dst = identity.DisplayName(src) + " COPY"
	}
	if strings.ContainsAny(dst, `/\`) || dst == "." || dst == ".." {
		return Universe{}, fmt.Errorf("%w: invalid copy name %q", apperr.ErrValidation, dst)
	}
	// A copy is a new entity: it takes today's code, not the source's.
	if err := identity.ValidateDisplay(dst); err != nil {
		return Universe{}, err
	}
	code := identity.Prefix(m.now())
	candidate := func(display string) string { return identity.Canonical(code, display) }
	available := func(name string) bool {
		m.mu.RLock()
		_, taken := m.byName[name]
		m.mu.RUnlock()
		if taken {
			return false
		}
		_, err := os.Stat(filepath.Join(m.root, name))
		return errors.Is(err, fs.ErrNotExist)
	}
	dst = candidate(dst)
	if src == dst {
		return Universe{}, ErrExists
	}
	if !explicit {
		base := identity.DisplayName(dst)
		for i := 2; !available(dst); i++ {
			if i > 999 {
				return Universe{}, fmt.Errorf("%w: no free copy name for %q", apperr.ErrConflict, base)
			}
			dst = candidate(fmt.Sprintf("%s %d", base, i))
		}
	} else if !available(dst) {
		return Universe{}, ErrExists
	}
	m.mu.RLock()
	srcFolder, ok := m.folders[src]
	srcPrivate := m.private[src]
	m.mu.RUnlock()
	if !ok {
		return Universe{}, ErrNotFound
	}
	srcRoot := m.templateRoot
	if srcPrivate || srcRoot == "" {
		srcRoot = m.root
	}
	srcCard := cardPath(srcRoot, srcFolder)
	dstDir := filepath.Join(m.root, dst)
	if _, err := os.Stat(dstDir); err == nil {
		return Universe{}, ErrExists
	} else if !errors.Is(err, fs.ErrNotExist) {
		return Universe{}, fmt.Errorf("universe: inspect %q: %w", dstDir, err)
	}
	if _, err := fsutil.CopyTree(filepath.Join(srcRoot, srcFolder), dstDir, fsutil.ImportLimits()); err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: copy %q -> %q: %w", src, dst, err)
	}
	// Rewrite the copied card's name to the destination and normalize the
	// file name to <folder>.json.
	copiedCard := filepath.Join(dstDir, filepath.Base(srcCard))
	dstCard := filepath.Join(dstDir, cardFileName(dst))
	raw, err := os.ReadFile(copiedCard)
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
	if err := os.WriteFile(dstCard, encoded, 0o644); err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, fmt.Errorf("universe: write copied card: %w", err)
	}
	if filepath.Clean(copiedCard) != filepath.Clean(dstCard) {
		_ = os.Remove(copiedCard) // one card file per folder
	}
	_ = m.loadLocked()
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
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.importFolderLocked(folderDir, mode, false)
}

// TemplateUniverse is one shipped universe shown by the starter/reload picker.
type TemplateUniverse struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Imported    bool   `json:"imported"`
}

// TemplateUniverses lists the shipped universe folders whether or not a
// private copy currently shadows one in the loaded set.
func (m *Manager) TemplateUniverses() ([]TemplateUniverse, []string, error) {
	m.mu.RLock()
	names := make([]string, 0, len(m.templateFolders))
	folders := make(map[string]string, len(m.templateFolders))
	private := make(map[string]bool, len(m.private))
	for name, folder := range m.templateFolders {
		names = append(names, name)
		folders[name] = folder
	}
	for name, isPrivate := range m.private {
		if isPrivate {
			private[identity.DisplayName(name)] = true
		}
	}
	m.mu.RUnlock()
	sort.Strings(names)
	var warnings []string
	out := make([]TemplateUniverse, 0, len(names))
	for _, name := range names {
		display := identity.DisplayName(name)
		if u, charErrs, err := loadFolder(m.templateRoot, folders[name]); err != nil {
			warnings = append(warnings, err.Error())
			continue
		} else {
			for _, charErr := range charErrs {
				warnings = append(warnings, charErr.Error())
			}
			if u.Name != "" {
				name = u.Name
				display = identity.DisplayName(name)
			}
		}
		out = append(out, TemplateUniverse{Name: name, DisplayName: display, Imported: private[display]})
	}
	return out, warnings, nil
}

// InstallTemplate copies a shipped template into the writable root under its
// own name. A loaded template does not count as an existing private universe;
// an existing private copy still resolves normally.
func (m *Manager) InstallTemplate(name string, mode library.Mode) (Universe, library.Action, error) {
	m.mu.RLock()
	folder, ok := m.templateFolders[name]
	m.mu.RUnlock()
	if !ok {
		return Universe{}, "", ErrNotFound
	}
	m.writeMu.Lock()
	defer m.writeMu.Unlock()
	return m.importFolderLocked(filepath.Join(m.templateRoot, folder), mode, true)
}

func (m *Manager) importFolderLocked(folderDir string, mode library.Mode, ignoreTemplate bool) (Universe, library.Action, error) {
	srcCard, err := CardFileIn(folderDir)
	if err != nil {
		return Universe{}, "", err
	}
	raw, err := os.ReadFile(srcCard)
	if err != nil {
		return Universe{}, "", fmt.Errorf("%w: read card: %v", ErrNotFound, err)
	}
	card, err := ParseUniverse(raw)
	if err != nil {
		return Universe{}, "", err
	}
	name := strings.TrimSpace(card.Name)
	if name == "" || strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return Universe{}, "", vf("universe: invalid name %q", name)
	}
	// Hand-made folders may lack the prefix: stamp the import day and keep an
	// existing identity code.
	name, display := identity.EnsureCanonical(m.now(), name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Universe{}, "", err
	}
	card.Name = name

	m.mu.RLock()
	existing, exists := m.byName[name]
	privateCopy := m.private[name]
	m.mu.RUnlock()
	if ignoreTemplate && exists && !privateCopy {
		exists = false
	}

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
	if _, err := fsutil.CopyTree(folderDir, dstDir, fsutil.ImportLimits()); err != nil {
		_ = os.RemoveAll(dstDir)
		return Universe{}, "", fmt.Errorf("universe: import %q: %w", target, err)
	}
	// Normalize the installed folder to <folder>.json. A rename always
	// rewrites the card; an unchanged import only moves the file when the
	// source used the legacy name (or kept its own folder name).
	copiedCard := filepath.Join(dstDir, filepath.Base(srcCard))
	dstCard := filepath.Join(dstDir, cardFileName(target))
	if card.Name != target || filepath.Clean(copiedCard) != filepath.Clean(dstCard) {
		copied := *card
		copied.Name = target
		copied.Characters = nil
		encoded, err := json.MarshalIndent(copied, "", "  ")
		if err != nil {
			_ = os.RemoveAll(dstDir)
			return Universe{}, "", err
		}
		if err := os.WriteFile(dstCard, encoded, 0o644); err != nil {
			_ = os.RemoveAll(dstDir)
			return Universe{}, "", err
		}
		if filepath.Clean(copiedCard) != filepath.Clean(dstCard) {
			_ = os.Remove(copiedCard) // one card file per folder
		}
	}
	_ = m.loadLocked()
	stored, ok := m.Get(target)
	if !ok {
		return Universe{}, "", fmt.Errorf("universe: imported %q but reload failed", target)
	}
	m.emitChanged()
	return stored, action, nil
}

// CardFileIn resolves the card file inside one universe folder:
// <folder>.json, then the legacy universe.json, then a single root-level JSON
// (tar archives wrap a folder as universe_<name>, so the inner file may keep
// the folder's original name).
func CardFileIn(dir string) (string, error) {
	clean := filepath.Clean(dir)
	base := filepath.Base(clean)
	if path := filepath.Join(clean, cardFileName(base)); fileExists(path) {
		return path, nil
	}
	if path := filepath.Join(clean, fileName); fileExists(path) {
		return path, nil
	}
	if matches, err := filepath.Glob(filepath.Join(clean, "*.json")); err == nil {
		var candidates []string
		for _, match := range matches {
			if filepath.Base(match) != "template.json" {
				candidates = append(candidates, match)
			}
		}
		if len(candidates) == 1 {
			return candidates[0], nil
		}
	}
	return "", fmt.Errorf(
		"%w: missing a card file (%s.json or %s)", ErrNotFound, base, fileName)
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

// LorebookEntries returns the normalized lorebook entries for a card.
