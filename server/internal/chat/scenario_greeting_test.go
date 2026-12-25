package chat

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestGreetingOfAnEarlierTurnIsSealed(t *testing.T) {
	ctx := context.Background()
	env := newChatEnv(t)
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Night A", "Night B"}})
	created := env.createChat(CreateInput{Name: "Sealed", UniverseID: "u1", Scenario: "night"})
	settings, err := env.mgr.PatchSettings(ctx, created.ID, 1, map[string]any{"greeting_index": 1}, nil)
	if err != nil || env.rows(created.ID)[0].Text != "Night B" {
		t.Fatalf("switch on the last turn = %v", err)
	}
	user := env.appendRow(created.ID, RowInput{Role: "user", Text: "hello"})
	if _, err := env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{"greeting_index": 0}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("switch behind a later turn = %v", err)
	}
	// The authored list can change; the message in the story does not.
	settings, err = env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{"greetings": []any{"Night A", "Rewritten"}}, nil)
	if err != nil {
		t.Fatalf("edit the greeting list: %v", err)
	}
	if rows := env.rows(created.ID); len(rows) != 2 || rows[0].Text != "Night B" {
		t.Fatalf("rows after editing the list = %+v", rows)
	}
	if err := env.mgr.DeleteRow(ctx, created.ID, user.ID, user.Revision); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{"greeting_index": 0}, nil); err != nil {
		t.Fatalf("switch once it is the last turn again: %v", err)
	}
	if got := env.rows(created.ID)[0].Text; got != "Night A" {
		t.Fatalf("greeting = %q", got)
	}
}

