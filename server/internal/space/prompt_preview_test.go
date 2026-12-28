package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

const creatorsNote = "Only for people"

func TestInternalPromptSourceResolverPreviewAndPayload(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "preview-conn", 8192)

	// The budget the connection was made with, and the cache fallback from shipped scroll.connection.* values.
	scrollConn, err := sp.ScrollConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ScrollConnection: %v", err)
	}
	if scrollConn.Scroll == nil {
		t.Fatal("ScrollConnection fallback is nil")
	}
	if scrollConn.Scroll.Budget.InForce().Mode != "simple" ||
		scrollConn.Scroll.Cache.TTLSeconds != 86400 ||
		scrollConn.Scroll.Cache.PreviousResponseID != "auto" {
		t.Fatalf("scroll fallback = %+v", scrollConn.Scroll)
	}
	if _, err := sp.ScrollConnection(ctx, "   "); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("empty connection err = %v, want not_configured", err)
	}

	sheet, err := sp.Characters.Create(ctx, character.SheetInput{
		Name: "Mira",
		Data: character.SheetData{
			Note:        creatorsNote,
			Description: character.Entry{Spec: lore.Spec{Description: "{{self}} is a scout."}},
			Notes:       character.Entry{Spec: lore.Spec{Description: "{{self}} carries an old scar."}},
			Entries: []character.LoreEntry{{
				Key: "scar", Spec: json.RawMessage(`{"description":"The scar is a map."}`),
			}},
		},
	})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	pbProfile, err := sp.Promptbook.Create(ctx, promptbook.Input{
		Name: "Profile PB", Placement: "instruction", Text: "Profile promptbook text", Note: creatorsNote,
	})
	if err != nil {
		t.Fatalf("Promptbook.Create profile: %v", err)
	}
	pbChat, err := sp.Promptbook.Create(ctx, promptbook.Input{
		Name: "Chat PB", Placement: "post", Text: "Chat promptbook post", Note: creatorsNote,
	})
	if err != nil {
		t.Fatalf("Promptbook.Create chat: %v", err)
	}
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"prompting": map[string]any{"promptbook": []any{pbProfile.ID}},
	}, nil); err != nil {
		t.Fatalf("Profile.Patch promptbook: %v", err)
	}

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Preview World",
		Data: universe.CardData{
			Note:    creatorsNote,
			Example: "Card example text",
			Instructions: []universe.InstructionSet{{
				Name: "core", Instructions: "Card rules {{self}}", DefaultToggle: true, Note: creatorsNote,
			}},
			PostInstructions: []universe.InstructionSet{{
				Name: "post", Instructions: "Card post text", DefaultToggle: true,
			}},
			Scenarios: []universe.Scenario{{
				Name: "night", Note: creatorsNote, Instruction: "Night scenario {{self}}", PostInstruction: "Night post",
				Greetings: []string{"Mira opens the door."},
			}},
			Regex: json.RawMessage(`{"request":[{"id":"r1","name":"strip","find":"a","replace":"b","targets":["user_message"],"instruction":true}]}`),
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	book, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Coast", Note: creatorsNote})
	if err != nil {
		t.Fatalf("Lorebooks.CreateBook: %v", err)
	}
	if _, err := sp.Lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{
		Key: "reef", Spec: json.RawMessage(`{"description":"The reef glows at night."}`),
	}); err != nil {
		t.Fatalf("Lorebooks.CreateEntry: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Preview Chat", UniverseID: card.ID, Scenario: "night",
		ConnectionID: conn.ID, PromptbookRefs: []string{pbChat.ID}, LorebookRefs: []string{book.ID},
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	partyInitial, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	partyUpdated, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: partyInitial.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			Name: "Mira", CharacterID: sheet.ID, Enabled: internalBoolPtr(true), TriggerMode: "normal",
		}},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseParallel,
		UniverseReaction: party.UniverseReactionUser,
	})
	if err != nil {
		t.Fatalf("Party.Put: %v", err)
	}

	// PromptSource snapshot mapping.
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("promptSource.Snapshot: %v", err)
	}
	if snap.Card == nil || snap.Card.ID != card.ID || snap.Card.Name != card.DisplayName ||
		len(snap.Card.Instructions) != 1 || snap.Card.Instructions[0].ID != "core" ||
		snap.Card.Instructions[0].Name != "core" || snap.Card.Instructions[0].Text != "Card rules {{self}}" ||
		snap.Card.Example != "Card example text" || len(snap.Card.PostInstructions) != 1 ||
		len(snap.Card.Regex.Request) != 1 {
		t.Fatalf("snap.Card = %+v", snap.Card)
	}
	if snap.Scenario == nil || snap.Scenario.Name != "night" ||
		snap.Scenario.Instruction != "Night scenario {{self}}" || snap.Scenario.PostInstruction != "Night post" ||
		len(snap.Scenario.Greetings) != 1 || snap.Scenario.Greetings[0] != "Mira opens the door." {
		t.Fatalf("snap.Scenario = %+v", snap.Scenario)
	}
	gotSheet, ok := snap.Characters[sheet.ID]
	if !ok {
		t.Fatalf("snap.Characters missing %s: %+v", sheet.ID, snap.Characters)
	}
	if gotSheet.ID != sheet.ID || gotSheet.Name != "Mira" ||
		gotSheet.Description != "{{self}} is a scout." ||
		gotSheet.DescriptionEntry == nil || gotSheet.DescriptionEntry.Description != "{{self}} is a scout." ||
		len(gotSheet.Notes) != 1 || gotSheet.Notes[0].Description != "{{self}} carries an old scar." ||
		len(gotSheet.ExtraLore) != 1 {
		t.Fatalf("mapped sheet = %+v", gotSheet)
	}
	extra := gotSheet.ExtraLore[0]
	if extra.Home != "character" || extra.ID != sheet.ID+":entry:scar" || extra.Name != "scar" ||
		extra.Character != "Mira" || extra.Self != "Mira" || extra.Description != "The scar is a map." {
		t.Fatalf("mapped extra lore = %+v", extra)
	}
	if snap.Scroll.TurnGrouping != scroll.GroupingFullRound ||
		snap.Scroll.PartyTurnGrouping != scroll.GroupingPartyRows ||
		snap.Scroll.Lore.Tokens != 0 || snap.Scroll.Lore.Percent != 15 ||
		snap.Scroll.Lore.TransientPercent != 40 || snap.Scroll.Lore.AppendTokens != 0 ||
		snap.Scroll.Lore.AppendPercent != 15 || snap.Scroll.Lore.AllowOverage {
		t.Fatalf("snap.Scroll = %+v", snap.Scroll)
	}
	// Profile promptbook defaults were materialized into the chat creation
	// snapshot merged with caller refs (profile default first, deduped).
	if len(snap.Scroll.Promptbook) != 0 {
		t.Fatalf("snap.Scroll.Promptbook = %v, want empty (materialized snapshot)", snap.Scroll.Promptbook)
	}
	if len(snap.Promptbook) != 2 || snap.Promptbook[0].ID != pbProfile.ID ||
		snap.Promptbook[1].ID != pbChat.ID || snap.Promptbook[0].Placement != "instruction" ||
		snap.Promptbook[1].Placement != "post" {
		t.Fatalf("snap.Promptbook = %+v", snap.Promptbook)
	}
	if !snap.Promptbook[0].Scope.Includes(promptscope.Party) {
		t.Fatalf("promptbook scope not normalized to all surfaces: %+v", snap.Promptbook[0].Scope)
	}
	if len(snap.Settings.PromptbookRefs) != 2 ||
		snap.Settings.PromptbookRefs[0] != pbProfile.ID || snap.Settings.PromptbookRefs[1] != pbChat.ID {
		t.Fatalf("snap.Settings.PromptbookRefs = %v, want [%s %s]", snap.Settings.PromptbookRefs, pbProfile.ID, pbChat.ID)
	}
	if snap.Extensions == nil {
		t.Fatal("snap.Extensions is nil; space always wires the extension snapshot")
	}
	if len(snap.RequestRuleRevision) != 64 {
		t.Fatalf("RequestRuleRevision = %q, want 64 hex chars", snap.RequestRuleRevision)
	}
	snapAgain, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("promptSource.Snapshot again: %v", err)
	}
	if snapAgain.RequestRuleRevision != snap.RequestRuleRevision {
		t.Fatalf("RequestRuleRevision not deterministic: %q vs %q", snap.RequestRuleRevision, snapAgain.RequestRuleRevision)
	}

	// Context preview is read-only and stable.
	profileBefore, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get before preview: %v", err)
	}
	preview, err := sp.ContextPreview(ctx, created.ID)
	if err != nil {
		t.Fatalf("ContextPreview: %v", err)
	}
	if preview.ChatID != created.ID || preview.Blocks == nil || len(preview.Blocks) == 0 ||
		preview.Main == nil || preview.Warnings == nil || preview.PartyPrompts == nil {
		t.Fatalf("ContextPreview shape = %+v", preview)
	}
	if preview.Budget == nil || preview.PrefixHash == "" || preview.PromptCacheKey == "" ||
		preview.TokenEstimate <= 0 {
		t.Fatalf("ContextPreview metadata = budget=%v prefix=%q key=%q tokens=%d",
			preview.Budget, preview.PrefixHash, preview.PromptCacheKey, preview.TokenEstimate)
	}
	joined := joinPreviewBlocks(preview.Blocks)
	for _, want := range []string{
		"Card rules Preview World", "Card example text", "Profile promptbook text",
		"Night scenario Preview World", "Night post", "Chat promptbook post",
		"Mira opens the door.", "The scar is a map.", "Mira carries an old scar.", "The reef glows at night.",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("preview blocks missing %q:\n%s", want, joined)
		}
	}
	// Creator's notes are for people: no prompt of a chat has them.
	if raw, err := json.Marshal(preview); err != nil || strings.Contains(string(raw), creatorsNote) {
		t.Fatalf("a prompt has the creator's notes (%v):\n%s", err, raw)
	}
	if preview.LoreActivation == nil {
		t.Fatal("preview.LoreActivation is nil")
	}
	if !containsString(preview.LoreActivation.Baked, "scar") {
		t.Fatalf("lore Baked = %v, want scar", preview.LoreActivation.Baked)
	}
	noteID := sheet.ID + ":note:0"
	if !containsString(preview.LoreActivation.Transient, noteID) {
		t.Fatalf("lore Transient = %v, want %s", preview.LoreActivation.Transient, noteID)
	}
	if preview.LoreActivation.Budget <= 0 || preview.LoreActivation.Used <= 0 ||
		preview.LoreActivation.Warnings == nil {
		t.Fatalf("lore activation = %+v", preview.LoreActivation)
	}
	memberScope := "party:" + partyUpdated.Members[0].ID
	if len(preview.PartyPrompts) != 2 {
		t.Fatalf("PartyPrompts keys = %v, want %s and universe:user", mapKeys(preview.PartyPrompts), memberScope)
	}
	partyPayload, ok := preview.PartyPrompts[memberScope]
	if !ok || partyPayload.Profile != scroll.ProfilePartyPiggyback ||
		partyPayload.ScopeID != memberScope || len(partyPayload.Blocks) == 0 {
		t.Fatalf("party prompt %s = %+v", memberScope, partyPayload)
	}
	universePayload, ok := preview.PartyPrompts["universe:user"]
	if !ok || universePayload.Profile != scroll.ProfileUniverseParty ||
		universePayload.ScopeID != "universe:user" || len(universePayload.Blocks) == 0 {
		t.Fatalf("universe prompt = %+v", universePayload)
	}
	if sp.Scroll.EntryCount() != 0 {
		t.Fatalf("preview created %d scroll entries", sp.Scroll.EntryCount())
	}
	profileAfter, err := sp.Profile.Get(ctx)
	if err != nil || profileAfter.Revision != profileBefore.Revision {
		t.Fatalf("profile revision changed by preview: before=%d after=%d err=%v",
			profileBefore.Revision, profileAfter.Revision, err)
	}

	// Payload preview resolves the chat connection and honors main.
	withMain, err := sp.PayloadPreview(ctx, created.ID, PromptPayloadPreviewOptions{
		Profile: scroll.ProfileScene, Surface: promptscope.User,
		Main: &scroll.Main{Kind: scroll.MainText, Text: "New user line"},
	})
	if err != nil {
		t.Fatalf("PayloadPreview: %v", err)
	}
	if withMain.ChatID != created.ID || withMain.Profile != scroll.ProfileScene ||
		len(withMain.Main) != 1 || withMain.Main[0].Text != "New user line" {
		t.Fatalf("PayloadPreview main = %+v", withMain)
	}
	if withMain.PrefixHash == "" || withMain.PrefixHash != preview.PrefixHash {
		t.Fatalf("PayloadPreview prefix hash = %q, want %q", withMain.PrefixHash, preview.PrefixHash)
	}
	zeroMain, err := sp.PayloadPreview(ctx, created.ID, PromptPayloadPreviewOptions{})
	if err != nil {
		t.Fatalf("PayloadPreview zero main: %v", err)
	}
	if len(zeroMain.Main) != 0 {
		t.Fatalf("zero main preview main = %+v, want empty", zeroMain.Main)
	}
	if sp.Scroll.EntryCount() != 0 {
		t.Fatalf("payload preview created %d scroll entries", sp.Scroll.EntryCount())
	}

	// Disabling the card's request rule changes the rule revision and clearing
	// restores the deterministic original digest.
	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	disabledSnap, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"regex.disabled": []string{"r1"},
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings disable rule: %v", err)
	}
	afterDisable, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot after disable: %v", err)
	}
	if afterDisable.RequestRuleRevision == snap.RequestRuleRevision {
		t.Fatal("disabling request rule did not change RequestRuleRevision")
	}
	clearedSnap, err := sp.Chat.PatchSettings(ctx, created.ID, disabledSnap.Revision, nil, []string{"regex.disabled"})
	if err != nil {
		t.Fatalf("PatchSettings clear disabled: %v", err)
	}
	afterClear, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot after clear: %v", err)
	}
	if afterClear.RequestRuleRevision != snap.RequestRuleRevision {
		t.Fatalf("clearing disabled rule revision = %q, want %q", afterClear.RequestRuleRevision, snap.RequestRuleRevision)
	}

	// Grouped party + grouped universe reaction scopes, then party.enabled=false.
	if _, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: partyUpdated.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			ID: partyUpdated.Members[0].ID, Name: "Mira", CharacterID: sheet.ID,
			Enabled: internalBoolPtr(true), TriggerMode: "normal",
		}},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseGrouped,
		UniverseReaction: party.UniverseReactionGrouped,
	}); err != nil {
		t.Fatalf("Party.Put grouped: %v", err)
	}
	groupedPreview, err := sp.ContextPreview(ctx, created.ID)
	if err != nil {
		t.Fatalf("ContextPreview grouped: %v", err)
	}
	if _, ok := groupedPreview.PartyPrompts["party:group"]; !ok {
		t.Fatalf("grouped party prompts = %v", mapKeys(groupedPreview.PartyPrompts))
	}
	if _, ok := groupedPreview.PartyPrompts["universe:party:group"]; !ok {
		t.Fatalf("grouped universe prompts = %v", mapKeys(groupedPreview.PartyPrompts))
	}
	if _, ok := groupedPreview.PartyPrompts[memberScope]; ok {
		t.Fatalf("grouped party still has individual scope %s", memberScope)
	}
	disabledParty, err := sp.Chat.PatchSettings(ctx, created.ID, clearedSnap.Revision, map[string]any{
		"party.enabled": false,
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings party.enabled=false: %v", err)
	}
	_ = disabledParty
	noPartyPreview, err := sp.ContextPreview(ctx, created.ID)
	if err != nil {
		t.Fatalf("ContextPreview party disabled: %v", err)
	}
	if noPartyPreview.PartyPrompts == nil || len(noPartyPreview.PartyPrompts) != 0 {
		t.Fatalf("party disabled prompts = %v, want empty map", noPartyPreview.PartyPrompts)
	}

	// Chat without a connection errors without panicking.
	noConn, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "No Connection"})
	if err != nil {
		t.Fatalf("Chat.Create no connection: %v", err)
	}
	if _, err := sp.ContextPreview(ctx, noConn.ID); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("ContextPreview no connection err = %v, want not_configured", err)
	}
	if _, err := sp.PayloadPreview(ctx, noConn.ID, PromptPayloadPreviewOptions{}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("PayloadPreview no connection err = %v, want not_configured", err)
	}
}

