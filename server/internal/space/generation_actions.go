package space

import (
	"context"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// wireOwnerActionHooks installs generation's owner_action cleanup into the
// profile reset and entity delete seams: profile reset clears all owner_action
// rows via the generation manager's profile-tx method, and character/universe
// delete removes matching owner_action rows while keeping the existing media
// asset cleanup. Space composition calls it after the generation manager is
// built.
func wireOwnerActionHooks(seeds *seed.Manager, chars *character.Manager, unis *universe.Manager, mediaMgr *media.Manager, gen *generation.Manager) {
	if gen == nil {
		return
	}
	if seeds != nil {
		seeds.RegisterResetHook("generation", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
			return gen.DeleteAllOwnerActionsTx(ctx, tx)
		})
	}
	var mediaCleaner func(ctx context.Context, tx storage.Tx, kind, id string) error
	if mediaMgr != nil {
		mediaCleaner = mediaMgr.AssetCleanerTx
	}
	if chars != nil {
		chars.SetAssetCleaner(func(ctx context.Context, tx storage.Tx, kind, id string) error {
			if mediaCleaner != nil {
				if err := mediaCleaner(ctx, tx, kind, id); err != nil {
					return err
				}
			}
			return gen.DeleteOwnerActionsTx(ctx, tx, generation.OwnerCharacter, id)
		})
	}
	if unis != nil {
		unis.SetAssetCleaner(func(ctx context.Context, tx storage.Tx, kind, id string) error {
			if mediaCleaner != nil {
				if err := mediaCleaner(ctx, tx, kind, id); err != nil {
					return err
				}
			}
			return gen.DeleteOwnerActionsTx(ctx, tx, generation.OwnerUniverse, id)
		})
	}
}
