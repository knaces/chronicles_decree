package chat_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// newBranchStack builds a chat stack with the lorebook manager wired so
// branching can copy the chat book.
func newBranchStack(t *testing.T) (*chat.Manager, *storage.Manager, *lorebookmgr.Manager, int64) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	root := filepath.Join(t.TempDir(), "templates", "universe")
	if err := writeCard(root, "CYOA", cardJSON); err != nil {
		t.Fatalf("write card: %v", err)
	}
	universes := universe.New(root)
	if err := universes.Load(); err != nil {
		t.Fatalf("universe load: %v", err)
	}
	apis := api.New(store)
	scrollEngine := scroll.New(store, universes, apis, user.New(store), promptbook.New(store), character.New(store))
	lorebookMgr := lorebookmgr.New(store, universes)
	scrollEngine.SetLorebooks(lorebookMgr)
	m := chat.New(store, universes, apis, scrollEngine)
	m.SetLorebookDeps(lorebookMgr)
	t.Cleanup(func() { m.Close(context.Background()) })
	info, err := m.CreateSession(context.Background(), chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	return m, store, lorebookMgr, info.ID
}

// TestCreateSessionName pins the default chat title (scenario, else
// universe) and rename support.
func TestCreateSessionName(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newBranchStack(t)
	ctx := context.Background()

	info, err := m.SessionInfo(ctx, chatID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	if info.Name != "CYOA" {
		t.Fatalf("default name = %q", info.Name)
	}
	name := "Tavern night"
	updated, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Name: &name})
	if err != nil {
		t.Fatalf("rename: %v", err)
	}
	if updated.Name != name {
		t.Fatalf("renamed = %q", updated.Name)
	}
	empty := " "
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Name: &empty}); err == nil {
		t.Fatal("empty name should fail")
	}
}

