package catalog

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

type templateItem struct {
	kind      string
	name      string
	display   string
	universe  universe.PreparedCard
	character character.PreparedSheet
}

func (t templateItem) fingerprint() string {
	if t.kind == kindUniverse {
		return t.universe.Fingerprint
	}
	return t.character.Fingerprint
}

// ValidateTemplates strictly loads every shipped universe/character template
// with the supplied semantic hooks so malformed shipped content fails server
// startup instead of waiting for the first space open.
func ValidateTemplates(root string, universeHooks universe.Hooks, characterHooks character.Hooks) error {
	if strings.TrimSpace(root) == "" {
		return nil
	}
	clock := time.Now
	_, err := loadTemplates(root,
		universe.New(nil, clock, universeHooks),
		character.New(nil, clock, characterHooks))
	return err
}

func loadTemplates(root string, universes *universe.Manager, characters *character.Manager) ([]templateItem, error) {
	if strings.TrimSpace(root) == "" {
		return nil, nil
	}
	var out []templateItem
	seen := map[string]bool{}
	loadKind := func(subdir, kind string) error {
		dir := filepath.Join(root, subdir)
		info, err := os.Stat(dir)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return fmt.Errorf("catalog: templates %s: %w", subdir, err)
		}
		if !info.IsDir() {
			return fmt.Errorf("catalog: templates %s is not a directory", subdir)
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return fmt.Errorf("catalog: read templates %s: %w", subdir, err)
		}
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
				continue
			}
			names = append(names, entry.Name())
		}
		sort.Strings(names)
		for _, name := range names {
			rel := subdir + "/" + name
			full := filepath.Join(dir, name)
			raw, err := os.ReadFile(full)
			if err != nil {
				return fmt.Errorf("catalog: %s: %w", rel, err)
			}
			var item templateItem
			item.kind = kind
			switch kind {
			case kindUniverse:
				var in universe.CardInput
				if err := library.DecodeStrictJSON(raw, &in); err != nil {
					return fmt.Errorf("catalog: %s: %s", rel, library.ErrorText(err))
				}
				prepared, err := universes.PrepareImport(in)
				if err != nil {
					return fmt.Errorf("catalog: %s: %s", rel, library.ErrorText(err))
				}
				item.universe = prepared
				item.name = prepared.Input.Name
				item.display = prepared.Display
			case kindCharacter:
				var in character.SheetInput
				if err := library.DecodeStrictJSON(raw, &in); err != nil {
					return fmt.Errorf("catalog: %s: %s", rel, library.ErrorText(err))
				}
				prepared, err := characters.PrepareImport(in)
				if err != nil {
					return fmt.Errorf("catalog: %s: %s", rel, library.ErrorText(err))
				}
				item.character = prepared
				item.name = prepared.Input.Name
				item.display = prepared.Display
			}
			if item.name == "" {
				return fmt.Errorf("catalog: %s: template name is required", rel)
			}
			key := kind + ":" + item.name
			if seen[key] {
				return fmt.Errorf("catalog: %s: duplicate template %q", rel, item.name)
			}
			seen[key] = true
			out = append(out, item)
		}
		return nil
	}
	if err := loadKind("universes", kindUniverse); err != nil {
		return nil, err
	}
	if err := loadKind("characters", kindCharacter); err != nil {
		return nil, err
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].kind != out[j].kind {
			return out[i].kind < out[j].kind
		}
		return out[i].name < out[j].name
	})
	return out, nil
}

// ListTemplates reports the shipped templates and how the library's copies
// compare with them.
func (s *Service) ListTemplates(ctx context.Context) (TemplateList, error) {
	list := TemplateList{
		Universes:  []TemplateItem{},
		Characters: []TemplateItem{},
		Warnings:   []string{},
	}
	for _, tpl := range s.templates {
		item := TemplateItem{Name: tpl.name, DisplayName: tpl.display}
		var stored string
		err := s.db.Read(ctx, func(tx storage.Tx) (err error) {
			stored, err = s.libraryFingerprintTx(ctx, tx, tpl)
			return err
		})
		switch {
		case apperr.Is(err, apperr.CodeNotFound):
		case err != nil:
			return TemplateList{}, err
		default:
			item.Imported = true
			if item.Newer, item.Edited, err = s.compareTemplate(ctx, tpl, stored); err != nil {
				return TemplateList{}, err
			}
		}
		if tpl.kind == kindUniverse {
			list.Universes = append(list.Universes, item)
		} else {
			list.Characters = append(list.Characters, item)
		}
	}
	return list, nil
}

