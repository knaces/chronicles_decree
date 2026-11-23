package chat

import (
	"context"
	"strconv"
	"testing"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
)

// commandStack builds the minimal manager the command tests need (no
// universes/connections: /db and /lastreply only read chat rows).
func commandStack(t *testing.T) (*Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	m := New(store, nil, nil, nil)
	t.Cleanup(func() {
		m.Close(context.Background())
		_ = store.Close()
	})
	return m, store
}

// TestParseReplyCommand pins the key=value grammar: text= is last and
// unescaped, get rejects text, and a write needs an explicit selector.
func TestParseReplyCommand(t *testing.T) {
	t.Parallel()

	cmd, err := parseReplyCommand("/db set turn=12 field=summary text=  a = b  text=c  ")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if cmd.action != "set" || cmd.turn != 12 || cmd.field != "summary" {
		t.Fatalf("cmd = %+v", cmd)
	}
	if cmd.text != "a = b text=c" {
		t.Fatalf("text = %q", cmd.text)
	}

	if _, err := parseReplyCommand("/db get turn=1 field=summary text=x"); err == nil {
		t.Fatal("get with text should fail")
	}
	if _, err := parseReplyCommand("/db set field=summary text=x"); err == nil {
		t.Fatal("set without turn/back should fail")
	}
	if _, err := parseReplyCommand("/db set back=0 field=summary text="); err == nil {
		t.Fatal("empty text should fail")
	}
	if _, err := parseReplyCommand("/db set back=0 field=summary field=summary text=x"); err == nil {
		t.Fatal("duplicate key should fail")
	}
	if _, err := parseReplyCommand("/db set turn=1 bogus=1 field=summary text=x"); err == nil {
		t.Fatal("unknown key should fail")
	}
	if _, err := parseReplyCommand("/lastreply owner=user field=summary text=x"); err == nil {
		t.Fatal("lastreply owner=user should fail")
	}
	if _, err := parseReplyCommand("/lastreply back=0 field=summary text=x"); err == nil {
		t.Fatal("lastreply back should fail")
	}
	if _, err := parseReplyCommand("/db set turn=1 field=bogus text=x"); err == nil {
		t.Fatal("unknown field should fail")
	}
}

