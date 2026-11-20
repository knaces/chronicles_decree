package lorebookmgr

import (
	"context"
	"strconv"

	"chronicles-decree/server/src/lorebooks"
)

// ResolveChat returns user + universe + chat entries for the scroll
// engine, in G1 (chat) → G2 (universe) → G4 (user) order. Only attached
// user books are included.
func (m *Manager) ResolveChat(ctx context.Context, chatID int64) ([]lorebooks.Entry, error) {
	out := []lorebooks.Entry{}
	chatTarget := Target{Type: TypeChat, ID: strconv.FormatInt(chatID, 10)}
	if entries, err := m.entriesFor(ctx, chatTarget); err == nil {
		out = append(out, entries...)
	}
	universeName, users, err := m.chatAttachments(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if universeName != "" {
		if entries, err := m.entriesFor(ctx, Target{Type: TypeUniverse, ID: universeName}); err == nil {
			out = append(out, entries...)
		}
	}
	for _, name := range users {
		if entries, err := m.entriesFor(ctx, Target{Type: TypeUser, ID: name}); err == nil {
			out = append(out, entries...)
		}
	}
	return out, nil
}
