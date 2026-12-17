package space_test

import (
	"context"
	"os"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/space"
)

func TestSpacePartyWiringAndChatHooks(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp, release, err := m.BeginUse(ctx, "acct-party")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()
	if sp.Party == nil {
		t.Fatal("space did not expose Party manager")
	}

	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Party Space"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	initial, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get after chat create: %v", err)
	}
	if initial.Revision != 1 || initial.Order != "roster" || initial.ResponseMode != "individual" ||
		initial.UniverseReaction != "off" || len(initial.Members) != 0 {
		t.Fatalf("initial party = %+v", initial)
	}

	// Party chat settings keys are registered in the single chat settings
	// registry; invalid types/unknown keys still reject.
	settings, err := sp.Chat.PatchSettings(ctx, created.ID, 1, map[string]any{
		"party.enabled":                  true,
		"party.response_connection_id":   "",
		"party.generation_connection_id": "",
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings party keys: %v", err)
	}
	if settings.Values["party.enabled"] != true {
		t.Fatalf("party.enabled = %#v", settings.Values["party.enabled"])
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"party.enabled": "yes",
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad party.enabled err = %v, want validation", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"party.unknown_key": true,
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown party key err = %v, want validation", err)
	}

	updated, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: initial.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members:          []party.MemberInput{{Name: "Mira", TriggerMode: "normal"}},
		Order:            "roster",
		ResponseMode:     "individual",
		UniverseReaction: "off",
	})
	if err != nil {
		t.Fatalf("Party.Put: %v", err)
	}
	if updated.Revision != 2 || len(updated.Members) != 1 || updated.Members[0].ID != "1" {
		t.Fatalf("updated party = %+v", updated)
	}

	// Chat branch clones party state through the CloneChat hook.
	row, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"})
	if err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	branch, err := sp.Chat.Branch(ctx, created.ID, row.ID, "Party Branch")
	if err != nil {
		t.Fatalf("Branch: %v", err)
	}
	branchParty, err := sp.Party.Get(ctx, branch.ID)
	if err != nil {
		t.Fatalf("branch Party.Get: %v", err)
	}
	if branchParty.Revision != updated.Revision || len(branchParty.Members) != 1 ||
		branchParty.Members[0].ID != "1" || branchParty.User.Name != "Knace" {
		t.Fatalf("branch party = %+v, want clone of %+v", branchParty, updated)
	}
	branchUpdated, err := sp.Party.Put(ctx, branch.ID, party.PutInput{
		ExpectedRevision: branchParty.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{
			{ID: "1", Name: "Mira", TriggerMode: "normal"},
			{Name: "Jax", TriggerMode: "normal"},
		},
		Order:            "roster",
		ResponseMode:     "individual",
		UniverseReaction: "off",
	})
	if err != nil {
		t.Fatalf("branch Party.Put: %v", err)
	}
	if len(branchUpdated.Members) != 2 || branchUpdated.Members[1].ID != "2" {
		t.Fatalf("branch new member = %+v, want allocated id 2", branchUpdated.Members)
	}
	sourceAfter, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("source Party.Get: %v", err)
	}
	if sourceAfter.Revision != updated.Revision || len(sourceAfter.Members) != 1 {
		t.Fatalf("source party changed by branch: %+v", sourceAfter)
	}
}

func chatDirFileNames(t *testing.T, dataDir, accountID string) []string {
	t.Helper()
	entries, err := os.ReadDir(space.ChatDir(dataDir, accountID))
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("ReadDir(chat dir): %v", err)
	}
	out := make([]string, 0, len(entries))
	for _, entry := range entries {
		out = append(out, entry.Name())
	}
	return out
}

func sameStringList(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestSpacePartyHookErrors(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })
	const accountID = "acct-party-hooks"
	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	// Malformed chat ids fail validation before the ChatExists hook and never
	// create chat files.
	for _, chatID := range []string{"bad/id", ".."} {
		if _, err := sp.Party.Get(ctx, chatID); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Get(%q) = %v, want validation", chatID, err)
		}
		if _, err := sp.Party.Put(ctx, chatID, party.PutInput{Order: "roster"}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Put(%q) = %v, want validation", chatID, err)
		}
	}

	// Unregistered chat ids fail with typed not_found through the ChatExists
	// hook without creating chat data files.
	const missingChatID = "unregistered-chat"
	if _, err := sp.Party.Get(ctx, missingChatID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get(unregistered) = %v, want not_found", err)
	}
	if _, err := sp.Party.Put(ctx, missingChatID, party.PutInput{Order: "roster"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Put(unregistered) = %v, want not_found", err)
	}
	missingPath, err := sp.Chats.Path(missingChatID)
	if err != nil {
		t.Fatalf("Chats.Path: %v", err)
	}
	if fileExists(missingPath) {
		t.Fatalf("unregistered chat lookup created %s", missingPath)
	}

	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Party Hooks"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	initial, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	filesBefore := chatDirFileNames(t, dataDir, accountID)

	// Unknown member character id rejects with validation and leaves party state
	// and chat files untouched.
	_, err = sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: initial.Revision,
		User:             party.UserInput{Name: "Player"},
		Members:          []party.MemberInput{{Name: "Ghost", CharacterID: "missing-character", TriggerMode: "normal"}},
		Order:            "roster",
		ResponseMode:     "individual",
		UniverseReaction: "off",
	})
	if apperr.Is(err, apperr.CodeValidation) {
		ae, _ := apperr.From(err)
		detail, _ := ae.Details["detail"].(string)
		if ae.Message != "invalid party roster" || detail != "character not found: missing-character" {
			t.Fatalf("unknown character error = %+v", ae)
		}
	} else {
		t.Fatalf("Put unknown character = %v, want validation", err)
	}
	if after, err := sp.Party.Get(ctx, created.ID); err != nil || after.Revision != initial.Revision || len(after.Members) != 0 {
		t.Fatalf("party after unknown character = %+v, %v", after, err)
	}
	if filesAfter := chatDirFileNames(t, dataDir, accountID); !sameStringList(filesBefore, filesAfter) {
		t.Fatalf("unknown character changed chat files: before=%v after=%v", filesBefore, filesAfter)
	}

	// Unknown member connection id rejects with validation and also leaves party
	// state and chat files untouched.
	_, err = sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: initial.Revision,
		User:             party.UserInput{Name: "Player"},
		Members:          []party.MemberInput{{Name: "Mira", ConnectionID: "missing-connection", TriggerMode: "normal"}},
		Order:            "roster",
		ResponseMode:     "individual",
		UniverseReaction: "off",
	})
	if apperr.Is(err, apperr.CodeValidation) {
		ae, _ := apperr.From(err)
		detail, _ := ae.Details["detail"].(string)
		if ae.Message != "invalid party roster" || detail != "connection not found: missing-connection" {
			t.Fatalf("unknown connection error = %+v", ae)
		}
	} else {
		t.Fatalf("Put unknown connection = %v, want validation", err)
	}
	if after, err := sp.Party.Get(ctx, created.ID); err != nil || after.Revision != initial.Revision || len(after.Members) != 0 {
		t.Fatalf("party after unknown connection = %+v, %v", after, err)
	}
	if filesAfter := chatDirFileNames(t, dataDir, accountID); !sameStringList(filesBefore, filesAfter) {
		t.Fatalf("unknown connection changed chat files: before=%v after=%v", filesBefore, filesAfter)
	}
}
