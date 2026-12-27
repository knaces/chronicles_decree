package space

import (
	"context"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// PictureGalleriesTx lists the galleries whose pictures the chat's stored values
// can name: those of the card, the party, and the card's own characters, then the
// pictures made in the chat.
func PictureGalleriesTx(ctx context.Context, tx storage.Tx, universes *universe.Manager, partyMgr *party.Manager, mediaMgr *media.Manager) ([]pictures.Gallery, error) {
	values, err := chat.SettingsValuesTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	universeID, _ := values[chat.SettingUniverseID].(string)
	card, err := CardGalleries(ctx, strings.TrimSpace(universeID), universes, mediaMgr)
	if err != nil {
		return nil, err
	}
	roster, err := partyMgr.PromptRoster(ctx, tx)
	if err != nil {
		return nil, err
	}
	var out []pictures.Gallery
	if len(card) > 0 {
		out = append(out, card[0])
	}
	for _, member := range roster.Members {
		if member.CharacterID == "" {
			continue
		}
		gallery, err := CharacterGallery(ctx, member.CharacterID, member.Name, mediaMgr)
		if err != nil {
			return nil, err
		}
		out = append(out, gallery)
	}
	if len(card) > 0 {
		// A character of the card that joined the party was copied with its
		// pictures, so its own gallery would only repeat them.
		for _, gallery := range card[1:] {
			if !slices.ContainsFunc(out, func(g pictures.Gallery) bool {
				return g.Character && g.Name == gallery.Name && len(g.Assets) > 0
			}) {
				out = append(out, gallery)
			}
		}
	}
	made, err := images.AssetsTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	return append(out, pictures.ChatGallery(made)), nil
}

// CardGalleries lists the gallery of a universe card, first, and those of its
// own characters. A card that does not exist has none.
func CardGalleries(ctx context.Context, id string, universes *universe.Manager, mediaMgr *media.Manager) ([]pictures.Gallery, error) {
	if id == "" {
		return nil, nil
	}
	card, err := universes.Get(ctx, id)
	if apperr.Is(err, apperr.CodeNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := []pictures.Gallery{{Kind: "universe", ID: card.ID, Name: card.DisplayName}}
	for _, row := range card.Data.Characters {
		out = append(out, pictures.Gallery{
			Kind: "universe", ID: universe.CharacterMediaID(card.ID, row.Key),
			Name: identity.DisplayName(row.Name), Character: true,
		})
	}
	for i := range out {
		if out[i].Assets, err = galleryAssets(ctx, mediaMgr, out[i].Kind, out[i].ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// ScenarioCover is the picture a scenario names as its cover.
type ScenarioCover struct {
	UniverseID string `json:"universe_id"`
	Scenario   string `json:"scenario"`
	EntityKind string `json:"entity_kind"`
	EntityID   string `json:"entity_id"`
	AssetID    string `json:"asset_id"`
}

// ScenarioCovers finds the covers of all universe cards. A cover that names no
// picture of its card is left out.
func ScenarioCovers(ctx context.Context, universes *universe.Manager, mediaMgr *media.Manager) ([]ScenarioCover, error) {
	cards, err := universes.List(ctx)
	if err != nil {
		return nil, err
	}
	out := []ScenarioCover{}
	for _, card := range cards {
		var galleries []pictures.Gallery
		for _, scenario := range card.Data.Scenarios {
			if scenario.Cover == "" {
				continue
			}
			if galleries == nil {
				if galleries, err = CardGalleries(ctx, card.ID, universes, mediaMgr); err != nil {
					return nil, err
				}
			}
			if found, ok := pictures.Find(galleries, "", scenario.Cover); ok {
				out = append(out, ScenarioCover{
					UniverseID: card.ID, Scenario: scenario.Name,
					EntityKind: found.EntityKind, EntityID: found.EntityID, AssetID: found.MediaID,
				})
			}
		}
	}
	return out, nil
}

// CharacterGallery is the gallery of a library character under the name it has
// in the party.
func CharacterGallery(ctx context.Context, id, name string, mediaMgr *media.Manager) (pictures.Gallery, error) {
	out := pictures.Gallery{Kind: "character", ID: id, Name: name, Character: true}
	var err error
	out.Assets, err = galleryAssets(ctx, mediaMgr, out.Kind, out.ID)
	return out, err
}

func galleryAssets(ctx context.Context, mediaMgr *media.Manager, kind, id string) ([]media.Asset, error) {
	assets, err := mediaMgr.List(ctx, kind, id)
	if apperr.Is(err, apperr.CodeNotFound) {
		return nil, nil
	}
	return assets, err
}
