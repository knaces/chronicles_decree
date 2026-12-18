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
	"chronicles-decree/server/internal/universe"
)

type templateItem struct {
	kind      string
	name      string
	display   string
	universe  universe.PreparedCard
	character character.PreparedSheet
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

// ListTemplates reports shipped templates with imported state against the
// profile managers.
func (s *Service) ListTemplates(ctx context.Context) (TemplateList, error) {
	list := TemplateList{
		Universes:  []TemplateItem{},
		Characters: []TemplateItem{},
		Warnings:   []string{},
	}
	for _, tpl := range s.templates {
		switch tpl.kind {
		case kindUniverse:
			imported := false
			if _, err := s.universes.GetByName(ctx, tpl.name); err == nil {
				imported = true
			} else if !apperr.Is(err, apperr.CodeNotFound) {
				return TemplateList{}, err
			}
			list.Universes = append(list.Universes, TemplateItem{
				Name: tpl.name, DisplayName: tpl.display, Imported: imported,
			})
		case kindCharacter:
			imported := false
			if _, err := s.characters.GetByName(ctx, tpl.name); err == nil {
				imported = true
			} else if !apperr.Is(err, apperr.CodeNotFound) {
				return TemplateList{}, err
			}
			list.Characters = append(list.Characters, TemplateItem{
				Name: tpl.name, DisplayName: tpl.display, Imported: imported,
			})
		}
	}
	return list, nil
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
		items = append(items, preparedItem{kind: kindUniverse, index: len(items), universe: &prepared})
	}
	for _, name := range req.Characters {
		name = strings.TrimSpace(name)
		tpl, ok := byKey[kindCharacter+":"+name]
		if !ok {
			return TemplateImportResult{}, apperr.Validation("unknown character template", name)
		}
		prepared := tpl.character
		items = append(items, preparedItem{kind: kindCharacter, index: len(items), character: &prepared})
	}
	result, err := s.runImport(ctx, items, mode)
	if err != nil {
		return TemplateImportResult{}, err
	}
	warnings := []string{}
	return TemplateImportResult{Tally: result.Tally, Unresolved: result.Unresolved, Warnings: warnings}, nil
}