// TestBranchSession pins the copy: turns through the branch point,
// settings/state/party/lorebook, images, and metadata id remapping.
func TestBranchSession(t *testing.T) {
	t.Parallel()
	m, store, lorebookMgr, chatID := newBranchStack(t)
	ctx := context.Background()

	userMember := int64(0)
	turns := make([]storage.ChatTurn, 4)
	for i := 0; i < 4; i++ {
		turn, err := m.AppendTurn(ctx, chatID, "user", &userMember, "turn "+string(rune('a'+i)))
		if err != nil {
			t.Fatalf("AppendTurn: %v", err)
		}
		turns[i] = turn
	}
	// Give the last turn metadata that references the first turn.
	meta := storage.TurnMeta{ReplyToTurnID: turns[0].ID, AnchorTurnID: turns[0].ID, GroupID: "g1", Slot: "main"}
	if err := store.SetChatTurnMeta(ctx, chatID, turns[2].ID, meta); err != nil {
		t.Fatalf("SetChatTurnMeta: %v", err)
	}

	if _, err := m.PutState(ctx, chatID, []chat.StateEntry{
		{Name: "scene", Text: "Rain over the harbor."},
	}); err != nil {
		t.Fatalf("PutState: %v", err)
	}
	if err := m.PutPartyMember(ctx, chatID, storage.PartyMember{ID: 1, Persona: 1}); err != nil {
		t.Fatalf("PutPartyMember: %v", err)
	}
	target := lorebookmgr.Target{Type: lorebookmgr.TypeChat, ID: "1"}
	if _, err := lorebookMgr.CreateEntry(ctx, target, "gate", lorebooks.Spec{
		Description: "The gate is sealed.",
		Keyword:     &lorebooks.Keyword{List: []string{"gate"}},
	}); err != nil {
		t.Fatalf("CreateEntry: %v", err)
	}

	// Two images: one anchored inside the branch, one after it.
	imagesDir := filepath.Join(store.DataDir(), "images", strconv.FormatInt(chatID, 10))
	if err := os.MkdirAll(imagesDir, 0o755); err != nil {
		t.Fatalf("images dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(imagesDir, "1.png"), []byte("png"), 0o644); err != nil {
		t.Fatalf("image file: %v", err)
	}
	early := turns[1].ID
	late := turns[3].ID
	if _, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		TS: 1, Position: 500, AnchorTurnID: &early, Status: "ready",
		Origin: "manual", Path: "images/" + strconv.FormatInt(chatID, 10) + "/1.png", MIME: "image/png",
	}); err != nil {
		t.Fatalf("CreateImage early: %v", err)
	}
	if _, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		TS: 2, Position: 9000, AnchorTurnID: &late, Status: "ready",
		Origin: "manual", Path: "images/" + strconv.FormatInt(chatID, 10) + "/1.png", MIME: "image/png",
	}); err != nil {
		t.Fatalf("CreateImage late: %v", err)
	}

	info, err := m.BranchSession(ctx, chatID, chat.BranchSessionOpts{
		TurnID: turns[2].ID, Name: "Branch A",
	})
	if err != nil {
		t.Fatalf("BranchSession: %v", err)
	}
	if info.ID == chatID {
		t.Fatal("branch reused the source chat")
	}
	if info.Name != "Branch A" || info.BranchOf != chatID || info.BranchTurn != turns[2].ID {
		t.Fatalf("branch info = %+v", info)
	}

	branchTurns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("branch turns: %v", err)
	}
	if len(branchTurns) != 3 {
		t.Fatalf("branch turns = %d, want 3", len(branchTurns))
	}
	if branchTurns[0].Text != "turn a" || branchTurns[2].Text != "turn c" {
		t.Fatalf("branch texts = %+v", branchTurns)
	}

	// Meta ids are remapped to the branch's own turn ids.
	branchMeta := branchTurns[2].Meta
	if branchMeta.ReplyToTurnID != branchTurns[0].ID || branchMeta.AnchorTurnID != branchTurns[0].ID {
		t.Fatalf("meta remap = %+v (first id %d)", branchMeta, branchTurns[0].ID)
	}
	if branchMeta.GroupID != "g1" || branchMeta.Slot != "main" {
		t.Fatalf("meta provenance lost: %+v", branchMeta)
	}

	// Settings, state notes, party, the chat book, and only the image
	// anchored within the branch travel.
	if branchInfo, err := m.SessionInfo(ctx, info.ID); err != nil {
		t.Fatalf("branch SessionInfo: %v", err)
	} else if branchInfo.UniverseName != "CYOA" {
		t.Fatalf("branch universe = %q", branchInfo.UniverseName)
	}
	branchImages, err := m.ListImages(ctx, info.ID, nil)
	if err != nil || len(branchImages) != 1 {
		t.Fatalf("branch images = %+v, err=%v", branchImages, err)
	}
	if abs, _, err := m.ImageAssetPath(ctx, info.ID, branchImages[0].ID); err != nil {
		t.Fatalf("branch image asset: %v", err)
	} else if _, err := os.Stat(abs); err != nil {
		t.Fatalf("branch image file missing: %v", err)
	}
	state, err := m.ListState(ctx, info.ID)
	if err != nil || len(state) != 1 || state[0].Name != "scene" {
		t.Fatalf("branch state = %+v, err=%v", state, err)
	}
	party, err := m.ListParty(ctx, info.ID)
	if err != nil || len(party) != 2 {
		t.Fatalf("branch party = %+v, err=%v", party, err)
	}
	book, err := lorebookMgr.Book(ctx, lorebookmgr.Target{Type: lorebookmgr.TypeChat, ID: strconv.FormatInt(info.ID, 10)})
	if err != nil || book.Entries["gate"].Description != "The gate is sealed." {
		t.Fatalf("branch lorebook = %+v, err=%v", book, err)
	}

	// The source chat is untouched.
	sourceTurns, _ := store.ListChatTurns(ctx, chatID)
	if len(sourceTurns) != 4 {
		t.Fatalf("source turns = %d", len(sourceTurns))
	}
	list, err := m.ListSessions(ctx)
	if err != nil || len(list) != 2 {
		t.Fatalf("sessions = %+v, err=%v", list, err)
	}
}

