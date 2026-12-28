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
	"chronicles-decree/server/internal/bundle"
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
	// assets are the pictures beside the card, laid out as in an archive.
	assets []bundle.File
}

// item is the template as an import candidate.
func (t templateItem) item(index int) preparedItem {
	item := preparedItem{kind: t.kind, index: index, assets: t.assets, source: Source{Origin: OriginShipped, Name: t.name}}
	if t.kind == kindUniverse {
		item.universe = &t.universe
	} else {
		item.character = &t.character
	}
	return item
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
		folders := map[string]bool{}
		for _, entry := range entries {
			if entry.IsDir() {
				folders[entry.Name()] = true
			}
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
			if folder := strings.TrimSuffix(name, filepath.Ext(name)); folders[folder] {
				delete(folders, folder)
				if item.assets, err = bundle.ReadFolder(filepath.Join(dir, folder)); err != nil {
					return fmt.Errorf("catalog: %s/%s: %w", subdir, folder, err)
				}
			}
			out = append(out, item)
		}
		for folder := range folders {
			return fmt.Errorf("catalog: %s/%s: a folder of pictures needs a card %s.json beside it", subdir, folder, folder)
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
		err := s.db.Read(ctx, func(tx storage.Tx) error {
			item.Imported = false
			id, err := s.templateEntityTx(ctx, tx, tpl)
			if err != nil || id == "" {
				return err
			}
			item.Imported = true
			src, err := s.sourceTx(ctx, tx, tpl.kind, id)
			if err != nil {
				return err
			}
			item.Newer, item.Edited = src.Newer, src.Edited
			if src.Origin != OriginShipped {
				stored, _, err := s.storedTx(ctx, tx, tpl.kind, id)
				if err != nil {
					return err
				}
				shipped, err := s.templateFingerprint(tpl, tpl.name)
				item.Newer, item.Edited = false, stored != shipped
				return err
			}
			return nil
		})
		if err != nil {
			return TemplateList{}, err
		}
		if tpl.kind == kindUniverse {
			list.Universes = append(list.Universes, item)
		} else {
			list.Characters = append(list.Characters, item)
		}
	}
	return list, nil
}

// templateEntityTx is the id of the library entity with a template's name, or "".
func (s *Service) templateEntityTx(ctx context.Context, tx storage.Tx, tpl templateItem) (string, error) {
	id, _, _, _, _, err := s.targetFor(tpl.item(0)).findExisting(ctx, tx)
	return id, err
}

// markImportedTx records where the outcome of an import came from. A skipped
// entity stays as it was. One that was here already with the same content keeps
// the source it has, unless this is that source or it has none.
func (s *Service) markImportedTx(ctx context.Context, tx storage.Tx, item preparedItem, result Result) error {
	if item.source.Origin == "" || result.Action == library.ActionSkipped {
		return nil
	}
	if result.Action == library.ActionDuplicate && hasSource(item.kind) {
		row, err := readSourceTx(ctx, tx, item.kind, result.ID)
		if err != nil || row.Origin != "" && row.Source != item.source {
			return err
		}
	}
	if err := s.recordSourceTx(ctx, tx, item.kind, result.ID, item.source); err != nil {
		return err
	}
	if item.source.Origin != OriginShipped || s.templateSeeds == nil {
		return nil
	}
	return s.templateSeeds.MarkTemplateSeededTx(ctx, tx, item.kind, item.source.Name)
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
		items = append(items, tpl.item(len(items)))
	}
	for _, name := range req.Characters {
		name = strings.TrimSpace(name)
		tpl, ok := byKey[kindCharacter+":"+name]
		if !ok {
			return TemplateImportResult{}, apperr.Validation("unknown character template", name)
		}
		items = append(items, tpl.item(len(items)))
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
		seeded, err := s.templateSeeds.TemplateSeeded(ctx, tpl.kind, tpl.name)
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
	result := Result{Index: index, Name: tpl.name, Action: library.ActionDuplicate}
	id, err := s.templateEntityTx(ctx, tx, tpl)
	if err != nil {
		return Result{}, err
	}
	if id == "" {
		item := tpl.item(index)
		if id, _, err = s.targetFor(item).create(ctx, tx, tpl.name); err != nil {
			return Result{}, err
		}
		if s.assets != nil {
			if _, err := s.importAssetsTx(ctx, tx, item, id, false); err != nil {
				return Result{}, err
			}
		}
		if err := s.recordSourceTx(ctx, tx, tpl.kind, id, item.source); err != nil {
			return Result{}, err
		}
		result.Action = library.ActionAdded
	}
	result.ID = id
	return result, s.templateSeeds.MarkTemplateSeededTx(ctx, tx, tpl.kind, tpl.name)
}
