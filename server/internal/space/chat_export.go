package space

import (
	"context"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/storage"
)

// chatExportDocument is chat.json inside a chat bundle.
type chatExportDocument struct {
	chat.Transcript
	Party      party.Party         `json:"party"`
	Extensions []extensions.Record `json:"extensions"`
}

// chatExportPort composes the chat-database owners for the catalog export.
type chatExportPort struct {
	chat       *chat.Manager
	party      *party.Manager
	extensions *extensions.Manager
}

func (p chatExportPort) ExportChat(ctx context.Context, chatID string) (string, any, error) {
	var doc chatExportDocument
	var err error
	doc.Transcript, err = p.chat.Export(ctx, chatID, func(tx storage.Tx) error {
		var err error
		doc.Extensions, err = p.extensions.ListRecords(ctx, tx)
		return err
	})
	if err != nil {
		return "", nil, err
	}
	doc.Party, err = p.party.Get(ctx, doc.Chat.ID)
	if err != nil {
		return "", nil, err
	}
	for i := range doc.Party.Members {
		doc.Party.Members[i].ConnectionID = ""
	}
	return doc.Chat.Name, doc, nil
}

func (p chatExportPort) ChatLorebook(ctx context.Context, chatID, bookID string) (lorebook.BundleItem, error) {
	book, records, err := p.chat.GetLorebook(ctx, chatID, bookID)
	if err != nil {
		return lorebook.BundleItem{}, err
	}
	entries := make([]lorebook.EntryInput, len(records))
	for i, record := range records {
		position := record.Position
		entries[i] = lorebook.EntryInput{Key: record.Key, Position: &position, Spec: record.Spec}
	}
	return lorebook.BundleItem{Name: book.Name, Entries: entries}, nil
}
