package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

type templateItem struct {
	kind      string
	name      string
	display   string
	universe  universe.PreparedCard
	character character.PreparedSheet
	lorebook  lorebook.PreparedBundleItem
	// assets are the pictures beside the card, laid out as in an archive.
	assets []bundle.File
}

// item is the template as an import candidate.
func (t templateItem) item(index int) preparedItem {
	item := preparedItem{kind: t.kind, index: index, assets: t.assets, source: Source{Origin: OriginShipped, Name: t.name}}
	switch t.kind {
	case kindUniverse:
		item.universe = &t.universe
	case kindCharacter:
		item.character = &t.character
	case kindLorebook:
		item.lorebook = &t.lorebook
	}
	return item
}

// withFormerSurfaces is the template as it was read before profile migration 29,
// which took the former default surfaces out of every description but cannot
// redo the fingerprint of what came in: a template that differs in nothing else
// is no new version. It goes when the migrations are folded at 1.0.
func (t templateItem) withFormerSurfaces() templateItem {
	former := func(data *character.SheetData) {
		if data.Description.Surfaces == nil {
			data.Description.Surfaces = []string{string(promptscope.User), string(promptscope.Party)}
		}
	}
	former(&t.character.Input.Data)
	cast := slices.Clone(t.universe.Input.Data.Characters)
	for i := range cast {
		former(&cast[i].Data)
	}
	t.universe.Input.Data.Characters = cast
	return t
}

// listed is what the catalog says about the template itself.
func (t templateItem) listed() TemplateItem {
	item := TemplateItem{Name: t.name, DisplayName: t.display, Picture: len(t.assets) > 0}
	switch t.kind {
	case kindUniverse:
		data := t.universe.Input.Data
		item.Description = strings.TrimSpace(data.Note)
		item.Scenarios, item.Characters, item.Lore = len(data.Scenarios), len(data.Characters), len(data.Lorebook)
	case kindCharacter:
		item.Persona = t.character.Input.Persona
		item.Description = strings.TrimSpace(t.character.Input.Data.Description.Description)
	case kindLorebook:
		book := t.lorebook.Item
		item.Description, item.Lore = book.Note, len(book.Entries)
		for _, entry := range book.Entries {
			var spec lore.Spec
			// It was validated when it was loaded.
			_ = json.Unmarshal(entry.Spec, &spec)
			item.Entries = append(item.Entries, TemplateEntry{Name: entry.Key, Note: spec.Note})
		}
	}
	return item
}

// ValidateTemplates strictly loads every shipped template
// with the supplied semantic hooks so malformed shipped content fails server
// startup instead of waiting for the first space open.
func ValidateTemplates(root string, universeHooks universe.Hooks, characterHooks character.Hooks, loreHooks lorebook.Hooks) error {
	_, err := ShippedTemplates(root, universeHooks, characterHooks, loreHooks)
	return err
}

// ShippedTemplates lists what ships, without a library to compare it with.
func ShippedTemplates(root string, universeHooks universe.Hooks, characterHooks character.Hooks, loreHooks lorebook.Hooks) (TemplateList, error) {
	list := newTemplateList()
	templates, err := loadTemplates(root,
		universe.New(nil, time.Now, universeHooks),
		character.New(nil, time.Now, characterHooks),
		lorebook.New(nil, time.Now, loreHooks))
	for _, tpl := range templates {
		list.add(tpl.kind, tpl.listed())
	}
	return list, err
}

func newTemplateList() TemplateList {
	return TemplateList{Universes: []TemplateItem{}, Characters: []TemplateItem{}, Lorebooks: []TemplateItem{}, Warnings: []string{}}
}

func (l *TemplateList) add(kind string, item TemplateItem) {
	switch kind {
	case kindUniverse:
		l.Universes = append(l.Universes, item)
	case kindCharacter:
		l.Characters = append(l.Characters, item)
	case kindLorebook:
		l.Lorebooks = append(l.Lorebooks, item)
	}
}

func loadTemplates(root string, universes *universe.Manager, characters *character.Manager, lorebooks *lorebook.Manager) ([]templateItem, error) {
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
			case kindLorebook:
				var in lorebook.BundleItem
				if err := library.DecodeStrictJSON(raw, &in); err != nil {
					return fmt.Errorf("catalog: %s: %s", rel, library.ErrorText(err))
				}
				prepared, err := lorebooks.PrepareBundleItem(in)
				if err != nil {
					return fmt.Errorf("catalog: %s: %s", rel, library.ErrorText(err))
				}
				item.lorebook = prepared
				item.name = prepared.Item.Name
				item.display = identity.DisplayName(prepared.Item.Name)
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
	if err := loadKind("lorebooks", kindLorebook); err != nil {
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
	list := newTemplateList()
	if len(s.templates) > 0 && s.starter != nil {
		chosen, err := s.starter.StarterChosen(ctx)
		if err != nil {
			return TemplateList{}, err
		}
		list.ChoicePending = !chosen
	}
	for _, tpl := range s.templates {
		item := tpl.listed()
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
		list.add(tpl.kind, item)
	}
	return list, nil
}

// TemplatePicture is the first picture a shipped card brings.
func (s *Service) TemplatePicture(kind, name string) (data []byte, mime string, err error) {
	for _, tpl := range s.templates {
		if tpl.kind == kind && tpl.name == name && len(tpl.assets) > 0 && s.assets != nil {
			return s.assets.FirstPicture(tpl.assets)
		}
	}
	return nil, "", apperr.NotFound("template picture not found")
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
	return s.recordSourceTx(ctx, tx, item.kind, result.ID, item.source)
}

// ImportTemplates imports selected template catalog entries using the shared
// decision contract in one transaction. It is also the answer to what a new
// profile starts with, so an empty selection is valid: start with nothing.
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
	for _, chosen := range []struct {
		kind  string
		names []string
	}{{kindUniverse, req.Universes}, {kindCharacter, req.Characters}, {kindLorebook, req.Lorebooks}} {
		for _, name := range chosen.names {
			name = strings.TrimSpace(name)
			tpl, ok := byKey[chosen.kind+":"+name]
			if !ok {
				return TemplateImportResult{}, apperr.Validation("unknown "+chosen.kind+" template", name)
			}
			items = append(items, tpl.item(len(items)))
		}
	}
	result, err := s.runImport(ctx, items, mode)
	if err != nil {
		return TemplateImportResult{}, err
	}
	if s.starter != nil {
		// After the import: a failed one is asked again.
		if err := s.db.Write(ctx, func(tx storage.Tx) error { return s.starter.MarkStarterChosenTx(ctx, tx) }); err != nil {
			return TemplateImportResult{}, err
		}
	}
	warnings := []string{}
	return TemplateImportResult{Tally: result.Tally, Unresolved: result.Unresolved, Warnings: warnings}, nil
}
