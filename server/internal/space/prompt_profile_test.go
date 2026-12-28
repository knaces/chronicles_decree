package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

func TestInternalPromptProfilePiecesAndLoreSources(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "profile-pieces-conn", 8192)

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Lore World",
		Data: universe.CardData{
			Lorebook: []universe.LoreEntry{
				{Key: "second", Position: 2, Spec: json.RawMessage(`{"description":"Card two {{self}}"}`)},
				{Key: "first", Position: 1, Spec: json.RawMessage(`{"description":"Card one {{self}}"}`)},
			},
			Scenarios: []universe.Scenario{{
				Name: "night", Instruction: "Night raw {{self}} {{image_model}}",
				Greetings: []string{"Night falls."},
			}},
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	book, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "User Book"})
	if err != nil {
		t.Fatalf("Lorebooks.CreateBook: %v", err)
	}
	if _, err := sp.Lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{
		Key: "g4a", Spec: json.RawMessage(`{"description":"User lore {{self}}"}`),
	}); err != nil {
		t.Fatalf("Lorebooks.CreateEntry: %v", err)
	}
	// Attach the user book via the profile default list; new chats materialize
	// it into their lorebook.refs creation snapshot.
	profileBefore, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileBefore.Revision, map[string]any{
		"prompting.lorebook": []any{book.ID},
	}, nil); err != nil {
		t.Fatalf("Profile.Patch prompting.lorebook: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Profile Pieces Chat", UniverseID: card.ID, Scenario: "night", ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	chatBook, err := sp.Chat.CreateLorebook(ctx, created.ID, "Chat Book")
	if err != nil {
		t.Fatalf("Chat.CreateLorebook: %v", err)
	}
	if _, err := sp.Chat.CreateLorebookEntry(ctx, created.ID, chatBook.ID, chat.LorebookEntryInput{
		Key: "g1a", Spec: json.RawMessage(`{"description":"Chat lore G1"}`),
	}); err != nil {
		t.Fatalf("Chat.CreateLorebookEntry: %v", err)
	}

	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}

	// The /db command instruction ships off; one switch adds the shipped text.
	if snap.ActionWriter != "" {
		t.Fatalf("ActionWriter = %q, want off by default", snap.ActionWriter)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profile.Revision, map[string]any{"prompting.scene.action_writer_enabled": true}, nil); err != nil {
		t.Fatalf("enable action writer: %v", err)
	}
	if snap, err = sp.promptSource.Snapshot(ctx, created.ID); err != nil {
		t.Fatalf("Snapshot: %v", err)
	}

	// Scene prompt pieces map from effective profile defaults.
	if !strings.Contains(snap.ActionWriter, "/db chat turn") || !strings.Contains(snap.ActionWriter, "<db>") {
		t.Fatalf("ActionWriter not translated to /db chat turn syntax: %q", snap.ActionWriter)
	}
	if !strings.Contains(snap.COTInstruction, "<preplan>") || snap.FinalInstruction != "" || snap.FinalRole != "system" ||
		snap.ImageModel != "" {
		t.Fatalf("scene pieces = final=%q role=%q image_model=%q",
			snap.FinalInstruction, snap.FinalRole, snap.ImageModel)
	}
	if snap.PartyPrompts.Pre == "" || snap.PartyPrompts.Pre != snap.PartyPrompts.Single ||
		!strings.Contains(snap.PartyPrompts.Single, "It is {{party}}'s turn.") ||
		snap.PartyPrompts.SingleSticky == "" || snap.PartyPrompts.SingleAsked == "" || snap.PartyPrompts.SingleChat == "" || snap.PartyPrompts.Group == "" ||
		snap.PartyPrompts.GroupSticky == "" || snap.PartyPrompts.Post == "" ||
		snap.PartyPrompts.PostPiggyback == "" ||
		snap.PartyPrompts.Example != "" || snap.PartyPrompts.MemberInfo != "" ||
		snap.PartyPrompts.InstructionAppend != "" {
		t.Fatalf("PartyPrompts = %+v", snap.PartyPrompts)
	}
	if snap.UniversePrompts.ReactionHeader != "<party_turn>" ||
		snap.UniversePrompts.ReactionFooter != "</party_turn>" ||
		!strings.HasPrefix(snap.UniversePrompts.Pacing, "Do not advance the scene") ||
		snap.UniversePrompts.Post != "Respond to all actions/dialog of {{party}} as {{universe}}." ||
		snap.UniversePrompts.PostName != "party" ||
		!strings.Contains(snap.UniversePrompts.COT, "<preplan>") || snap.UniversePrompts.Final != "" ||
		!strings.Contains(snap.PartyPrompts.COT, "INTENT:") ||
		snap.UniversePrompts.FinalName != "final" || snap.UniversePrompts.Reactions != "" {
		t.Fatalf("UniversePrompts = %+v", snap.UniversePrompts)
	}
	if !strings.Contains(snap.ImagePrompts.Pre, "Reply with a description for image generation") ||
		snap.ImagePrompts.Style != "" ||
		snap.ImagePrompts.Post != "Return only the comma-separated description, without explanations or markdown." ||
		snap.ImagePrompts.Focus != "the most visually compelling subject in the current scene or the request" ||
		snap.ImagePrompts.Scenario != "Night raw {{self}} {{image_model}}" {
		t.Fatalf("ImagePrompts = %+v", snap.ImagePrompts)
	}

	// Profile lore order: G1 chat -> G2 card (position order) -> G4 user.
	if len(snap.ChatLore) != 4 {
		t.Fatalf("ChatLore len = %d, want 4 (G1+G2+G2+G4): %+v", len(snap.ChatLore), snap.ChatLore)
	}
	wantHomes := []string{lore.HomeChat, lore.HomeUniverse, lore.HomeUniverse, lore.HomeUser}
	for i, want := range wantHomes {
		if snap.ChatLore[i].Home != want {
			t.Fatalf("ChatLore[%d].Home = %q, want %q", i, snap.ChatLore[i].Home, want)
		}
	}
	if snap.ChatLore[1].Name != "first" || snap.ChatLore[1].ID != "1" || snap.ChatLore[1].Self != "Lore World" ||
		snap.ChatLore[2].Name != "second" || snap.ChatLore[2].ID != "2" || snap.ChatLore[2].Self != "Lore World" ||
		snap.ChatLore[3].Name != "g4a" || snap.ChatLore[3].Self != "" {
		t.Fatalf("profile lore = %+v", snap.ChatLore)
	}

	// Scene preview shows G1/G2/G4 order, expands G2 self, keeps G4 literal, and
	// includes the profile scene pieces.
	preview, err := sp.PayloadPreview(ctx, created.ID, PromptPayloadPreviewOptions{
		Profile: scroll.ProfileScene, Surface: promptscope.User,
	})
	if err != nil {
		t.Fatalf("PayloadPreview: %v", err)
	}
	var joined strings.Builder
	for _, block := range preview.Blocks {
		joined.WriteString(block.Text)
		joined.WriteString("\n")
	}
	text := joined.String()
	for _, want := range []string{
		"Chat lore G1", "Card one Lore World", "Card two Lore World", "User lore {{self}}",
		"/db chat turn", "<preplan>",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("preview missing %q:\n%s", want, text)
		}
	}
	for _, order := range []string{"## G1", "## G2", "## G4"} {
		if !strings.Contains(text, order) {
			t.Fatalf("preview missing group %q:\n%s", order, text)
		}
	}
	if strings.Contains(text, "Card one {{self}}") {
		t.Fatalf("G2 self macro stayed literal:\n%s", text)
	}

	// Profile overrides flow into the resolver. The chat holds the scene limit it
	// was made with, so a new profile limit does not reach it.
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"prompting.scene.image_model":        "img-model",
		"prompting.scene.final_role":         "user",
		"prompting.party.example":            "Party example",
		"prompting.party.member_info":        "Member info",
		"prompting.party.instruction_append": "Append note",
		"party.world_advance":                "beat",
		"prompting.image.focus":              "user",
	}, nil); err != nil {
		t.Fatalf("Profile.Patch prompt pieces: %v", err)
	}
	patched, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot patched: %v", err)
	}
	if patched.ImageModel != "img-model" || patched.FinalRole != "user" ||
		patched.PartyPrompts.Example != "Party example" ||
		patched.PartyPrompts.MemberInfo != "Member info" ||
		patched.PartyPrompts.InstructionAppend != "Append note" ||
		!strings.HasPrefix(patched.UniversePrompts.Pacing, "Do not advance the scene") ||
		!strings.Contains(patched.ImagePrompts.Focus, "{{user}}") {
		t.Fatalf("patched pieces = image=%q role=%q party=%+v universe=%+v imagePrompts=%+v",
			patched.ImageModel, patched.FinalRole, patched.PartyPrompts,
			patched.UniversePrompts, patched.ImagePrompts)
	}

	// A chat made now starts from the new limit and can change it for itself;
	// clearing goes back to the profile's.
	later, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Later", UniverseID: card.ID, ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create later: %v", err)
	}
	pacing := func(want string) {
		t.Helper()
		snap, err := sp.promptSource.Snapshot(ctx, later.ID)
		if err != nil || !strings.Contains(snap.UniversePrompts.Pacing, want) {
			t.Fatalf("Pacing = %q, %v, want %q", snap.UniversePrompts.Pacing, err, want)
		}
	}
	change := func(patch map[string]any, clear []string) error {
		t.Helper()
		own, err := sp.Chat.GetSettings(ctx, later.ID)
		if err != nil {
			t.Fatalf("GetSettings: %v", err)
		}
		_, err = sp.Chat.PatchSettings(ctx, later.ID, own.Revision, patch, clear)
		return err
	}
	pacing("up to one beat")
	for level, want := range map[string]string{
		"none": "Do not advance", "micro_beat": "up to one micro-beat", "half_beat": "up to half a beat", "full_turn": "up to one full turn",
	} {
		if err := change(map[string]any{party.SettingWorldAdvance: level}, nil); err != nil {
			t.Fatalf("set %s: %v", level, err)
		}
		pacing(want)
	}
	if err := change(map[string]any{party.SettingWorldAdvance: "far"}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown limit = %v, want a validation error", err)
	}
	if err := change(nil, []string{party.SettingWorldAdvance}); err != nil {
		t.Fatalf("clear: %v", err)
	}
	pacing("up to one beat")
}

