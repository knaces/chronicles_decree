package httpapi

import (
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/universe"
)

// SillyTavernSource describes the uploaded SillyTavern input shape.
type SillyTavernSource struct {
	Format string `json:"format"`
	Spec   string `json:"spec"`
	Kind   string `json:"kind"`
}

// SillyTavernExisting is one existing entity collision in the preview.
type SillyTavernExisting struct {
	Kind     string         `json:"kind"`
	ID       string         `json:"id"`
	Name     string         `json:"name"`
	Revision int64          `json:"revision"`
	Action   library.Action `json:"action"`
}

// SillyTavernPreviewResponse is POST /library/sillytavern/preview.
type SillyTavernPreviewResponse struct {
	Source        SillyTavernSource     `json:"source"`
	DisplayName   string                `json:"display_name"`
	CanonicalName string                `json:"canonical_name"`
	Universe      *universe.CardInput   `json:"universe"`
	Lorebook      *lorebook.BundleItem  `json:"lorebook"`
	Existing      []SillyTavernExisting `json:"existing"`
	Warnings      []string              `json:"warnings"`
	Unresolved    []string              `json:"unresolved"`
}

// SillyTavernImportResponse is POST /library/sillytavern/import.
type SillyTavernImportResponse struct {
	Tally      library.Tally    `json:"tally"`
	Results    []catalog.Result `json:"results"`
	Warnings   []string         `json:"warnings"`
	Unresolved []string         `json:"unresolved"`
}
