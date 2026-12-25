package space

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/universe"
)

func TestImageStyleLayersFromProfileScenarioAndChat(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Style World",
		Data: universe.CardData{Scenarios: []universe.Scenario{{
			Name: "neon", Instruction: "Neon rules", ImageStyle: "scenario-neon",
			Greetings: []string{"Lights on."},
		}}},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	patchSpaceProfile(t, sp, map[string]any{"prompting.image.style": "profile-oil"}, nil)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Style Chat", UniverseID: card.ID, Scenario: "neon",
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if snap.Scenario == nil || snap.Scenario.ImageStyle != "scenario-neon" {
		t.Fatalf("snapshot scenario = %+v", snap.Scenario)
	}
	prov := imageSettingsProvider{profile: sp.Profile, defs: sp.defs, chat: sp.Chat, universes: sp.Universes}
	layers, err := prov.StyleLayers(ctx, created.ID)
	if err != nil {
		t.Fatalf("StyleLayers: %v", err)
	}
	if layers.Profile != "profile-oil" || layers.Scenario != "scenario-neon" || layers.ChatOverride != "" {
		t.Fatalf("style layers = %+v", layers)
	}
	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, map[string]any{
		"image.style": "chat-water",
	}, nil); err != nil {
		t.Fatalf("PatchSettings image.style: %v", err)
	}
	layers, err = prov.StyleLayers(ctx, created.ID)
	if err != nil || layers.ChatOverride != "chat-water" {
		t.Fatalf("chat style layer = %+v, %v", layers, err)
	}
	settings, err = sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings clear: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, nil, []string{"image.style"}); err != nil {
		t.Fatalf("clear image.style: %v", err)
	}
	layers, err = prov.StyleLayers(ctx, created.ID)
	if err != nil || layers.ChatOverride != "" || layers.Scenario != "scenario-neon" {
		t.Fatalf("cleared style layers = %+v, %v", layers, err)
	}
	// Entity/profile-only resolution has no scenario or chat layers.
	entityLayers, err := prov.StyleLayers(ctx, "")
	if err != nil || entityLayers.Profile != "profile-oil" || entityLayers.Scenario != "" || entityLayers.ChatOverride != "" {
		t.Fatalf("entity style layers = %+v, %v", entityLayers, err)
	}
}

func TestProfilePartyRolePairAndImageTextRoleValidation(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	apiID := seedProviderAPIInternal(t, sp)
	chatConnA := createTypedConnectionInternal(t, sp, apiID, "pair-chat-a", "chat", 4096)
	chatConnB := createTypedConnectionInternal(t, sp, apiID, "pair-chat-b", "chat", 4096)
	textConn := createTypedConnectionInternal(t, sp, apiID, "image-text-chat", "chat", 4096)
	imageConn := createTypedConnectionInternal(t, sp, apiID, "image-only", "image", 4096)

	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	assertInvalid := func(patch map[string]any, clear []string, wantDetail string) {
		t.Helper()
		_, perr := sp.Profile.Patch(ctx, snap.Revision, patch, clear)
		if !apperr.Is(perr, apperr.CodeValidation) {
			t.Fatalf("Profile.Patch(%v,%v) err = %v, want validation", patch, clear, perr)
		}
		ae, _ := apperr.From(perr)
		detail, _ := ae.Details["detail"].(string)
		if detail != wantDetail {
			t.Fatalf("validation detail = %q, want %q", detail, wantDetail)
		}
	}
	pairDetail := "party.role.response_connection_id and party.role.generation_connection_id must be set together"
	assertInvalid(map[string]any{"party.role.response_connection_id": chatConnA.ID}, nil, pairDetail)
	assertInvalid(map[string]any{"party.role.generation_connection_id": chatConnB.ID}, nil, pairDetail)
	assertInvalid(map[string]any{"image.text_connection_id": "missing-connection"}, nil,
		"image.text_connection_id: connection not found")
	assertInvalid(map[string]any{"image.text_connection_id": imageConn.ID}, nil,
		"image.text_connection_id: must reference a chat connection")

	valid, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{
		"party.role.response_connection_id":   chatConnA.ID,
		"party.role.generation_connection_id": chatConnB.ID,
		"image.text_connection_id":            textConn.ID,
	}, nil)
	if err != nil {
		t.Fatalf("Profile.Patch valid pair/text role: %v", err)
	}
	// Clearing only one half of the pair rejects without mutating config.
	if _, err := sp.Profile.Patch(ctx, valid.Revision, nil, []string{"party.role.response_connection_id"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("clear one pair key err = %v, want validation", err)
	}
	// The image-text role reference blocks connection deletion.
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, textConn.ID, textConn.Revision); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("delete referenced image-text connection err = %v, want conflict", err)
	}
	cleared, err := sp.Profile.Patch(ctx, valid.Revision, nil, []string{
		"party.role.response_connection_id",
		"party.role.generation_connection_id",
		"image.text_connection_id",
	})
	if err != nil {
		t.Fatalf("Profile.Patch clear pair/text role: %v", err)
	}
	if cleared.Revision != valid.Revision+1 {
		t.Fatalf("cleared revision = %d, want %d", cleared.Revision, valid.Revision+1)
	}
	if err := sp.Providers.DeleteConnectionWithRevision(ctx, textConn.ID, textConn.Revision); err != nil {
		t.Fatalf("delete image-text connection after clear: %v", err)
	}
}

