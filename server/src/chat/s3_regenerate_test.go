package chat_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// runRegenerate drives the destructive primitive through its job seam.
func runRegenerate(t *testing.T, m *chat.Manager, chatID, afterID int64, stages ...string) chat.JobView {
	t.Helper()
	mask, _, err := chat.ParseStages(stages)
	if err != nil {
		t.Fatalf("ParseStages: %v", err)
	}
	job, err := m.StartRegenerate(context.Background(), chatID, afterID, mask, "")
	if err != nil {
		t.Fatalf("StartRegenerate: %v", err)
	}
	return waitJob(t, m, chatID, job.ID)
}

func regenerateTurns(t *testing.T, m *chat.Manager, chatID int64) []storage.ChatTurn {
	t.Helper()
	turns, err := m.ListTurns(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	return turns
}

func turnByID(turns []storage.ChatTurn, id int64) (storage.ChatTurn, bool) {
	for _, turn := range turns {
		if turn.ID == id {
			return turn, true
		}
	}
	return storage.ChatTurn{}, false
}

func slotCandidateCount(t *testing.T, m *chat.Manager, chatID int64, slot string) int {
	t.Helper()
	snap, err := m.SyncSnapshot(context.Background(), chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	view, ok := syncSlotByKey(snap.CurrentTurn.Slots, slot)
	if !ok {
		return 0
	}
	return len(view.Candidates)
}

// TestParseStages pins the request parser: omitted vs explicit, and the
// unknown-name validation.
func TestParseStages(t *testing.T) {
	t.Parallel()
	if mask, ok, err := chat.ParseStages(nil); ok || err != nil || len(mask.Names()) != 0 {
		t.Fatalf("nil stages = %+v ok=%v err=%v", mask, ok, err)
	}
	mask, ok, err := chat.ParseStages([]string{"primary", "followup"})
	if err != nil || !ok || !mask.Primary || mask.Party || !mask.Followup {
		t.Fatalf("stages = %+v ok=%v err=%v", mask, ok, err)
	}
	if got := mask.Names(); len(got) != 2 || got[0] != "primary" || got[1] != "followup" {
		t.Fatalf("names = %v", got)
	}
	if _, _, err := chat.ParseStages([]string{"bogus"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown stage err = %v, want ErrValidation", err)
	}
}

// TestF5RegenerateResponse pins R2: the tail after a prompt boundary is deleted
// in one step, the new primary lands at the same position with a new id, its
// variants start at 1/1, and the boundary row is untouched.
func TestF5RegenerateResponse(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply", "second reply", "regenerated reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "first prompt", noopEmit); err != nil {
		t.Fatalf("Reply first: %v", err)
	}
	if err := m.Reply(ctx, chatID, "second prompt", noopEmit); err != nil {
		t.Fatalf("Reply second: %v", err)
	}
	turns := regenerateTurns(t, m, chatID)
	boundary := turnWithText(turns, "second prompt")
	old := turnWithText(turns, "second reply")
	if boundary.ID == 0 || old.ID == 0 {
		t.Fatalf("fixture turns = %v", turnTexts(turns))
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	view := runRegenerate(t, m, chatID, boundary.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	turns = regenerateTurns(t, m, chatID)
	if len(turns) != 4 {
		t.Fatalf("turns = %v, want boundary + new response only in the tail", turnTexts(turns))
	}
	kept, ok := turnByID(turns, boundary.ID)
	if !ok || kept.Text != "second prompt" || kept.Position != boundary.Position {
		t.Fatalf("boundary touched: %+v", kept)
	}
	if _, gone := turnByID(turns, old.ID); gone {
		t.Fatalf("old primary %d survived the delete", old.ID)
	}
	fresh := turnWithText(turns, "regenerated reply")
	if fresh.ID == 0 || fresh.ID == old.ID {
		t.Fatalf("new primary = %+v, want a new id at the old position", fresh)
	}
	if fresh.Position != old.Position {
		t.Fatalf("new position = %v, want %v", fresh.Position, old.Position)
	}
	if n := slotCandidateCount(t, m, chatID, "main"); n != 1 {
		t.Fatalf("variants = %d, want the 1/1 reset", n)
	}

	// Commit -> events: history_delete precedes the close and the new reset.
	events := drainSync(t, sub.Live)
	delAt, closeAt, resetAt := -1, -1, -1
	for i, ev := range events {
		switch ev.Name {
		case "history_delete":
			if delAt < 0 {
				delAt = i
			}
		case "current_turn_closed":
			if closeAt < 0 {
				closeAt = i
			}
		case "current_turn_reset":
			if delAt >= 0 && resetAt < 0 {
				resetAt = i
			}
		}
	}
	if delAt < 0 || closeAt < 0 || resetAt < 0 {
		t.Fatalf("missing delete/close/reset events: %d/%d/%d", delAt, closeAt, resetAt)
	}
	if !(delAt < closeAt && closeAt < resetAt) {
		t.Fatalf("event order delete=%d close=%d reset=%d", delAt, closeAt, resetAt)
	}
}

// TestF5FollowupOnly pins the follow-up entry: only the universe reaction
// re-runs; the primary and the party rows are kept with their ids.
func TestF5FollowupOnly(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()
	m.SetReplyDeps(&queueTransport{replies: []string{"Main one.", "Mira one.", "Universe one.", "Universe two."}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns := regenerateTurns(t, m, chatID)
	primary := turnBySlot(t, m, chatID, "main")
	party := turnBySlot(t, m, chatID, "party:1")
	followup := turnBySlot(t, m, chatID, "universe:1")

	view := runRegenerate(t, m, chatID, party.ID)
	if view.State != chat.JobDone {
		t.Fatalf("job = %+v (turns=%v)", view, turnTexts(turns))
	}
	turns = regenerateTurns(t, m, chatID)
	if kept, ok := turnByID(turns, primary.ID); !ok || kept.Text != primary.Text {
		t.Fatalf("primary changed: %+v", kept)
	}
	if kept, ok := turnByID(turns, party.ID); !ok || kept.Text != party.Text {
		t.Fatalf("party changed: %+v", kept)
	}
	if _, gone := turnByID(turns, followup.ID); gone {
		t.Fatalf("old follow-up %d survived", followup.ID)
	}
	fresh := turnWithText(turns, "Universe two.")
	if fresh.ID == 0 || fresh.ID == followup.ID || fresh.Position != followup.Position {
		t.Fatalf("new follow-up = %+v, want a new id at %v", fresh, followup.Position)
	}
	if len(turns) != 4 {
		t.Fatalf("turns = %v", turnTexts(turns))
	}
}

// TestF20RegenerateTurn pins the whole-turn cascade: the tail is deleted and
// 2a -> 2b -> 2c re-run at the same ordinal positions, each starting at 1/1.
func TestF20RegenerateTurn(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()
	m.SetReplyDeps(&queueTransport{replies: []string{
		"Main one.", "Mira one.", "Universe one.",
		"Main two.", "Mira two.", "Universe two.",
	}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns := regenerateTurns(t, m, chatID)
	boundary := turnWithRole(turns, "user")
	primary := turnBySlot(t, m, chatID, "main")
	party := turnBySlot(t, m, chatID, "party:1")
	followup := turnBySlot(t, m, chatID, "universe:1")

	if view := runRegenerate(t, m, chatID, boundary.ID); view.State != chat.JobDone {
		t.Fatalf("job = %+v (turns=%v)", view, turnTexts(turns))
	}
	turns = regenerateTurns(t, m, chatID)
	if len(turns) != 4 {
		t.Fatalf("turns = %v, want the boundary plus three fresh rows", turnTexts(turns))
	}
	cases := []struct {
		text string
		old  storage.ChatTurn
	}{
		{"Main two.", primary},
		{"Mira two.", party},
		{"Universe two.", followup},
	}
	for _, c := range cases {
		fresh := turnWithText(turns, c.text)
		if fresh.ID == 0 || fresh.ID == c.old.ID {
			t.Fatalf("%q = %+v, want a new id (old %d)", c.text, fresh, c.old.ID)
		}
		if fresh.Position != c.old.Position {
			t.Fatalf("%q position = %v, want %v", c.text, fresh.Position, c.old.Position)
		}
	}
	for _, slot := range []string{"main", "party:1", "universe:1"} {
		if n := slotCandidateCount(t, m, chatID, slot); n != 1 {
			t.Fatalf("%s variants = %d, want 1/1", slot, n)
		}
	}
}

// TestF21RegenerateParty pins R3 via the primary target: the primary row id is
// kept, every party row is regenerated at the same reserved position, the
// follow-up re-runs, and the kept primary's candidates survive.
func TestF21RegenerateParty(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()
	m.SetReplyDeps(&queueTransport{replies: []string{
		"Main one.", "Mira one.", "Universe one.",
		"Mira two.", "Universe two.",
	}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	primary := turnBySlot(t, m, chatID, "main")
	party := turnBySlot(t, m, chatID, "party:1")
	followup := turnBySlot(t, m, chatID, "universe:1")
	keptIDs := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "Alternate primary.")
	if len(keptIDs) != 1 {
		t.Fatalf("seeded candidate ids = %v", keptIDs)
	}

	if view := runRegenerate(t, m, chatID, primary.ID); view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	turns := regenerateTurns(t, m, chatID)
	keptPrimary, ok := turnByID(turns, primary.ID)
	if !ok || keptPrimary.Text != primary.Text || keptPrimary.Position != primary.Position {
		t.Fatalf("primary not kept: %+v", keptPrimary)
	}
	if _, gone := turnByID(turns, party.ID); gone {
		t.Fatalf("party row %d survived the R3 delete", party.ID)
	}
	freshParty := turnWithText(turns, "Mira two.")
	if freshParty.ID == 0 || freshParty.ID == party.ID || freshParty.Position != party.Position {
		t.Fatalf("new party row = %+v, want a new id at %v", freshParty, party.Position)
	}
	freshFollowup := turnWithText(turns, "Universe two.")
	if freshFollowup.ID == 0 || freshFollowup.ID == followup.ID || freshFollowup.Position != followup.Position {
		t.Fatalf("follow-up = %+v, want a re-run at %v", freshFollowup, followup.Position)
	}

	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || len(main.Candidates) != 2 {
		t.Fatalf("kept primary candidates = %+v", main.Candidates)
	}
	if main.Candidates[1].ID != keptIDs[0] {
		t.Fatalf("kept candidate id = %q, want %q", main.Candidates[1].ID, keptIDs[0])
	}
}

// TestF22GenerateReply pins R5: a boundary with no tail generates without a
// delete step, and without a party chain only the primary runs.
func TestF22GenerateReply(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"generated"}}, fakeSecrets{})
	user := int64(0)
	boundary, err := m.AppendTurn(ctx, chatID, "user", &user, "empty tail")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	if view := runRegenerate(t, m, chatID, boundary.ID); view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	turns := regenerateTurns(t, m, chatID)
	if len(turns) != 2 {
		t.Fatalf("turns = %v, want prompt + one primary (no chain configured)", turnTexts(turns))
	}
	if kept, ok := turnByID(turns, boundary.ID); !ok || kept.Text != "empty tail" {
		t.Fatalf("boundary touched: %+v", kept)
	}
	if turns[1].Text != "generated" || turns[1].Meta.Slot != "main" {
		t.Fatalf("generated row = %+v", turns[1])
	}
	for _, ev := range drainSync(t, sub.Live) {
		if ev.Name == "history_delete" {
			t.Fatalf("R5 published history_delete: %+v", ev.Data)
		}
	}
}

// TestF23RegenerateOlder pins the older variant: regenerating an older boundary
// deletes the later turns too and never touches a row before the target.
func TestF23RegenerateOlder(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply", "second reply", "older regenerated"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "first prompt", noopEmit); err != nil {
		t.Fatalf("Reply first: %v", err)
	}
	if err := m.Reply(ctx, chatID, "second prompt", noopEmit); err != nil {
		t.Fatalf("Reply second: %v", err)
	}
	turns := regenerateTurns(t, m, chatID)
	greeting := turnBySlot(t, m, chatID, "greeting")
	first := turnWithText(turns, "first prompt")
	firstReply := turnWithText(turns, "first reply")
	second := turnWithText(turns, "second prompt")
	secondReply := turnWithText(turns, "second reply")

	if view := runRegenerate(t, m, chatID, first.ID); view.State != chat.JobDone {
		t.Fatalf("job = %+v", view)
	}
	turns = regenerateTurns(t, m, chatID)
	if kept, ok := turnByID(turns, greeting.ID); !ok || kept.Text != greeting.Text {
		t.Fatalf("greeting touched: %+v", kept)
	}
	if kept, ok := turnByID(turns, first.ID); !ok || kept.Position != first.Position {
		t.Fatalf("target boundary touched: %+v", kept)
	}
	for _, gone := range []storage.ChatTurn{firstReply, second, secondReply} {
		if _, ok := turnByID(turns, gone.ID); ok {
			t.Fatalf("row %d (%q) survived the older regenerate", gone.ID, gone.Text)
		}
	}
	fresh := turnWithText(turns, "older regenerated")
	if fresh.ID == 0 || fresh.ID == firstReply.ID || fresh.Position != firstReply.Position {
		t.Fatalf("older regenerated row = %+v, want a new id at %v", fresh, firstReply.Position)
	}
}

// TestRegenerateGreetingRefused pins M-19: a greeting is not a generate target.
func TestRegenerateGreetingRefused(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"unused"}}, fakeSecrets{})
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	turns := regenerateTurns(t, m, chatID)
	greeting := turnBySlot(t, m, chatID, "greeting")
	if greeting.ID == 0 {
		t.Fatalf("greeting missing: %v", turnTexts(turns))
	}
	view := runRegenerate(t, m, chatID, greeting.ID)
	if view.State != chat.JobError || view.Code != apperr.CodeValidation {
		t.Fatalf("job = %+v, want a validation refusal", view)
	}
	if after := regenerateTurns(t, m, chatID); len(after) != 1 || after[0].ID != greeting.ID {
		t.Fatalf("refused regenerate changed history: %v", turnTexts(after))
	}
}

// TestRegenerateBusyRefused pins M-21: regenerate never cancels, so a live text
// job refuses the request with ErrBusy.
func TestRegenerateBusyRefused(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "go", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	<-tr.started
	if _, err := m.StartRegenerate(ctx, chatID, 1, chat.StageMask{}, ""); !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("StartRegenerate = %v, want ErrBusy", err)
	}
	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("reply job = %+v", view)
	}
}

// TestRegeneratePartyGenerateMapsR3 pins that /party/generate is the R3 entry:
// one regenerate job, the primary kept, the party block re-run.
func TestRegeneratePartyGenerateMapsR3(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()
	m.SetReplyDeps(&queueTransport{replies: []string{"Main one.", "Mira one.", "Mira two."}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	primary := turnBySlot(t, m, chatID, "main")
	party := turnBySlot(t, m, chatID, "party:1")

	job, err := m.StartParty(ctx, chatID, "")
	if err != nil {
		t.Fatalf("StartParty: %v", err)
	}
	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobDone || view.Kind != chat.JobKindRegenerate {
		t.Fatalf("party job = %+v, want a done regenerate", view)
	}
	turns := regenerateTurns(t, m, chatID)
	if kept, ok := turnByID(turns, primary.ID); !ok || kept.Text != primary.Text {
		t.Fatalf("primary not kept: %+v", kept)
	}
	fresh := turnWithText(turns, "Mira two.")
	if fresh.ID == 0 || fresh.ID == party.ID || fresh.Position != party.Position {
		t.Fatalf("party row = %+v, want a new id at %v", fresh, party.Position)
	}
}
