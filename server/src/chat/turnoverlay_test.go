package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// TestTurnScopeF2BreadthBoundaryNewestUser pins breadth: two user turns make
// the newer one the boundary; the earlier turn is sealed and never in scope.
// A boundary-only history yields the identity slot alone: pending slots come
// from an active generation, never from derivation.
func TestTurnScopeF2BreadthBoundaryNewestUser(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	member := int64(0)
	first, err := m.AppendTurn(ctx, chatID, "user", &member, "first prompt")
	if err != nil {
		t.Fatalf("AppendTurn first: %v", err)
	}
	second, err := m.AppendTurn(ctx, chatID, "user", &member, "second prompt")
	if err != nil {
		t.Fatalf("AppendTurn second: %v", err)
	}

	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != second.ID {
		t.Fatalf("anchor = %d, want newest prompt %d", snap.CurrentTurn.AnchorID, second.ID)
	}
	identity, ok := syncSlotByKey(snap.CurrentTurn.Slots, "user")
	if !ok || identity.Committed != second.ID || len(identity.Candidates) != 0 || identity.Pending {
		t.Fatalf("user identity slot = %+v", identity)
	}
	if len(snap.CurrentTurn.Slots) != 1 {
		t.Fatalf("boundary-only slots = %+v, want the identity slot alone", snap.CurrentTurn.Slots)
	}
	if main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main"); ok {
		t.Fatalf("boundary-only snapshot derived a phantom main slot: %+v", main)
	}
	for _, slot := range snap.CurrentTurn.Slots {
		if slot.Pending {
			t.Fatalf("boundary-only snapshot has a pending slot: %+v", slot)
		}
		if slot.Committed == first.ID {
			t.Fatalf("earlier prompt %d leaked into scope: %+v", first.ID, slot)
		}
	}
}

// TestTurnScopeF1GreetingBoundary pins greeting derivation: a greeting-only
// chat anchors on the greeting row with no pending reply slot, and a greeting
// appended after a user row opens a new scope.
func TestTurnScopeF1GreetingBoundary(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 1 || turns[0].Origin != "greeting" {
		t.Fatalf("seeded greeting rows = %+v", turns)
	}
	greeting := turns[0]

	snap, err := m.SyncSnapshot(ctx, info.ID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != greeting.ID {
		t.Fatalf("greeting anchor = %d, want %d", snap.CurrentTurn.AnchorID, greeting.ID)
	}
	if len(snap.CurrentTurn.Slots) != 1 {
		t.Fatalf("greeting-only slots = %+v, want the identity slot alone", snap.CurrentTurn.Slots)
	}
	if slot := snap.CurrentTurn.Slots[0]; slot.Key != "greeting" || slot.Committed != greeting.ID || slot.Pending || len(slot.Candidates) != 0 {
		t.Fatalf("greeting identity slot = %+v", slot)
	}

	member := int64(0)
	prompt, err := m.AppendTurn(ctx, info.ID, "user", &member, "story starts")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	noir := "noir"
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &noir}); err != nil {
		t.Fatalf("switch scenario: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns after switch: %v", err)
	}
	appended := turns[len(turns)-1]
	if appended.Origin != "greeting" || appended.ID == greeting.ID {
		t.Fatalf("appended greeting = %+v", appended)
	}

	snap, err = m.SyncSnapshot(ctx, info.ID)
	if err != nil {
		t.Fatalf("SyncSnapshot after switch: %v", err)
	}
	if snap.CurrentTurn.AnchorID != appended.ID {
		t.Fatalf("anchor = %d, want appended greeting %d", snap.CurrentTurn.AnchorID, appended.ID)
	}
	if len(snap.CurrentTurn.Slots) != 1 {
		t.Fatalf("greeting tail slots = %+v, want none", snap.CurrentTurn.Slots)
	}
	for _, slot := range snap.CurrentTurn.Slots {
		if slot.Committed == prompt.ID {
			t.Fatalf("pre-greeting prompt %d leaked into the new scope: %+v", prompt.ID, slot)
		}
	}
}