func TestScenarioSwitchGreetingSemantics(t *testing.T) {
	ctx := context.Background()
	env := newChatEnv(t)
	env.addUniverse("u1", "Mira",
		UniverseScenario{Name: "night", Greetings: []string{"Night A", "Night B"}},
		UniverseScenario{Name: "day", Greetings: []string{"Day A"}},
		UniverseScenario{Name: "plain"},
	)

	// Empty log: switching scenario replaces the opening greeting row.
	emptyChat := env.createChat(CreateInput{Name: "EmptySwitch", UniverseID: "u1", Scenario: "night"})
	rows := env.rows(emptyChat.ID)
	if len(rows) != 1 || rows[0].Text != "Night A" || rows[0].Origin != "greeting" {
		t.Fatalf("initial greeting rows = %+v", rows)
	}
	initialOpenerID := rows[0].ID
	settings, err := env.mgr.PatchSettings(ctx, emptyChat.ID, 1, map[string]any{"scenario": "day"}, nil)
	if err != nil {
		t.Fatalf("switch scenario on empty log: %v", err)
	}
	if got := settingsStrings(t, settings, "greetings"); len(got) != 1 || got[0] != "Day A" {
		t.Fatalf("resolved greetings = %v, want [Day A]", got)
	}
	if settingsInt(t, settings, "greeting_index") != 0 {
		t.Fatalf("greeting_index = %v, want 0", settings.Values["greeting_index"])
	}
	rows = env.rows(emptyChat.ID)
	if len(rows) != 1 || rows[0].ID != initialOpenerID || rows[0].Text != "Day A" || rows[0].Origin != "greeting" {
		t.Fatalf("rows after empty-log switch = %+v, want same row Day A greeting", rows)
	}
	if rows[0].Author != "Mira" {
		t.Fatalf("greeting author = %q, want Mira", rows[0].Author)
	}

	// Clearing greetings via scenario switch leaves the existing greeting row
	// untouched and resets the snapshot to empty.
	settings, err = env.mgr.PatchSettings(ctx, emptyChat.ID, settings.Revision, map[string]any{"scenario": "plain"}, nil)
	if err != nil {
		t.Fatalf("switch to greeting-less scenario: %v", err)
	}
	if got := settingsStrings(t, settings, "greetings"); len(got) != 0 {
		t.Fatalf("resolved empty greetings = %v", got)
	}
	if settingsInt(t, settings, "greeting_index") != 0 {
		t.Fatalf("greeting_index = %v, want 0", settings.Values["greeting_index"])
	}
	rows = env.rows(emptyChat.ID)
	if len(rows) != 1 || rows[0].Text != "Day A" {
		t.Fatalf("rows after clearing greetings scenario = %+v, want untouched Day A", rows)
	}

	// Empty log without any greeting row: switching to a scenario with
	// greetings creates the opening row.
	noneChat := env.createChat(CreateInput{Name: "NoGreeting", UniverseID: "u1", Scenario: "plain"})
	if got := env.rows(noneChat.ID); len(got) != 0 {
		t.Fatalf("initial no-greeting rows = %+v", got)
	}
	if _, err := env.mgr.PatchSettings(ctx, noneChat.ID, 1, map[string]any{"scenario": "night"}, nil); err != nil {
		t.Fatalf("switch scenario creating opener: %v", err)
	}
	rows = env.rows(noneChat.ID)
	if len(rows) != 1 || rows[0].Origin != "greeting" || rows[0].Meta.Phase != "greeting" ||
		rows[0].Text != "Night A" || rows[0].Author != "Mira" {
		t.Fatalf("created opener row = %+v", rows)
	}

	// Started story: switching appends the selected opener as a new greeting
	// boundary/turn; repeated switches replace the tail greeting, never stack.
	storyChat := env.createChat(CreateInput{Name: "StorySwitch", UniverseID: "u1", Scenario: "night"})
	opener := env.rows(storyChat.ID)[0]
	user := env.appendRow(storyChat.ID, RowInput{Role: "user", Text: "hello"})
	reply := env.appendRow(storyChat.ID, RowInput{Role: "assistant", Text: "hi there", Meta: RowMeta{Phase: "reply"}})
	settings, err = env.mgr.PatchSettings(ctx, storyChat.ID, 1, map[string]any{"scenario": "day"}, nil)
	if err != nil {
		t.Fatalf("switch scenario on started story: %v", err)
	}
	rows = env.rows(storyChat.ID)
	if len(rows) != 4 {
		t.Fatalf("rows after story switch = %d, want 4: %+v", len(rows), rows)
	}
	if rows[0].ID != opener.ID || rows[0].Text != "Night A" {
		t.Fatalf("opening greeting mutated: %+v", rows[0])
	}
	if rows[1].ID != user.ID || rows[2].ID != reply.ID {
		t.Fatalf("story rows mutated: %+v", rows[1:3])
	}
	appended := rows[3]
	if appended.Origin != "greeting" || appended.Role != "assistant" || appended.Meta.Phase != "greeting" ||
		appended.Text != "Day A" || appended.Author != "Mira" || appended.Position <= reply.Position ||
		appended.Parent != "" {
		t.Fatalf("appended boundary greeting = %+v", appended)
	}
	// It is a boundary: a new turn ordinal.
	if appended.TurnOrdinal != 2 {
		t.Fatalf("appended greeting turn ordinal = %d, want 2", appended.TurnOrdinal)
	}

	// Repeated switch (tail is greeting): replace the tail row, never stack.
	settings, err = env.mgr.PatchSettings(ctx, storyChat.ID, settings.Revision, map[string]any{"scenario": "night", "greeting_index": 1}, nil)
	if err != nil {
		t.Fatalf("switch back with greeting_index: %v", err)
	}
	rows = env.rows(storyChat.ID)
	if len(rows) != 4 {
		t.Fatalf("rows after repeated switch = %d, want 4 (no stack): %+v", len(rows), rows)
	}
	if rows[3].ID != appended.ID || rows[3].Text != "Night B" {
		t.Fatalf("tail greeting after repeated switch = %+v, want replaced Night B", rows[3])
	}
	settings, err = env.mgr.PatchSettings(ctx, storyChat.ID, settings.Revision, map[string]any{"scenario": "day"}, nil)
	if err != nil {
		t.Fatalf("second repeated switch: %v", err)
	}
	rows = env.rows(storyChat.ID)
	if len(rows) != 4 || rows[3].ID != appended.ID || rows[3].Text != "Day A" {
		t.Fatalf("rows after third switch = %+v, want same tail row Day A", rows)
	}

	// Stale revision conflict rolls back the greeting row change.
	before := env.rows(storyChat.ID)
	if _, err := env.mgr.PatchSettings(ctx, storyChat.ID, settings.Revision-1, map[string]any{"scenario": "night"}, nil); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale scenario patch err = %v, want conflict", err)
	}
	after := env.rows(storyChat.ID)
	if len(after) != len(before) || after[3].Text != before[3].Text || after[3].Revision != before[3].Revision {
		t.Fatalf("stale conflict mutated greeting row: before=%+v after=%+v", before[3], after[3])
	}

	// Explicit greetings in the same patch override resolved scenario greetings.
	settings, err = env.mgr.GetSettings(ctx, storyChat.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	settings, err = env.mgr.PatchSettings(ctx, storyChat.ID, settings.Revision, map[string]any{
		"scenario":  "night",
		"greetings": []string{"Custom"},
	}, nil)
	if err != nil {
		t.Fatalf("explicit greetings with scenario switch: %v", err)
	}
	if got := settingsStrings(t, settings, "greetings"); len(got) != 1 || got[0] != "Custom" {
		t.Fatalf("explicit greetings = %v, want [Custom]", got)
	}
	rows = env.rows(storyChat.ID)
	if rows[3].Text != "Custom" {
		t.Fatalf("tail greeting after explicit override = %q, want Custom", rows[3].Text)
	}
}