func (s *Service) libraryFingerprintTx(ctx context.Context, tx storage.Tx, tpl templateItem) (string, error) {
	if tpl.kind == kindUniverse {
		card, err := s.universes.GetByNameTx(ctx, tx, tpl.name)
		return card.Fingerprint, err
	}
	sheet, err := s.characters.GetByNameTx(ctx, tx, tpl.name)
	return sheet.Fingerprint, err
}

// compareTemplate tells a newer shipped version from edits of the user, by the
// version that came into the library.
func (s *Service) compareTemplate(ctx context.Context, tpl templateItem, stored string) (newer, edited bool, err error) {
	if stored == tpl.fingerprint() {
		return false, false, nil
	}
	if s.templateSeeds == nil {
		return false, true, nil
	}
	from, seeded, err := s.templateSeeds.TemplateSeeded(ctx, tpl.kind, tpl.name)
	if err != nil {
		return false, false, err
	}
	return seeded && from != tpl.fingerprint(), !seeded || stored != from, nil
}

// untouchedTx reports whether the library's copy of a shipped card is still what
// came in, so a newer one replaces no work of the user. Of anything else nobody
// knows that.
func (s *Service) untouchedTx(ctx context.Context, tx storage.Tx, item preparedItem) (bool, error) {
	if item.template == nil || item.cameIn == "" {
		return false, nil
	}
	stored, err := s.libraryFingerprintTx(ctx, tx, *item.template)
	if apperr.Is(err, apperr.CodeNotFound) {
		return false, nil
	}
	return stored == item.cameIn, err
}

// markImportedTx records the version of a template that an import brought into
// the library. A skipped one stays as it was, and a copy is a card of its own.
func (s *Service) markImportedTx(ctx context.Context, tx storage.Tx, tpl *templateItem, action library.Action) error {
	if tpl == nil || s.templateSeeds == nil || action == library.ActionSkipped || action == library.ActionRenamed {
		return nil
	}
	return s.templateSeeds.MarkTemplateSeededTx(ctx, tx, tpl.kind, tpl.name, tpl.fingerprint())
}

// ImportTemplates imports selected template catalog entries using the shared
// decision contract in one transaction.
func (s *Service) ImportTemplates(ctx context.Context, req TemplateImportRequest) (TemplateImportResult, error) {
	mode, err := library.ParseMode(string(req.Mode))
	if err != nil {
		return TemplateImportResult{}, err
	}
	byKey := map[string]templateItem{}
	for _, tpl := range s.templates {
		byKey[tpl.kind+":"+tpl.name] = tpl
	}
	var items []preparedItem
	for _, name := range req.Universes {
		name = strings.TrimSpace(name)
		tpl, ok := byKey[kindUniverse+":"+name]
		if !ok {
			return TemplateImportResult{}, apperr.Validation("unknown universe template", name)
		}
		prepared := tpl.universe
		items = append(items, preparedItem{kind: kindUniverse, index: len(items), universe: &prepared, template: &tpl})
	}
	for _, name := range req.Characters {
		name = strings.TrimSpace(name)
		tpl, ok := byKey[kindCharacter+":"+name]
		if !ok {
			return TemplateImportResult{}, apperr.Validation("unknown character template", name)
		}
		prepared := tpl.character
		items = append(items, preparedItem{kind: kindCharacter, index: len(items), character: &prepared, template: &tpl})
	}
	if s.templateSeeds != nil {
		for i, item := range items {
			items[i].cameIn, _, err = s.templateSeeds.TemplateSeeded(ctx, item.kind, item.template.name)
			if err != nil {
				return TemplateImportResult{}, err
			}
		}
	}
	result, err := s.runImport(ctx, items, mode)
	if err != nil {
		return TemplateImportResult{}, err
	}
	warnings := []string{}
	return TemplateImportResult{Tally: result.Tally, Unresolved: result.Unresolved, Warnings: warnings}, nil
}

