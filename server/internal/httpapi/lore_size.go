package httpapi

import (
	"encoding/json"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/universe"
)

// Book sizes are added to lorebook responses here, so managers never count
// tokens and stored books stay free of derived numbers.

func (h *handlers) withLorebookSizes(c *Call, books []lorebook.Book) error {
	specs, err := c.Space.Lorebooks.EntrySpecs(c.Context, "")
	if err != nil {
		return err
	}
	for i := range books {
		size := c.Space.LoreSizes.Size(specs[books[i].ID])
		books[i].Size = &size
	}
	return nil
}

// withUniverseLorebookSize adds the size of the card's own lorebook, if it has one.
func withUniverseLorebookSize(c *Call, card universe.Card) universe.Card {
	if len(card.Data.Lorebook) == 0 {
		return card
	}
	specs := make([]json.RawMessage, len(card.Data.Lorebook))
	for i, entry := range card.Data.Lorebook {
		specs[i] = entry.Spec
	}
	size := c.Space.LoreSizes.Size(specs)
	card.LorebookSize = &size
	return card
}

// lorebookSize is nil when the entries cannot be read: a save that is already
// stored must not fail over a number shown beside it.
func (h *handlers) lorebookSize(c *Call, bookID string) *lore.BookSize {
	specs, err := c.Space.Lorebooks.EntrySpecs(c.Context, bookID)
	if err != nil {
		return nil
	}
	size := c.Space.LoreSizes.Size(specs[bookID])
	return &size
}

func (h *handlers) withChatLorebookSizes(c *Call, chatID string, books []ChatLorebook) error {
	specs, err := c.Space.Chat.LorebookEntrySpecs(c.Context, chatID, "")
	if err != nil {
		return err
	}
	for i := range books {
		size := c.Space.LoreSizes.Size(specs[books[i].ID])
		books[i].Size = &size
	}
	return nil
}

// chatLorebookSize is lorebookSize for a lorebook of a chat.
func (h *handlers) chatLorebookSize(c *Call, chatID, bookID string) *lore.BookSize {
	specs, err := c.Space.Chat.LorebookEntrySpecs(c.Context, chatID, bookID)
	if err != nil {
		return nil
	}
	size := c.Space.LoreSizes.Size(specs[bookID])
	return &size
}