func TestChatCastSeedingFromUniverseCard(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	sheet, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Mira"})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Cast World",
		Data: universe.CardData{Cast: []universe.CastRow{
			{Key: "mira", Name: "Mira", CharacterID: sheet.ID},
			{Key: "jax", Name: "Jax"},
		}},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Cast Chat", UniverseID: card.ID})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	initial, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	if initial.Revision != 1 || len(initial.Members) != 2 {
		t.Fatalf("seeded party = %+v", initial)
	}
	mira, jax := initial.Members[0], initial.Members[1]
	if mira.ID != "1" || mira.Name != "Mira" || mira.CharacterID != sheet.ID ||
		!mira.Enabled || mira.Present || mira.TriggerMode != party.TriggerModeNormal ||
		mira.LastSpokeTurn != 0 || len(mira.Triggers) != 0 || len(mira.Toggles) != 0 ||
		len(mira.Overrides) != 0 || mira.ConnectionID != "" {
		t.Fatalf("seeded cast member 1 = %+v", mira)
	}
	if jax.ID != "2" || jax.Name != "Jax" || jax.CharacterID != "" || !jax.Enabled || jax.Present {
		t.Fatalf("seeded name-only cast member 2 = %+v", jax)
	}
	// Roster ids continue from the seeded sequence.
	updated, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: initial.Revision,
		User:             party.UserInput{Name: "Knace"},
		Members: []party.MemberInput{
			{ID: "1", Name: "Mira", CharacterID: sheet.ID, TriggerMode: "normal"},
			{ID: "2", Name: "Jax", TriggerMode: "normal"},
			{Name: "Juno", TriggerMode: "normal"},
		},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	})
	if err != nil {
		t.Fatalf("Party.Put after seed: %v", err)
	}
	if len(updated.Members) != 3 || updated.Members[2].ID != "3" || updated.Members[2].Name != "Juno" {
		t.Fatalf("new member after cast seed = %+v", updated.Members)
	}

	// A cast row with an unknown character ref fails chat creation loudly and
	// leaves no registry row or files behind.
	badCard, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Bad Cast World",
		Data: universe.CardData{Cast: []universe.CastRow{
			{Key: "ghost", Name: "Ghost", CharacterID: "missing-character"},
		}},
	})
	if err != nil {
		t.Fatalf("Universes.Create bad cast: %v", err)
	}
	if _, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Bad Cast Chat", UniverseID: badCard.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown cast character err = %v, want validation", err)
	}
	chats, err := sp.Chat.List(ctx)
	if err != nil {
		t.Fatalf("Chat.List: %v", err)
	}
	for _, item := range chats {
		if item.Name == "Bad Cast Chat" {
			t.Fatalf("failed cast seeding left chat registry row: %+v", item)
		}
	}
}

