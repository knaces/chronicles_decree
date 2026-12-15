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
	"chronicles-decree/server/src/lorebooks"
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
// Missing cards are added. A renamed folder is adopted by display name or
// identical content (same row, new source key). Template files are
// authoritative: a content change updates the row in place; force is retained
// for the reload API but is no longer required for content changes.
func (m *Manager) SyncTemplates(ctx context.Context, force bool) (TemplateReport, error) {
	report := TemplateReport{}
	cards, warnings, err := m.templateCandidates()
	report.Warnings = append(report.Warnings, warnings...)
	if err != nil {
		return report, err
	}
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

// templateCandidate is one shipped card discovered on disk.
type templateCandidate struct {
	key    string // stable source_key
	folder string // template folder for adoption ("" for legacy root files)
	path   string
}

// templateCandidates scans the template root once. Warnings cover ambiguous
// folders; an unreadable root is returned as an error.
func (m *Manager) templateCandidates() ([]templateCandidate, []string, error) {
	root := m.TemplateRoot()
	if root == "" {
		return nil, nil, nil
	}
	info, err := os.Stat(root)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, fmt.Errorf("character: scan templates %q: %w", root, err)
	}
	if !info.IsDir() {
		return nil, nil, nil
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, nil, fmt.Errorf("character: scan templates %q: %w", root, err)
	}
	var cards []templateCandidate
	var warnings []string
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() {
			// Legacy root-level sheet: keyed by file name.
			if strings.EqualFold(filepath.Ext(name), ".json") && name != "template.json" {
				cards = append(cards, templateCandidate{key: name, path: filepath.Join(root, name)})
			}
			continue
		}
		dir := filepath.Join(root, name)
		path, jsons, err := templateCardFile(dir, name)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("character: %s: %v", name, err))
			continue
		}
		if path == "" {
			if len(jsons) > 1 {
				warnings = append(warnings,
					fmt.Sprintf("character: %s: multiple card files (%s); expected %s.json or %s",
						name, strings.Join(jsons, ", "), name, templateCardName))
			}
			continue
		}
		cards = append(cards, templateCandidate{key: name, folder: name, path: path})
	}
	sort.Slice(cards, func(i, j int) bool { return cards[i].key < cards[j].key })
	return cards, warnings, nil
}

// TemplateInfo is one shipped card shown by the starter/reload picker.
type TemplateInfo struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Imported bool   `json:"imported"`
}

// TemplateCatalog lists the shipped character cards and whether each already
// has a template row in the profile.
func (m *Manager) TemplateCatalog(ctx context.Context) ([]TemplateInfo, []string, error) {
	cards, warnings, err := m.templateCandidates()
	if err != nil {
		return nil, warnings, err
	}
	imported := map[string]bool{}
	recs, err := m.store.ListCharacters(ctx)
	if err != nil {
		return nil, warnings, err
	}
	for _, rec := range recs {
		if rec.Source == TemplateSource {
			imported[rec.SourceKey] = true
		}
	}
	out := make([]TemplateInfo, 0, len(cards))
	for _, card := range cards {
		name := identity.DisplayName(templateCardNameInFile(card.path))
		if strings.TrimSpace(name) == "" {
			name = identity.DisplayName(card.key)
		}
		out = append(out, TemplateInfo{Key: card.key, Name: name, Imported: imported[card.key]})
	}
	return out, warnings, nil
}

// ImportTemplatesSelected imports only the selected template keys. overwrite
// updates existing rows; otherwise existing rows are left alone. "*" selects
// every shipped card.
func (m *Manager) ImportTemplatesSelected(ctx context.Context, keys []string, overwrite bool) (TemplateReport, error) {
	report := TemplateReport{}
	cards, warnings, err := m.templateCandidates()
	report.Warnings = append(report.Warnings, warnings...)
	if err != nil {
		return report, err
	}
	selected := map[string]bool{}
	all := false
	for _, key := range keys {
		key = strings.TrimSpace(key)
		if key == "*" {
			all = true
			continue
		}
		if key != "" {
			selected[key] = true
		}
	}
	for _, card := range cards {
		if !all && !selected[card.key] {
			continue
		}
		if _, err := m.store.GetCharacterBySource(ctx, TemplateSource, card.key); err == nil && !overwrite {
			report.Duplicates++
			continue
		} else if err != nil && !errors.Is(err, storage.ErrNotFound) {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", card.key, err))
			continue
		}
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
		if err := m.syncTemplate(ctx, card.key, card.folder, sheet, overwrite, &report); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", card.key, err))
		}
	}
	return report, nil
}

