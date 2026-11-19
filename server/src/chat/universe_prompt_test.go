package chat_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

func boolPtr(v bool) *bool { return &v }

func universePayload() scroll.Payload {
	return scroll.Payload{
		Blocks: []scroll.Block{
			{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
			{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "previous"},
			{Section: scroll.SectionVolatile, Source: scroll.SourceState, Role: "system", Text: "state note"},
			{Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn, Role: "user", Text: "latest user"},
			{Section: scroll.SectionVolatile, Source: scroll.SourceCardPostInstruction, Role: "system", Text: "card tail"},
		},
		TotalTokens: 12,
	}
}

func newPartyStack(t *testing.T) (*chat.Manager, *fakeScroll, *storage.Manager, int64) {
	t.Helper()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	fs.payload = universePayload()
	return m, fs, store, chatID
}

func roleTexts(msgs []api.Message) []string {
	out := make([]string, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, m.Role+":"+m.Content)
	}
	return out
}

func callMessages(tr *queueTransport, n int) []api.Message {
	if len(tr.calls) <= n {
		return nil
	}
	return tr.calls[n]
}

// TestUniverseReactionStateNotesToggle pins D-041: party reactions can
// drop volatile state notes while the main scene reply keeps them.
func TestUniverseReactionStateNotesToggle(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newPartyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:              strPtr(chat.PartyResponseIndividual),
		UniverseResponse:           strPtr(chat.UniverseResponseGrouped),
		UniverseResponseStateNotes: boolPtr(false),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) != 3 {
		t.Fatalf("transport calls = %d", len(tr.calls))
	}
	universe := strings.Join(roleTexts(callMessages(tr, 2)), "\n")
	if strings.Contains(universe, "state note") {
		t.Fatalf("state notes leaked into the reaction: %s", universe)
	}
	// The main reply still sees them.
	main := strings.Join(roleTexts(callMessages(tr, 0)), "\n")
	if !strings.Contains(main, "state note") {
		t.Fatalf("state notes missing from the main reply: %s", main)
	}
}

// TestUniverseReactionPayloadDefault pins the cache-preserving tail:
// cached prefix, state, character info, last turns, main reply draft,
// pre, party replies, pacing, final user post.
func TestUniverseReactionPayloadDefault(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newPartyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
		UniverseGeneration: &chat.UniverseGenerationPatch{
			Party: &chat.UniversePartyGenerationPatch{
				Pacing: &chat.PacingPatch{Index: intPtr(2)},
			},
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) != 3 {
		t.Fatalf("transport calls = %d, want main+party+universe", len(tr.calls))
	}
	universe := callMessages(tr, 2)
	joined := strings.Join(roleTexts(universe), "\n")

	if !strings.Contains(joined, "Narrate.") {
		t.Fatalf("cached prefix missing: %s", joined)
	}
	if strings.Contains(joined, "card tail") {
		t.Fatalf("card post instructions leaked into reaction: %s", joined)
	}
	if !strings.Contains(joined, "state note") {
		t.Fatalf("volatile state notes missing: %s", joined)
	}
	if !strings.Contains(joined, "Mira") || !strings.Contains(joined, "Scout.") {
		t.Fatalf("character info missing: %s", joined)
	}
	if !strings.Contains(joined, "latest user") {
		t.Fatalf("last turns missing: %s", joined)
	}
	if !strings.Contains(joined, "Main reply.") {
		t.Fatalf("main reply draft missing: %s", joined)
	}
	if !strings.Contains(joined, "Party responses:") || !strings.Contains(joined, "Mira: Mira reacts.") {
		t.Fatalf("party replies missing: %s", joined)
	}
	if !strings.Contains(joined, "Allowed to advance the scene in a beat.") {
		t.Fatalf("pacing line missing: %s", joined)
	}
	var post *api.Message
	for i := range universe {
		if universe[i].Role == "user" && strings.Contains(universe[i].Content, "Respond to the actions/dialog of Mira.") {
			post = &universe[i]
		}
	}
	if post == nil {
		t.Fatalf("final user post missing: %+v", universe)
	}
}

