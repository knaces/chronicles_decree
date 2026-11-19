package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// TestPartyFlowOrder pins two complete party turns in logical order:
// user -> main universe reply -> party reactions -> universe reaction,
// then the same again. This catches draft/turn insertion order regressions.
func TestPartyFlowOrder(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	tr := &queueTransport{replies: []string{
		"Main one.", "Mira one.", "Jax one.", "Universe one.",
		"Main two.", "Mira two.", "Jax two.", "Universe two.",
	}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "prompt one", noopEmit); err != nil {
		t.Fatalf("Reply one: %v", err)
	}
	// The second Reply commits the first group through AppendTurn; do not
	// commit it explicitly, because that is the normal multi-turn path.
	if err := m.Reply(ctx, chatID, "prompt two", noopEmit); err != nil {
		t.Fatalf("Reply two: %v", err)
	}
	commitDrafts(t, m, chatID)

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	want := []string{
		"prompt one", "Main one.", "Mira one.", "Jax one.", "Universe one.",
		"prompt two", "Main two.", "Mira two.", "Jax two.", "Universe two.",
	}
	if len(turns) != len(want) {
		t.Fatalf("turns = %d (%+v), want %d", len(turns), turnTexts(turns), len(want))
	}
	for i, text := range want {
		if turns[i].Text != text {
			t.Fatalf("turn %d = %q, want %q (all: %v)", i, turns[i].Text, text, turnTexts(turns))
		}
	}
	for i := 1; i < len(turns); i++ {
		if turns[i].Position <= turns[i-1].Position {
			t.Fatalf("positions not increasing at %d: %v", i, turnPositions(turns))
		}
	}
}

// TestPartyGroupedOrderFollowsSelection pins that a grouped model response
// written out of roster order still commits party turns in selected-member
// order (the generation request order).
func TestPartyGroupedOrderFollowsSelection(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	tr := &queueTransport{replies: []string{
		"Main one.",
		`<turn character="Jax">Jax one.</turn><turn character="Mira">Mira one.</turn>`,
		"Main two.",
		`<turn character="Mira">Mira two.</turn><turn character="Jax">Jax two.</turn>`,
	}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "prompt one", noopEmit); err != nil {
		t.Fatalf("Reply one: %v", err)
	}
	if err := m.Reply(ctx, chatID, "prompt two", noopEmit); err != nil {
		t.Fatalf("Reply two: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	want := []string{
		"prompt one", "Main one.", "Mira one.", "Jax one.",
		"prompt two", "Main two.", "Mira two.", "Jax two.",
	}
	if len(turns) != len(want) {
		t.Fatalf("turns = %v, want %v", turnTexts(turns), want)
	}
	for i, text := range want {
		if turns[i].Text != text {
			t.Fatalf("turn %d = %q, want %q (all: %v)", i, turns[i].Text, text, turnTexts(turns))
		}
	}
}

func turnTexts(turns []storage.ChatTurn) []string {
	out := make([]string, len(turns))
	for i, turn := range turns {
		out[i] = turn.Text
	}
	return out
}

func turnPositions(turns []storage.ChatTurn) []float64 {
	out := make([]float64, len(turns))
	for i, turn := range turns {
		out[i] = turn.Position
	}
	return out
}
