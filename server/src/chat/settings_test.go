package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
)

// TestUpdateSettings pins scenario switching, toggle storage, and the
// SessionInfo view.
func TestUpdateSettings(t *testing.T) {
	t.Parallel()
	m, fs, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	fs.notifies = nil

	scenario := "pokemon"
	updated, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Scenario:         &scenario,
		Instructions:     map[string]bool{"core_rules": false, "always_rules": false},
		PostInstructions: map[string]bool{"format_reminder": false},
		Promptbook:       map[string]bool{"style_guide": false},
		PromptbookRefs:   []string{"style_guide"},
	})
	if err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	if updated.ScenarioName != "pokemon" {
		t.Fatalf("scenario = %q", updated.ScenarioName)
	}
	if updated.Instructions["core_rules"] != false {
		t.Fatalf("instructions = %v", updated.Instructions)
	}
	if _, ok := updated.Instructions["always_rules"]; ok {
		t.Fatalf("required set stored an override: %v", updated.Instructions)
	}
	if updated.PostInstructions["format_reminder"] != false {
		t.Fatalf("post_instructions = %v", updated.PostInstructions)
	}
	if updated.Promptbook["style_guide"] != false {
		t.Fatalf("promptbook = %v", updated.Promptbook)
	}
	if len(updated.PromptbookRefs) != 1 || updated.PromptbookRefs[0] != "style_guide" {
		t.Fatalf("promptbook refs = %v", updated.PromptbookRefs)
	}
	// Settings changes request a full scroll rebuild.
	if len(fs.notifies) != 1 || fs.notifies[0].Kind != "settings" {
		t.Fatalf("notify = %+v, want settings", fs.notifies)
	}

	// Invalid scenario rejected.
	bad := "nope"
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &bad}); err == nil {
		t.Fatal("unknown scenario should fail")
	}

	// Clearing the scenario works.
	empty := ""
	again, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &empty, PromptbookRefs: []string{}})
	if err != nil {
		t.Fatalf("clear scenario: %v", err)
	}
	if again.ScenarioName != "" {
		t.Fatalf("scenario not cleared: %q", again.ScenarioName)
	}
	if len(again.PromptbookRefs) != 0 {
		t.Fatalf("promptbook refs not cleared: %v", again.PromptbookRefs)
	}
}

// TestInvalidateAll pins the cross-chat rebuild hook used by promptbook
// and user-profile writes.
func TestInvalidateAll(t *testing.T) {
	t.Parallel()
	m, fs, _ := newStack(t)
	m.InvalidateAll()
	if len(fs.notifyAll) != 1 {
		t.Fatalf("notifyAll = %+v, want 1", fs.notifyAll)
	}
	if fs.notifyAll[0].Kind != scroll.ChangeSettings {
		t.Fatalf("kind = %q, want settings", fs.notifyAll[0].Kind)
	}
}

// TestUpdateSettingsInvalidConnection pins connection validation.
func TestUpdateSettingsInvalidConnection(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	bad := int64(999)
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{ConnectionID: &bad}); err == nil {
		t.Fatal("unknown connection should fail")
	}
}

// TestUpdateSettingsGreeting pins scenario/greeting selection: switching
// scenario resets to its first greeting, an explicit index is validated,
// and clearing the scenario removes the greeting.
func TestUpdateSettingsGreeting(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	scenario := "pokemon"
	patched, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &scenario})
	if err != nil {
		t.Fatalf("set scenario: %v", err)
	}
	if patched.GreetingIndex == nil || *patched.GreetingIndex != 0 {
		t.Fatalf("greeting after scenario switch = %v, want 0", patched.GreetingIndex)
	}

	two := 2
	patched, err = m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &two})
	if err != nil {
		t.Fatalf("set greeting: %v", err)
	}
	if patched.GreetingIndex == nil || *patched.GreetingIndex != 2 {
		t.Fatalf("greeting = %v, want 2", patched.GreetingIndex)
	}

	bad := 3
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &bad}); err == nil {
		t.Fatal("out-of-range greeting should fail")
	}

	empty := ""
	patched, err = m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &empty})
	if err != nil {
		t.Fatalf("clear scenario: %v", err)
	}
	if patched.GreetingIndex != nil {
		t.Fatalf("greeting after clearing scenario = %v, want nil", patched.GreetingIndex)
	}
}

// TestUpdateSettingsClearsSwipes pins that changing context commits the
// pending variant before invalidating swipe state.
func TestUpdateSettingsClearsSwipes(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &scriptedTransport{replies: []string{"reply one", "reply two"}}
	m.SetReplyDeps(tr, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if err := m.RegenerateTurn(ctx, chatID, turns[len(turns)-1].ID, noopEmit); err != nil {
		t.Fatalf("RegenerateTurn: %v", err)
	}
	draft := draftBySlot(t, m, chatID, "main")
	if draft.Total != 2 {
		t.Fatalf("draft state = %+v", draft)
	}
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	if groups, err := m.ListDraftGroups(ctx, chatID); err != nil || len(groups) > 1 {
		t.Fatalf("drafts after settings change = %+v, %v", groups, err)
	}
	// The selected variant was committed, not dropped.
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[1].Text != "reply two" {
		t.Fatalf("turns after settings change = %+v", turns)
	}
}

// TestGreetingTurnFollowsSelection pins greeting swipes: selecting a
// different scenario greeting rewrites the already-materialized first
// assistant turn.
func TestGreetingTurnFollowsSelection(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	member := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &member, "hello"); err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) < 2 || turns[0].Origin != "greeting" {
		t.Fatalf("greeting turn not marked: %+v", turns)
	}
	loaded, err := m.SessionInfo(ctx, info.ID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	if len(loaded.Greetings) < 2 {
		t.Fatalf("scenario greetings missing: %+v", loaded.Greetings)
	}
	one := 1
	updated, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &one})
	if err != nil {
		t.Fatalf("select greeting: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns after select: %v", err)
	}
	if turns[0].Text != updated.Greetings[1] {
		t.Fatalf("greeting text = %q, want %q", turns[0].Text, updated.Greetings[1])
	}
}
