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
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

// chatExportDocument is chat.json inside a chat bundle. Pictures and Tracks list
// the files beside it; null says that the export left them out.
type chatExportDocument struct {
	chat.Transcript
	Party      party.Party         `json:"party"`
	Extensions []extensions.Record `json:"extensions"`
	Pictures   []images.Image      `json:"pictures"`
	Tracks     []media.Asset       `json:"tracks"`
}

// chatExportPort composes the chat-database owners for catalog export and import.
type chatExportPort struct {
	chat       *chat.Manager
	party      *party.Manager
	extensions *extensions.Manager
	images     *images.Manager
	media      *media.Manager
	providers  *provider.Manager
}

func (p chatExportPort) ExportChat(ctx context.Context, chatID string, opts catalog.ArchiveExport) (string, any, []bundle.File, error) {
	var doc chatExportDocument
	var err error
	doc.Transcript, err = p.chat.Export(ctx, chatID, opts.Whole, func(tx storage.Tx) error {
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
	if !opts.Whole {
		doc.Party = party.WithoutConnections(doc.Party)
	}
	var files []bundle.File
	if !opts.NoPictures {
		if doc.Pictures, files, err = p.images.Export(ctx, doc.Chat.ID); err != nil {
			return "", nil, nil, err
		}
	}
	if opts.Music {
		var tracks []bundle.File
		if doc.Tracks, tracks, err = p.media.ExportChatTracks(ctx, doc.Chat.ID); err != nil {
			return "", nil, nil, err
		}
		files = append(files, tracks...)
	}
	return doc.Chat.Name, doc, files, nil
}

func (p chatExportPort) ImportChat(ctx context.Context, document []byte, files []bundle.File, opts catalog.ChatImport) (string, string, []string, error) {
	var doc chatExportDocument
	if err := library.DecodeStrictJSON(document, &doc); err != nil {
		return "", "", nil, err
	}
	if opts.NoPictures {
		doc.Pictures = nil
	}
	if opts.NoMusic {
		doc.Tracks = nil
	}
	// What the file does not bring stays as the chat it overwrites has it.
	keepPictures := opts.Overwrites != "" && doc.Pictures == nil
	keepTracks := opts.Overwrites != "" && doc.Tracks == nil
	trackFiles := files
	var err error
	if keepPictures {
		if doc.Pictures, files, err = p.images.Export(ctx, opts.Overwrites); err != nil {
			return "", "", nil, err
		}
	}
	if keepTracks {
		if doc.Tracks, trackFiles, err = p.media.ExportChatTracks(ctx, opts.Overwrites); err != nil {
			return "", "", nil, err
		}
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
	var into chat.Imported
	created, unresolved, err := p.chat.Import(ctx, doc.Transcript, chat.ImportOptions{
		Name: opts.Name, KeepDates: opts.KeepDates, KeepConnection: keep, Pictures: pictures,
		Extra: func(tx storage.Tx, to chat.Imported) error {
			into = to
			var err error
			if missing, err = p.party.ImportTx(ctx, tx, doc.Party, speakers, keep); err != nil {
				return err
			}
			if err := p.extensions.ImportTx(ctx, tx, doc.Extensions); err != nil {
				return err
			}
			return p.images.ImportTx(ctx, tx, into, doc.Pictures, files, keepPictures)
		},
	})
	if err != nil {
		if into.ChatID != "" && len(doc.Pictures) > 0 {
			err = errors.Join(err, p.images.DeleteChat(context.WithoutCancel(ctx), into.ChatID))
		}
		return "", "", nil, err
	}
	if err := p.media.ImportChatTracks(ctx, into.ChatID, into.Rows, doc.Tracks, trackFiles, keepTracks); err != nil {
		return "", "", nil, errors.Join(err, p.chat.Delete(context.WithoutCancel(ctx), created.ID, created.Revision))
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
