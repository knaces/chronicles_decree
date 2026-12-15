package chat

import (
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestDerivedTurnTailRoles pins the derived overlay shape: one committed
// boundary identity slot with no candidates, tail rows as committed slots, and
// no role=user slot sourced from a tail row.
func TestDerivedTurnTailRoles(t *testing.T) {
	rows := []storage.ChatTurn{
		{ID: 1, Role: "assistant", Origin: "greeting", Position: 1000, Meta: storage.TurnMeta{OwnerKind: "greeting"}},
		{ID: 2, Role: "user", Position: 2000, Meta: storage.TurnMeta{OwnerKind: "user"}},
		{ID: 3, Role: "assistant", Position: 3000, Meta: storage.TurnMeta{Slot: "main"}},
		{ID: 4, Role: "assistant", Member: int64Ptr(3), Origin: "party", Position: 4000, Meta: storage.TurnMeta{Slot: "party:3"}},
	}
	scope := deriveTurnScope(7, rows)
	if !scope.Found || scope.Boundary.ID != 2 {
		t.Fatalf("boundary = %+v, want the user row", scope.Boundary)
	}
	if len(scope.Tail) != 2 || scope.Tail[0].ID != 3 || scope.Tail[1].ID != 4 {
		t.Fatalf("tail = %+v, want rows 3 and 4", scope.Tail)
	}
	userSlots := 0
	for _, slot := range scope.Turn.Slots {
		if slot.Role != "user" {
			continue
		}
		userSlots++
		if slot.Committed != 2 || slot.Key != "user" || len(slot.Candidates) != 0 || slot.Pending {
			t.Fatalf("user identity slot = %+v", slot)
		}
	}
	if userSlots != 1 {
		t.Fatalf("derived user slots = %d, want exactly the identity slot", userSlots)
	}

	// A greeting boundary has no pending reply slot even with an empty tail.
	greeting := deriveTurnScope(7, rows[:1])
	if !greeting.Found || greeting.Turn.AnchorID != 1 || len(greeting.Turn.Slots) != 1 {
		t.Fatalf("greeting scope = %+v", greeting.Turn)
	}
	if key := greeting.Turn.Slots[0].Key; key != "greeting" {
		t.Fatalf("greeting identity key = %q", key)
	}

	// A user boundary with an empty tail also yields only its identity slot:
	// pending slots are derived from an active generation, not history.
	emptyUser := deriveTurnScope(7, []storage.ChatTurn{
		{ID: 10, Role: "user", Position: 2000, Meta: storage.TurnMeta{OwnerKind: "user"}},
	})
	if !emptyUser.Found || emptyUser.Turn.AnchorID != 10 || len(emptyUser.Turn.Slots) != 1 {
		t.Fatalf("empty-tail user scope = %+v", emptyUser.Turn)
	}
	if slot := emptyUser.Turn.Slots[0]; slot.Key != "user" || slot.Pending {
		t.Fatalf("empty-tail user slot = %+v, want only the identity slot", slot)
	}

	// Shared position: id breaks the tie for both the boundary and the tail.
	tie := deriveTurnScope(7, []storage.ChatTurn{
		{ID: 7, Role: "user", Position: 2000},
		{ID: 8, Role: "user", Position: 2000},
		{ID: 9, Role: "assistant", Position: 2000, Meta: storage.TurnMeta{Slot: "main"}},
	})
	if tie.Boundary.ID != 8 || len(tie.Tail) != 1 || tie.Tail[0].ID != 9 {
		t.Fatalf("tie scope = boundary %+v tail %+v", tie.Boundary, tie.Tail)
	}
}

func int64Ptr(v int64) *int64 { return &v }
