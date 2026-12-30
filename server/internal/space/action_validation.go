package space

import (
	"context"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/speech"
)

// composeValidateAction builds the single generation ValidateAction hook:
// guided card actions delegate to the guided manager's registry-backed
// preflight, while chat image/entity image actions delegate to the images
// manager (non-image action types are ignored by that manager).
func composeValidateAction(imagesMgr *images.Manager, speechMgr *speech.Manager, musicMgr *music.Manager, getGuided func() *guided.Manager) func(ctx context.Context, owner generation.Owner, typ string, payload map[string]any) error {
	return func(ctx context.Context, owner generation.Owner, typ string, payload map[string]any) error {
		if owner.Kind == generation.OwnerGuided && typ == "card" {
			mgr := getGuided()
			if mgr == nil {
				return apperr.NotConfigured("guided manager is not configured")
			}
			return mgr.ValidateAction(ctx, owner.Kind, typ, payload)
		}
		if typ == "speech" || typ == "speech.preview" {
			return speechMgr.ValidateAction(ctx, owner, payload)
		}
		if typ == "music" || typ == "music.generate" {
			return musicMgr.ValidateAction(ctx, owner, payload)
		}
		if imagesMgr == nil {
			return nil
		}
		return imagesMgr.ValidateAction(ctx, owner, typ, payload)
	}
}
