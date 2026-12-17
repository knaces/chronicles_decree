package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

func TestInternalChatCreationSnapshotsProfileDefaults(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "snapshot-conn", 8192)

	pb1, err := sp.Promptbook.Create(ctx, promptbook.Input{Name: "Default PB", Placement: "instruction", Text: "default pb"})
	if err != nil {
		t.Fatalf("Promptbook.Create pb1: %v", err)
	}
	pb2, err := sp.Promptbook.Create(ctx, promptbook.Input{Name: "Caller PB", Placement: "post", Text: "caller pb"})
	if err != nil {
		t.Fatalf("Promptbook.Create pb2: %v", err)
	}
	lb1, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Default Book"})
	if err != nil {
		t.Fatalf("CreateBook lb1: %v", err)
	}
	if _, err := sp.Lorebooks.CreateEntry(ctx, lb1.ID, lorebook.EntryInput{
		Key: "default-entry", Spec: json.RawMessage(`{"description":"Default book lore"}`),
	}); err != nil {
		t.Fatalf("CreateEntry lb1: %v", err)
	}
	lb2, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Caller Book"})
	if err != nil {
		t.Fatalf("CreateBook lb2: %v", err)
	}
	if _, err := sp.Lorebooks.CreateEntry(ctx, lb2.ID, lorebook.EntryInput{
		Key: "caller-entry", Spec: json.RawMessage(`{"description":"Caller book lore"}`),
	}); err != nil {
		t.Fatalf("CreateEntry lb2: %v", err)
	}

	snapProfile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snapProfile.Revision, map[string]any{
		"prompting.promptbook": []any{pb1.ID},
		"prompting.lorebook":   []any{lb1.ID},
	}, nil); err != nil {
		t.Fatalf("Profile.Patch defaults: %v", err)
	}

	first, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "First", ConnectionID: conn.ID,
		PromptbookRefs: []string{pb2.ID},
		LorebookRefs:   []string{lb2.ID},
	})
	if err != nil {
		t.Fatalf("Chat.Create first: %v", err)
	}
	settings, err := sp.Chat.GetSettings(ctx, first.ID)
	if err != nil {
		t.Fatalf("GetSettings first: %v", err)
	}
	refs := settings.Values[chat.SettingPromptbookRefs].([]any)
	if len(refs) != 2 || refs[0] != pb1.ID || refs[1] != pb2.ID {
		t.Fatalf("promptbook.refs snapshot = %v, want [%s %s]", refs, pb1.ID, pb2.ID)
	}
	loreRefs := settings.Values[chat.SettingLorebookRefs].([]any)
	if len(loreRefs) != 2 || loreRefs[0] != lb1.ID || loreRefs[1] != lb2.ID {
		t.Fatalf("lorebook.refs snapshot = %v, want [%s %s]", loreRefs, lb1.ID, lb2.ID)
	}

	before, err := sp.promptSource.Snapshot(ctx, first.ID)
	if err != nil {
		t.Fatalf("Snapshot before profile edit: %v", err)
	}
	if len(before.Promptbook) != 2 || before.Promptbook[0].ID != pb1.ID || before.Promptbook[1].ID != pb2.ID {
		t.Fatalf("before Promptbook = %+v", before.Promptbook)
	}
	var g4 []string
	for _, entry := range before.ChatLore {
		if entry.Home == "user" {
			g4 = append(g4, entry.Description)
		}
	}
	if len(g4) != 2 || g4[0] != "Default book lore" || g4[1] != "Caller book lore" {
		t.Fatalf("attached G4 lore = %v", g4)
	}

	// Profile default edits never rewrite existing chat snapshots.
	snapProfile, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get again: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snapProfile.Revision, map[string]any{
		"prompting.promptbook": []any{pb2.ID},
		"prompting.lorebook":   []any{lb2.ID},
	}, nil); err != nil {
		t.Fatalf("Profile.Patch new defaults: %v", err)
	}
	after, err := sp.promptSource.Snapshot(ctx, first.ID)
	if err != nil {
		t.Fatalf("Snapshot after profile edit: %v", err)
	}
	if len(after.Promptbook) != 2 || after.Promptbook[0].ID != pb1.ID || after.Promptbook[1].ID != pb2.ID {
		t.Fatalf("after profile edit Promptbook = %+v", after.Promptbook)
	}
	g4 = nil
	for _, entry := range after.ChatLore {
		if entry.Home == "user" {
			g4 = append(g4, entry.Description)
		}
	}
	if len(g4) != 2 || g4[0] != "Default book lore" || g4[1] != "Caller book lore" {
		t.Fatalf("after profile edit G4 lore = %v", g4)
	}

	second, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Second", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create second: %v", err)
	}
	secondSettings, err := sp.Chat.GetSettings(ctx, second.ID)
	if err != nil {
		t.Fatalf("GetSettings second: %v", err)
	}
	refs = secondSettings.Values[chat.SettingPromptbookRefs].([]any)
	if len(refs) != 1 || refs[0] != pb2.ID {
		t.Fatalf("second promptbook.refs = %v, want [%s]", refs, pb2.ID)
	}
	loreRefs = secondSettings.Values[chat.SettingLorebookRefs].([]any)
	if len(loreRefs) != 1 || loreRefs[0] != lb2.ID {
		t.Fatalf("second lorebook.refs = %v, want [%s]", loreRefs, lb2.ID)
	}

	// Unknown creation refs reject before any chat write.
	if _, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Bad", ConnectionID: conn.ID, LorebookRefs: []string{"missing-book"},
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown lorebook ref err = %v, want validation", err)
	}
	// Chat settings patch validates lorebook.refs against profile books.
	if _, err := sp.Chat.PatchSettings(ctx, first.ID, settings.Revision, map[string]any{
		chat.SettingLorebookRefs: []string{"missing-book"},
	}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid patched lorebook.refs err = %v, want validation", err)
	}
}

func TestInternalPromptRegexSelfScopeSeparation(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "regex-conn", 8192)

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Preview World",
		Data: universe.CardData{
			Instructions: []universe.InstructionSet{{Name: "core", Instructions: "Alpha Beta", DefaultToggle: true}},
			Regex:        json.RawMessage(`{"request":[{"id":"card-rule","name":"card-rule","find":"Alpha","replace":"{{self}}","targets":["user_message"],"instruction":true}]}`),
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	snapProfile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snapProfile.Revision, map[string]any{
		"prompting.regex": map[string]any{
			"request": []any{map[string]any{
				"id": "profile-rule", "name": "profile-rule",
				"find": "Beta", "replace": "{{self}}",
				"targets": []any{"user_message"}, "instruction": true,
			}},
			"response": []any{},
		},
	}, nil); err != nil {
		t.Fatalf("Profile.Patch regex: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Regex Self", UniverseID: card.ID, ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if len(snap.CardRules.Request) != 1 || len(snap.ProfileRules.Request) != 1 {
		t.Fatalf("scoped rules = card:%+v profile:%+v", snap.CardRules.Request, snap.ProfileRules.Request)
	}
	engine := scroll.CompileRules(snap, "Knace", "Preview World")
	if engine == nil {
		t.Fatal("CompileRules returned nil")
	}
	got := engine.ApplyRequest("Alpha Beta", regex.TargetUserMessage, regex.GroupInstruction, 0)
	if got != "Preview World {{self}}" {
		t.Fatalf("request rule self scope = %q, want card self expanded and profile self literal", got)
	}
}