func TestPatchSettingsGreetingLiveAndSelectionGuards(t *testing.T) {
	ctx := context.Background()
	env := newChatEnv(t)
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hello", "Second"}})
	chat := env.createChat(CreateInput{Name: "GuardedGreeting", UniverseID: "u1", Scenario: "night"})
	opener := env.rows(chat.ID)[0]
	env.appendRow(chat.ID, RowInput{
		Role: "assistant", Text: "reply", Meta: RowMeta{Phase: "reply"},
	})

	// Live action blocks greeting-affecting settings patches with 409 naming it.
	if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act1", JobID: "job1", Kind: "reply"}); err != nil {
		t.Fatalf("BeginLiveAction: %v", err)
	}
	_, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"greeting_index": 1}, nil)
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("greeting patch during live action err = %v, want conflict", err)
	}
	ae, _ := apperr.From(err)
	if ae.Details["action_id"] != "act1" || ae.Details["job_id"] != "job1" {
		t.Fatalf("live conflict details = %#v", ae.Details)
	}
	if got := env.chatRowInDB(chat.ID, opener.ID); got.Text != "Hello" || got.Revision != opener.Revision {
		t.Fatalf("live-guarded greeting patch mutated row: %+v", got)
	}
	env.mgr.ReleaseLiveAction(chat.ID, "act1")

	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"greeting_index": 1}, nil)
	if err != nil {
		t.Fatalf("greeting patch: %v", err)
	}
	if got := env.chatRowInDB(chat.ID, opener.ID); got.Text != "Second" {
		t.Fatalf("greeting row after patch = %+v, want Second", got)
	}
	// Non-greeting settings patch remains allowed while a live action runs.
	if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act2", JobID: "job2", Kind: "reply"}); err != nil {
		t.Fatalf("BeginLiveAction 2: %v", err)
	}
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{"actions.toggles.db": false}, nil); err != nil {
		t.Fatalf("non-greeting patch during live action: %v", err)
	}
	env.mgr.ReleaseLiveAction(chat.ID, "act2")
}
