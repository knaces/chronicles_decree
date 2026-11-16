package chat_test

import (
	"context"
	"sync"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
)

func noopEmit(chat.ReplyEvent) error { return nil }

type scriptedTransport struct {
	mu      sync.Mutex
	replies []string
	index   int
}

func (s *scriptedTransport) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	s.mu.Lock()
	text := s.replies[s.index]
	if s.index < len(s.replies)-1 {
		s.index++
	}
	s.mu.Unlock()
	if onDelta != nil {
		if err := onDelta(api.Delta{Text: text}); err != nil {
			return "", err
		}
	}
	return text, nil
}

func commitDrafts(t *testing.T, m *chat.Manager, chatID int64) {
	t.Helper()
	if err := m.CommitAllDraftGroups(context.Background(), chatID, true); err != nil {
		t.Fatalf("CommitAllDraftGroups: %v", err)
	}
}

func draftBySlot(t *testing.T, m *chat.Manager, chatID int64, slot string) chat.DraftState {
	t.Helper()
	groups, err := m.ListDraftGroups(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	for _, g := range groups {
		for _, d := range g.Drafts {
			if d.Slot == slot {
				return d
			}
		}
	}
	t.Fatalf("draft slot %q not found", slot)
	return chat.DraftState{}
}
