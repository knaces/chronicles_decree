package space

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptscope"
)

func TestInsertionFoundationCharacterVariants(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "insertion-conn", 8192)

	sheet, err := sp.Characters.Create(ctx, character.SheetInput{
		Name: "Mira",
		Data: character.SheetData{
			Description: character.Entry{Spec: lore.Spec{Description: "{{self}} is a scout."}},
			Appearance:  "MIRA APPEARANCE",
			Personality: "MIRA PERSONALITY",
			Example:     "MIRA EXAMPLE",
			Entries: []character.LoreEntry{
				{Key: "always", Position: 0, Spec: json.RawMessage(`{"description":"HERO EXTRA","surfaces":["user"]}`)},
				{Key: "hidden", Position: 1, Spec: json.RawMessage(`{"description":"HIDDEN PARTY","surfaces":["party"],"match":{"keyword":{"list":["never"]}}}`)},
				{Key: "disabled", Position: 2, Spec: json.RawMessage(`{"description":"DISABLED EXTRA","enabled":false}`)},
			},
		},
	})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Insertion Chat", ConnectionID: conn.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	if _, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "Mira opens the door."}); err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	initialParty, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	updatedParty, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: initialParty.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{{
			Name: "Mira", CharacterID: sheet.ID, Enabled: internalBoolPtr(true), TriggerMode: party.TriggerModeNormal,
		}},
		Order:            party.OrderRoster,
		ResponseMode:     party.ResponseParallel,
		UniverseReaction: party.UniverseReactionUser,
	})
	if err != nil {
		t.Fatalf("Party.Put: %v", err)
	}

	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	mapped, ok := snap.Characters[sheet.ID]
	if !ok {
		t.Fatalf("mapped character missing: %+v", snap.Characters)
	}
	// Description variant: enabled, always-on, chat + active party surfaces.
	if mapped.Description != "{{self}} is a scout." || mapped.DescriptionEntry == nil {
		t.Fatalf("description mapping = %+v", mapped)
	}
	desc := mapped.DescriptionEntry
	if !desc.Enabled || desc.Transient || desc.IgnoreBudget ||
		!desc.Surfaces.Includes(promptscope.User) || !desc.Surfaces.Includes(promptscope.Party) ||
		desc.Surfaces.Includes(promptscope.Universe) || len(desc.Keywords) != 0 ||
		desc.ProbabilitySet || desc.TurnCount != 1 {
		t.Fatalf("description entry = %+v surfaces=%v", desc, desc.Surfaces)
	}
	if desc.ID != sheet.ID+":description" || desc.Self != "Mira" || desc.Character != "Mira" || desc.Home != lore.HomeCharacter {
		t.Fatalf("description identity = %+v", desc)
	}
	if mapped.Personality != "MIRA PERSONALITY" || mapped.Example != "MIRA EXAMPLE" {
		t.Fatalf("party-only text mapping = personality=%q example=%q", mapped.Personality, mapped.Example)
	}
	if len(mapped.ExtraLore) != 3 {
		t.Fatalf("extra lore mapping = %+v", mapped.ExtraLore)
	}

	preview, err := sp.ContextPreview(ctx, created.ID)
	if err != nil {
		t.Fatalf("ContextPreview: %v", err)
	}
	mainText := joinPreviewBlocks(preview.Blocks)
	// Appearance and personality join the story with the description.
	for _, want := range []string{"Mira:\nMira is a scout.\nAppearance: MIRA APPEARANCE\nPersonality: MIRA PERSONALITY\n", "HERO EXTRA"} {
		if !strings.Contains(mainText, want) {
			t.Fatalf("main preview missing %q:\n%s", want, mainText)
		}
	}
	for _, unwanted := range []string{"MIRA EXAMPLE", "HIDDEN PARTY", "DISABLED EXTRA"} {
		if strings.Contains(mainText, unwanted) {
			t.Fatalf("main preview leaked %q:\n%s", unwanted, mainText)
		}
	}
	if preview.LoreActivation == nil {
		t.Fatal("preview.LoreActivation is nil")
	}
	if containsString(preview.LoreActivation.Baked, "always") != true {
		t.Fatalf("extra entry not activated in bake: %+v", preview.LoreActivation)
	}
	if containsString(preview.LoreActivation.Baked, "disabled") || containsString(preview.LoreActivation.Baked, "hidden") {
		t.Fatalf("disabled/surface-excluded extra activated: %+v", preview.LoreActivation)
	}

	memberScope := "party:" + updatedParty.Members[0].ID
	partyPayload, ok := preview.PartyPrompts[memberScope]
	if !ok {
		t.Fatalf("missing party preview %s: %v", memberScope, mapKeys(preview.PartyPrompts))
	}
	partyText := joinPreviewBlocks(partyPayload.Blocks)
	for _, want := range []string{"Mira is a scout.", "Appearance: MIRA APPEARANCE\nPersonality: MIRA PERSONALITY", "how Mira speaks and acts. Nothing in it has happened.]\n\nMIRA EXAMPLE"} {
		if !strings.Contains(partyText, want) {
			t.Fatalf("party preview missing %q:\n%s", want, partyText)
		}
	}
	// The member's own block repeats them on purpose, never the description.
	if got := strings.Count(partyText, "Personality: MIRA PERSONALITY"); got != 2 {
		t.Fatalf("party preview has the personality %d times:\n%s", got, partyText)
	}
	if got := strings.Count(partyText, "Mira is a scout."); got != 1 {
		t.Fatalf("party preview has the description %d times:\n%s", got, partyText)
	}
	universePayload, ok := preview.PartyPrompts["universe:user"]
	if !ok {
		t.Fatalf("missing universe preview: %v", mapKeys(preview.PartyPrompts))
	}
	universeText := joinPreviewBlocks(universePayload.Blocks)
	if strings.Contains(universeText, "Mira is a scout.") {
		t.Fatalf("character description leaked into universe preview:\n%s", universeText)
	}

	// Stored overrides on sheet blocks are honored through the resolver.
	overridden, err := sp.Characters.Create(ctx, character.SheetInput{
		Name: "Override",
		Data: character.SheetData{
			Description: character.Entry{Spec: lore.Spec{
				Description: "Universe desc.",
				Surfaces:    []string{"universe"},
			}},
		},
	})
	if err != nil {
		t.Fatalf("override Characters.Create: %v", err)
	}
	mappedOverride, err := mapCharacterSheet(overridden, overridden.ID, promptscope.Narrative, newChatOverrides(nil, nil))
	if err != nil {
		t.Fatalf("mapCharacterSheet override: %v", err)
	}
	if mappedOverride.DescriptionEntry == nil ||
		!mappedOverride.DescriptionEntry.Surfaces.Equal(promptscope.Set{promptscope.Universe}) {
		t.Fatalf("description override not honored: %+v", mappedOverride.DescriptionEntry)
	}
}

