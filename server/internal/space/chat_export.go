package space

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

// chatExportDocument is chat.json inside a chat bundle. Pictures lists the files
// beside it.
type chatExportDocument struct {
	chat.Transcript
	Party      party.Party         `json:"party"`
	Extensions []extensions.Record `json:"extensions"`
	Pictures   []images.Image      `json:"pictures,omitempty"`
}

// chatExportPort composes the chat-database owners for catalog export and import.
type chatExportPort struct {
	chat       *chat.Manager
	party      *party.Manager
	extensions *extensions.Manager
	images     *images.Manager
	providers  *provider.Manager
}

func (p chatExportPort) ExportChat(ctx context.Context, chatID string, whole, pictures bool) (string, any, []bundle.File, error) {
	var doc chatExportDocument
	var err error
	doc.Transcript, err = p.chat.Export(ctx, chatID, whole, func(tx storage.Tx) error {
		var err error
		doc.Extensions, err = p.extensions.ListRecords(ctx, tx)
		return err
	})
	if err != nil {
		return "", nil, nil, err
	}
	doc.Party, err = p.party.Get(ctx, doc.Chat.ID)
	if err != nil {
		return "", nil, nil, err
	}
	if !whole {
		doc.Party = party.WithoutConnections(doc.Party)
	}
	var files []bundle.File
	if pictures {
		if doc.Pictures, files, err = p.images.Export(ctx, doc.Chat.ID); err != nil {
			return "", nil, nil, err
		}
	}
	return doc.Chat.Name, doc, files, nil
}

func (p chatExportPort) ImportChat(ctx context.Context, document []byte, files []bundle.File, opts catalog.ChatImport) (string, string, []string, error) {
	var doc chatExportDocument
	if err := library.DecodeStrictJSON(document, &doc); err != nil {
		return "", "", nil, err
	}
	if len(files) == 0 {
		doc.Pictures = nil
	}
	pictures := make(map[string]bool, len(doc.Pictures))
	for _, img := range doc.Pictures {
		pictures[img.ID] = true
	}
	speakers := make([]string, 0, len(doc.Rows))
	for _, row := range doc.Rows {
		speakers = append(speakers, row.MemberID)
	}
	var keep func(id string) bool
	if opts.KeepConnections {
		keep = func(id string) bool {
			_, err := p.providers.GetConnection(ctx, id)
			return err == nil
		}
	}
	var missing []string
	var chatID string
	created, unresolved, err := p.chat.Import(ctx, doc.Transcript, chat.ImportOptions{
		Name: opts.Name, KeepDates: opts.KeepDates, KeepConnection: keep, Pictures: pictures,
		Extra: func(tx storage.Tx, into chat.Imported) error {
			chatID = into.ChatID
			var err error
			if missing, err = p.party.ImportTx(ctx, tx, doc.Party, speakers, keep); err != nil {
				return err
			}
			if err := p.extensions.ImportTx(ctx, tx, doc.Extensions); err != nil {
				return err
			}
			return p.images.ImportTx(ctx, tx, into, doc.Pictures, files)
		},
	})
	if err != nil {
		if chatID != "" && len(files) > 0 {
			err = errors.Join(err, p.images.DeleteChat(context.WithoutCancel(ctx), chatID))
		}
		return "", "", nil, err
	}
	return created.ID, created.Name, append(unresolved, missing...), nil
}

func (p chatExportPort) ChatLorebook(ctx context.Context, chatID string) (lorebook.BundleItem, error) {
	found, err := p.chat.Get(ctx, chatID)
	if err != nil {
		return lorebook.BundleItem{}, err
	}
	records, err := p.chat.LorebookEntries(ctx, chatID)
	if err != nil {
		return lorebook.BundleItem{}, err
	}
	entries := make([]lorebook.EntryInput, len(records))
	for i, record := range records {
		position := record.Position
		entries[i] = lorebook.EntryInput{Key: record.Key, Position: &position, Spec: record.Spec}
	}
	return lorebook.BundleItem{Name: found.Name, Entries: entries}, nil
}
