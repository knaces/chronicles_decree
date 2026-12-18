package space

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/universe"
)

func assertEntityReferenced(t *testing.T, err error, wantSubs ...string) {
	t.Helper()
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("delete err = %v, want conflict", err)
	}
	ae, _ := apperr.From(err)
	if !strings.Contains(ae.Message, "is referenced by") {
		t.Fatalf("conflict message = %q", ae.Message)
	}
	refs, ok := ae.Details["references"].([]string)
	if !ok || len(refs) == 0 {
		t.Fatalf("conflict references detail = %#v", ae.Details)
	}
	for _, sub := range wantSubs {
		found := false
		for _, ref := range refs {
			if strings.Contains(ref, sub) {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("references %v missing %q", refs, sub)
		}
	}
}

func TestInternalSpaceEntityDeleteReferenceGuards(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)

	hero, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Hero"})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	persona, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Persona"})
	if err != nil {
		t.Fatalf("Characters.Create persona: %v", err)
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Ref World",
		Data: universe.CardData{Cast: []universe.CastRow{{Key: "hero", Name: "Hero", CharacterID: hero.ID}}},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	pb, err := sp.Promptbook.Create(ctx, promptbook.Input{Name: "Ref PB", Placement: "instruction", Text: "pb"})
	if err != nil {
		t.Fatalf("Promptbook.Create: %v", err)
	}
	lb, err := sp.Lorebooks.CreateBook(ctx, lorebook.BookInput{Name: "Ref LB"})
	if err != nil {
		t.Fatalf("Lorebooks.CreateBook: %v", err)
	}
	profileSnap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"prompting.promptbook":    []any{pb.ID},
		"prompting.lorebook":      []any{lb.ID},
		"party.user_character_id": persona.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch defaults: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Ref Chat", UniverseID: card.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	partyState, err := sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get: %v", err)
	}
	if _, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: partyState.Revision,
		User:             party.UserInput{Name: "Player"},
		Members: []party.MemberInput{{
			Name: "Hero", CharacterID: hero.ID, TriggerMode: party.TriggerModeNormal,
		}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	}); err != nil {
		t.Fatalf("Party.Put: %v", err)
	}

	// Every entity delete is blocked while referenced, naming the refs.
	assertEntityReferenced(t, sp.Universes.Delete(ctx, card.ID, card.Revision),
		"chat:"+created.ID+"(universe_id)")
	assertEntityReferenced(t, sp.Characters.Delete(ctx, hero.ID, hero.Revision),
		"universe:"+card.ID+"(cast:hero)", "chat:"+created.ID+"(party.character_id)")
	assertEntityReferenced(t, sp.Characters.Delete(ctx, persona.ID, persona.Revision),
		"profile:party.user_character_id")
	assertEntityReferenced(t, sp.Promptbook.Delete(ctx, pb.ID, pb.Revision),
		"profile:prompting.promptbook", "chat:"+created.ID+"(promptbook.refs)")
	assertEntityReferenced(t, sp.Lorebooks.DeleteBook(ctx, lb.ID, lb.Revision),
		"profile:prompting.lorebook", "chat:"+created.ID+"(lorebook.refs)")

	// Clearing chat and profile references unblocks each delete.
	settings, err := sp.Chat.GetSettings(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := sp.Chat.PatchSettings(ctx, created.ID, settings.Revision, nil, []string{
		chat.SettingUniverseID, chat.SettingPromptbookRefs, chat.SettingLorebookRefs,
	}); err != nil {
		t.Fatalf("PatchSettings clear refs: %v", err)
	}
	partyState, err = sp.Party.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Party.Get after clear: %v", err)
	}
	if _, err := sp.Party.Put(ctx, created.ID, party.PutInput{
		ExpectedRevision: partyState.Revision,
		User:             party.UserInput{Name: "Player"},
		Members: []party.MemberInput{{
			Name: "Hero", CharacterID: "", TriggerMode: party.TriggerModeNormal,
		}},
		Order: party.OrderRoster, ResponseMode: party.ResponseIndividual,
		UniverseReaction: party.UniverseReactionOff,
	}); err != nil {
		t.Fatalf("Party.Put clear character: %v", err)
	}
	currentCard, err := sp.Universes.Get(ctx, card.ID)
	if err != nil {
		t.Fatalf("Universes.Get: %v", err)
	}
	if _, err := sp.Universes.Update(ctx, card.ID, currentCard.Revision, universe.CardInput{
		Name: "Ref World", Data: universe.CardData{},
	}); err != nil {
		t.Fatalf("Universes.Update clear cast: %v", err)
	}
	profileSnap, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, profileSnap.Revision, map[string]any{
		"prompting.promptbook":    []any{},
		"prompting.lorebook":      []any{},
		"party.user_character_id": "",
	}, nil); err != nil {
		t.Fatalf("Profile.Patch clear defaults: %v", err)
	}

	if err := sp.Characters.Delete(ctx, hero.ID, hero.Revision); err != nil {
		t.Fatalf("character delete after clear: %v", err)
	}
	if err := sp.Characters.Delete(ctx, persona.ID, persona.Revision); err != nil {
		t.Fatalf("persona delete after clear: %v", err)
	}
	if err := sp.Promptbook.Delete(ctx, pb.ID, pb.Revision); err != nil {
		t.Fatalf("promptbook delete after clear: %v", err)
	}
	if err := sp.Lorebooks.DeleteBook(ctx, lb.ID, lb.Revision); err != nil {
		t.Fatalf("lorebook delete after clear: %v", err)
	}
	if err := sp.Universes.Delete(ctx, card.ID, currentCard.Revision+1); err != nil {
		t.Fatalf("universe delete after clear: %v", err)
	}
}
