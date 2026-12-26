package catalog

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
)

// ChatPort reads chat-owned data for export and copy. ExportChat returns the
// chat name and its portable document; ChatLorebook returns one chat lorebook
// in the lorebook bundle item shape.
type ChatPort interface {
	ExportChat(ctx context.Context, chatID string) (name string, document any, err error)
	// ImportChat adds the exported document as a new chat. unresolved lists
	// references this profile does not have.
	ImportChat(ctx context.Context, document []byte) (id, name string, unresolved []string, err error)
	ChatLorebook(ctx context.Context, chatID, bookID string) (lorebook.BundleItem, error)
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

// chatArchiveEntity returns the chat document for a chat archive.
func (s *Service) chatArchiveEntity(ctx context.Context, id string) (any, string, error) {
	port, err := s.chatPort()
	if err != nil {
		return nil, "", err
	}
	name, document, err := port.ExportChat(ctx, id)
	return document, name, err
}

// importChat always adds a new chat, so the import mode does not apply.
func (s *Service) importChat(ctx context.Context, document []byte) (ImportResult, error) {
	port, err := s.chatPort()
	if err != nil {
		return ImportResult{}, err
	}
	id, name, unresolved, err := port.ImportChat(ctx, document)
	if err != nil {
		return ImportResult{}, err
	}
	out := ImportResult{
		Results:    []Result{{Action: library.ActionAdded, Name: name, ID: id}},
		Unresolved: append([]string{}, unresolved...),
		Warnings:   []string{},
	}
	out.Tally.Add(library.ActionAdded)
	return out, nil
}

// ExportChatLorebook exports one chat lorebook as an importable lorebook JSON
// bundle and its shared filename.
func (s *Service) ExportChatLorebook(ctx context.Context, chatID, bookID string) (bundle.JSONBundle, string, error) {
	port, err := s.chatPort()
	if err != nil {
		return bundle.JSONBundle{}, "", err
	}
	item, err := port.ChatLorebook(ctx, chatID, bookID)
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

// CopyChatLorebook copies one chat lorebook into the user's library through
// the import decision contract in copy mode: a name collision is renamed and
// identical content is reported as a duplicate. The chat book is unchanged.
func (s *Service) CopyChatLorebook(ctx context.Context, chatID, bookID string) (ImportResult, error) {
	exported, _, err := s.ExportChatLorebook(ctx, chatID, bookID)
	if err != nil {
		return ImportResult{}, err
	}
	return s.ImportBundle(ctx, exported, library.ModeCopy)
}
