package storage_test

import (
	"context"
	"errors"
	"strconv"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestCloneChatBranchCopiesRows pins the one-transaction branch copy:
// settings, roster, state, remapped turns, chat lorebook, and image rows.
func TestCloneChatBranchCopiesRows(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	src, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat src: %v", err)
	}
	dst, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat dst: %v", err)
	}

	member := int64(0)
	first, err := store.AppendChatTurnMeta(ctx, src, "user", &member, "one", "", "", storage.TurnMeta{})
	if err != nil {
		t.Fatalf("turn one: %v", err)
	}
	second, err := store.AppendChatTurnMeta(ctx, src, "assistant", nil, "two", "sum", "party",
		storage.TurnMeta{ReplyToTurnID: first.ID, AnchorTurnID: first.ID, GroupID: "g1"})
	if err != nil {
		t.Fatalf("turn two: %v", err)
	}
	if err := store.SetUniverseSettings(ctx, src, map[string]string{"universe.name": "CYOA"}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	if err := store.PutPartyMembers(ctx, src, []storage.PartyMember{
		{ID: 0, Persona: 1}, {ID: 1, Persona: 2},
	}); err != nil {
		t.Fatalf("party: %v", err)
	}
	if err := store.ReplaceChatState(ctx, src, []storage.ChatStateRecord{
		{Name: "scene", Text: "Rain.", Section: "volatile", Order: 1, Enabled: true},
	}); err != nil {
		t.Fatalf("state: %v", err)
	}
	if _, err := store.PutChatLorebook(ctx, src, storage.ChatLorebook{
		Name: "gate", Config: `{"description":"sealed"}`, Enabled: true,
	}); err != nil {
		t.Fatalf("lorebook: %v", err)
	}
	anchor := first.ID
	if _, err := store.CreateImage(ctx, src, storage.ImageRecord{
		TS: 1, Position: 500, AnchorTurnID: &anchor, Status: "ready",
		Origin: "manual", Path: "images/src/1.png", MIME: "image/png",
		Steps: 24, CFG: 6.5, VariantOf: 9,
	}); err != nil {
		t.Fatalf("image: %v", err)
	}

	var copied []int64
	res, err := store.CloneChatBranch(ctx, src, dst, storage.BranchClone{
		Settings: map[string]string{"chat.name": "Branch"},
		Party: []storage.PartyMember{
			{ID: 0, Persona: 1}, {ID: 1, Persona: 2},
		},
		State: []storage.ChatStateRecord{
			{Name: "scene", Text: "Rain.", Section: "volatile", Order: 1, Enabled: true},
		},
		Turns: []storage.ChatTurn{first, second},
		Images: []storage.ImageRecord{{
			TS: 1, Position: 500, AnchorTurnID: &anchor, Status: "ready",
			Origin: "manual", Path: "images/src/1.png", MIME: "image/png",
			Steps: 24, CFG: 6.5, VariantOf: 9,
		}},
	}, func(id int64, _ storage.ImageRecord) (string, error) {
		copied = append(copied, id)
		return "images/" + strconv.FormatInt(dst, 10) + "/" + strconv.FormatInt(id, 10) + ".png", nil
	})
	if err != nil {
		t.Fatalf("CloneChatBranch: %v", err)
	}
	if len(res.Turns) != 2 || res.Turns[0].Text != "one" || res.Turns[1].Text != "two" {
		t.Fatalf("cloned turns = %+v", res.Turns)
	}

	settings, err := store.GetUniverseSettings(ctx, dst)
	if err != nil || settings["chat.name"] != "Branch" || settings["universe.name"] != "" {
		t.Fatalf("cloned settings = %+v, err=%v", settings, err)
	}
	party, err := store.ListPartyMembers(ctx, dst)
	if err != nil || len(party) != 2 {
		t.Fatalf("cloned party = %+v, err=%v", party, err)
	}
	state, err := store.ListChatState(ctx, dst)
	if err != nil || len(state) != 1 || state[0].Name != "scene" {
		t.Fatalf("cloned state = %+v, err=%v", state, err)
	}
	turns, err := store.ListChatTurns(ctx, dst)
	if err != nil || len(turns) != 2 {
		t.Fatalf("cloned turns = %+v, err=%v", turns, err)
	}
	if turns[1].Meta.ReplyToTurnID != turns[0].ID || turns[1].Meta.AnchorTurnID != turns[0].ID {
		t.Fatalf("cloned meta not remapped: %+v (first id %d)", turns[1].Meta, turns[0].ID)
	}
	book, err := store.ListChatLorebook(ctx, dst)
	if err != nil || len(book) != 1 || book[0].Name != "gate" || !book[0].Enabled {
		t.Fatalf("cloned lorebook = %+v, err=%v", book, err)
	}
	images, err := store.ListImages(ctx, dst, nil)
	if err != nil || len(images) != 1 {
		t.Fatalf("cloned images = %+v, err=%v", images, err)
	}
	if images[0].AnchorTurnID == nil || *images[0].AnchorTurnID != turns[0].ID {
		t.Fatalf("cloned image anchor = %+v", images[0])
	}
	if images[0].Path == "" || len(copied) != 1 || copied[0] != images[0].ID {
		t.Fatalf("cloned image path/copy = %+v copied=%v", images[0], copied)
	}
	// Variant overrides travel with a branched image.
	if images[0].Steps != 24 || images[0].CFG != 6.5 || images[0].VariantOf != 9 {
		t.Fatalf("cloned image overrides = %+v", images[0])
	}
}

