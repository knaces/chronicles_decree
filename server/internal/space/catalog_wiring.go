package space

import (
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/media"
)

// mediaAssetPort returns the media manager as the catalog asset port. A nil
// manager keeps entity archives JSON-only (no media integration).
func mediaAssetPort(mgr *media.Manager) catalog.AssetPort {
	if mgr == nil {
		return nil
	}
	return mgr
}
