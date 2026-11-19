package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
)

// queueTransport returns scripted replies in order and records requests.
type queueTransport struct {
	replies []string
	calls   [][]api.Message
	rcs     []api.ResolvedConnection
}

func (q *queueTransport) Stream(_ context.Context, rc api.ResolvedConnection, _ string,
	msgs []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	q.calls = append(q.calls, msgs)
	q.rcs = append(q.rcs, rc)
	reply := ""
	if len(q.replies) > 0 {
		reply = q.replies[0]
		q.replies = q.replies[1:]
	}
	if err := onDelta(api.Delta{Text: reply}); err != nil {
		return "", err
	}
	return reply, nil
}

func strPtr(v string) *string { return &v }
func intPtr(v int) *int       { return &v }

// TestPartyIndividualRound pins individual party generation + the
// universe "user" mode storing a pending prefix.
func TestPartyIndividualRound(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	jax, err := chars.Create(ctx, character.Character{Name: "Jax", Description: character.Entry{Content: "Pilot."}})
	if err != nil {
		t.Fatalf("char Jax: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.AddPartyMember(ctx, chatID, jax.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Jax: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Jax reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	var events []chat.ReplyEvent
	if err := m.Reply(ctx, chatID, "go", func(ev chat.ReplyEvent) error {
		events = append(events, ev)
		return nil
	}); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var partyTurns int
	for _, turn := range turns {
		if turn.Origin == "party" {
			partyTurns++
			if turn.Member == nil || *turn.Member == 0 {
				t.Fatalf("party turn missing member: %+v", turn)
			}
			if turn.Meta.OwnerKind != "party" || turn.Meta.OwnerMember != *turn.Member ||
				turn.Meta.TargetKind != "universe" {
				t.Fatalf("party metadata = %+v", turn.Meta)
			}
		}
	}
	if partyTurns != 2 {
		t.Fatalf("party turns = %d, want 2 (turns=%+v)", partyTurns, turns)
	}
	var doneMembers []int64
	for _, ev := range events {
		if ev.Kind == chat.ReplyEventPartyDone {
			doneMembers = append(doneMembers, ev.Member)
		}
	}
	if len(doneMembers) != 2 {
		t.Fatalf("party done events = %v", doneMembers)
	}

	// The next user reply sees the committed party turns through a
	// transient notice rather than duplicated pending text.
	tr = &queueTransport{replies: []string{"Second main.", "Mira again.", "Jax again."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "next", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("second Reply: %v", err)
	}
	if len(tr.calls) == 0 {
		t.Fatal("second reply made no transport calls")
	}
	notice := false
	for _, msg := range tr.calls[0] {
		if msg.Role == "system" && strings.Contains(msg.Content, "do not ignore") {
			notice = true
		}
	}
	if !notice {
		t.Fatalf("deferred party notice missing: %+v", tr.calls[0])
	}
}

// TestPartyGroupedRound pins grouped parsing + universe grouped.
func TestPartyGroupedRound(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	jax, err := chars.Create(ctx, character.Character{Name: "Jax", Description: character.Entry{Content: "Pilot."}})
	if err != nil {
		t.Fatalf("char Jax: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, ""); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.AddPartyMember(ctx, chatID, jax.ID, ""); err != nil {
		t.Fatalf("add Jax: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	grouped := "<turn character=\"Mira\">Mira line.</turn>\n<turn character=\"Jax\">Jax line.</turn>"
	tr := &queueTransport{replies: []string{"Main reply.", grouped, "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var miraTurn, jaxTurn, universeTurn bool
	for _, turn := range turns {
		if turn.Origin == "party" && turn.Member != nil {
			switch *turn.Member {
			case 1:
				miraTurn = strings.Contains(turn.Text, "Mira line.")
			case 2:
				jaxTurn = strings.Contains(turn.Text, "Jax line.")
			}
		}
		if turn.Origin == "universe" {
			universeTurn = strings.Contains(turn.Text, "Universe reacts.")
			if turn.Meta.OwnerKind != "universe" || turn.Meta.TargetKind != "party_group" ||
				len(turn.Meta.TargetMembers) != 2 || len(turn.Meta.ReplyToTurnIDs) != 2 {
				t.Fatalf("universe metadata = %+v", turn.Meta)
			}
		}
	}
	if !miraTurn || !jaxTurn || !universeTurn {
		t.Fatalf("turns wrong (mira=%v jax=%v universe=%v): %+v",
			miraTurn, jaxTurn, universeTurn, turns)
	}
}

// TestPartySettingsResolve pins defaults <- user config <- chat override.
func TestPartySettingsResolve(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()

	eff, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("EffectivePartySettings: %v", err)
	}
	if eff.PartyResponse != chat.PartyResponseGrouped || eff.UniverseResponse != chat.UniverseResponseUser {
		t.Fatalf("defaults = %+v", eff)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
		ChainLimit:    intPtr(2),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	eff, err = m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		t.Fatalf("EffectivePartySettings: %v", err)
	}
	if eff.PartyResponse != chat.PartyResponseIndividual || eff.ChainLimit != 2 ||
		eff.UniverseResponse != chat.UniverseResponseUser {
		t.Fatalf("override = %+v", eff)
	}
	// Invalid enum -> validation error.
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr("nope"),
	}}); err == nil {
		t.Fatal("invalid party_response should fail")
	}
}

// TestPartySwipePerMember pins per-member regeneration + commit.
func TestPartySwipePerMember(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, ""); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()

	tr := &queueTransport{replies: []string{"Main.", "First reaction."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var partyTurnID int64
	for _, turn := range turns {
		if turn.Origin == "party" && turn.Member != nil && *turn.Member == 1 {
			partyTurnID = turn.ID
		}
	}
	if partyTurnID == 0 {
		t.Fatalf("party turn missing: %+v", turns)
	}
	tr.replies = []string{"Second reaction."}
	var done *chat.ReplyEvent
	if err := m.RegenerateTurn(ctx, chatID, partyTurnID, func(ev chat.ReplyEvent) error {
		if ev.Kind == chat.ReplyEventDone {
			e := ev
			done = &e
		}
		return nil
	}); err != nil {
		t.Fatalf("RegenerateTurn: %v", err)
	}
	if done == nil || done.Member != 1 {
		t.Fatalf("done = %+v", done)
	}
	draft := draftBySlot(t, m, chatID, "party:1")
	if draft.Total != 2 || draft.Index != 1 {
		t.Fatalf("draft state = %+v", draft)
	}
	if err := m.CommitGroup(ctx, chatID, draft.GroupID, true); err != nil {
		t.Fatalf("CommitGroup: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	found := false
	for _, turn := range turns {
		if turn.Origin == "party" && turn.Member != nil && *turn.Member == 1 &&
			strings.Contains(turn.Text, "Second reaction.") {
			found = true
		}
	}
	if !found {
		t.Fatalf("committed party variant missing: %+v", turns)
	}
}

// TestPartyOffstage pins a bare OFFSTAGE in individual mode: no turn +
// present=false.
func TestPartyOffstage(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, ""); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()

	tr := &queueTransport{replies: []string{"Main reply.", "OFFSTAGE"}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	for _, turn := range turns {
		if turn.Origin == "party" {
			t.Fatalf("offstage member produced a turn: %+v", turn)
		}
	}
	roster, err := store.ListPartyMembers(ctx, chatID)
	if err != nil {
		t.Fatalf("ListPartyMembers: %v", err)
	}
	if len(roster) != 2 {
		t.Fatalf("roster = %+v", roster)
	}
	cfg := chat.ParsePartyConfig(roster[1].Config)
	if present, ok := cfg.State["present"].(bool); !ok || present {
		t.Fatalf("present state = %+v", cfg.State)
	}
}

func partyPayload() scroll.Payload {
	return scroll.Payload{
		Blocks: []scroll.Block{
			{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
			{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "previous"},
		},
		TotalTokens: 8,
	}
}