// TestUniversePartyReactionWrappersAndFinal pins the party wrapper and the
// always-inserted party final instruction.
func TestUniversePartyReactionWrappersAndFinal(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newPartyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
		UniverseGeneration: &chat.UniverseGenerationPatch{
			Party: &chat.UniversePartyGenerationPatch{
				Header:        strPtr("<party_turn>"),
				Footer:        strPtr("</party_turn>"),
				PostInstruct:  strPtr("PARTY POST"),
				FinalInstruct: strPtr("PARTY FINAL"),
			},
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	universe := callMessages(tr, 2)
	joined := strings.Join(roleTexts(universe), "\n")
	if !strings.Contains(joined, "<party_turn>") || !strings.Contains(joined, "</party_turn>") {
		t.Fatalf("party wrapper missing: %s", joined)
	}
	if !strings.Contains(joined, "PARTY FINAL") {
		t.Fatalf("party final instruction missing: %s", joined)
	}
	var post *api.Message
	for i := range universe {
		if universe[i].Role == "user" && strings.Contains(universe[i].Content, "PARTY POST") {
			post = &universe[i]
		}
	}
	if post == nil {
		t.Fatalf("party post missing: %+v", universe)
	}
	last := universe[len(universe)-1]
	if last.Role != "system" || !strings.Contains(last.Content, "PARTY FINAL") {
		t.Fatalf("party final should close the reaction: %+v", last)
	}
}

// TestUniverseUserPayload pins the normal scene reply tail and keeps
// card post instructions.
func TestUniverseUserPayload(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newPartyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		UniverseGeneration: &chat.UniverseGenerationPatch{
			User: &chat.UniverseUserGenerationPatch{
				Header: strPtr("USER HEADER"),
				Footer: strPtr("USER FOOTER"),
			},
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	main := callMessages(tr, 0)
	joined := strings.Join(roleTexts(main), "\n")
	if !strings.Contains(joined, "state note") || !strings.Contains(joined, "latest user") {
		t.Fatalf("user payload tail missing: %s", joined)
	}
	if !strings.Contains(joined, "USER HEADER") || !strings.Contains(joined, "USER FOOTER") {
		t.Fatalf("user wrappers missing: %s", joined)
	}
	if !strings.Contains(joined, "card tail") {
		t.Fatalf("card post instructions dropped from the scene reply: %s", joined)
	}
	if strings.Contains(joined, "Party responses:") {
		t.Fatalf("reaction block leaked into the scene reply: %s", joined)
	}
}

// TestFinalUniverseInstruction pins the configurable final scene-reply
// instruction: included for the user reply, excluded from reactions, and
// overridable/disable-able via the profile config.
func TestFinalUniverseInstruction(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newPartyStack(t)
	ctx := context.Background()
	m.SetDefaults(defaults.User{UniverseGeneration: defaults.UniverseGeneration{
		User: defaults.UniverseUserGeneration{FinalInstruct: "FINAL PREPLAN"},
	}})
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	main := strings.Join(roleTexts(callMessages(tr, 0)), "\n")
	if !strings.Contains(main, "FINAL PREPLAN") {
		t.Fatalf("final instruction missing from scene reply: %s", main)
	}
	reaction := strings.Join(roleTexts(callMessages(tr, 2)), "\n")
	if strings.Contains(reaction, "FINAL PREPLAN") {
		t.Fatalf("final instruction leaked into reaction: %s", reaction)
	}

	// Profile override wins; an empty value disables it.
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{
		Name: "Knace", Config: map[string]any{"universe_generation": map[string]any{
			"user": map[string]any{"final_instruct": "PROFILE FINAL"},
		}},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m.SetCharacterDeps(character.New(store), users)
	tr = &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}
	main = strings.Join(roleTexts(callMessages(tr, 0)), "\n")
	if !strings.Contains(main, "PROFILE FINAL") || strings.Contains(main, "FINAL PREPLAN") {
		t.Fatalf("profile final instruction not applied: %s", main)
	}

	if _, err := users.Update(ctx, user.Profile{
		Name: "Knace", Config: map[string]any{"universe_generation": map[string]any{
			"user": map[string]any{"final_instruct": ""},
		}},
	}); err != nil {
		t.Fatalf("profile clear: %v", err)
	}
	tr = &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply 3: %v", err)
	}
	main = strings.Join(roleTexts(callMessages(tr, 0)), "\n")
	if strings.Contains(main, "PROFILE FINAL") || strings.Contains(main, "FINAL PREPLAN") {
		t.Fatalf("empty profile instruction should disable it: %s", main)
	}
}

// TestPartyNamesStripPrefix pins that the creation code never reaches a
// provider message: prompts see the display name only.
func TestPartyNamesStripPrefix(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	chars.SetClock(func() time.Time {
		return time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)
	})
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	if mira.Name != "7L7_Mira" {
		t.Fatalf("canonical name = %q", mira.Name)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, `{"trigger":"always"}`); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	fs.payload = universePayload()

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	for i := range tr.calls {
		for _, msg := range tr.calls[i] {
			if strings.Contains(msg.Content, "7L7") {
				t.Fatalf("prefix leaked into call %d: %q", i, msg.Content)
			}
		}
	}
	var all []string
	for i := range tr.calls {
		all = append(all, roleTexts(tr.calls[i])...)
	}
	joined := strings.Join(all, "\n")
	if !strings.Contains(joined, "Mira") {
		t.Fatalf("display name missing from the calls: %s", joined)
	}
}
