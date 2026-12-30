package space

import (
	"context"
	"path/filepath"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// MediaDir returns the per-account media store root <profileDir>/media.
func MediaDir(dataDir, accountID string) string {
	return filepath.Join(ProfileDir(dataDir, accountID), "media")
}

// mediaHooks builds the media manager entity-existence hook.
func mediaHooks(characters *character.Manager, universes *universe.Manager, chats func() *chat.Manager) media.Hooks {
	return media.Hooks{EntityExists: func(ctx context.Context, kind, id string) error {
		if kind == media.KindChat {
			_, err := chats().Get(ctx, id)
			return err
		}
		return galleryOwnerExists(ctx, characters, universes, kind, id)
	}}
}

// galleryOwnerExists verifies the character, universe, or character bundled
// with a universe that a gallery id names, with the owning manager's typed 404.
func galleryOwnerExists(ctx context.Context, characters *character.Manager, universes *universe.Manager, kind, id string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	switch kind {
	case media.KindProfile:
		if id != media.OwnMusicID {
			return apperr.NotFound("gallery not found")
		}
		return nil
	case "character":
		if characters == nil {
			return apperr.NotConfigured("character manager is not configured")
		}
		if _, err := characters.Get(ctx, id); err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				return apperr.NotFound("character not found")
			}
			return err
		}
		return nil
	case "universe":
		if universes == nil {
			return apperr.NotConfigured("universe manager is not configured")
		}
		cardID, key := universe.SplitMediaID(id)
		card, err := universes.Get(ctx, cardID)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				return apperr.NotFound("universe not found")
			}
			return err
		}
		if key != "" {
			if _, ok := card.Data.Character(key); !ok {
				return apperr.NotFound("bundled character not found")
			}
		}
		return nil
	default:
		return apperr.Validation("invalid entity kind", "kind must be character|universe|profile")
	}
}

// wireMediaHooks installs the media manager as the entity asset cleaner for
// characters and universes and registers its profile reset hook ("media").
// Space composition calls it after building the media manager and before
// constructing the catalog service.
func wireMediaHooks(seeds *seed.Manager, chars *character.Manager, unis *universe.Manager, mediaMgr *media.Manager) {
	if mediaMgr == nil {
		return
	}
	if chars != nil {
		chars.SetAssetCleaner(mediaMgr.AssetCleanerTx)
	}
	if unis != nil {
		unis.SetAssetCleaner(mediaMgr.AssetCleanerTx)
	}
	if seeds != nil {
		seeds.RegisterResetHook("media", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
			return mediaMgr.ResetTx(ctx, tx)
		})
	}
}