// TestExpandReplyCommand pins the command-level id macros.
func TestExpandReplyCommand(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		ctx  action.ReplyContext
		want string
	}{
		{"main", action.ReplyContext{OwnerKind: "universe", TargetKind: "user"}, "universe 0"},
		{"party", action.ReplyContext{OwnerKind: "party", OwnerMember: 3, TargetKind: "universe"}, "3 universe"},
		{"reaction", action.ReplyContext{OwnerKind: "universe", TargetKind: "party", TargetMember: 2}, "universe 2"},
		{"group", action.ReplyContext{OwnerKind: "universe", TargetKind: "party_group", TargetMembers: []int64{2, 3}}, "universe party"},
		{"user", action.ReplyContext{OwnerKind: "user", TargetKind: "universe"}, "0 universe"},
	}
	for _, tc := range cases {
		if got := expandReplyCommand("{{selfid}} {{targetid}}", tc.ctx); got != tc.want {
			t.Fatalf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

// TestDBCommands pins turn-exact selection, owner/target filters, and the
// position-ordered back ordinal.
func TestDBCommands(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, store := commandStack(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	user := int64(0)
	member := int64(2)
	userTurn, err := store.AppendChatTurnOrigin(ctx, chatID, "user", &user, "hello", "", "")
	if err != nil {
		t.Fatalf("append user: %v", err)
	}
	partyTurn, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", &member, "party", "", "party")
	if err != nil {
		t.Fatalf("append party: %v", err)
	}
	mainTurn, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", nil, "main", "", "")
	if err != nil {
		t.Fatalf("append main: %v", err)
	}

	res, err := m.executeReplyCommand(ctx, chatID,
		"/db set turn="+itoa(partyTurn.ID)+" field=summary text=  party   note ", action.ReplyContext{})
	if err != nil {
		t.Fatalf("set turn: %v", err)
	}
	if res.TurnID != partyTurn.ID {
		t.Fatalf("set turn id = %d", res.TurnID)
	}
	if got, err := m.executeReplyCommand(ctx, chatID,
		"/db get turn="+itoa(partyTurn.ID)+" field=summary", action.ReplyContext{}); err != nil {
		t.Fatalf("get turn: %v", err)
	} else if got.Value != "party note" {
		t.Fatalf("summary = %q", got.Value)
	}

	// Filters: newest party row by position.
	if got, err := m.executeReplyCommand(ctx, chatID,
		"/db get owner=party target=universe field=summary", action.ReplyContext{}); err != nil {
		t.Fatalf("owner filter: %v", err)
	} else if got.TurnID != partyTurn.ID {
		t.Fatalf("owner filter turn = %d, want %d", got.TurnID, partyTurn.ID)
	}
	// role/origin filters do not select on their own for a write.
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/db set role=assistant field=summary text=x", action.ReplyContext{}); err == nil {
		t.Fatal("write without a position should fail")
	}
	// back=0 is the newest matching row (main turn).
	if got, err := m.executeReplyCommand(ctx, chatID,
		"/db set back=0 field=summary text=newest", action.ReplyContext{}); err != nil {
		t.Fatalf("set back: %v", err)
	} else if got.TurnID != mainTurn.ID {
		t.Fatalf("back=0 turn = %d, want %d", got.TurnID, mainTurn.ID)
	}
	// Position, not timestamp: move the user turn to the bottom.
	if err := store.MoveChatTurn(ctx, chatID, userTurn.ID, 0); err != nil {
		t.Fatalf("move: %v", err)
	}
	if got, err := m.executeReplyCommand(ctx, chatID,
		"/db set back=0 field=summary text=moved", action.ReplyContext{}); err != nil {
		t.Fatalf("set back after move: %v", err)
	} else if got.TurnID != userTurn.ID {
		t.Fatalf("back=0 after move = %d, want %d", got.TurnID, userTurn.ID)
	}
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/db get back=9 field=summary", action.ReplyContext{}); err == nil {
		t.Fatal("out-of-range back should fail")
	}
}

// TestLastReplyResolution pins pending draft -> committed fallback, plus the
// held summary for a placeholder that has no variant yet.
func TestLastReplyResolution(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, store := commandStack(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	user := int64(0)
	userTurn, err := store.AppendChatTurnOrigin(ctx, chatID, "user", &user, "hello", "", "")
	if err != nil {
		t.Fatalf("append user: %v", err)
	}
	committed, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", nil, "old reply", "", "")
	if err != nil {
		t.Fatalf("append reply: %v", err)
	}

	// No draft: the current-reply context holds the summary and the next
	// create applies it.
	groupID := "g-test"
	// A user-owned context is not a generated reply.
	userCtx := action.ReplyContext{GroupID: groupID, OwnerKind: "user", TargetKind: "universe"}
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply field=summary text=x", userCtx); err == nil {
		t.Fatal("default user owner should be rejected")
	}
	replyCtx := action.ReplyContext{
		GroupID: groupID, OwnerKind: "universe", TargetKind: "user",
	}
	if err := m.CreateTurnGroup(ctx, chatID, groupID, userTurn.ID, "generating"); err != nil {
		t.Fatalf("group: %v", err)
	}
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply field=summary text=held summary", replyCtx); err != nil {
		t.Fatalf("lastreply held: %v", err)
	}
	key := draftKeyFor(groupID, "main")
	draft, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: key, GroupID: groupID, Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user",
		Position: 1000, AnchorTurnID: userTurn.ID,
		Variants: []string{"new reply"}, Index: 0, Dirty: true,
	})
	if err != nil {
		t.Fatalf("draft: %v", err)
	}
	m.draftMu.Lock()
	held := m.drafts[chatID][draft.DraftKey].variants[0].Summary
	m.draftMu.Unlock()
	if held != "held summary" {
		t.Fatalf("held summary = %q", held)
	}

	// A second write targets the live draft.
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply field=summary text=live summary", replyCtx); err != nil {
		t.Fatalf("lastreply live: %v", err)
	}
	m.draftMu.Lock()
	live := m.drafts[chatID][draft.DraftKey].variants[0].Summary
	m.draftMu.Unlock()
	if live != "live summary" {
		t.Fatalf("live summary = %q", live)
	}

	// Drop the draft group; the committed fallback is the newest row for
	// the same owner/target.
	if err := m.store.DeleteTurnGroup(ctx, chatID, groupID); err != nil {
		t.Fatalf("delete group: %v", err)
	}
	m.clearDraftState(chatID)
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply field=summary text=committed summary", replyCtx); err != nil {
		t.Fatalf("lastreply committed: %v", err)
	}
	turn, err := m.store.ChatTurnByID(ctx, chatID, committed.ID)
	if err != nil {
		t.Fatalf("read turn: %v", err)
	}
	if turn.Summary == nil || *turn.Summary != "committed summary" {
		t.Fatalf("committed summary = %v", turn.Summary)
	}
}

