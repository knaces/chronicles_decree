package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
)

// TestF15Actions pins the mid-turn action invariants (F15, M-1/M-12):
// `action.Run` strips the block markup and its command body before storage, the
// command writes its summary onto the already-committed row as data (no extra
// chatlog row, no system row), and an injected row keeps its source marker. A
// reply whose visible text the block removes deliberately writes no row.
func TestF15Actions(t *testing.T) {
	t.Parallel()
	base, fs, store, baseChatID := newReplyStack(t)
	ctx := context.Background()

	baseInfo, err := base.SessionInfo(ctx, baseChatID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	// A chat that already carries the injected (greeting) row: metadata is
	// committed by InitChatSession, so this exercises the marker in isolation.
	session, err := base.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
		ConnectionID: baseInfo.ConnectionID,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	chatID := session.ID
	// The <db> block is opt-in per chat (costs prompt text), so enable it.
	if _, err := base.UpdateSettings(ctx, chatID, chat.SettingsPatch{
		Actions: map[string]bool{"db": true},
	}); err != nil {
		t.Fatalf("enable db action: %v", err)
	}

	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate vividly."},
	}}
	base.SetReplyDeps(&lockedTransport{
		reply: `The hall is quiet. <db>/lastreply field=summary text=LOC: hall</db>`,
	}, fakeSecrets{})
	if err := base.Reply(ctx, chatID, "look around", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 3 {
		t.Fatalf("turns = %d, want greeting+user+reply: %+v", len(turns), turns)
	}
	greeting, user, reply := turns[0], turns[1], turns[2]

	// The injected row keeps its source marker and stays data (meta.system).
	if greeting.Role != "assistant" || greeting.Origin != "greeting" ||
		greeting.Meta.Source != "injected" || !greeting.Meta.System {
		t.Fatalf("injected greeting marker changed: %+v", greeting)
	}
	// The action block is stripped before storage: no tag and no command body.
	if user.Role != "user" || user.Text != "look around" {
		t.Fatalf("user row = %+v", user)
	}
	if reply.Role != "assistant" || reply.Text != "The hall is quiet." {
		t.Fatalf("stored reply text = %q, want the stripped visible text", reply.Text)
	}
	if strings.Contains(reply.Text, "<db>") || strings.Contains(reply.Text, "LOC:") {
		t.Fatalf("action markup leaked into the row: %q", reply.Text)
	}
	// The summary write is data on the existing row, not a prompt turn: no
	// extra row, no position shift, and the reply row is not a system row.
	if reply.Summary == nil || *reply.Summary != "LOC: hall" {
		t.Fatalf("reply summary = %v, want LOC: hall", reply.Summary)
	}
	if reply.Meta.System {
		t.Fatalf("summary write minted a system row: %+v", reply.Meta)
	}
	if !(greeting.Position < user.Position && user.Position < reply.Position) {
		t.Fatalf("positions = %v/%v/%v", greeting.Position, user.Position, reply.Position)
	}

	// A block whose visible text empties is deliberate suppression: the
	// boundary row is written after dispatch but no reply row is added.
	base.SetReplyDeps(&lockedTransport{
		reply: `<db>/lastreply field=summary text=LOC: porch</db>`,
	}, fakeSecrets{})
	if err := base.Reply(ctx, chatID, "listen", noopEmit); err != nil {
		t.Fatalf("suppressed Reply: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after suppressed reply: %v", err)
	}
	if len(turns) != 4 {
		t.Fatalf("rows after suppressed action = %d, want the new boundary only: %+v", len(turns), turns)
	}
	if turns[3].Role != "user" {
		t.Fatalf("suppressed action wrote a response row: %+v", turns[3])
	}
}
