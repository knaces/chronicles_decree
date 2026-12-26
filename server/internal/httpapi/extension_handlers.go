package httpapi

import (
	"encoding/json"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/extensions"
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
	err = sp.Chat.ReadTx(c.Context, chatID, func(tx storage.Tx) error {
		var derr error
		defs, derr = space.ActiveExtensionDefinitionsTx(c.Context, tx, sp.Universes, sp.Extensions)
		if derr != nil {
			return derr
		}
		records, derr = sp.Extensions.ListRecords(c.Context, tx)
		return derr
	})
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	return extensionsResponse(defs, records)
}

func (h *handlers) extensionPreview(c *Call, req ExtensionPreviewRequest) (ChatExtensionsResponse, error) {
	if c.Space == nil || c.Space.Extensions == nil {
		return ChatExtensionsResponse{}, apperr.Internal(errors.New("httpapi: extension manager is not available"))
	}
	def, err := c.Space.Extensions.ValidateDefinition(req.Definition)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	return extensionsResponse([]extensions.Definition{def}, def.InitRecords())
}

func extensionsResponse(defs []extensions.Definition, records []extensions.Record) (ChatExtensionsResponse, error) {
	rawDefs := make([]json.RawMessage, 0, len(defs))
	for _, def := range defs {
		if len(def.Raw) > 0 {
			rawDefs = append(rawDefs, append(json.RawMessage(nil), def.Raw...))
		}
	}
	views := make([]ExtensionRecordView, 0, len(records))
	for _, rec := range records {
		views = append(views, extensionRecordViewDTO(rec))
	}
	filled, err := extensions.Layouts(defs, records)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	layouts, err := extensionLayoutViews(filled)
	if err != nil {
		return ChatExtensionsResponse{}, err
	}
	return ChatExtensionsResponse{Definitions: rawDefs, Records: views, Layouts: layouts}, nil
}