func TestInternalPromptResolverProfileLoreSkipsMalformed(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	r := &promptProfileResolver{lorebooks: sp.Lorebooks}
	card := &universe.Card{
		DisplayName: "Malformed World",
		Data: universe.CardData{
			Lorebook: []universe.LoreEntry{
				{Key: "broken-json", Position: 0, Spec: json.RawMessage(`not-json`)},
				{Key: "good", Position: 1, Spec: json.RawMessage(`{"description":"valid {{self}}"}`)},
				{Key: "empty-desc", Position: 2, Spec: json.RawMessage(`{}`)},
			},
		},
	}
	entries, err := r.profileLore(ctx, card, "Malformed World", []string{}, nil)
	if err != nil {
		t.Fatalf("profileLore: %v", err)
	}
	if len(entries) != 1 || entries[0].Name != "good" || entries[0].ID != "2" ||
		entries[0].Self != "Malformed World" || entries[0].Home != lore.HomeUniverse {
		t.Fatalf("profileLore malformed skip = %+v", entries)
	}
	// No attachment list means no G4 user lore entries.
	views, err := sp.Lorebooks.LoreEntries(ctx)
	if err != nil {
		t.Fatalf("LoreEntries: %v", err)
	}
	if len(views) != 0 {
		t.Fatalf("fixture unexpectedly has user entries: %+v", views)
	}
}
