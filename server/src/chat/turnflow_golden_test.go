// Golden trace for the S1/S3 turn flows: a greeting opens the chat (F1), the
// first send builds its payload with no row and commits at the reserved
// position (F2), the second send seals the first turn (F3), and a bounded
// delete removes exactly the second turn's boundary plus its responses (F8).
// Each step prints the committed rows and the derived buffer state; the file
// records the full provider message array of every call, so a prompt change is
// reviewed by hand instead of guessed.
package chat_test

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// TestTurnFlowGoldenF1F2F3F8 pins the rows, buffer, and message traces of the
// four seed flows.
func TestTurnFlowGoldenF1F2F3F8(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.live = true

	var body strings.Builder
	appendState := func(label string) {
		body.WriteString(traceState(t, m, chatID, label))
	}

	// F1: the session opens on a committed greeting row.
	if _, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", nil,
		"Welcome, traveler.", "", "greeting",
		storage.TurnMeta{Slot: "greeting", Phase: "greeting", OwnerKind: "greeting", System: true}); err != nil {
		t.Fatalf("append greeting: %v", err)
	}
	appendState("F1 greeting open")

	tr := &queueTransport{replies: []string{"First reply.", "Second reply."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	// F2: first send (no row at build; the boundary is written after dispatch
	// and the primary commits at anchor+1000).
	if err := m.Reply(ctx, chatID, "first prompt", noopEmit); err != nil {
		t.Fatalf("Reply 1: %v", err)
	}
	appendState("F2 first send")
	body.WriteString(traceCalls(tr.calls, 0))

	// F3: second send (the first turn is sealed by the boundary write).
	if err := m.Reply(ctx, chatID, "second prompt", noopEmit); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}
	appendState("F3 second send")
	body.WriteString(traceCalls(tr.calls, 1))

	// F8: deleting the second turn's boundary removes the boundary and its
	// responses only. The live buffer drops and the snapshot reloads the
	// surviving turn from history.
	turns := regenerateTurns(t, m, chatID)
	second := turnWithText(turns, "second prompt")
	if second.ID == 0 {
		t.Fatalf("second boundary missing: %v", turnTexts(turns))
	}
	if err := m.DeleteTurn(ctx, chatID, second.ID); err != nil {
		t.Fatalf("DeleteTurn: %v", err)
	}
	appendState("F8 bounded delete")

	checkGoldenText(t, "turnflow_f1_f2_f3_f8", body.String())
}

// traceState renders one step's committed rows in (position,id) order and the
// current-turn buffer. ListChatTurns orders rows by (position, id); the
// snapshot emits slots in their deterministic positional order. No map is
// iterated, so the trace is stable between runs.
func traceState(t *testing.T, m *chat.Manager, chatID int64, label string) string {
	t.Helper()
	ctx := context.Background()
	turns, err := m.ListTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("%s: ListTurns: %v", label, err)
	}
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("%s: SyncSnapshot: %v", label, err)
	}

	var b strings.Builder
	fmt.Fprintf(&b, "### %s ###\n", label)
	b.WriteString("rows:\n")
	if len(turns) == 0 {
		b.WriteString("  none\n")
	}
	for _, row := range turns {
		member := "-"
		if row.Member != nil {
			member = fmt.Sprintf("%d", *row.Member)
		}
		origin, phase := "-", "-"
		if row.Origin != "" {
			origin = row.Origin
		}
		if row.Meta.Phase != "" {
			phase = row.Meta.Phase
		}
		fmt.Fprintf(&b, "  %g|%d|%s|%s|%s|%s|%s\n",
			row.Position, row.ID, row.Role, member, origin, phase, row.Text)
	}

	// Scope rows are the rows ordered after the boundary edge: the boundary is
	// the anchor identity slot, not part of the tail.
	anchorID, anchorPos := snap.CurrentTurn.AnchorID, snap.CurrentTurn.Position
	scope := 0
	for _, row := range turns {
		if row.Position > anchorPos || (row.Position == anchorPos && row.ID > anchorID) {
			scope++
		}
	}
	fmt.Fprintf(&b, "buffer: anchor=%d@%g scope=%d slots=%d\n",
		anchorID, anchorPos, scope, len(snap.CurrentTurn.Slots))
	for _, slot := range snap.CurrentTurn.Slots {
		ids := make([]string, 0, len(slot.Candidates))
		for _, c := range slot.Candidates {
			ids = append(ids, c.ID)
		}
		candidates := "none"
		if len(ids) > 0 {
			candidates = strings.Join(ids, ",")
		}
		fmt.Fprintf(&b, "  slot %s member=%d committed=%d reserved=%g candidates=[%s] index=%d pending=%t\n",
			slot.Key, slot.Member, slot.Committed, slot.Reserved, candidates, slot.Index, slot.Pending)
	}
	return b.String()
}

// traceCalls renders one provider call per section so a multi-call golden reads
// as a conversation trace. from keeps section numbers global across steps.
func traceCalls(calls [][]api.Message, from int) string {
	var b strings.Builder
	for i, call := range calls[from:] {
		fmt.Fprintf(&b, "=== call %d ===\n", from+i)
		for j, msg := range call {
			fmt.Fprintf(&b, "--- %d %s ---\n%s\n", j, msg.Role, msg.Content)
		}
	}
	return b.String()
}
