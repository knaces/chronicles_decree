package character

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/storage"
)

// TemplateSource marks rows seeded from the defaults/character folders.
const TemplateSource = "template"

// templateCardName is the explicit fallback card file inside a template folder
// (the preferred name is <folder>.json, mirroring universe cards).
const templateCardName = "character.json"

// TemplateReport summarizes one template scan.
type TemplateReport struct {
	Added      int      `json:"added"`
	Updated    int      `json:"updated"`
	Duplicates int      `json:"duplicates"`
	Skipped    int      `json:"skipped"`
	Warnings   []string `json:"warnings,omitempty"`
}

// DefaultRoot is the shipped character-template root, resolved relative to
// the executable (the build copies defaults/ next to the binary).
func DefaultRoot() string {
	exe, err := os.Executable()
	if err != nil {
		return filepath.Join(".", "defaults", "character")
	}
	return filepath.Join(filepath.Dir(exe), "defaults", "character")
}

// SetTemplateRoot points the manager at the template folder scan root.
func (m *Manager) SetTemplateRoot(root string) {
	m.templateRoot = strings.TrimSpace(root)
}

// TemplateRoot reports the configured scan root.
func (m *Manager) TemplateRoot() string { return m.templateRoot }

// SyncTemplates scans one folder per template and installs a row with source
// "template". The folder is the stable identity (source_key = folder name, like
// a universe folder); root-level *.json files stay supported as legacy sheets
// keyed by file name. The card file inside a folder is <folder>.json
// (preferred), then character.json, then a single other JSON (legacy).
//
// Missing cards are added. Existing rows are left alone unless force is set,
// or the file carries the same creator and a strictly higher version (the
// shared-sheet upgrade rule). Renaming a file inside a folder keeps the row
// (the folder key is adopted); the explicit reload forces the template copy
// over the library row.
func (m *Manager) SyncTemplates(ctx context.Context, force bool) (TemplateReport, error) {
	report := TemplateReport{}
	root := m.TemplateRoot()
	if root == "" {
		return report, nil
	}
	info, err := os.Stat(root)
	if errors.Is(err, fs.ErrNotExist) {
		return report, nil
	}
	if err != nil {
		return report, fmt.Errorf("character: scan templates %q: %w", root, err)
	}
	if !info.IsDir() {
		return report, nil
	}

	entries, err := os.ReadDir(root)
	if err != nil {
		return report, fmt.Errorf("character: scan templates %q: %w", root, err)
	}
	type candidate struct {
		key    string // stable source_key
		folder string // template folder for adoption ("" for legacy root files)
		path   string
	}
	var cards []candidate
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() {
			// Legacy root-level sheet: keyed by file name.
			if strings.EqualFold(filepath.Ext(name), ".json") && name != "template.json" {
				cards = append(cards, candidate{key: name, path: filepath.Join(root, name)})
			}
			continue
		}
		dir := filepath.Join(root, name)
		path, jsons, err := templateCardFile(dir, name)
		if err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", name, err))
			continue
		}
		if path == "" {
			if len(jsons) > 1 {
				report.Warnings = append(report.Warnings,
					fmt.Sprintf("character: %s: multiple card files (%s); expected %s.json or %s",
						name, strings.Join(jsons, ", "), name, templateCardName))
			}
			continue
		}
		cards = append(cards, candidate{key: name, folder: name, path: path})
	}
	sort.Slice(cards, func(i, j int) bool { return cards[i].key < cards[j].key })

	for _, card := range cards {
		raw, err := os.ReadFile(card.path)
		if err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", card.key, err))
			continue
		}
		expanded, err := jsonc.Expand(raw)
		if err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", card.key, err))
			continue
		}
		var sheet Character
		if err := json.Unmarshal(expanded, &sheet); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", card.key, err))
			continue
		}
		if err := m.syncTemplate(ctx, card.key, card.folder, sheet, force, &report); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", card.key, err))
		}
	}
	return report, nil
}

