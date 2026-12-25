package catalog

import (
	"context"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/storage"
)

// Duplicate copies one library entity (universe, character, promptbook, or
// lorebook with its entries) and its gallery in one transaction, and returns
// the new id. The copy keeps content, creator, version, and tags; its
// canonical name takes the next free identity slot, whatever the import
// decision contract would say about identical content.
func (s *Service) Duplicate(ctx context.Context, kind, id string) (string, error) {
	entity, _, err := s.exportEntityItem(ctx, kind, id)
	if err != nil {
		return "", err
	}
	raw, err := marshalImportItem(entity)
	if err != nil {
		return "", err
	}
	item, err := s.prepareBundleItem(kind, 0, raw)
	if err != nil {
		return "", err
	}
	var assets []bundle.File
	if s.assets != nil && archiveKind(kind) == nil {
		if assets, err = s.assets.ExportAssets(ctx, kind, id); err != nil {
			return "", err
		}
	}
	var copyID string
	err = s.db.Write(ctx, func(tx storage.Tx) error {
		target := s.targetFor(item)
		name, err := target.copyCandidate(ctx, tx)
		if err != nil {
			return err
		}
		if copyID, _, err = target.create(ctx, tx, name); err != nil {
			return err
		}
		if len(assets) == 0 {
			return nil
		}
		return s.assets.ImportAssetsTx(ctx, tx, kind, copyID, assets)
	})
	if err != nil {
		return "", err
	}
	s.publishItem(kind, copyID)
	return copyID, nil
}