// TestLastReplyAmbiguousPartyPending pins the numeric-owner requirement.
func TestLastReplyAmbiguousPartyPending(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, store := commandStack(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	groupID := "g-amb"
	if err := m.CreateTurnGroup(ctx, chatID, groupID, 0, "generating"); err != nil {
		t.Fatalf("group: %v", err)
	}
	for _, member := range []int64{1, 2} {
		if _, err := m.CreateDraft(ctx, chatID, DraftState{
			DraftKey: draftKeyFor(groupID, "party:"+itoa(member)), GroupID: groupID, Slot: "party:" + itoa(member),
			Kind: "party", OwnerKind: "party", OwnerMember: member, TargetKind: "universe",
			Variants: []string{"line"}, Index: 0, Dirty: true, Position: float64(member) * 1000,
		}); err != nil {
			t.Fatalf("draft %d: %v", member, err)
		}
	}
	replyCtx := action.ReplyContext{GroupID: groupID, OwnerKind: "party", OwnerMember: 1, TargetKind: "universe"}
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply owner=party field=summary text=x", replyCtx); err == nil {
		t.Fatal("several pending members should be ambiguous")
	}
	if got, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply owner=2 field=summary text=member two", replyCtx); err != nil {
		t.Fatalf("numeric owner: %v", err)
	} else if got.DraftKey != draftKeyFor(groupID, "party:2") {
		t.Fatalf("draft key = %q", got.DraftKey)
	}
}

// TestLastReplyOwnerUniverseDefaultsMain pins the explicit-owner ambiguity
// rule: owner=universe selects the main reply unless a reaction target is
// given, even when the command runs in the reaction's context.
func TestLastReplyOwnerUniverseDefaultsMain(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, store := commandStack(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	groupID := "g-universe"
	if err := m.CreateTurnGroup(ctx, chatID, groupID, 0, "generating"); err != nil {
		t.Fatalf("group: %v", err)
	}
	mainKey := draftKeyFor(groupID, "main")
	if _, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: mainKey, GroupID: groupID, Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user", Variants: []string{"main"}, Index: 0, Dirty: true,
	}); err != nil {
		t.Fatalf("main draft: %v", err)
	}
	reactionKey := draftKeyFor(groupID, "universe:1")
	if _, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: reactionKey, GroupID: groupID, Slot: "universe:1", Kind: "universe_reaction",
		OwnerKind: "universe", TargetKind: "party", TargetMember: 2,
		Variants: []string{"reaction"}, Index: 0, Dirty: true, Position: 5000,
	}); err != nil {
		t.Fatalf("reaction draft: %v", err)
	}
	// The command runs while the reaction is the current reply.
	replyCtx := action.ReplyContext{GroupID: groupID, OwnerKind: "universe", TargetKind: "party", TargetMember: 2}
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply owner=universe field=summary text=main summary", replyCtx); err != nil {
		t.Fatalf("lastreply: %v", err)
	}
	m.draftMu.Lock()
	mainSummary := m.drafts[chatID][mainKey].variants[0].Summary
	reactionSummary := m.drafts[chatID][reactionKey].variants[0].Summary
	m.draftMu.Unlock()
	if mainSummary != "main summary" {
		t.Fatalf("main summary = %q", mainSummary)
	}
	if reactionSummary != "" {
		t.Fatalf("reaction summary = %q", reactionSummary)
	}
}

