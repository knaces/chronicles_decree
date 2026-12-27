package httpapi

import (
	"encoding/json"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/storage"
)

func (h *handlers) chatExtensions(c *Call, _ NoRequest) (ChatExtensionsResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	if c.Space == nil || c.Space.Chat == nil || c.Space.Extensions == nil || c.Space.Universes == nil {
		return ChatExtensionsResponse{}, apperr.Internal(errors.New("httpapi: extension manager is not available"))
	}
	sp := c.Space
	defs := []extensions.Definition{}
	records := []extensions.Record{}
	var galleries []pictures.Gallery
	err = sp.Chat.ReadTx(c.Context, chatID, func(tx storage.Tx) error {
		var derr error
		defs, derr = sp.ActiveExtensionDefinitionsTx(c.Context, tx)
		if derr != nil {
			return derr
		}
		if records, derr = sp.Extensions.ListRecords(c.Context, tx); derr != nil {
			return derr
		}
		if extensions.UsesPictures(defs) {
			galleries, derr = space.PictureGalleriesTx(c.Context, tx, sp.Universes, sp.Party, sp.Media)
		}
		return derr
	})
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	return extensionsResponse(defs, extensions.WithoutAbsent(defs, records), galleries)
}

func (h *handlers) extensionPreview(c *Call, req ExtensionPreviewRequest) (ChatExtensionsResponse, error) {
	if c.Space == nil || c.Space.Extensions == nil {
		return ChatExtensionsResponse{}, apperr.Internal(errors.New("httpapi: extension manager is not available"))
	}
	def, err := c.Space.Extensions.ValidateDefinition(req.Definition)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	defs := []extensions.Definition{def}
	var galleries []pictures.Gallery
	if id := strings.TrimSpace(req.UniverseID); id != "" && extensions.UsesPictures(defs) {
		if galleries, err = space.CardGalleries(c.Context, id, c.Space.Universes, c.Space.Media); err != nil {
			return ChatExtensionsResponse{}, err
		}
	}
	if id := strings.TrimSpace(req.CharacterID); id != "" && extensions.UsesPictures(defs) {
		gallery, err := space.CharacterGallery(c.Context, id, "", c.Space.Media)
		if err != nil {
			return ChatExtensionsResponse{}, err
		}
		galleries = append([]pictures.Gallery{gallery}, galleries...)
	}
	return extensionsResponse(defs, def.InitRecords(), galleries)
}

func extensionsResponse(defs []extensions.Definition, records []extensions.Record, galleries []pictures.Gallery) (ChatExtensionsResponse, error) {
	rawDefs := make([]json.RawMessage, 0, len(defs))
	owners := []ExtensionOwnerView{}
	for _, def := range defs {
		if def.Owner.CharacterID != "" {
			owners = append(owners, ExtensionOwnerView{ExtUID: def.ExtUID, CharacterID: def.Owner.CharacterID, Name: def.Owner.Name})
		}
		if len(def.Raw) > 0 {
			rawDefs = append(rawDefs, append(json.RawMessage(nil), def.Raw...))
		}
	}
	views := make([]ExtensionRecordView, 0, len(records))
	for _, rec := range records {
		views = append(views, extensionRecordViewDTO(rec))
	}
	filled, err := extensions.Layouts(defs, records, galleries)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	layouts, err := extensionLayoutViews(filled)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	found, err := extensions.Pictures(defs, records, galleries)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	shown := make([]ExtensionPictureView, 0, len(found))
	for _, p := range found {
		shown = append(shown, ExtensionPictureView{
			ExtUID: p.ExtUID, Namespace: p.Namespace, Entry: p.Entry, Name: p.Name,
			EntityKind: p.EntityKind, EntityID: p.EntityID, MediaID: p.MediaID,
		})
	}
	return ChatExtensionsResponse{Definitions: rawDefs, Records: views, Layouts: layouts, Pictures: shown, Owners: owners}, nil
}
