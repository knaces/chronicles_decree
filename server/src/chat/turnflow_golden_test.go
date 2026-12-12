// Golden trace for the S1 turn flows: a greeting opens the chat (F1), the first
// send builds its payload with no row (F2), and the second send seals the first
// turn (F3). The file records the full provider message array of every call, so
// a prompt change is reviewed by hand instead of guessed.
package chat_test

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
)

// TestTurnFlowGoldenF1F2F3 pins the message traces of the three seed flows.
func TestTurnFlowGoldenF1F2F3(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.live = true

	// F1: the session opens on a committed greeting row.
	if _, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", nil,
		"Welcome, traveler.", "", "greeting",
		storage.TurnMeta{Slot: "greeting", Phase: "greeting", OwnerKind: "greeting", System: true}); err != nil {
		t.Fatalf("append greeting: %v", err)
	}

	tr := &queueTransport{replies: []string{"First reply.", "Second reply."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	// F2: first send (no row at build).
	if err := m.Reply(ctx, chatID, "first prompt", noopEmit); err != nil {
		t.Fatalf("Reply 1: %v", err)
	}
	// F3: second send (the first turn is sealed by the boundary write).
	if err := m.Reply(ctx, chatID, "second prompt", noopEmit); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}

	checkGoldenText(t, "turnflow_f1_f2_f3", traceCalls(tr.calls))
}

// traceCalls renders one provider call per section so a multi-call golden reads
// as a conversation trace.
func traceCalls(calls [][]api.Message) string {
	var b strings.Builder
	for i, call := range calls {
		fmt.Fprintf(&b, "=== call %d ===\n", i)
		for j, msg := range call {
			fmt.Fprintf(&b, "--- %d %s ---\n%s\n", j, msg.Role, msg.Content)
		}
	}
	return b.String()
}
