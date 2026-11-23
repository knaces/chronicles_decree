package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// TestRegexTransforms pins inbound (transport messages) and outbound
// (stored assistant text) rule application.
func TestRegexTransforms(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	users := user.New(store)
	m.SetCharacterDeps(nil, users)
	if _, err := users.Update(ctx, user.Profile{
		Name: "Knace",
		Config: map[string]any{"regex": map[string]any{
			"to_provider": []any{
				map[string]any{"name": "in", "find": "world", "replace": "earth", "targets": []string{"user_message"}, "history": true},
			},
			"from_provider": []any{
				map[string]any{"name": "out", "find": "HELLO", "replace": "BYE", "targets": []string{"to_user_response"}},
			},
		}},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}

	tr := &fakeTransport{chunks: []string{"HELLO world"}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = scroll.Payload{
		Blocks: []scroll.Block{
			{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "hello {{user}} world"},
		},
	}

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	if len(tr.gotMsgs) == 0 || !strings.Contains(tr.gotMsgs[len(tr.gotMsgs)-1].Content, "hello Knace earth") {
		t.Fatalf("macro/inbound transform missing: %+v", tr.gotMsgs)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	last := turns[len(turns)-1]
	if last.Role != "assistant" || last.Text != "BYE world" {
		t.Fatalf("outbound transform wrong: %+v", last)
	}
}