func TestUniverseEntityImageSpaceHooksAndHints(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	imageConn := seedInternalImageConnection(t, sp)
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Eldoria",
		Tags: []string{"fantasy"},
		Data: universe.CardData{Note: "Sunken realm"},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	info := imageEntityInfo(sp.Characters, sp.Universes)
	details, err := info(ctx, "universe", card.ID)
	if err != nil {
		t.Fatalf("imageEntityInfo universe: %v", err)
	}
	if details.Name != card.DisplayName || details.Description != "Sunken realm" ||
		len(details.Tags) != 1 || details.Tags[0] != "fantasy" {
		t.Fatalf("universe details = %+v", details)
	}
	if _, err := info(ctx, "universe", "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing universe details err = %v, want not_found", err)
	}
	if _, err := info(ctx, "bogus", card.ID); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bogus kind details err = %v, want validation", err)
	}
	exists := generationOwnerExists(sp.Chat, sp.Characters, sp.Universes)
	if err := exists(ctx, generation.Owner{Kind: generation.OwnerUniverse, ID: card.ID}); err != nil {
		t.Fatalf("universe owner exists: %v", err)
	}
	if err := exists(ctx, generation.Owner{Kind: generation.OwnerUniverse, ID: "missing"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing universe owner err = %v, want not_found", err)
	}
	settings := imageSettingsProvider{profile: sp.Profile, defs: sp.defs, chat: sp.Chat, universes: sp.Universes}
	hintFn := composeAdmissionHint(sp.Providers, settings, nil, func() *guided.Manager { return sp.Guided })
	hint, err := hintFn(ctx, generation.AdmissionHintRequest{
		Owner:      generation.Owner{Kind: generation.OwnerUniverse, ID: card.ID},
		Kind:       generation.KindEntityImage,
		ActionType: "image.generate",
		Payload:    map[string]any{"mode": "raw", "prompt": "x"},
	})
	if err != nil || hint.ConnBucket != imageConn.ID || hint.PoolKey == "" {
		t.Fatalf("universe image admission hint = %+v, %v", hint, err)
	}
	prepared, err := sp.Images.PrepareAction(ctx, generation.Owner{Kind: generation.OwnerUniverse, ID: card.ID},
		"image.generate", map[string]any{"mode": "raw", "prompt": "x"})
	if err != nil {
		t.Fatalf("PrepareAction universe: %v", err)
	}
	snapMap, ok := prepared["snapshot"].(map[string]any)
	if !ok || snapMap["connection_id"] != imageConn.ID {
		t.Fatalf("universe prepared snapshot = %#v", prepared["snapshot"])
	}
	if err := sp.Images.ValidateAction(ctx, generation.Owner{Kind: generation.OwnerUniverse, ID: "missing"},
		"image.generate", map[string]any{"mode": "raw", "prompt": "x"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing universe validate err = %v, want not_found", err)
	}
}

func TestScenarioImageStyleIgnoresLegacyScopeFields(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Legacy Scope World",
		Data: universe.CardData{Scenarios: []universe.Scenario{{
			Name: "night", Instruction: "Legacy scenario {{self}}", PostInstruction: "Legacy post",
			ImageStyle: "legacy-style", Greetings: []string{"Hello"},
		}}},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	apiID := seedProviderAPIInternal(t, sp)
	conn := createConnectionInternal(t, sp, apiID, "legacy-scope-conn", 8192)
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Legacy Scope Chat", UniverseID: card.ID, Scenario: "night", ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	preview, err := sp.PayloadPreview(ctx, created.ID, PromptPayloadPreviewOptions{})
	if err != nil {
		t.Fatalf("PayloadPreview: %v", err)
	}
	var joined strings.Builder
	for _, block := range preview.Blocks {
		joined.WriteString(block.Text)
		joined.WriteString("\n")
	}
	if !strings.Contains(joined.String(), "Legacy scenario Legacy Scope World") || !strings.Contains(joined.String(), "Legacy post") {
		t.Fatalf("scenario blocks missing from preview: %s", joined.String())
	}
	snap, err := sp.promptSource.Snapshot(ctx, created.ID)
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if snap.Scenario == nil || snap.Scenario.ImageStyle != "legacy-style" {
		t.Fatalf("scenario image style snapshot = %+v", snap.Scenario)
	}
}
