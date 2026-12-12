// Inbound command ordering (D-169 S1): a prompt-affecting command runs before
// the payload is built, a row-dependent command runs after the boundary row and
// cannot change the already-dispatched prompt.
package chat_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// TestInboundCommandPhases pins the split through one prompt: /db set writes a
// summary the dispatched payload sees, /lastreply writes only after dispatch.
func TestInboundCommandPhases(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&queueTransport{replies: []string{"first reply", "second reply"}}, fakeSecrets{})

	// The first turn provides a committed reply for both commands to address.
	if err := m.Reply(ctx, chatID, "seed", noopEmit); err != nil {
		t.Fatalf("Reply seed: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("turns = %+v, want the seed turn", turns)
	}
	seedReply := turns[1]

	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Knace", Config: map[string]any{
		"regex": map[string]any{
			"to_provider": []any{
				map[string]any{
					"name": "db-early", "find": "MARK-DB", "replace": "MARK-DB",
					"targets": []string{"user_message"}, "history": true,
					"command": "/db set turn=" + strconv.FormatInt(seedReply.ID, 10) + " text=EARLY",
				},
				map[string]any{
					"name": "last-late", "find": "MARK-LAST", "replace": "MARK-LAST",
					"targets": []string{"user_message"}, "history": true,
					"command": "/lastreply owner=universe text=LATE",
				},
			},
		},
	}}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	// The live payload renders committed rows and their summaries, so the test
	// can see which state the dispatched pull observed.
	fs.live = true
	if err := m.Reply(ctx, chatID, "MARK-DB MARK-LAST", noopEmit); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}
	dispatched, blocks := lastPull(t, fs)

	// /db set ran before the pull: the seed reply's summary is in the payload.
	// /lastreply ran after it: LATE is not.
	joined := strings.Join(blocks, "\n")
	if !strings.Contains(joined, "summary:EARLY") {
		t.Fatalf("prompt-affecting command did not reach the dispatched prompt: %s", joined)
	}
	if strings.Contains(joined, "summary:LATE") {
		t.Fatalf("row-dependent command changed the dispatched prompt: %s", joined)
	}
	if dispatched.rows != 2 {
		t.Fatalf("rows at the second pull = %d, want the seed turn only (the prompt has no row yet)", dispatched.rows)
	}

	// /lastreply still ran, after the boundary row existed.
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns 2: %v", err)
	}
	var summary *string
	for _, turn := range turns {
		if turn.ID == seedReply.ID {
			summary = turn.Summary
		}
	}
	if summary == nil || *summary != "LATE" {
		value := "<nil>"
		if summary != nil {
			value = *summary
		}
		t.Fatalf("row-dependent command summary = %q, want LATE", value)
	}
	last := turns[len(turns)-1]
	if last.Role != "assistant" || last.Position <= turns[len(turns)-2].Position {
		t.Fatalf("reply did not commit after the boundary: %+v", turns)
	}
}

// lastPull returns the newest recorded pull and the block texts it rendered.
func lastPull(t *testing.T, fs *fakeScroll) (scrollPull, []string) {
	t.Helper()
	if len(fs.pulls) == 0 {
		t.Fatal("no scroll pull recorded")
	}
	pull := fs.pulls[len(fs.pulls)-1]
	blocks := make([]string, 0, len(fs.rendered))
	for _, block := range fs.rendered[len(fs.rendered)-1].Blocks {
		blocks = append(blocks, block.Text)
	}
	return pull, blocks
}

var _ = scroll.MainContinue
