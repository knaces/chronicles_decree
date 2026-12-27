package space

import (
	"context"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cardparts"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// chatCards finds the cards of a chat: its universe and the characters of its
// party.
type chatCards struct {
	universes  *universe.Manager
	characters *character.Manager
	party      *party.Manager
	extensions *extensions.Manager
}

// ActiveExtensionDefinitionsTx is definitionsTx for callers outside the space's
// own wiring.
func (s *Space) ActiveExtensionDefinitionsTx(ctx context.Context, tx storage.Tx) ([]extensions.Definition, error) {
	return chatCards{s.Universes, s.Characters, s.Party, s.Extensions}.definitionsTx(ctx, tx)
}

// definitionsTx returns the extension definitions a chat has: those of its
// universe card, then those of its characters in party order. It is the single
// resolver for store hooks, chat hooks, PromptSource and the extensions route.
// A card that is gone has none, and malformed stored definitions are skipped.
func (c chatCards) definitionsTx(ctx context.Context, tx storage.Tx) ([]extensions.Definition, error) {
	values, err := chat.SettingsValuesTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := []extensions.Definition{}
	if id, _ := values[chat.SettingUniverseID].(string); strings.TrimSpace(id) != "" {
		card, err := c.universes.Get(ctx, strings.TrimSpace(id))
		if err != nil && !apperr.Is(err, apperr.CodeNotFound) {
			return nil, err
		}
		if err == nil {
			out = append(out, c.extensions.ValidDefinitions(card.Data.ExtensionRaws())...)
		}
	}
	roster, err := c.party.PromptRoster(ctx, tx)
	if err != nil {
		return nil, err
	}
	for _, id := range roster.CharacterIDs() {
		sheet, err := c.characters.Get(ctx, id)
		if apperr.Is(err, apperr.CodeNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		owned, err := extensions.OwnedBy(c.extensions.ValidDefinitions(cardparts.Raws(sheet.Data.Extensions)),
			extensions.Owner{CharacterID: id, Name: sheet.DisplayName})
		if err != nil {
			return nil, err
		}
		out = append(out, owned...)
	}
	return out, nil
}

// initTx gives a chat the starting values of its cards that it does not have.
// It runs when the chat is made or changes its universe.
func (c chatCards) initTx(ctx context.Context, tx storage.Tx) error {
	defs, err := c.definitionsTx(ctx, tx)
	if err != nil || len(defs) == 0 {
		return err
	}
	return c.extensions.InitTx(ctx, tx, defs)
}

// joinedTx gives a chat the starting values of characters that just joined.
// Those of everyone else stay as the story left them, also where it removed one.
func (c chatCards) joinedTx(ctx context.Context, tx storage.Tx, ids []string) error {
	defs, err := c.definitionsTx(ctx, tx)
	if err != nil {
		return err
	}
	return c.extensions.InitTx(ctx, tx, slices.DeleteFunc(defs, func(d extensions.Definition) bool {
		return !slices.Contains(ids, d.Owner.CharacterID)
	}))
}

// extensionStoreHooks wires the /store executor's chat transaction access and
// active definition resolution.
func extensionStoreHooks(cards chatCards, chatMgr *chat.Manager, mediaMgr *media.Manager) extensions.StoreHooks {
	return extensions.StoreHooks{
		ReadChat:   chatMgr.ReadTx,
		RowVersion: chatMgr.RowVersionTx,
		NewestRow:  chatMgr.NewestValueRowTx,
		WriteChat:  chatMgr.WriteTx,
		Definitions: func(ctx context.Context, tx storage.Tx) ([]extensions.Definition, error) {
			return cards.definitionsTx(ctx, tx)
		},
		Galleries: func(ctx context.Context, tx storage.Tx) ([]pictures.Gallery, error) {
			return PictureGalleriesTx(ctx, tx, cards.universes, cards.party, mediaMgr)
		},
	}
}
