package chat_test

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// TestPartyPromptHonorsInboundRegex pins the N-05 fix: party pre, sheet, and
// post run through the same inbound transform as scene blocks, and the two
// leading system blocks merge.
func TestPartyPromptHonorsInboundRegex(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Knace", Config: map[string]any{
		"regex": map[string]any{
			"to_provider": []any{
				map[string]any{"name": "pre", "find": "SINGLE PRE", "replace": "PRE-OK", "targets": []string{"party_generation_request"}, "instruction": true},
			},
		},
	}}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	addPartyMembersWithUsers(t, m, store, chatID, users, "Mira")

	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
		PartyGeneration: &chat.PartyGenerationPatch{
			Single:                strPtr("SINGLE PRE for {{party}} by {{user}}"),
			PostInstruct:          strPtr("SINGLE POST"),
			PostInstructPiggyback: strPtr("SINGLE POST"),
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + party", len(tr.calls))
	}
	msgs := tr.calls[1]
	var pre *api.Message
	for i := range msgs {
		if strings.Contains(msgs[i].Content, "PRE-OK for Mira by Knace") {
			pre = &msgs[i]
		}
	}
	if pre == nil || pre.Role != "system" {
		t.Fatalf("party pre did not get inbound transform: %+v", msgs)
	}
	if strings.Contains(pre.Content, "SINGLE PRE") {
		t.Fatalf("pre-transform text leaked: %+v", pre)
	}
	if !strings.Contains(pre.Content, "# Party") {
		t.Fatalf("party sheet did not merge into the party pre: %+v", pre)
	}
	last := msgs[len(msgs)-1]
	if last.Role != "user" || !strings.Contains(last.Content, "SINGLE POST") {
		t.Fatalf("party post = %+v", last)
	}
}

// TestPartyPromptUsesConfiguredMessageWrap pins that the shipped defaults
// party_prefix/party_suffix reach the shared prompt pipeline and expand
// {{self}} to the post owner.
func TestPartyPromptUsesConfiguredMessageWrap(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	ids := addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	m.SetDefaults(defaults.User{PartyPrefix: "### {{self}}", PartySuffix: "END"})
	jaxID := ids[1]
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn,
			Role: "assistant", Member: &jaxID, Text: "old line"},
	}}
	preview, err := m.PreviewPayload(ctx, chatID, "next")
	if err != nil {
		t.Fatalf("PreviewPayload: %v", err)
	}
	for _, msg := range preview.Messages {
		if strings.Contains(msg.Content, "### Jax\nold line\nEND") {
			return
		}
	}
	t.Fatalf("configured party wrap missing: %+v", preview.Messages)
}

// TestPreviewPartySharesScenePrefix pins that party previews start with the
// scene reply's cached prefix (the first provider message is identical).
func TestPreviewPartySharesScenePrefix(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	fs.payload = partyPayload()
	preview, err := m.PreviewPayload(ctx, chatID, "")
	if err != nil {
		t.Fatalf("PreviewPayload: %v", err)
	}
	if len(preview.Party) == 0 {
		t.Fatalf("no party previews: %+v", preview)
	}
	if len(preview.Messages) == 0 {
		t.Fatal("no scene messages")
	}
	for _, party := range preview.Party {
		if len(party.Messages) == 0 {
			t.Fatalf("%s has no messages", party.Label)
		}
		if party.Messages[0].Content != preview.Messages[0].Content {
			t.Fatalf("%s does not share the scene prefix:\nscene: %s\nparty: %s",
				party.Label, preview.Messages[0].Content, party.Messages[0].Content)
		}
	}
}

// TestPartyPromptTagsHistoricalSpeakers pins the second half of N-05: tags
// come from the whole roster, not only currently active members.
func TestPartyPromptTagsHistoricalSpeakers(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	ids := addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if len(ids) != 2 {
		t.Fatalf("member ids = %v", ids)
	}
	rows, err := m.ListParty(ctx, chatID)
	if err != nil {
		t.Fatalf("ListParty: %v", err)
	}
	var jax storage.PartyMember
	for _, row := range rows {
		if row.ID == ids[1] {
			jax = row
		}
	}
	// Jax leaves the cast; his old line must stay attributable.
	if err := m.PutPartyMember(ctx, chatID, storage.PartyMember{
		ID: jax.ID, Persona: jax.Persona, Config: `{"enabled":false}`,
	}); err != nil {
		t.Fatalf("disable Jax: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	jaxID := ids[1]
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn,
			Role: "assistant", Member: &jaxID, Text: "old line"},
	}}
	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + party", len(tr.calls))
	}
	found := false
	for _, msg := range tr.calls[1] {
		if strings.Contains(msg.Content, "Jax: old line") {
			found = true
		}
	}
	if !found {
		t.Fatalf("historical speaker not tagged: %+v", tr.calls[1])
	}
}

