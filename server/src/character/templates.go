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

// TemplateSource marks rows seeded from the templates/character folders.
const TemplateSource = "template"

// TemplateReport summarizes one template scan.
type TemplateReport struct {
	Added      int      `json:"added"`
	Updated    int      `json:"updated"`
	Duplicates int      `json:"duplicates"`
	Skipped    int      `json:"skipped"`
	Warnings   []string `json:"warnings,omitempty"`
}

// DefaultRoot is the shipped character-template root, resolved relative to
// the executable (the build copies templates/ next to the binary).
func DefaultRoot() string {
	exe, err := os.Executable()
	if err != nil {
		return filepath.Join(".", "templates", "character")
	}
	return filepath.Join(filepath.Dir(exe), "templates", "character")
}

// SetTemplateRoot points the manager at the template folder scan root.
func (m *Manager) SetTemplateRoot(root string) {
	m.templateRoot = strings.TrimSpace(root)
}

// TemplateRoot reports the configured scan root.
func (m *Manager) TemplateRoot() string { return m.templateRoot }

// SyncTemplates scans <root>/<folder>/*.json (and root-level *.json except
// template.json) and installs rows with source "template" and the relative
// path as source_key. Missing files are added. Existing rows are left alone
// unless force is set, or the file carries the same creator and a strictly
// higher version (the shared-sheet upgrade rule). Renaming/editing a row in
// the library stays put across launches; the explicit reload forces the
// template copy over it.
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

	var files []string
	walkErr := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", path, err))
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if !strings.EqualFold(filepath.Ext(d.Name()), ".json") || d.Name() == "template.json" {
			return nil
		}
		files = append(files, path)
		return nil
	})
	if walkErr != nil {
		return report, fmt.Errorf("character: scan templates %q: %w", root, walkErr)
	}
	sort.Strings(files)

	for _, path := range files {
		key, err := filepath.Rel(root, path)
		if err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", path, err))
			continue
		}
		key = filepath.ToSlash(key)
		raw, err := os.ReadFile(path)
		if err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", key, err))
			continue
		}
		expanded, err := jsonc.Expand(raw)
		if err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", key, err))
			continue
		}
		var sheet Character
		if err := json.Unmarshal(expanded, &sheet); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", key, err))
			continue
		}
		if err := m.syncTemplate(ctx, key, sheet, force, &report); err != nil {
			report.Warnings = append(report.Warnings, fmt.Sprintf("character: %s: %v", key, err))
		}
	}
	return report, nil
}

func (m *Manager) syncTemplate(ctx context.Context, key string, sheet Character, force bool, report *TemplateReport) error {
	existing, err := m.store.GetCharacterBySource(ctx, TemplateSource, key)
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
