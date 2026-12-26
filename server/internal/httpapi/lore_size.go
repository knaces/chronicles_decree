package httpapi

import (
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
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