// TestFinalMessageRoleSetting pins D-039: user.config.chat.final_message_role
// moves the final instruction to a system message on every surface.
func TestFinalMessageRoleSetting(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Knace", Config: map[string]any{
		"chat": map[string]any{"final_message_role": "system"},
	}}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	addPartyMembersWithUsers(t, m, store, chatID, users, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	// A realistic scene payload: cached static prefix + one volatile turn.
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
		{Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn, Role: "user", Text: "previous"},
	}}
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + party", len(tr.calls))
	}
	// Scene: the trailing block is the current user turn, so it must stay a
	// user message even when the setting asks for system instructions.
	scene := tr.calls[0]
	if msgs := scene; len(msgs) == 0 || msgs[len(msgs)-1].Role != "user" ||
		!strings.Contains(msgs[len(msgs)-1].Content, "previous") {
		t.Fatalf("scene user prompt was rewritten: %+v", scene)
	}
	party := tr.calls[1]
	if last := party[len(party)-1]; last.Role != "system" ||
		!strings.Contains(last.Content, "without blurring") {
		t.Fatalf("party final role = %+v", last)
	}
}

// TestPreviewReportsProfileMetadata pins D-135 phase 5: the debug preview
// reports the profile kind, prefix hash, trimmed token total, and provider
// cache key for the scene and every party prompt.
func TestPreviewReportsProfileMetadata(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	fs.payload = partyPayload()
	fs.payload.Kind = scroll.ProfileScene
	fs.payload.PrefixHash = "scene-prefix"
	fs.payload.PromptCacheKey = "cd-scene"

	preview, err := m.PreviewPayload(ctx, chatID, "draft")
	if err != nil {
		t.Fatalf("PreviewPayload: %v", err)
	}
	if preview.Kind != scroll.ProfileScene {
		t.Fatalf("scene kind = %q", preview.Kind)
	}
	if preview.PrefixHash != "scene-prefix" || preview.PromptCacheKey != "cd-scene" {
		t.Fatalf("scene profile metadata = %+v", preview)
	}
	if preview.TotalTokens <= 0 {
		t.Fatalf("scene total tokens not reported: %+v", preview)
	}
	if len(preview.Party) == 0 {
		t.Fatalf("no party previews: %+v", preview)
	}
	for _, party := range preview.Party {
		if party.Kind != scroll.ProfilePartyPiggyback {
			t.Fatalf("%s kind = %q", party.Label, party.Kind)
		}
		if party.PrefixHash != "scene-prefix" {
			t.Fatalf("%s prefix hash = %q", party.Label, party.PrefixHash)
		}
		if party.TotalTokens <= 0 || party.PromptCacheKey == "" {
			t.Fatalf("%s profile metadata = %+v", party.Label, party)
		}
	}
}

// TestPreviewSceneMatchesReply pins the debug preview to the real scene
// builder: the same blocks must produce the same provider messages. This is
// the guardrail for FH-04 (one prepared-prompt path).
func TestPreviewSceneMatchesReply(t *testing.T) {
	m, fs, _, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate."},
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "previous"},
	}}
	preview, err := m.PreviewPayload(ctx, chatID, "")
	if err != nil {
		t.Fatalf("PreviewPayload: %v", err)
	}

	tr := &queueTransport{replies: []string{"Main reply."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) == 0 {
		t.Fatal("no transport call")
	}
	if !reflect.DeepEqual(preview.Messages, tr.calls[0]) {
		t.Fatalf("preview drifted from the wire:\npreview: %+v\nwire:    %+v", preview.Messages, tr.calls[0])
	}
}

// TestPreviewBudgetReportsTail pins the debug budget readout and that the
// current prompt (newest turn) survives trimming.
func TestPreviewBudgetReportsTail(t *testing.T) {
	m, fs, _, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.payload = scroll.Payload{
		Blocks: []scroll.Block{
			{Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn,
				Role: "assistant", Text: "an old scene beat", Tokens: 60},
			{Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn,
				Role: "user", Text: "current", Tokens: 40},
		},
		MaxWindow: 60,
	}
	preview, err := m.PreviewPayload(ctx, chatID, "draft")
	if err != nil {
		t.Fatalf("PreviewPayload: %v", err)
	}
	if preview.BudgetTrimmed != 1 {
		t.Fatalf("trimmed = %d, want 1 (tail=%d)", preview.BudgetTrimmed, preview.TailTokens)
	}
	if preview.TailTokens <= 0 {
		t.Fatalf("tail tokens not reported: %+v", preview)
	}
	if preview.BudgetOver {
		t.Fatalf("budget should fit after trimming: %+v", preview)
	}
	last := preview.Messages[len(preview.Messages)-1]
	if !strings.Contains(last.Content, "draft") {
		t.Fatalf("current prompt was trimmed: %+v", preview.Messages)
	}
}
