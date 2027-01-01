package catalog

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// characterFolder holds the files of the characters bundled with a universe
// archive: characters/<key>/ has what the archive of that character would have
// beside its JSON.
const characterFolder = "characters/"

// AddUniverseCharacters copies characters bundled with a universe, and their
// pictures, into the library through the import decision contract in copy mode.
// Identical content already in the library is reused under whatever name it has
// there. Results follow the order of keys.
func (s *Service) AddUniverseCharacters(ctx context.Context, universeID string, keys []string) (ImportResult, error) {
	card, err := s.universes.Get(ctx, universeID)
	if err != nil {
		return ImportResult{}, err
	}
	seen := map[string]bool{}
	items := []preparedItem{}
	for _, key := range keys {
		if seen[key] {
			continue
		}
		seen[key] = true
		row, ok := card.Data.Character(key)
		if !ok {
			return ImportResult{}, apperr.Validation("unknown universe character", key)
		}
		raw, err := marshalImportItem(row.SheetInput)
		if err != nil {
			return ImportResult{}, err
		}
		item, err := s.prepareBundleItem(kindCharacter, len(items), raw)
		if err != nil {
			return ImportResult{}, err
		}
		item.reuseIdentical = true
		item.source = Source{Origin: OriginUniverse, Name: card.DisplayName}
		if s.assets != nil {
			if item.assets, err = s.assets.ExportAssets(ctx, kindUniverse, universe.CharacterMediaID(card.ID, key), false); err != nil {
				return ImportResult{}, err
			}
		}
		items = append(items, item)
	}
	if len(items) == 0 {
		return ImportResult{}, apperr.Validation("keys is required", "keys")
	}
	return s.runImport(ctx, items, library.ModeCopy)
}

// exportAssets returns the gallery files of an entity, and for a universe those
// of its bundled characters. entity is its export item: the characters come from
// there and are not read again, because an edit in between could add files of a
// character that the item does not have, and such an archive is refused.
func (s *Service) exportAssets(ctx context.Context, kind, id string, entity any, withMusic bool) ([]bundle.File, error) {
	files, err := s.assets.ExportAssets(ctx, kind, id, withMusic)
	card, ok := entity.(universe.CardInput)
	if err != nil || !ok {
		return files, err
	}
	for _, row := range card.Data.Characters {
		own, err := s.assets.ExportAssets(ctx, kind, universe.CharacterMediaID(id, row.Key), false)
		if err != nil {
			return nil, err
		}
		for _, file := range own {
			file.Path = characterFolder + row.Key + "/" + file.Path
			files = append(files, file)
		}
	}
	return files, nil
}

// importAssetsTx stores files from exportAssets for the entity written in tx.
// With onlyEmpty a gallery that holds anything they would replace stays as it
// is. It reports whether any were stored.
func (s *Service) importAssetsTx(ctx context.Context, tx storage.Tx, item preparedItem, id string, onlyEmpty bool) (bool, error) {
	own, byKey, err := splitAssets(item)
	if err != nil {
		return false, err
	}
	stored := false
	store := func(owner string, files []bundle.File) error {
		if len(files) == 0 {
			return nil
		}
		if onlyEmpty {
			if held, err := s.assets.HasAssetsTx(ctx, tx, item.kind, owner, files); err != nil || held {
				return err
			}
		}
		stored = true
		return s.assets.ImportAssetsTx(ctx, tx, item.kind, owner, files)
	}
	if err := store(id, own); err != nil {
		return false, err
	}
	if len(byKey) > 0 {
		for _, row := range item.universe.Input.Data.Characters {
			if err := store(universe.CharacterMediaID(id, row.Key), byKey[row.Key]); err != nil {
				return false, err
			}
		}
	}
	return stored, nil
}

// splitAssets separates the files of a universe from those of its bundled
// characters and refuses files of a character the card does not have.
func splitAssets(item preparedItem) ([]bundle.File, map[string][]bundle.File, error) {
	if item.kind != kindUniverse {
		return item.assets, nil, nil
	}
	var own []bundle.File
	byKey := map[string][]bundle.File{}
	for _, file := range item.assets {
		rest, bundled := strings.CutPrefix(file.Path, characterFolder)
		if !bundled {
			own = append(own, file)
			continue
		}
		key, name, _ := strings.Cut(rest, "/")
		if _, ok := item.universe.Input.Data.Character(key); !ok || name == "" {
			return nil, nil, apperr.Validation("archive file of an unknown character", file.Path)
		}
		file.Path = name
		byKey[key] = append(byKey[key], file)
	}
	return own, byKey, nil
}