func TestInternalPromptResolverMalformedRegexAndRuleRevision(t *testing.T) {
	if _, err := decodeProfileRegex(map[string]any{
		"prompting": map[string]any{"regex": "not-an-object"},
	}); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("malformed profile regex err = %v, want internal", err)
	}
	if _, err := decodeCardRegex(json.RawMessage(`not-json`)); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("malformed card regex err = %v, want internal", err)
	}
	profileSet := regex.RuleSet{Request: []regex.Rule{{ID: "r1", Name: "one", Find: "a", Replace: "b"}}}
	rev1, err := requestRuleRevision(emptyRuleSet(), profileSet, nil)
	if err != nil || len(rev1) != 64 {
		t.Fatalf("requestRuleRevision = %q, %v", rev1, err)
	}
	rev2, err := requestRuleRevision(emptyRuleSet(), profileSet, []string{})
	if err != nil || rev2 != rev1 {
		t.Fatalf("requestRuleRevision not deterministic: %q vs %q, %v", rev1, rev2, err)
	}
	disabledRev, err := requestRuleRevision(emptyRuleSet(), profileSet, []string{"r1"})
	if err != nil || disabledRev == rev1 {
		t.Fatalf("disabled export revision = %q, want different from %q (err %v)", disabledRev, rev1, err)
	}
	responseOnly := regex.RuleSet{
		Request:  profileSet.Request,
		Response: []regex.Rule{{ID: "resp", Name: "resp", Find: "x", Replace: "y"}},
	}
	rev3, err := requestRuleRevision(emptyRuleSet(), responseOnly, nil)
	if err != nil || rev3 != rev1 {
		t.Fatalf("response rule changed request revision: %q vs %q (err %v)", rev3, rev1, err)
	}
}

func joinPreviewBlocks(blocks []scroll.Block) string {
	parts := make([]string, 0, len(blocks))
	for _, block := range blocks {
		parts = append(parts, block.Text)
	}
	return strings.Join(parts, "\n")
}

func containsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func mapKeys(m map[string]scroll.Payload) []string {
	out := make([]string, 0, len(m))
	for key := range m {
		out = append(out, key)
	}
	return out
}
