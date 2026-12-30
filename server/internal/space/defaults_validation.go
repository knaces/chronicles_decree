package space

import (
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/defaults"
)

// ValidateShippedTemplates validates the shipped universe/character template
// catalogs at server startup with the same semantic hooks used at space open.
// It returns nil when defs has no template directory.
func ValidateShippedTemplates(defs *defaults.Manager) error {
	if defs == nil {
		return nil
	}
	return catalog.ValidateTemplates(defs.Dirs(), universeHooks(nil), characterHooks(nil))
}
