package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

func TestProfileLoreHomeOrderAndSelfExpansion(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(8192)

	chatEntry := alwaysOnLore("1", "ChatEntry", "G1 chat text.")
	cardEntry := alwaysOnLore("1", "CardEntry", "G2 card {{self}} text.")
	cardEntry.Home = lore.HomeUniverse
	cardEntry.Self = "Preview World"
	userEntry := alwaysOnLore("2", "UserEntry", "G4 user {{self}} text.")
	userEntry.Home = lore.HomeUser
	descEntry := characterVariantEntry(t, lore.VariantCharacterDescription, "sheet-1:description", "Mira",
		lore.Spec{Description: "G5 {{self}} is a scout."})
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{chatEntry, cardEntry, userEntry},
		Characters: map[string]CharacterSheet{
			"sheet-1": {ID: "sheet-1", Name: "Mira", Description: "G5 {{self}} is a scout.", DescriptionEntry: &descEntry},
		},
	}
	payload, err := eng.Pull(ctx, &memSource{snap: snap}, PullRequest{
		Window:     Window{ChatID: "chat-profile-lore", Profile: ProfileScene, ScopeID: "main"},
		Connection: conn,
	})
	if err != nil {
		t.Fatalf("pull: %v", err)
	}
	baked := blocksBySource(payload.Blocks, SourceLorebookBaked)
	if len(baked) != 1 {
		t.Fatalf("baked blocks = %+v", baked)
	}
	text := baked[0].Text
	for _, want := range []string{
		"## G1", "G1 chat text.",
		"## G2", "G2 card Preview World text.",
		"## G4", "G4 user {{self}} text.",
		"## G5", "G5 Mira is a scout.",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("baked text missing %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "G2 card {{self}}") {
		t.Fatalf("G2 self macro stayed literal:\n%s", text)
	}
	// Group order is G1 -> G2 -> G4 -> G5.
	order := []string{"## G1", "## G2", "## G4", "## G5"}
	last := -1
	for _, marker := range order {
		idx := strings.Index(text, marker)
		if idx < 0 || idx <= last {
			t.Fatalf("group %q out of order in:\n%s", marker, text)
		}
		last = idx
	}
}