// templateCardFile resolves the card file inside one template folder. It
// returns "" when the folder has no card file; an ambiguous folder (multiple
// JSON files, none of the known names) returns the names for the warning.
func templateCardFile(dir, folder string) (string, []string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", nil, err
	}
	var jsons []string
	for _, entry := range entries {
		if entry.IsDir() || !strings.EqualFold(filepath.Ext(entry.Name()), ".json") {
			continue
		}
		if entry.Name() == "template.json" {
			continue
		}
		jsons = append(jsons, entry.Name())
	}
	preferred := folder + ".json"
	for _, name := range jsons {
		if strings.EqualFold(name, preferred) {
			return filepath.Join(dir, name), jsons, nil
		}
	}
	for _, name := range jsons {
		if strings.EqualFold(name, templateCardName) {
			return filepath.Join(dir, name), jsons, nil
		}
	}
	if len(jsons) == 1 {
		return filepath.Join(dir, jsons[0]), jsons, nil
	}
	return "", jsons, nil
}

func (m *Manager) syncTemplate(ctx context.Context, key, folder string, sheet Character, force bool, report *TemplateReport) error {
	existing, err := m.store.GetCharacterBySource(ctx, TemplateSource, key)
	if errors.Is(err, storage.ErrNotFound) && folder != "" {
		// Adopt a row from the pre-folder-key layout (e.g. "Mira/Mira.json"),
		// so the template link survives the rename and IDs stay stable.
		adopted, ok, adoptErr := m.adoptTemplateKey(ctx, folder, key)
		if adoptErr != nil {
			return adoptErr
		}
		if ok {
			existing, err = adopted, nil
		}
	}
	if errors.Is(err, storage.ErrNotFound) {
		if _, err := m.Import(ctx, TemplateSource, key, sheet); err != nil {
			return err
		}
		report.Added++
		return nil
	}
	if err != nil {
		return err
	}
	current, err := fromRecord(existing)
	if err != nil {
		return err
	}
	candidate := sheet
	if code := identity.CodeOf(current.Name); code != "" {
		candidate.Name = identity.Canonical(code, identity.DisplayName(strings.TrimSpace(sheet.Name)))
	}
	if err := normalizeCharacter(&candidate); err != nil {
		return err
	}
	same, err := identity.Same(sheetForFingerprint(candidate), sheetForFingerprint(current))
	if err != nil {
		return err
	}
	if same {
		report.Duplicates++
		return nil
	}
	if force || identity.CanUpgrade(sheet.CreatedBy, sheet.Version, current.CreatedBy, current.Version) {
		if _, err := m.Import(ctx, TemplateSource, key, sheet); err != nil {
			return err
		}
		report.Updated++
		return nil
	}
	report.Skipped++
	return nil
}

// adoptTemplateKey rewrites one template row's source_key from a legacy
// relative path under folder to the stable folder key.
func (m *Manager) adoptTemplateKey(ctx context.Context, folder, key string) (storage.CharacterRecord, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	recs, err := m.store.ListCharacters(ctx)
	if err != nil {
		return storage.CharacterRecord{}, false, err
	}
	for _, rec := range recs {
		if rec.Source != TemplateSource || rec.SourceKey == key {
			continue
		}
		if templateKeyFolder(rec.SourceKey) != folder {
			continue
		}
		rec.SourceKey = key
		updated, err := m.store.UpdateCharacter(ctx, rec)
		if err != nil {
			return storage.CharacterRecord{}, false, err
		}
		return updated, true, nil
	}
	return storage.CharacterRecord{}, false, nil
}

// templateKeyFolder reports the folder segment of a legacy relative key
// ("User/user.json" -> "User"); root-level keys have no folder.
func templateKeyFolder(key string) string {
	key = filepath.ToSlash(strings.TrimSpace(key))
	if index := strings.Index(key, "/"); index > 0 {
		return key[:index]
	}
	return ""
}
