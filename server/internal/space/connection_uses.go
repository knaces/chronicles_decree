package space

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/storage"
)

// ConnectionUses is everything that names a connection and so keeps it from
// being deleted.
type ConnectionUses struct {
	// Defaults are the profile keys, such as image.connection_id.
	Defaults []string
	Chats    []chat.Chat
}

// ConnectionUses lists what uses a connection.
func (s *Space) ConnectionUses(ctx context.Context, id string) (ConnectionUses, error) {
	out := ConnectionUses{Defaults: []string{}, Chats: []chat.Chat{}}
	conn, err := s.Providers.GetConnection(ctx, strings.TrimSpace(id))
	if err != nil {
		return out, err
	}
	snap, err := s.Profile.Get(ctx)
	if err != nil {
		return out, err
	}
	for _, ref := range profileConnectionRefs {
		if used, ok := profileConnectionID(snap.Values, ref.key); ok && used == conn.ID {
			out.Defaults = append(out.Defaults, ref.key)
		}
	}
	chats, err := s.Chat.List(ctx)
	if err != nil {
		return out, err
	}
	checker := newConnectionReferenceChecker(s.Chat, s.Party, s.Profile)
	keys := s.Chat.ConnectionRefKeys()
	for _, item := range chats {
		used, err := checker.chatReferencedTx(ctx, item.ID, conn.ID, keys)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue
			}
			return out, err
		}
		if used {
			out.Chats = append(out.Chats, item)
		}
	}
	return out, nil
}

// ReplaceConnection gives everything that uses connection from the connection
// to instead: the profile defaults and each chat with its party members. Every
// chat is a database of its own, so a failure leaves the chats before it moved;
// running it again does the rest.
func (s *Space) ReplaceConnection(ctx context.Context, from, to string) (ConnectionUses, error) {
	target, err := s.Providers.GetConnection(ctx, strings.TrimSpace(to))
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return ConnectionUses{}, apperr.Validation("invalid replacement", "with: connection not found")
		}
		return ConnectionUses{}, err
	}
	source, err := s.Providers.GetConnection(ctx, strings.TrimSpace(from))
	if err != nil {
		return ConnectionUses{}, err
	}
	if source.ID == target.ID {
		return ConnectionUses{}, apperr.Validation("invalid replacement", "with: must be another connection")
	}
	if source.Type != target.Type {
		return ConnectionUses{}, apperr.Validation("invalid replacement", "with: must be a connection of the same type")
	}
	uses, err := s.ConnectionUses(ctx, source.ID)
	if err != nil {
		return ConnectionUses{}, err
	}
	if len(uses.Defaults) > 0 {
		snap, err := s.Profile.Get(ctx)
		if err != nil {
			return ConnectionUses{}, err
		}
		patch := make(map[string]any, len(uses.Defaults))
		for _, key := range uses.Defaults {
			patch[key] = target.ID
		}
		if _, err := s.Profile.Patch(ctx, snap.Revision, patch, nil); err != nil {
			return ConnectionUses{}, err
		}
	}
	for _, item := range uses.Chats {
		roster := false
		_, err := s.Chat.ReplaceConnection(ctx, item.ID, source.ID, target.ID, func(tx storage.Tx) error {
			var err error
			roster, err = s.Party.ReplaceConnectionTx(ctx, tx, source.ID, target.ID)
			return err
		})
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				continue // deleted meanwhile
			}
			return ConnectionUses{}, err
		}
		if roster {
			s.Party.PublishChanged(item.ID)
		}
	}
	return uses, nil
}