// TestCloneChatBranchRollsBack pins that any asset-copy error rolls the
// whole destination transaction back (no settings, rows, or lorebook).
func TestCloneChatBranchRollsBack(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	src, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat src: %v", err)
	}
	dst, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat dst: %v", err)
	}
	member := int64(0)
	turn, err := store.AppendChatTurnMeta(ctx, src, "user", &member, "one", "", "", storage.TurnMeta{})
	if err != nil {
		t.Fatalf("turn: %v", err)
	}
	anchor := turn.ID
	if _, err := store.PutChatLorebook(ctx, src, storage.ChatLorebook{
		Name: "gate", Config: `{"description":"sealed"}`, Enabled: true,
	}); err != nil {
		t.Fatalf("lorebook: %v", err)
	}

	_, err = store.CloneChatBranch(ctx, src, dst, storage.BranchClone{
		Settings: map[string]string{"chat.name": "Broken"},
		Party:    []storage.PartyMember{{ID: 0, Persona: 1}},
		State: []storage.ChatStateRecord{
			{Name: "scene", Text: "Rain.", Section: "volatile", Order: 1, Enabled: true},
		},
		Turns: []storage.ChatTurn{turn},
		Images: []storage.ImageRecord{{
			TS: 1, Position: 500, AnchorTurnID: &anchor, Status: "ready",
			Origin: "manual", Path: "images/src/1.png", MIME: "image/png",
			Steps: 24, CFG: 6.5, VariantOf: 9,
		}},
	}, func(int64, storage.ImageRecord) (string, error) {
		return "", errors.New("asset copy failed")
	})
	if err == nil {
		t.Fatal("expected the clone to fail")
	}

	settings, _ := store.GetUniverseSettings(ctx, dst)
	if len(settings) != 0 {
		t.Fatalf("settings survived rollback: %+v", settings)
	}
	party, _ := store.ListPartyMembers(ctx, dst)
	if len(party) != 0 {
		t.Fatalf("party survived rollback: %+v", party)
	}
	state, _ := store.ListChatState(ctx, dst)
	if len(state) != 0 {
		t.Fatalf("state survived rollback: %+v", state)
	}
	turns, _ := store.ListChatTurns(ctx, dst)
	if len(turns) != 0 {
		t.Fatalf("turns survived rollback: %+v", turns)
	}
	book, _ := store.ListChatLorebook(ctx, dst)
	if len(book) != 0 {
		t.Fatalf("lorebook survived rollback: %+v", book)
	}
	images, _ := store.ListImages(ctx, dst, nil)
	if len(images) != 0 {
		t.Fatalf("images survived rollback: %+v", images)
	}
}