// templateCardFile resolves the card file inside one template folder. The
// default is the file named after the card's canonical identity (D9); the
// stable folder key (<folder>.json) and the generic character.json remain
// supported fallbacks, then a lone JSON file. A folder where more than one
// candidate remains is ambiguous and reported instead of guessed.
func templateCardFile(dir, folder string) (string, []string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", nil, err
	}
	type candidate struct {
		file     string
		cardName string
	}
	var candidates []candidate
	var jsons []string
	for _, entry := range entries {
		if entry.IsDir() || !strings.EqualFold(filepath.Ext(entry.Name()), ".json") {
			continue
		}
		if entry.Name() == "template.json" {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		jsons = append(jsons, entry.Name())
		candidates = append(candidates, candidate{
			file: entry.Name(), cardName: templateCardNameInFile(path),
		})
	}
	// 1. canonical entity name: <canonical>.json (case-insensitive on Windows).
	var named []candidate
	for _, c := range candidates {
		stem := strings.TrimSuffix(c.file, filepath.Ext(c.file))
		if c.cardName != "" && strings.EqualFold(stem, c.cardName) {
			named = append(named, c)
		}
	}
	if len(named) > 0 {
		// Prefer a file named after the full canonical identity when a legacy
		// display-named file (e.g. Mira.json) sits next to it (7L7_Mira.json).
		var coded []candidate
		for _, c := range named {
			if identity.HasPrefix(c.cardName) {
				coded = append(coded, c)
			}
		}
		switch {
		case len(coded) == 1:
			return filepath.Join(dir, coded[0].file), jsons, nil
		case len(coded) > 1:
			return "", jsons, nil
		case len(named) == 1:
			return filepath.Join(dir, named[0].file), jsons, nil
		default:
			return "", jsons, nil
		}
	}
	// 2. stable folder-key file, 3. the generic fallback.
	for _, name := range []string{folder + ".json", templateCardName} {
		for _, c := range candidates {
			if strings.EqualFold(c.file, name) {
				return filepath.Join(dir, c.file), jsons, nil
			}
		}
	}
	// 4. a lone JSON file is unambiguous.
	if len(candidates) == 1 {
		return filepath.Join(dir, candidates[0].file), jsons, nil
	}
	return "", jsons, nil
}

// templateCardNameInFile reads the canonical `name` from one candidate card so
// discovery can recognize a file named after the entity. Malformed files stay
// candidates for the folder-key/generic/lone fallbacks.
func templateCardNameInFile(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return ""
	}
	var probe struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(expanded, &probe); err != nil {
		return ""
	}
	return strings.TrimSpace(probe.Name)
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
		// A renamed folder carries a new source key. Find the existing row by
		// display name (or identical content) and re-key it instead of
		// importing a duplicate. Chats/party rows keep the same character ID.
		adopted, matches, adoptErr := m.adoptTemplateRow(ctx, key, sheet)
		if adoptErr != nil {
			return adoptErr
		}
		switch {
		case matches > 1:
			report.Warnings = append(report.Warnings, fmt.Sprintf(
				"character: %s: %d template rows share this identity; not re-keyed", key, matches))
		case matches == 1:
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
	// Template files are authoritative for source=template rows: a content
	// change applies in place. The force flag is kept for the reload API; the
	// version rule governs shared-sheet imports, not the shipped files.
	_ = force
	if _, err := m.Import(ctx, TemplateSource, key, sheet); err != nil {
		return err
	}
	report.Updated++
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
		updated, err := m.store.UpdateCharacter(ctx, rec, 0)
		if err != nil {
			return storage.CharacterRecord{}, false, err
		}
		return updated, true, nil
	}
	return storage.CharacterRecord{}, false, nil
}

// adoptTemplateRow finds an existing template row that is the same entity
// under a renamed source key. A unique display name wins; otherwise a unique
// name-free content fingerprint does. The row is re-keyed in place (the
// character ID stays stable for party references). matches is the number of
// ambiguous display-name candidates (0 or 1 means no ambiguity).
func (m *Manager) adoptTemplateRow(ctx context.Context, key string, sheet Character) (storage.CharacterRecord, int, error) {
	candidate := sheet
	if sheet.Entries != nil {
		candidate.Entries = make(map[string]lorebooks.Spec, len(sheet.Entries))
		for name, spec := range sheet.Entries {
			candidate.Entries[name] = spec
		}
	}
	if err := normalizeCharacter(&candidate); err != nil {
		return storage.CharacterRecord{}, 0, err
	}
	display := identity.DisplayName(strings.TrimSpace(sheet.Name))
	want, err := identity.Fingerprint(templateContentForFingerprint(candidate))
	if err != nil {
		return storage.CharacterRecord{}, 0, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	recs, err := m.store.ListCharacters(ctx)
	if err != nil {
		return storage.CharacterRecord{}, 0, err
	}
	var byName, byContent []storage.CharacterRecord
	for _, rec := range recs {
		if rec.Source != TemplateSource || rec.SourceKey == key {
			continue
		}
		current, cerr := fromRecord(rec)
		if cerr != nil {
			continue
		}
		if display != "" && identity.DisplayName(strings.TrimSpace(current.Name)) == display {
			byName = append(byName, rec)
		}
		fingerprint, ferr := identity.Fingerprint(templateContentForFingerprint(current))
		if ferr == nil && fingerprint == want {
			byContent = append(byContent, rec)
		}
	}
	var match *storage.CharacterRecord
	switch {
	case len(byName) == 1:
		match = &byName[0]
	case len(byName) > 1:
		return storage.CharacterRecord{}, len(byName), nil
	case len(byContent) == 1:
		match = &byContent[0]
	default:
		return storage.CharacterRecord{}, 0, nil
	}
	rec := *match
	rec.SourceKey = key
	updated, err := m.store.UpdateCharacter(ctx, rec, 0)
	return updated, 1, err
}

// templateContentForFingerprint ignores the display name so a rename with
// unchanged content is still recognized as the same template entity.
func templateContentForFingerprint(c Character) Character {
	c = sheetForFingerprint(c)
	c.Name = ""
	return c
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