// TestBlockCommandMacrosAndToggle pins <db> gating and command-level macro
// expansion inside the block body.
func TestBlockCommandMacrosAndToggle(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, store := commandStack(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	groupID := "g-block"
	if err := m.CreateTurnGroup(ctx, chatID, groupID, 0, "generating"); err != nil {
		t.Fatalf("group: %v", err)
	}
	key := draftKeyFor(groupID, "main")
	if _, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: key, GroupID: groupID, Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user", Variants: []string{"reply"}, Index: 0, Dirty: true,
	}); err != nil {
		t.Fatalf("draft: %v", err)
	}
	replyCtx := action.ReplyContext{GroupID: groupID, OwnerKind: "universe", TargetKind: "user"}
	blocks := action.Result{Blocks: map[string][]string{
		chatsettings.ActionDB: {"/lastreply field=summary text={{selfid}}"},
	}}
	// Default off: the block is stripped but its command does not run.
	m.runGeneratedCommands(ctx, chatID, nil, "", replyCtx, regex.TargetToUserResponse, blocks, nil)
	if summary(t, m, chatID, key) != "" {
		t.Fatal("<db> ran while the action toggle was off")
	}
	// Enabled: {{selfid}} expands to the owner id before parsing.
	if err := m.store.SetUniverseSetting(ctx, chatID, chatsettings.Actions, `{"db":true}`); err != nil {
		t.Fatalf("enable db: %v", err)
	}
	m.runGeneratedCommands(ctx, chatID, nil, "", replyCtx, regex.TargetToUserResponse, blocks, nil)
	if got := summary(t, m, chatID, key); got != "universe" {
		t.Fatalf("block summary = %q, want universe", got)
	}
}

// TestHeldSummaryIsGroupScoped pins the group key on held /lastreply writes.
func TestHeldSummaryIsGroupScoped(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	m, store := commandStack(t)
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	first := "g-first"
	if err := m.CreateTurnGroup(ctx, chatID, first, 0, "generating"); err != nil {
		t.Fatalf("first group: %v", err)
	}
	// Hold a summary for the first group, then never create its draft.
	firstCtx := action.ReplyContext{GroupID: first, OwnerKind: "universe", TargetKind: "user"}
	if _, err := m.executeReplyCommand(ctx, chatID,
		"/lastreply field=summary text=first group", firstCtx); err != nil {
		t.Fatalf("hold: %v", err)
	}
	second := "g-second"
	if err := m.CreateTurnGroup(ctx, chatID, second, 0, "generating"); err != nil {
		t.Fatalf("second group: %v", err)
	}
	key := draftKeyFor(second, "main")
	if _, err := m.CreateDraft(ctx, chatID, DraftState{
		DraftKey: key, GroupID: second, Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user", Variants: []string{"reply"}, Index: 0, Dirty: true,
	}); err != nil {
		t.Fatalf("draft: %v", err)
	}
	if got := summary(t, m, chatID, key); got != "" {
		t.Fatalf("held summary leaked across groups: %q", got)
	}
}

// summary reads one draft's selected summary.
func summary(t *testing.T, m *Manager, chatID int64, key string) string {
	t.Helper()
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	d := m.drafts[chatID][key]
	if d == nil || len(d.variants) == 0 {
		return ""
	}
	return d.variants[d.index].Summary
}

// itoa keeps test command strings readable.
func itoa(v int64) string {
	return strconv.FormatInt(v, 10)
}
