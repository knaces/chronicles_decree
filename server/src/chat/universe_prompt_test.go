package chat_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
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
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: "Scout."})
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

// TestUniverseReactionPayloadDefault pins the cache-preserving tail:
// cached prefix, state, character info, last turns, main reply draft,
// pre, party replies, pacing, final user post.
func TestUniverseReactionPayloadDefault(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newPartyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:               strPtr(chat.PartyResponseIndividual),
		UniverseResponse:            strPtr(chat.UniverseResponseGrouped),
		UniverseResponsePartyPacing: &chat.PacingPatch{Index: intPtr(2)},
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
	last := universe[len(universe)-1]
	if last.Role != "user" || !strings.Contains(last.Content, "Respond to the actions/dialog of Mira.") {
		t.Fatalf("final user post = %+v", last)
	}
}

// TestUniverseReactionPayloadSpecialized pins the lean custom payload:
// no cached static instructions, history only, same tail order.
func TestUniverseReactionPayloadSpecialized(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newPartyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
		UniversePartyResponseMethod: &chat.UniversePartyResponseMethodPatch{
			Specialized: boolPtr(true),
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
	if strings.Contains(joined, "Narrate.") {
		t.Fatalf("specialized payload reused static cache: %s", joined)
	}
	if !strings.Contains(joined, "previous") || !strings.Contains(joined, "latest user") {
		t.Fatalf("specialized history missing: %s", joined)
	}
	if !strings.Contains(joined, "Main reply.") || !strings.Contains(joined, "Mira: Mira reacts.") {
		t.Fatalf("specialized drafts missing: %s", joined)
	}
	if universe[0].Role != "system" || !strings.Contains(universe[0].Content, "Mira turn.") {
		t.Fatalf("specialized pre first = %+v", universe[0])
	}
	last := universe[len(universe)-1]
	if last.Role != "user" || !strings.Contains(last.Content, "Respond to the actions/dialog of Mira.") {
		t.Fatalf("specialized final post = %+v", last)
	}
}

// TestUniverseReactionSpecializedBudget pins the newest-first history
// trim for the lean payload.
func TestUniverseReactionSpecializedBudget(t *testing.T) {
	t.Parallel()
	m, fs, _, chatID := newPartyStack(t)
	ctx := context.Background()
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate.", Tokens: 1},
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "previous", Tokens: 3},
		{Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn, Role: "user", Text: "latest user", Tokens: 3},
	}}

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
		UniversePartyResponseMethod: &chat.UniversePartyResponseMethodPatch{
			Specialized:       boolPtr(true),
			MaxHistoryContext: intPtr(4),
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	joined := strings.Join(roleTexts(callMessages(tr, 2)), "\n")
	if !strings.Contains(joined, "latest user") {
		t.Fatalf("newest history missing: %s", joined)
	}
	if strings.Contains(joined, "previous") {
		t.Fatalf("history budget was not applied: %s", joined)
	}
}

// TestUniverseUserPayload pins the normal scene reply tail and keeps
// card post instructions.
func TestUniverseUserPayload(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newPartyStack(t)
	ctx := context.Background()

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		UniverseUserResponsePre:  strPtr("USER PRE"),
		UniverseUserResponsePost: strPtr("USER POST"),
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
	if !strings.Contains(joined, "USER PRE") || !strings.Contains(joined, "USER POST") {
		t.Fatalf("user instructions missing: %s", joined)
	}
	if !strings.Contains(joined, "card tail") {
		t.Fatalf("card post instructions dropped from the scene reply: %s", joined)
	}
	if strings.Contains(joined, "Party responses:") {
		t.Fatalf("reaction block leaked into the scene reply: %s", joined)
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
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: "Scout."})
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