// TestTurnScopeF13SamePositionTie pins the tiebreak: scope splits by
// (position, id), so a later id at the same position is the boundary and only
// later ids at that position are tail rows.
func TestTurnScopeF13SamePositionTie(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	zero := int64(0)
	early, err := store.AppendChatTurnAtMeta(ctx, chatID, "user", &zero, "early prompt", "", "", 2000, storage.TurnMeta{OwnerKind: "user"})
	if err != nil {
		t.Fatalf("append early: %v", err)
	}
	late, err := store.AppendChatTurnAtMeta(ctx, chatID, "user", &zero, "late prompt", "", "", 2000, storage.TurnMeta{OwnerKind: "user"})
	if err != nil {
		t.Fatalf("append late: %v", err)
	}
	tail, err := store.AppendChatTurnAtMeta(ctx, chatID, "assistant", nil, "tail reply", "", "", 2000, storage.TurnMeta{Slot: "main"})
	if err != nil {
		t.Fatalf("append tail: %v", err)
	}

	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != late.ID {
		t.Fatalf("anchor = %d, want later id %d at the shared position", snap.CurrentTurn.AnchorID, late.ID)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || main.Committed != tail.ID {
		t.Fatalf("tail slot = %+v, want committed %d", main, tail.ID)
	}
	for _, slot := range snap.CurrentTurn.Slots {
		if slot.Committed == early.ID {
			t.Fatalf("earlier id at the shared position leaked into scope: %+v", slot)
		}
	}
}

// TestTurnScopeF2NoUserRowInTail pins that a derived turn has exactly one
// user slot (the committed identity) and it carries no candidates.
func TestTurnScopeF2NoUserRowInTail(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if err := m.CloseSession(ctx, chatID); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	prompt := turnWithRole(turns, "user")
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	userSlots := 0
	for _, slot := range snap.CurrentTurn.Slots {
		if slot.Key != "user" {
			continue
		}
		userSlots++
		if slot.Committed != prompt.ID || len(slot.Candidates) != 0 || slot.Pending {
			t.Fatalf("user identity slot = %+v", slot)
		}
	}
	if userSlots != 1 {
		t.Fatalf("user slots = %d, want the committed identity slot only (slots=%+v)", userSlots, snap.CurrentTurn.Slots)
	}
}

// TestTurnScopeF8ScopeAgreement pins that the snapshot anchor and the
// regenerate target describe the same turn: an older prompt is a destructive
// regenerate target (F23) and the snapshot anchor follows the surviving
// boundary afterwards.
func TestTurnScopeF8ScopeAgreement(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"First reply.", "Second reply.", "Regenerated."}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "first prompt", noopEmit); err != nil {
		t.Fatalf("Reply first: %v", err)
	}
	if err := m.Reply(ctx, chatID, "second prompt", noopEmit); err != nil {
		t.Fatalf("Reply second: %v", err)
	}
	if err := m.CloseSession(ctx, chatID); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	older := turnWithText(turns, "first prompt")
	newer := turnWithText(turns, "second prompt")
	oldReply := turnWithText(turns, "First reply.")
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != newer.ID {
		t.Fatalf("snapshot anchor = %d, want newest prompt %d", snap.CurrentTurn.AnchorID, newer.ID)
	}

	if view := runRegenerate(t, m, chatID, older.ID); view.State != chat.JobDone {
		t.Fatalf("older regenerate job = %+v", view)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after regenerate: %v", err)
	}
	if _, ok := turnByID(turns, newer.ID); ok {
		t.Fatalf("later prompt %d survived the destructive cascade", newer.ID)
	}
	fresh := turnWithText(turns, "Regenerated.")
	if fresh.ID == 0 || fresh.Position != oldReply.Position {
		t.Fatalf("regenerated row = %+v, want position %v", fresh, oldReply.Position)
	}

	snap, err = m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot after regenerate: %v", err)
	}
	if snap.CurrentTurn.AnchorID != older.ID {
		t.Fatalf("anchor drifted after regenerate: %d, want %d", snap.CurrentTurn.AnchorID, older.ID)
	}
}