// EnsureTemplatesSeeded materializes every shipped template not yet recorded
// in the template seed store into the profile through the owning managers.
// Existing entities are left untouched; each shipped template is recorded once
// so a later user delete is never undone by reopening the space.
func (s *Service) EnsureTemplatesSeeded(ctx context.Context) ([]Result, error) {
	if len(s.templates) == 0 {
		return nil, nil
	}
	if s.templateSeeds == nil {
		return nil, fmt.Errorf("catalog: template seed store is required")
	}
	pending := make([]templateItem, 0, len(s.templates))
	for _, tpl := range s.templates {
		_, seeded, err := s.templateSeeds.TemplateSeeded(ctx, tpl.kind, tpl.name)
		if err != nil {
			return nil, err
		}
		if !seeded {
			pending = append(pending, tpl)
		}
	}
	if len(pending) == 0 {
		return nil, nil
	}
	results := make([]Result, 0, len(pending))
	err := s.db.Write(ctx, func(tx storage.Tx) error {
		results = results[:0]
		for i, tpl := range pending {
			res, err := s.seedTemplateTx(ctx, tx, tpl, i)
			if err != nil {
				return err
			}
			results = append(results, res)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for i, res := range results {
		if res.Action == library.ActionAdded && res.ID != "" {
			s.publishItem(pending[i].kind, res.ID)
		}
	}
	return results, nil
}

// ResetTemplatesTx re-imports every shipped template inside tx after the
// profile reset hooks cleared libraries, recording each as seeded.
func (s *Service) ResetTemplatesTx(ctx context.Context, tx storage.Tx) error {
	if len(s.templates) == 0 {
		return nil
	}
	if s.templateSeeds == nil {
		return fmt.Errorf("catalog: template seed store is required")
	}
	for i, tpl := range s.templates {
		if _, err := s.seedTemplateTx(ctx, tx, tpl, i); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) seedTemplateTx(ctx context.Context, tx storage.Tx, tpl templateItem, index int) (Result, error) {
	result := Result{Index: index, Name: tpl.name}
	switch tpl.kind {
	case kindUniverse:
		card, err := s.universes.GetByNameTx(ctx, tx, tpl.name)
		if err == nil {
			result.Action = library.ActionDuplicate
			result.ID = card.ID
			if err := s.templateSeeds.MarkTemplateSeededTx(ctx, tx, tpl.kind, tpl.name, tpl.fingerprint()); err != nil {
				return Result{}, err
			}
			return result, nil
		}
		if !apperr.Is(err, apperr.CodeNotFound) {
			return Result{}, err
		}
		card, err = s.universes.CreateNamedTx(ctx, tx, tpl.universe)
		if err != nil {
			return Result{}, err
		}
		result.Action = library.ActionAdded
		result.ID = card.ID
	case kindCharacter:
		sheet, err := s.characters.GetByNameTx(ctx, tx, tpl.name)
		if err == nil {
			result.Action = library.ActionDuplicate
			result.ID = sheet.ID
			if err := s.templateSeeds.MarkTemplateSeededTx(ctx, tx, tpl.kind, tpl.name, tpl.fingerprint()); err != nil {
				return Result{}, err
			}
			return result, nil
		}
		if !apperr.Is(err, apperr.CodeNotFound) {
			return Result{}, err
		}
		sheet, err = s.characters.CreateNamedTx(ctx, tx, tpl.character)
		if err != nil {
			return Result{}, err
		}
		result.Action = library.ActionAdded
		result.ID = sheet.ID
	default:
		return Result{}, apperr.Validation("invalid template kind", tpl.kind)
	}
	if err := s.templateSeeds.MarkTemplateSeededTx(ctx, tx, tpl.kind, tpl.name, tpl.fingerprint()); err != nil {
		return Result{}, err
	}
	return result, nil
}
