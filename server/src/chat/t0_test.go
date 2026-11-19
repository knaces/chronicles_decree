package chat

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/storage"
)

// newT0Stack builds a bare manager over a fresh storage dir: no universes,
// no transports. Session rows are created directly so these tests exercise
// the storage/party/draft invariants without a universe fixture.
func newT0Stack(t *testing.T) (*Manager, *storage.Manager, int64) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	m := New(store, nil, nil, nil)
	t.Cleanup(func() { m.Close(context.Background()) })

	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if err := store.InitChatSession(ctx, chatID,
		map[string]string{SettingUniverse: "Test", chatsettings.Name: "t0"},
		[]storage.PartyMember{{ID: 0, Persona: 0}},
		[]storage.PartyMember{{Persona: 7}},
	); err != nil {
		t.Fatalf("InitChatSession: %v", err)
	}
	return m, store, chatID
}

// TestPartyConfigMutationKeepsConcurrentWrites pins the fix for the stale
// read-modify-write: a caller holding an old roster snapshot must not clobber
// keys written by a later writer.
func TestPartyConfigMutationKeepsConcurrentWrites(t *testing.T) {
	m, store, chatID := newT0Stack(t)
	ctx := context.Background()

	seed := storage.PartyMember{ID: 1, Persona: 7, Config: `{
		"enabled": true,
		"custom": {"keep": 1},
		"state": {"present": true, "mood": "wary"},
		"triggers": {"toggle": {"keywords": ["hinge"], "active": false}}
	}`}
	if err := store.PutPartyMember(ctx, chatID, seed); err != nil {
		t.Fatalf("seed member: %v", err)
	}
	// Stale snapshot: what the UI or a generation read before the other
	// writer ran. The old implementation re-marshalled this snapshot.
	stale, err := store.GetPartyMember(ctx, chatID, 1)
	if err != nil {
		t.Fatalf("read member: %v", err)
	}

	if err := m.recordLastSpoke(ctx, chatID, stale, 4); err != nil {
		t.Fatalf("recordLastSpoke: %v", err)
	}
	if err := m.setPartyToggleActive(ctx, chatID, stale, true); err != nil {
		t.Fatalf("setPartyToggleActive: %v", err)
	}

	got, err := store.GetPartyMember(ctx, chatID, 1)
	if err != nil {
		t.Fatalf("re-read member: %v", err)
	}
	var raw map[string]any
	if err := json.Unmarshal([]byte(got.Config), &raw); err != nil {
		t.Fatalf("decode config: %v", err)
	}
	state, _ := raw["state"].(map[string]any)
	if state["last_spoke_turn"] != float64(4) {
		t.Fatalf("last_spoke_turn was clobbered: %v", raw)
	}
	if state["mood"] != "wary" || state["present"] != true {
		t.Fatalf("state keys were clobbered: %v", state)
	}
	if custom, _ := raw["custom"].(map[string]any); custom["keep"] != float64(1) {
		t.Fatalf("unknown nested keys were clobbered: %v", raw)
	}
	triggers, _ := raw["triggers"].(map[string]any)
	toggle, _ := triggers["toggle"].(map[string]any)
	if toggle["active"] != true {
		t.Fatalf("toggle not applied: %v", toggle)
	}
	if toggle["keywords"] == nil {
		t.Fatalf("toggle keywords were clobbered: %v", toggle)
	}
}

// TestReopenGroupIsAtomic pins that a failed reopen leaves the committed
// reply in history and creates no drafts: the transaction must roll back
// both halves.
func TestReopenGroupIsAtomic(t *testing.T) {
	m, store, chatID := newT0Stack(t)
	ctx := context.Background()

	user, err := store.AppendChatTurnMeta(ctx, chatID, "user", nil, "hi", "", "", storage.TurnMeta{})
	if err != nil {
		t.Fatalf("append user: %v", err)
	}
	reply, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", nil, "hello", "", "",
		storage.TurnMeta{GroupID: "g1", Slot: "main", Phase: "reply", OwnerKind: "universe", TargetKind: "user"})
	if err != nil {
		t.Fatalf("append reply: %v", err)
	}

	invalid := []DraftState{{
		GroupID: "g1", Slot: "main", Kind: "reply", OwnerKind: "universe", TargetKind: "user",
		// no variants: newDraftState rejects it
	}}
	if err := m.reopenGroupLocked(ctx, chatID, "g1", user.ID, []storage.ChatTurn{reply}, invalid); err == nil {
		t.Fatal("reopen with an invalid draft should fail")
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("list turns: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("failed reopen removed turns: got %d, want 2", len(turns))
	}
	drafts, err := m.ListDrafts(ctx, chatID)
	if err != nil {
		t.Fatalf("list drafts: %v", err)
	}
	for _, d := range drafts {
		if d.GroupID == "g1" {
			t.Fatalf("failed reopen left a draft: %+v", d)
		}
	}

	valid := []DraftState{{
		GroupID: "g1", Slot: "main", Kind: "reply", OwnerKind: "universe", TargetKind: "user",
		Variants: []string{"hello"}, Index: 0, Dirty: true, CanRegenerate: true,
		TargetTurnID: reply.ID, AnchorTurnID: user.ID,
	}}
	if err := m.reopenGroupLocked(ctx, chatID, "g1", user.ID, []storage.ChatTurn{reply}, valid); err != nil {
		t.Fatalf("reopen: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("list turns after reopen: %v", err)
	}
	if len(turns) != 1 || turns[0].ID != user.ID {
		t.Fatalf("reopen should leave only the anchor turn, got %+v", turns)
	}
	drafts, err = m.ListDrafts(ctx, chatID)
	if err != nil {
		t.Fatalf("list drafts after reopen: %v", err)
	}
	found := false
	for _, d := range drafts {
		if d.GroupID == "g1" && strings.Join(d.Variants, "") == "hello" {
			found = true
		}
	}
	if !found {
		t.Fatalf("reopened draft missing: %+v", drafts)
	}
}
