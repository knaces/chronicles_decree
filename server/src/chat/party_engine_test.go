package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/scroll"
)

// queueTransport returns scripted replies in order and records requests.
type queueTransport struct {
	replies     []string
	responseIDs []string
	calls       [][]api.Message
	rcs         []api.ResolvedConnection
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
	id := ""
	if len(q.responseIDs) > 0 {
		id = q.responseIDs[0]
		q.responseIDs = q.responseIDs[1:]
	}
	if id != "" {
		if err := onDelta(api.Delta{ResponseID: id}); err != nil {
			return "", err
		}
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
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	found := false
	for _, turn := range turns {
		if turn.Origin == "party" && turn.Member != nil && *turn.Member == 1 &&
			strings.Contains(turn.Text, "Second reaction.") {
			if turn.ID != partyTurnID {
				t.Fatalf("party swipe replaced row %d with %d", partyTurnID, turn.ID)
			}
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
		TriggerMode:      strPtr(chat.PartyTriggerModeSticky),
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

// TestPartyNormalOffstageIsProcessed pins that the OFFSTAGE reply is handled
// the same way in normal mode (it marks the member absent), even though normal
// selection ignores presence.
func TestPartyNormalOffstageIsProcessed(t *testing.T) {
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

	m.SetReplyDeps(&queueTransport{replies: []string{"Main reply.", "OFFSTAGE"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	for _, turn := range turns {
		if turn.Origin == "party" {
			t.Fatalf("OFFSTAGE produced a party turn: %+v", turn)
		}
	}
	roster, err := store.ListPartyMembers(ctx, chatID)
	if err != nil {
		t.Fatalf("ListPartyMembers: %v", err)
	}
	cfg := chat.ParsePartyConfig(roster[1].Config)
	if present, ok := cfg.State["present"].(bool); !ok || present {
		t.Fatalf("OFFSTAGE did not clear presence: %+v", cfg.State)
	}
}

// TestPartyEmptyGroupedTurnCommitsNothing pins cleanup of an empty <turn>
// block: the selected member produces no turn instead of an empty history
// row that would read as a silent presence.
func TestPartyEmptyGroupedTurnCommitsNothing(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()

	tr := &queueTransport{replies: []string{"Main reply.", `<turn character="Mira"></turn>`}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	for _, turn := range turns {
		if turn.Origin == "party" {
			t.Fatalf("empty grouped turn committed: %+v", turn)
		}
	}
}

// TestPartySingleTurnParsing pins the unified <turn> parser for individual
// calls: a matching block is committed, an empty block is silent, and a block
// for another member is never attributed to the selected member.
func TestPartySingleTurnParsing(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name     string
		reply    string
		wantTurn bool
		wantText string
	}{
		{"matching block", `<turn character="Mira">Mira waves.</turn>`, true, "Mira waves."},
		{"empty block", `<turn character="Mira"></turn>`, false, ""},
		{"wrong member block", `<turn character="Jax">Jax waves.</turn>`, false, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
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
			m.SetReplyDeps(&queueTransport{replies: []string{"Main reply.", tc.reply}}, fakeSecrets{})
			if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
				t.Fatalf("Reply: %v", err)
			}
			commitDrafts(t, m, chatID)
			turns, err := store.ListChatTurns(ctx, chatID)
			if err != nil {
				t.Fatalf("ListChatTurns: %v", err)
			}
			var partyText string
			for _, turn := range turns {
				if turn.Origin == "party" {
					partyText = turn.Text
				}
			}
			if tc.wantTurn && partyText != tc.wantText {
				t.Fatalf("party turn = %q, want %q", partyText, tc.wantText)
			}
			if !tc.wantTurn && partyText != "" {
				t.Fatalf("unexpected party turn: %q", partyText)
			}
		})
	}
}

// TestPartyModeInstructionsAndPiggybackPost pins that sticky mode swaps the
// top instruction and a piggyback call uses the reinforced post instruction.
func TestPartyModeInstructionsAndPiggybackPost(t *testing.T) {
	t.Parallel()
	for _, mode := range []string{chat.PartyTriggerModeNormal, chat.PartyTriggerModeSticky} {
		t.Run(mode, func(t *testing.T) {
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
				TriggerMode:      strPtr(mode),
				PartyResponse:    strPtr(chat.PartyResponseIndividual),
				UniverseResponse: strPtr(chat.UniverseResponseUser),
				PartyGeneration: &chat.PartyGenerationPatch{
					Single:                strPtr("NORMAL PRE"),
					SingleSticky:          strPtr("STICKY PRE"),
					PostInstruct:          strPtr("NORMAL POST"),
					PostInstructPiggyback: strPtr("PIGGY POST"),
				},
			}}); err != nil {
				t.Fatalf("settings: %v", err)
			}
			fs.payload = partyPayload()
			tr := &queueTransport{replies: []string{"Main reply.", `<turn character="Mira">Mira reacts.</turn>`}}
			m.SetReplyDeps(tr, fakeSecrets{})
			if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
				t.Fatalf("Reply: %v", err)
			}
			if len(tr.calls) < 2 {
				t.Fatalf("calls = %d, want main + party", len(tr.calls))
			}
			party := tr.calls[1]
			var all strings.Builder
			for _, msg := range party {
				all.WriteString(msg.Content)
				all.WriteString("\n")
			}
			prompt := all.String()
			wantPre, wantPost := "NORMAL PRE", "PIGGY POST"
			if mode == chat.PartyTriggerModeSticky {
				wantPre = "STICKY PRE"
			}
			if !strings.Contains(prompt, wantPre) || strings.Contains(prompt, "NORMAL PRE") && wantPre != "NORMAL PRE" {
				t.Fatalf("party prompt missing %q:\n%s", wantPre, prompt)
			}
			last := party[len(party)-1]
			if !strings.Contains(last.Content, wantPost) || strings.Contains(last.Content, "NORMAL POST") {
				t.Fatalf("party post = %+v", last)
			}
		})
	}
}

// TestPartyShortModeUsesStandalonePrompt pins the non-piggyback path: a
// different party connection builds instructions -> lore/history -> post, uses
// post_instruct (not post_instruct_piggyback), and does not carry the universe
// static prefix.
func TestPartyShortModeUsesStandalonePrompt(t *testing.T) {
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
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Connection: "https://party-provider.test/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "test"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	partyConn, err := apis.CreateConnection(ctx, api.Connection{
		Name: "party-only", APIID: apiRow.ID,
		Config: &api.ConnectionConfig{Model: "party-model"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:               strPtr(chat.PartyResponseIndividual),
		PartyResponseConnectionID:   &partyConn.ID,
		PartyGenerationConnectionID: &partyConn.ID,
		PartyGeneration: &chat.PartyGenerationPatch{
			Single:                strPtr("SHORT PRE"),
			PostInstruct:          strPtr("SHORT POST"),
			PostInstructPiggyback: strPtr("PIGGY POST"),
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()
	tr := &queueTransport{replies: []string{"Main reply.", `<turn character="Mira">Mira reacts.</turn>`}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + party", len(tr.calls))
	}
	if got := tr.rcs[1].Model; got != "party-model" {
		t.Fatalf("party connection model = %q", got)
	}
	party := tr.calls[1]
	if len(party) == 0 || !strings.Contains(party[0].Content, "SHORT PRE") {
		t.Fatalf("short prompt does not start with the party instruction: %+v", party)
	}
	last := party[len(party)-1]
	if !strings.Contains(last.Content, "SHORT POST") || strings.Contains(last.Content, "PIGGY POST") {
		t.Fatalf("short post = %+v", last)
	}
	for _, msg := range party {
		if strings.Contains(msg.Content, "Narrate.") {
			t.Fatalf("short prompt leaked the universe static prefix: %+v", msg)
		}
	}
}

// TestSurfacePayloadsDriveEachPrompt pins the D-127 seam: the engine filters
// scoped blocks per surface, so the main reply sees the user payload, party
// calls see the party payload, and universe reactions see the universe payload.
// Chat never re-filters a post block.
func TestSurfacePayloadsDriveEachPrompt(t *testing.T) {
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
	fs.payloads = map[promptscope.Surface]scroll.Payload{
		promptscope.User:     surfacePayload("USER TAIL", promptscope.User),
		promptscope.Party:    surfacePayload("PARTY TAIL", promptscope.Party),
		promptscope.Universe: surfacePayload("UNIVERSE TAIL", promptscope.Universe),
	}
	tr := &queueTransport{replies: []string{"Main reply.", `<turn character="Mira">Mira reacts.</turn>`, "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 3 {
		t.Fatalf("calls = %d, want main + party + universe", len(tr.calls))
	}
	check := func(idx int, want string, reject ...string) {
		t.Helper()
		var all strings.Builder
		for _, msg := range tr.calls[idx] {
			all.WriteString(msg.Content)
			all.WriteString("\n")
		}
		prompt := all.String()
		if !strings.Contains(prompt, want) {
			t.Fatalf("call %d missing %q:\n%s", idx, want, prompt)
		}
		for _, value := range reject {
			if strings.Contains(prompt, value) {
				t.Fatalf("call %d leaked %q:\n%s", idx, value, prompt)
			}
		}
	}
	check(0, "USER TAIL", "PARTY TAIL", "UNIVERSE TAIL")
	check(1, "PARTY TAIL", "USER TAIL", "UNIVERSE TAIL")
	check(2, "UNIVERSE TAIL", "USER TAIL", "PARTY TAIL")
}

// surfacePayload is the fake engine output for one surface: the shared base
// plus only that surface's post supplement.
func surfacePayload(tail string, surface promptscope.Surface) scroll.Payload {
	payload := partyPayload()
	payload.Blocks = append(payload.Blocks,
		scroll.Block{Section: scroll.SectionVolatile, Source: scroll.SourceUserPostSupplement,
			Name: string(surface) + "-tail", Role: "system", Text: tail, Scope: promptscope.Set{surface}},
	)
	return payload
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

// TestPartyTriggerModes pins the D-115 split: normal mode ignores the
// onstage/offstage flag, sticky mode gates generation on it, and a keyword
// match brings an offstage member back onstage.
func TestPartyTriggerModes(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name        string
		mode        string
		config      string
		mainReply   string
		wantParty   bool
		wantPresent bool
	}{
		{"normal ignores offstage", chat.PartyTriggerModeNormal, `{"state":{"present":false}}`, "Main reply.", true, false},
		{"sticky offstage stays out", chat.PartyTriggerModeSticky, `{"state":{"present":false}}`, "Main reply.", false, false},
		{"sticky keyword enters", chat.PartyTriggerModeSticky, `{"triggers":{"keywords":{"keywords":["Mira"]}},"state":{"present":false}}`, "Mira nods.", true, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m, fs, store, chatID := newReplyStack(t)
			ctx := context.Background()
			chars := character.New(store)
			mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
			if err != nil {
				t.Fatalf("char Mira: %v", err)
			}
			m.SetCharacterDeps(chars, nil)
			if _, err := m.AddPartyMember(ctx, chatID, mira.ID, tc.config); err != nil {
				t.Fatalf("add Mira: %v", err)
			}
			if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
				TriggerMode:      strPtr(tc.mode),
				PartyResponse:    strPtr(chat.PartyResponseIndividual),
				UniverseResponse: strPtr(chat.UniverseResponseUser),
			}}); err != nil {
				t.Fatalf("settings: %v", err)
			}
			fs.payload = partyPayload()

			replies := []string{tc.mainReply}
			if tc.wantParty {
				replies = append(replies, "Mira reacts.")
			}
			tr := &queueTransport{replies: replies}
			m.SetReplyDeps(tr, fakeSecrets{})
			if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
				t.Fatalf("Reply: %v", err)
			}
			if got := len(tr.calls); got != len(replies) {
				t.Fatalf("transport calls = %d, want %d", got, len(replies))
			}
			if tc.wantParty {
				commitDrafts(t, m, chatID)
			}
			turns, err := store.ListChatTurns(ctx, chatID)
			if err != nil {
				t.Fatalf("ListChatTurns: %v", err)
			}
			partyTurns := 0
			for _, turn := range turns {
				if turn.Origin == "party" {
					partyTurns++
				}
			}
			if tc.wantParty && partyTurns == 0 {
				t.Fatalf("party turn missing: %+v", turns)
			}
			if !tc.wantParty && partyTurns != 0 {
				t.Fatalf("party turn generated while offstage: %+v", turns)
			}
			roster, err := store.ListPartyMembers(ctx, chatID)
			if err != nil {
				t.Fatalf("ListPartyMembers: %v", err)
			}
			cfg := chat.ParsePartyConfig(roster[1].Config)
			present := true
			if v, ok := cfg.State["present"].(bool); ok {
				present = v
			}
			if present != tc.wantPresent {
				t.Fatalf("present = %v, want %v (config=%+v)", present, tc.wantPresent, cfg)
			}
		})
	}
}
