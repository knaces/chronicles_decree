package chat

import (
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestF3StaleDeltaRejected pins the token gate behind multi-send: deltas from a
// stream that lost its turn (a newer boundary started) never reach the buffer.
func TestF3StaleDeltaRejected(t *testing.T) {
	tm := newTurnManager()
	anchor := storage.ChatTurn{ID: 1, Role: "user", Position: 1000}
	turn := tm.BeginWithUser(7, anchor, 2000, storage.TurnMeta{Slot: "main", Phase: "reply"})
	if turn.Token == "" {
		t.Fatal("no turn token")
	}
	tm.Observe(7, turn.Token, &ReplyEvent{Kind: ReplyEventDelta, Text: "first"})

	// A new boundary settles the turn, clearing its token; the streamed prefix
	// is handed back for the caller to commit.
	commits, ok := tm.settleTake(7, turn.Token)
	if !ok || len(commits) != 1 || commits[0].Text != "first" {
		t.Fatalf("settle commits = %+v ok=%v", commits, ok)
	}
	tm.Observe(7, turn.Token, &ReplyEvent{Kind: ReplyEventDelta, Text: "late"})

	_, _, live := tm.state(7)
	if live == nil {
		t.Fatal("turn dropped")
	}
	main := live.index["main"]
	if main == nil || len(main.Candidates) == 0 {
		t.Fatalf("main slot = %+v", main)
	}
	if got := main.Candidates[0].Text; got != "first" {
		t.Fatalf("buffer text = %q, want the pre-boundary prefix only", got)
	}
}

// TestBeginWithUserHoldsNoUserCandidate pins M-2: the new boundary variant
// installs the committed row as an identity slot and never a user candidate.
func TestBeginWithUserHoldsNoUserCandidate(t *testing.T) {
	tm := newTurnManager()
	anchor := storage.ChatTurn{ID: 4, Role: "user", Position: 1000, Text: "hi"}
	turn := tm.BeginWithUser(9, anchor, 2000, storage.TurnMeta{Slot: "main", Phase: "reply"})
	for _, slot := range turn.Slots {
		if slot.Role == "user" {
			if slot.Key != "user" || slot.Committed != anchor.ID || len(slot.Candidates) != 0 || slot.Pending {
				t.Fatalf("user slot = %+v", slot)
			}
		}
	}
	main, ok := turn.index["main"]
	if !ok || !main.Pending || main.Reserved != 2000 {
		t.Fatalf("main slot = %+v", main)
	}
}
