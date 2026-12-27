package catalog

import (
	"bytes"
	"context"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/universe"
)

func archiveKind(kind string) error {
	if kind != kindUniverse && kind != kindCharacter {
		return apperr.Validation("invalid archive kind", "kind must be universe|character|chat")
	}
	return nil
}

// ExportArchive builds a tar.zst archive and its shared filename for one
// universe, character, or chat (a chat carries no assets). Without an asset port the archive is JSON-only; with a port,
// its exported files are included under the entity root.
func (s *Service) ExportArchive(ctx context.Context, kind, id, appVersion string) ([]byte, string, error) {
	load := func() (any, string, error) { return s.chatArchiveEntity(ctx, id) }
	if kind != bundle.KindChat {
		if err := archiveKind(kind); err != nil {
			return nil, "", err
		}
		load = func() (any, string, error) { return s.exportEntityItem(ctx, kind, id) }
	}
	item, name, err := load()
	if err != nil {
		return nil, "", err
	}
	itemJSON, err := marshalImportItem(item)
	if err != nil {
		return nil, "", err
	}
	root := kind + "_" + library.Slug(name, kind)
	entityPath := root + "/" + kind + ".json"
	files := []bundle.File{{Path: entityPath, Data: itemJSON, Mode: 0o644}}
	if s.assets != nil && kind != bundle.KindChat {
		assets, err := s.exportAssets(ctx, kind, id)
		if err != nil {
			return nil, "", err
		}
		seen := map[string]bool{entityPath: true}
		for _, asset := range assets {
			if err := bundle.ValidatePath(asset.Path); err != nil {
				return nil, "", err
			}
			fullPath := root + "/" + asset.Path
			if err := bundle.ValidatePath(fullPath); err != nil {
				return nil, "", err
			}
			if seen[fullPath] {
				return nil, "", apperr.Validation("duplicate archive asset path", fullPath)
			}
			seen[fullPath] = true
			mode := asset.Mode
			if mode == 0 {
				mode = 0o644
			}
			files = append(files, bundle.File{Path: fullPath, Data: asset.Data, Mode: mode})
		}
	}
	if kind != bundle.KindChat { // a chat exports even when it is too large to import back
		if err := bundle.CheckLimits(files, bundle.DefaultLimits()); err != nil {
			return nil, "", err
		}
	}
	manifest := bundle.Manifest{
		Kind:       kind,
		Name:       name,
		ExportedAt: s.now().UTC().Format(time.RFC3339),
		AppVersion: appVersion,
	}
	data, err := bundle.Buffer(manifest, files)
	return data, library.ShareName(kind, name, ".tar.zst"), err
}

// ImportArchive reads and validates a tar.zst archive (manifest, limits,
// paths, checksums) before writing its entity through the shared import
// decision contract. Asset-bearing archives require an asset port.
func (s *Service) ImportArchive(ctx context.Context, raw []byte, mode library.Mode, src Source) (ImportResult, error) {
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return ImportResult{}, err
	}
	kind, entity, assets, err := s.readArchive(raw)
	if err != nil {
		return ImportResult{}, err
	}
	if kind == bundle.KindChat {
		return s.importChat(ctx, entity)
	}
	item, err := s.prepareArchiveItem(kind, entity, assets, src)
	if err != nil {
		return ImportResult{}, err
	}
	return s.runImport(ctx, []preparedItem{item}, mode)
}

// readArchive validates an archive and returns its entity file and assets.
func (s *Service) readArchive(raw []byte) (kind string, entity []byte, assets []bundle.File, err error) {
	manifest, files, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits())
	if err != nil {
		return "", nil, nil, err
	}
	if manifest.Kind != bundle.KindChat {
		if err := archiveKind(manifest.Kind); err != nil {
			return "", nil, nil, err
		}
	}
	root := ""
	entityData := []byte(nil)
	entityFound := false
	var assetFiles []bundle.File
	for _, file := range files {
		parts := strings.SplitN(file.Path, "/", 2)
		if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
			return "", nil, nil, apperr.Validation("invalid archive layout", file.Path)
		}
		if root == "" {
			root = parts[0]
		} else if parts[0] != root {
			return "", nil, nil, apperr.Validation("archive must contain one root folder", file.Path)
		}
		if parts[1] == manifest.Kind+".json" {
			if entityFound {
				return "", nil, nil, apperr.Validation("duplicate entity file", file.Path)
			}
			entityFound = true
			entityData = file.Data
			continue
		}
		if err := bundle.ValidatePath(parts[1]); err != nil {
			return "", nil, nil, err
		}
		assetFiles = append(assetFiles, bundle.File{Path: parts[1], Data: file.Data, Mode: file.Mode})
	}
	if !entityFound {
		return "", nil, nil, apperr.Validation("archive is missing the entity file", manifest.Kind+".json")
	}
	if manifest.Kind == bundle.KindChat {
		if len(assetFiles) > 0 {
			return "", nil, nil, apperr.Validation("a chat archive holds only chat.json", assetFiles[0].Path)
		}
	}
	if len(assetFiles) > 0 && s.assets == nil {
		return "", nil, nil, apperr.NotConfigured("asset-bearing archives require an entity media manager")
	}
	return manifest.Kind, entityData, assetFiles, nil
}

func (s *Service) prepareArchiveItem(kind string, entityData []byte, assets []bundle.File, src Source) (preparedItem, error) {
	item := preparedItem{kind: kind, index: 0, assets: assets, source: src}
	switch kind {
	case kindUniverse:
		var in universe.CardInput
		if err := library.DecodeStrictJSON(entityData, &in); err != nil {
			return preparedItem{}, importItemError(0, err)
		}
		prepared, err := s.universes.PrepareImport(in)
		if err != nil {
			return preparedItem{}, importItemError(0, err)
		}
		item.universe = &prepared
		item.plain = plainName(in.Name, in.CreatedDate)
	case kindCharacter:
		var in character.SheetInput
		if err := library.DecodeStrictJSON(entityData, &in); err != nil {
			return preparedItem{}, importItemError(0, err)
		}
		prepared, err := s.characters.PrepareImport(in)
		if err != nil {
			return preparedItem{}, importItemError(0, err)
		}
		item.character = &prepared
		item.plain = plainName(in.Name, in.CreatedDate)
	}
	return item, nil
}

// ArchiveContentType is the media type served for tar.zst archives.
const ArchiveContentType = "application/zstd"
