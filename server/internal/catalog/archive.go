package catalog

import (
	"context"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/library"
)

func archiveKind(kind string) error {
	if kind != kindUniverse && kind != kindCharacter {
		return apperr.Validation("invalid archive kind", "kind must be universe|character|chat")
	}
	return nil
}

// ExportArchive builds the zip archive of one universe, character, or chat and
// its shared filename: the JSON bundle and the gallery files beside it. A chat
// has none.
func (s *Service) ExportArchive(ctx context.Context, kind, id string) ([]byte, string, error) {
	var (
		item any
		name string
		err  error
	)
	if kind == bundle.KindChat {
		item, name, err = s.chatArchiveEntity(ctx, id)
	} else if err = archiveKind(kind); err == nil {
		item, name, err = s.exportEntityItem(ctx, kind, id)
	}
	if err != nil {
		return nil, "", err
	}
	card, err := bundle.CardFile(kind, item)
	if err != nil {
		return nil, "", err
	}
	files := []bundle.File{card}
	if kind != bundle.KindChat { // a chat exports even when it is too large to import back
		if s.assets != nil {
			assets, err := s.exportAssets(ctx, kind, id)
			if err != nil {
				return nil, "", err
			}
			files = append(files, assets...)
		}
		if err := bundle.CheckLimits(files, bundle.DefaultLimits()); err != nil {
			return nil, "", err
		}
	}
	data, err := bundle.WriteArchive(files, s.now())
	return data, library.ShareName(kind, name, bundle.ArchiveExt), err
}

// ImportArchive reads and validates an archive before writing its entity
// through the shared import decision contract. Files need an asset port.
func (s *Service) ImportArchive(ctx context.Context, raw []byte, mode library.Mode, src Source) (ImportResult, error) {
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return ImportResult{}, err
	}
	archive, err := s.readArchive(raw)
	if err != nil {
		return ImportResult{}, err
	}
	if archive.Kind == bundle.KindChat {
		return s.importChat(ctx, archive.Item)
	}
	item, err := s.prepareArchiveItem(archive, src)
	if err != nil {
		return ImportResult{}, err
	}
	return s.runImport(ctx, []preparedItem{item}, mode)
}

func (s *Service) readArchive(raw []byte) (bundle.Archive, error) {
	archive, err := bundle.ReadArchive(raw, bundle.DefaultLimits())
	if err != nil {
		return archive, err
	}
	if archive.Kind == bundle.KindChat {
		if len(archive.Files) > 0 {
			return archive, apperr.Validation("a chat archive holds only the chat", archive.Files[0].Path)
		}
		return archive, nil
	}
	if err := archiveKind(archive.Kind); err != nil {
		return archive, err
	}
	if len(archive.Files) > 0 && s.assets == nil {
		return archive, apperr.NotConfigured("asset-bearing archives require an entity media manager")
	}
	return archive, nil
}

func (s *Service) prepareArchiveItem(archive bundle.Archive, src Source) (preparedItem, error) {
	item, err := s.prepareBundleItem(archive.Kind, 0, archive.Item)
	item.assets, item.source = archive.Files, src
	return item, err
}