// TestBranchSkipsMissingImageAsset pins that a branch still succeeds when a
// source image file is gone; that image row is simply dropped.
func TestBranchSkipsMissingImageAsset(t *testing.T) {
	t.Parallel()
	m, store, _, chatID := newBranchStack(t)
	ctx := context.Background()
	member := int64(0)
	turn, err := m.AppendTurn(ctx, chatID, "user", &member, "hello")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	anchor := turn.ID
	if _, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		TS: 1, Position: 500, AnchorTurnID: &anchor, Status: "ready", Origin: "manual",
		Path: "images/" + strconv.FormatInt(chatID, 10) + "/missing.png", MIME: "image/png",
	}); err != nil {
		t.Fatalf("CreateImage: %v", err)
	}

	info, err := m.BranchSession(ctx, chatID, chat.BranchSessionOpts{TurnID: turn.ID})
	if err != nil {
		t.Fatalf("BranchSession: %v", err)
	}
	images, err := m.ListImages(ctx, info.ID, nil)
	if err != nil || len(images) != 0 {
		t.Fatalf("branch images = %+v, err=%v", images, err)
	}
}

// TestBranchFailureRemovesDestination pins compensating cleanup: a failure
// after the clone (scroll link) deletes the destination chat and its assets.
func TestBranchFailureRemovesDestination(t *testing.T) {
	t.Parallel()
	m, fs, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	member := int64(0)
	turn, err := m.AppendTurn(ctx, info.ID, "user", &member, "hello")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	imagesDir := filepath.Join(store.DataDir(), "images", strconv.FormatInt(info.ID, 10))
	if err := os.MkdirAll(imagesDir, 0o755); err != nil {
		t.Fatalf("images dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(imagesDir, "1.png"), []byte("png"), 0o644); err != nil {
		t.Fatalf("image file: %v", err)
	}
	anchor := turn.ID
	if _, err := store.CreateImage(ctx, info.ID, storage.ImageRecord{
		TS: 1, Position: 500, AnchorTurnID: &anchor, Status: "ready", Origin: "manual",
		Path: "images/" + strconv.FormatInt(info.ID, 10) + "/1.png", MIME: "image/png",
	}); err != nil {
		t.Fatalf("CreateImage: %v", err)
	}

	fs.openErr = errors.New("scroll unavailable")
	if _, err := m.BranchSession(ctx, info.ID, chat.BranchSessionOpts{TurnID: turn.ID}); err == nil {
		t.Fatal("expected the branch to fail")
	}
	sessions, err := m.ListSessions(ctx)
	if err != nil || len(sessions) != 1 {
		t.Fatalf("sessions after failed branch = %+v, err=%v", sessions, err)
	}
	entries, err := os.ReadDir(filepath.Join(store.DataDir(), "images"))
	if err != nil {
		t.Fatalf("read images root: %v", err)
	}
	for _, entry := range entries {
		if entry.Name() != strconv.FormatInt(info.ID, 10) {
			t.Fatalf("destination assets survived cleanup: %s", entry.Name())
		}
	}
}

// TestBranchDefaultsAndValidation pins the default name and bad turn ids.
func TestBranchDefaultsAndValidation(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newBranchStack(t)
	ctx := context.Background()
	userMember := int64(0)
	turn, err := m.AppendTurn(ctx, chatID, "user", &userMember, "hello")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}

	info, err := m.BranchSession(ctx, chatID, chat.BranchSessionOpts{TurnID: turn.ID})
	if err != nil {
		t.Fatalf("branch: %v", err)
	}
	if info.Name != "CYOA · branch" {
		t.Fatalf("default branch name = %q", info.Name)
	}
	if _, err := m.BranchSession(ctx, chatID, chat.BranchSessionOpts{TurnID: 9999}); err == nil {
		t.Fatal("unknown turn should fail")
	}
	if _, err := m.BranchSession(ctx, chatID, chat.BranchSessionOpts{}); err == nil {
		t.Fatal("missing turn id should fail")
	}
}
