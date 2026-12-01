package chat_test

import (
	"context"
	"strconv"
	"sync"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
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

// commitDrafts is retained as a no-op for older fixtures; completed replies
// are now committed by the reply pipeline itself.
func commitDrafts(t *testing.T, m *chat.Manager, chatID int64) {
	t.Helper()
}

// turnBySlot returns the newest committed row for one current-turn slot.
func turnBySlot(t *testing.T, m *chat.Manager, chatID int64, slot string) storage.ChatTurn {
	t.Helper()
	turns, err := m.ListTurns(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	for i := len(turns) - 1; i >= 0; i-- {
		turn := turns[i]
		if turn.Role != "assistant" || committedSlotKey(turn) != slot {
			continue
		}
		return turn
	}
	t.Fatalf("turn slot %q not found", slot)
	return storage.ChatTurn{}
}

func committedSlotKey(turn storage.ChatTurn) string {
	if turn.Meta.Slot != "" {
		return turn.Meta.Slot
	}
	if turn.Origin == "greeting" {
		return "greeting"
	}
	if turn.Member != nil && *turn.Member > 0 {
		return "party:" + strconv.FormatInt(*turn.Member, 10)
	}
	if turn.Origin == "universe" {
		return "universe:1"
	}
	return "main"
}