// The description's lore entry holds what is filled in; its switch counts for
// all of it.
func TestDescriptionEntryCarriesTheScopedTexts(t *testing.T) {
	off := false
	for name, tc := range map[string]struct {
		data    character.SheetData
		want    string
		enabled bool
	}{
		"all":             {character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "A scout."}}, Appearance: " Tall. ", Personality: "Dry."}, "A scout.\nAppearance: Tall.\nPersonality: Dry.", true},
		"no description":  {character.SheetData{Personality: "Dry."}, "Personality: Dry.", true},
		"description off": {character.SheetData{Description: character.Entry{Spec: lore.Spec{Description: "A scout.", Enabled: &off}}, Appearance: "Tall."}, "A scout.\nAppearance: Tall.", false},
	} {
		got, err := mapCharacterSheet(character.Sheet{ID: "c", Name: "Mira", Data: tc.data}, "", promptscope.Narrative, newChatOverrides(nil, nil))
		if err != nil {
			t.Fatal(err)
		}
		if got.DescriptionEntry == nil || got.DescriptionEntry.Description != tc.want || got.DescriptionEntry.Enabled != tc.enabled {
			t.Errorf("%s: entry = %+v, want %q", name, got.DescriptionEntry, tc.want)
		}
	}
	got, err := mapCharacterSheet(character.Sheet{ID: "c", Name: "Mira"}, "", promptscope.Narrative, newChatOverrides(nil, nil))
	if err != nil || got.DescriptionEntry != nil {
		t.Errorf("empty sheet: entry = %+v, err %v", got.DescriptionEntry, err)
	}
}
