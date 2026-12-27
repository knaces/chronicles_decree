package httpapi

import (
	"net/http"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/sillytavern"
)

// RegisterSillyTavernRoutes registers the SillyTavern preview and import raw
// upload routes.
func RegisterSillyTavernRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, SillyTavernPreviewResponse](reg, http.MethodPost, "/library/sillytavern/preview",
		"Preview a SillyTavern card or world-info import (raw PNG/JSON body; ?mode=&lorebook=&name=&file=)",
		AccessSession, h.previewSillyTavern)
	Register[NoRequest, SillyTavernImportResponse](reg, http.MethodPost, "/library/sillytavern/import",
		"Import a SillyTavern card or world-info atomically (raw PNG/JSON body; ?mode=&lorebook=&name=&file=)",
		AccessSession, h.importSillyTavern)
}

func parseSillyTavernUpload(c *Call) ([]byte, sillytavern.Options, library.Mode, error) {
	query := c.Request.URL.Query()
	mode, err := library.ParseMode(query.Get("mode"))
	if err != nil {
		return nil, sillytavern.Options{}, "", err
	}
	target, err := sillytavern.ParseLorebookTarget(query.Get("lorebook"))
	if err != nil {
		return nil, sillytavern.Options{}, "", err
	}
	mediaType, _, err := rawBodyContentType(c)
	if err != nil {
		return nil, sillytavern.Options{}, "", err
	}
	switch mediaType {
	case "", "image/png", "application/json", "application/octet-stream":
	default:
		return nil, sillytavern.Options{}, "", newStatusError(http.StatusUnsupportedMediaType,
			apperr.CodeValidation, "Content-Type must be image/png, application/json, or application/octet-stream", nil)
	}
	raw, err := readRawBody(c, sillytavern.MaxInputBytes)
	if err != nil {
		return nil, sillytavern.Options{}, "", err
	}
	return raw, sillytavern.Options{Lorebook: target, NameHint: query.Get("name")}, mode, nil
}

func (h *handlers) previewSillyTavern(c *Call, _ NoRequest) (SillyTavernPreviewResponse, error) {
	raw, opts, mode, err := parseSillyTavernUpload(c)
	if err != nil {
		return SillyTavernPreviewResponse{}, err
	}
	preview, err := c.Space.Catalog.PreviewSillyTavern(c.Context, raw, opts, mode, catalog.FileSource(c.Request.URL.Query().Get("file")))
	if err != nil {
		return SillyTavernPreviewResponse{}, err
	}
	return sillyTavernPreviewResponse(preview), nil
}

func (h *handlers) importSillyTavern(c *Call, _ NoRequest) (SillyTavernImportResponse, error) {
	raw, opts, mode, err := parseSillyTavernUpload(c)
	if err != nil {
		return SillyTavernImportResponse{}, err
	}
	result, err := c.Space.Catalog.ImportSillyTavern(c.Context, raw, opts, mode, catalog.FileSource(c.Request.URL.Query().Get("file")))
	if err != nil {
		return SillyTavernImportResponse{}, err
	}
	return sillyTavernImportResponse(result), nil
}

func sillyTavernPreviewResponse(preview catalog.SillyTavernPreview) SillyTavernPreviewResponse {
	existing := make([]SillyTavernExisting, 0, len(preview.Existing))
	for _, item := range preview.Existing {
		existing = append(existing, SillyTavernExisting{
			Kind: item.Kind, ID: item.ID, Name: item.Name,
			Revision: item.Revision, Action: item.Action,
		})
	}
	return SillyTavernPreviewResponse{
		Source: SillyTavernSource{
			Format: preview.Source.Format, Spec: preview.Source.Spec, Kind: preview.Source.Kind,
		},
		DisplayName:   preview.DisplayName,
		CanonicalName: preview.CanonicalName,
		Universe:      preview.Universe,
		Lorebook:      preview.Lorebook,
		Existing:      existing,
		Warnings:      append([]string{}, preview.Warnings...),
		Unresolved:    append([]string{}, preview.Unresolved...),
	}
}

func sillyTavernImportResponse(result catalog.SillyTavernImportResult) SillyTavernImportResponse {
	results := make([]catalog.Result, len(result.Results))
	copy(results, result.Results)
	return SillyTavernImportResponse{
		Tally:      result.Tally,
		Results:    results,
		Warnings:   append([]string{}, result.Warnings...),
		Unresolved: append([]string{}, result.Unresolved...),
	}
}
