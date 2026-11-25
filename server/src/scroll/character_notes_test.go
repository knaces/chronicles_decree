package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// TestCharacterNotesPipeline pins the specialized-lorebook behavior:
// description bakes static, notes trigger transient on the fuzzy name,
// optional static entries append once when newly matched, and the party
// cast stays names-only.
func TestCharacterNotesPipeline(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	ctx := context.Background()
	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{
		Name:        "Mira",
		Description: character.Entry{Content: "A wandering scout."},
		Notes:       character.Entry{Content: "Her old scar aches in the cold."},
		Entries: map[string]lorebooks.Spec{
			"scar": {
				Description: "The scar is a map of the northern pass.",
				Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"scar"}}},
			},
		},
	})
	if err != nil {
		t.Fatalf("Create character: %v", err)
	}
	if err := store.PutPartyMember(ctx, chatID, storage.PartyMember{ID: 1, Persona: mira.ID}); err != nil {
		t.Fatalf("PutPartyMember: %v", err)
	}

	first := mustContext(t, m, chatID)
	party := blocksBySource(first, scroll.SourcePartyCast)
	if len(party) != 1 || !strings.Contains(party[0].Text, "- Mira") {
		t.Fatalf("party cast = %+v", party)
	}
	if strings.Contains(party[0].Text, "A wandering scout.") {
		t.Fatalf("party cast leaked description:\n%s", party[0].Text)
	}
	baked := blocksBySource(first, scroll.SourceLorebookBaked)
	if len(baked) != 1 || !strings.Contains(baked[0].Text, "A wandering scout.") ||
		!strings.Contains(baked[0].Text, "## G5") {
		t.Fatalf("baked references = %+v", baked)
	}
	if got := blocksBySource(first, scroll.SourceLorebookTransient); len(got) != 0 {
		t.Fatalf("notes fired before the name appeared: %+v", got)
	}

	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "Mira shows her scar.", ""); err != nil {
		t.Fatalf("AppendChatTurn: %v", err)
	}
	second := mustContext(t, m, chatID)
	transient := blocksBySource(second, scroll.SourceLorebookTransient)
	if len(transient) != 1 || !strings.Contains(transient[0].Text, "Her old scar aches in the cold.") {
		t.Fatalf("transient references = %+v", transient)
	}
	appends := blocksBySource(second, scroll.SourceLorebookAppend)
	if len(appends) != 1 || !strings.Contains(appends[0].Text, "The scar is a map of the northern pass.") {
		t.Fatalf("static appends = %+v", appends)
	}
}
