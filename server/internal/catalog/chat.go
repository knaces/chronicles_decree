package catalog

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
)

// ChatImport says how a chat from a file of the whole profile comes in. The
// zero value is the import of a chat somebody shared.
type ChatImport struct {
	// Name is used instead of the name in the file.
	Name string
	// KeepDates keeps when the chat was made and last used.
	KeepDates bool
	// KeepConnections keeps the connections it names that are here.
	KeepConnections bool
	// NoPictures and NoMusic leave those of the file out.
	NoPictures bool
	NoMusic    bool
	// Overwrites is the chat here that the import takes the place of. Pictures
	// and music that do not come from the file are taken from it.
	Overwrites string
}

// ChatPort reads chat-owned data for export and copy. ExportChat returns the
// chat name, its portable document and the files beside it; ChatLorebook returns one chat lorebook in the lorebook bundle item
// shape.
type ChatPort interface {
	ExportChat(ctx context.Context, chatID string, opts ArchiveExport) (name string, document any, files []bundle.File, err error)
	// ImportChat adds the exported document as a new chat. unresolved lists
	// references this profile does not have.
	ImportChat(ctx context.Context, document []byte, files []bundle.File, opts ChatImport) (id, name string, unresolved []string, err error)
	ChatLorebook(ctx context.Context, chatID string) (lorebook.BundleItem, error)
}

// SetChatPort wires the chat port; the chat managers are built after the
// catalog service.
func (s *Service) SetChatPort(port ChatPort) { s.chats = port }

func (s *Service) chatPort() (ChatPort, error) {
	if s.chats == nil {
		return nil, apperr.Validation("chat export and import are not available", "chat")
	}
	return s.chats, nil
}

// chatArchiveEntity returns the chat document and files for a chat archive.
func (s *Service) chatArchiveEntity(ctx context.Context, id string, opts ArchiveExport) (any, string, []bundle.File, error) {
	port, err := s.chatPort()
	if err != nil {
		return nil, "", nil, err
	}
	name, document, files, err := port.ExportChat(ctx, id, opts)
	return document, name, files, err
}

// importChat always adds a new chat, so the import mode does not apply.
func (s *Service) importChat(ctx context.Context, document []byte, files []bundle.File, opts ChatImport) (ImportResult, error) {
	port, err := s.chatPort()
	if err != nil {
		return ImportResult{}, err
	}
	id, name, unresolved, err := port.ImportChat(ctx, document, files, opts)
	if err != nil {
		return ImportResult{}, err
	}
	out := ImportResult{
		Results:    []Result{{Action: library.ActionAdded, Name: name, ID: id}},
		Unresolved: append([]string{}, unresolved...),
	}
	out.Tally.Add(library.ActionAdded)
	return out, nil
}

// ExportChatLorebook exports the lorebook of a chat as an importable lorebook JSON
// bundle and its shared filename.
func (s *Service) ExportChatLorebook(ctx context.Context, chatID string) (bundle.JSONBundle, string, error) {
	port, err := s.chatPort()
	if err != nil {
		return bundle.JSONBundle{}, "", err
	}
	item, err := port.ChatLorebook(ctx, chatID)
	if err != nil {
		return bundle.JSONBundle{}, "", err
	}
	raw, err := marshalImportItem(item)
	if err != nil {
		return bundle.JSONBundle{}, "", err
	}
	out, err := bundle.EncodeJSON(bundle.KindLorebook, []json.RawMessage{raw})
	return out, library.ShareName(bundle.KindLorebook, item.Name, ".json"), err
}

// CopyChatLorebook copies the lorebook of a chat into the user's library through
// the import decision contract in copy mode: a name collision is renamed and
// identical content is reported as a duplicate. The chat is unchanged.
func (s *Service) CopyChatLorebook(ctx context.Context, chatID string) (ImportResult, error) {
	exported, _, err := s.ExportChatLorebook(ctx, chatID)
	if err != nil {
		return ImportResult{}, err
	}
	return s.ImportBundle(ctx, exported, library.ModeCopy, Source{})
}
