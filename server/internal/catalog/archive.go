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

func archiveLimits(whole bool) bundle.Limits {
	if whole {
		return bundle.WholeLimits()
	}
	return bundle.DefaultLimits()
}

// ArchiveExport says what an archive holds. The zero value is the archive of
// one entity to share, with its pictures.
type ArchiveExport struct {
	// Whole is for a file of the whole profile: a chat keeps its connections,
	// and the archive may be larger.
	Whole      bool
	NoPictures bool
	// Music adds the tracks of a universe or of a chat.
	Music bool
	// Seen is given the card file.
	Seen func(card []byte)
}

// ExportArchive builds the archive of one entity to share.
func (s *Service) ExportArchive(ctx context.Context, kind, id string) ([]byte, string, error) {
	return s.ExportArchiveWith(ctx, kind, id, ArchiveExport{})
}

// ExportArchiveWith builds the zip archive of one universe, character, or chat
// and its shared filename: the JSON bundle and the pictures beside it.
func (s *Service) ExportArchiveWith(ctx context.Context, kind, id string, opts ArchiveExport) ([]byte, string, error) {
	var (
		item   any
		name   string
		assets []bundle.File
		err    error
	)
	if kind == bundle.KindChat {
		item, name, assets, err = s.chatArchiveEntity(ctx, id, opts)
	} else if err = archiveKind(kind); err == nil {
		item, name, err = s.exportEntityItem(ctx, kind, id)
		if err == nil && s.assets != nil && !opts.NoPictures {
			assets, err = s.exportAssets(ctx, kind, id, item, opts.Music || opts.Whole)
		}
	}
	if err != nil {
		return nil, "", err
	}
	card, err := bundle.CardFile(kind, item)
	if err != nil {
		return nil, "", err
	}
	files := append([]bundle.File{card}, assets...)
	if kind != bundle.KindChat || opts.Whole || len(assets) > 0 { // the text of a chat exports even when it is too large to import back
		if err := bundle.CheckLimits(files, archiveLimits(opts.Whole)); err != nil {
			return nil, "", err
		}
	}
	if opts.Seen != nil {
		opts.Seen(card.Data)
	}
	data, err := bundle.WriteArchive(files, s.now())
	return data, library.ShareName(kind, name, bundle.ArchiveExt), err
}

// ArchiveImport says how an archive comes in.
type ArchiveImport struct {
	Mode   library.Mode
	Source Source
	// Whole and NoPictures are those of ArchiveExport; Chat has its own.
	Whole      bool
	NoPictures bool
	// Rewrite changes the item before it is read.
	Rewrite func(item []byte) ([]byte, error)
	Chat    ChatImport
}

// ImportArchive imports an archive somebody shared.
func (s *Service) ImportArchive(ctx context.Context, raw []byte, mode library.Mode, src Source) (ImportResult, error) {
	return s.ImportArchiveWith(ctx, raw, ArchiveImport{Mode: mode, Source: src})
}

// ImportArchiveWith reads and validates an archive before writing its entity
// through the shared import decision contract. A chat is always added. The
// files of a library entity need an asset port.
func (s *Service) ImportArchiveWith(ctx context.Context, raw []byte, opts ArchiveImport) (ImportResult, error) {
	mode, err := library.ParseMode(string(opts.Mode))
	if err != nil {
		return ImportResult{}, err
	}
	archive, err := s.readArchive(raw, archiveLimits(opts.Whole))
	if err != nil {
		return ImportResult{}, err
	}
	if opts.Rewrite != nil {
		if archive.Item, err = opts.Rewrite(archive.Item); err != nil {
			return ImportResult{}, err
		}
	}
	if archive.Kind == bundle.KindChat {
		return s.importChat(ctx, archive.Item, archive.Files, opts.Chat)
	}
	if opts.NoPictures {
		archive.Files = nil
	}
	item, err := s.prepareArchiveItem(archive, opts.Source)
	if err != nil {
		return ImportResult{}, err
	}
	return s.runImport(ctx, []preparedItem{item}, mode)
}

func (s *Service) readArchive(raw []byte, limits bundle.Limits) (bundle.Archive, error) {
	archive, err := bundle.ReadArchive(raw, limits)
	if err != nil || archive.Kind == bundle.KindChat {
		return archive, err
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
