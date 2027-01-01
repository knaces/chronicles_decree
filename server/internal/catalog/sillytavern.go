package catalog

import (
	"context"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/sillytavern"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// SillyTavernExisting is one existing entity collision in a preview response.
type SillyTavernExisting struct {
	Kind     string         `json:"kind"`
	ID       string         `json:"id"`
	Name     string         `json:"name"`
	Revision int64          `json:"revision"`
	Action   library.Action `json:"action"`
}

// SillyTavernPreview is the read-only preview of a SillyTavern import.
type SillyTavernPreview struct {
	Source        sillytavern.Source    `json:"source"`
	DisplayName   string                `json:"display_name"`
	CanonicalName string                `json:"canonical_name"`
	Universe      *universe.CardInput   `json:"universe"`
	Lorebook      *lorebook.BundleItem  `json:"lorebook"`
	Existing      []SillyTavernExisting `json:"existing"`
	Warnings      []string              `json:"warnings"`
	Unresolved    []string              `json:"unresolved"`
}

// SillyTavernImportResult is the atomic import outcome.
type SillyTavernImportResult struct {
	Tally      library.Tally `json:"tally"`
	Results    []Result      `json:"results"`
	Warnings   []string      `json:"warnings"`
	Unresolved []string      `json:"unresolved"`
}

func (s *Service) prepareSillyTavern(raw []byte, opts sillytavern.Options, src Source) (sillytavern.Parsed, []preparedItem, error) {
	parsed, err := sillytavern.Parse(raw, opts)
	if err != nil {
		return sillytavern.Parsed{}, nil, err
	}
	items := make([]preparedItem, 0, 2)
	if parsed.Universe != nil {
		prepared, err := s.universes.PrepareForeignImport(*parsed.Universe)
		if err != nil {
			return parsed, nil, err
		}
		item := preparedItem{kind: kindUniverse, index: len(items), universe: &prepared, plain: true, source: src}
		if parsed.Source.Format == "png" {
			switch {
			case s.assets == nil:
				parsed.Warnings = append(parsed.Warnings, "PNG portrait not imported: no media manager")
			case len(raw) > media.MaxGalleryFileBytes:
				parsed.Warnings = append(parsed.Warnings, "PNG portrait not imported: image exceeds the gallery size limit")
			default:
				item.assets = []bundle.File{{Path: "media/portrait.png", Data: raw}}
				item.assetsOnCreate = true
			}
		}
		items = append(items, item)
	}
	if parsed.Lorebook != nil {
		prepared, err := s.lorebooks.PrepareForeignBundleItem(*parsed.Lorebook)
		if err != nil {
			return parsed, nil, err
		}
		items = append(items, preparedItem{kind: kindLorebook, index: len(items), lorebook: &prepared, plain: true, source: src})
	}
	return parsed, items, nil
}

func appendGalleryKept(warnings []string, item preparedItem, action library.Action, filled bool) []string {
	if item.assetsOnCreate && !filled && (action == library.ActionUpdated || action == library.ActionOverwritten) {
		return append(warnings, "PNG portrait not imported: the existing gallery is kept")
	}
	return warnings
}

// PreviewSillyTavern parses/maps raw and reports prepared names plus existing
// collision actions under mode without writing rows or notifying.
func (s *Service) PreviewSillyTavern(ctx context.Context, raw []byte, opts sillytavern.Options, mode library.Mode, src Source) (SillyTavernPreview, error) {
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return SillyTavernPreview{}, err
	}
	parsed, items, err := s.prepareSillyTavern(raw, opts, src)
	if err != nil {
		return SillyTavernPreview{}, err
	}
	existing := make([]SillyTavernExisting, 0, len(items))
	err = s.db.Read(ctx, func(tx storage.Tx) error {
		existing = existing[:0]
		for _, item := range items {
			target := s.targetFor(item)
			if target == nil {
				return apperr.Validation("invalid import kind", item.kind)
			}
			existingID, existingRev, existingName, exists, same, err := target.findExisting(ctx, tx)
			if err != nil {
				return err
			}
			if !exists {
				continue
			}
			untouched, err := s.untouchedTx(ctx, tx, item, existingID)
			if err != nil {
				return err
			}
			decision, err := library.Resolve(exists, same, untouched, mode, func() (string, error) {
				return target.copyCandidate(ctx, tx)
			})
			if err != nil {
				return err
			}
			filled := false
			if decision.Action == library.ActionDuplicate && len(item.assets) > 0 {
				held, err := s.assets.HasAssetsTx(ctx, tx, item.kind, existingID, item.assets)
				if err != nil {
					return err
				}
				if filled = !held; filled {
					decision.Action = library.ActionUpdated
				}
			}
			parsed.Warnings = appendGalleryKept(parsed.Warnings, item, decision.Action, filled)
			existing = append(existing, SillyTavernExisting{
				Kind: item.kind, ID: existingID, Name: existingName,
				Revision: existingRev, Action: decision.Action,
			})
		}
		return nil
	})
	if err != nil {
		return SillyTavernPreview{}, err
	}
	preview := SillyTavernPreview{
		Source:      parsed.Source,
		DisplayName: parsed.DisplayName,
		Existing:    existing,
		Warnings:    parsed.Warnings,
		Unresolved:  []string{},
	}
	if len(items) > 0 {
		switch items[0].kind {
		case kindUniverse:
			prepared := items[0].universe
			preview.DisplayName = prepared.Display
			preview.CanonicalName = prepared.Input.Name
			input := prepared.Input
			preview.Universe = &input
		case kindLorebook:
			prepared := items[0].lorebook
			preview.DisplayName = identity.DisplayName(prepared.Item.Name)
			preview.CanonicalName = prepared.Item.Name
			item := prepared.Item
			preview.Lorebook = &item
		}
	}
	if len(items) > 1 && items[1].kind == kindLorebook {
		item := items[1].lorebook.Item
		preview.Lorebook = &item
	}
	if preview.Warnings == nil {
		preview.Warnings = []string{}
	}
	if preview.Unresolved == nil {
		preview.Unresolved = []string{}
	}
	if preview.Existing == nil {
		preview.Existing = []SillyTavernExisting{}
	}
	return preview, nil
}

// ImportSillyTavern parses/maps raw and applies all resulting entities in one
// atomic runImport transaction using the shared import decision contract.
func (s *Service) ImportSillyTavern(ctx context.Context, raw []byte, opts sillytavern.Options, mode library.Mode, src Source) (SillyTavernImportResult, error) {
	mode, err := library.ParseMode(string(mode))
	if err != nil {
		return SillyTavernImportResult{}, err
	}
	parsed, items, err := s.prepareSillyTavern(raw, opts, src)
	if err != nil {
		return SillyTavernImportResult{}, err
	}
	return s.importForeign(ctx, items, parsed.Warnings, mode)
}

func (s *Service) importForeign(ctx context.Context, items []preparedItem, warnings []string, mode library.Mode) (SillyTavernImportResult, error) {
	res, err := s.runImport(ctx, items, mode)
	if err != nil {
		return SillyTavernImportResult{}, err
	}
	for i, result := range res.Results {
		warnings = appendGalleryKept(warnings, items[i], result.Action, result.filled)
	}
	if warnings == nil {
		warnings = []string{}
	}
	unresolved := res.Unresolved
	if unresolved == nil {
		unresolved = []string{}
	}
	results := res.Results
	if results == nil {
		results = []Result{}
	}
	return SillyTavernImportResult{
		Tally: res.Tally, Results: results, Warnings: warnings, Unresolved: unresolved,
	}, nil
}
