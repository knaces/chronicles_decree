package scroll

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/pictures"
)

func stateSnapshot(hp int) Snapshot {
	snap := richSnapshot()
	snap.Rows = append(snap.Rows, Row{ID: "a7", Position: 7, Role: "assistant", Text: "They wait.", Choices: []string{"Go", "Stay"}})
	snap.Card.PostInstructions[0].Text = `HP {{= stats.hero.hp }}{{= stats.hero.hp < 5 ? " (hurt)" : "" }}{{= stats.nobody }}. {{= json(reply.choices) }}`
	snap.Scenario.PostInstruction = `Before {{= 1 / 0 }}after`
	snap.Promptbook[1].Text = `{{= reply.choices ? "Offered: " + reply.choices[0] : "" }}`
	note := alwaysOnLore("note", "Note", "Mood {{= stats.hero.mood }}")
	note.Transient = true
	snap.ChatLore = append(snap.ChatLore, note)
	snap.Extensions.Values = func(string) (map[string]any, error) {
		return map[string]any{"stats": map[string]any{"hero": map[string]any{"hp": float64(hp), "mood": "{{= 1 }}"}}}, nil
	}
	return snap
}

func TestPlaceholdersFillTheTailOnly(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	src := &memSource{snap: stateSnapshot(4)}
	pull := func(main Main) (Payload, string) {
		t.Helper()
		p, err := eng.Pull(context.Background(), src, PullRequest{
			Window: Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: main}, Connection: testConn(8192),
		})
		if err != nil {
			t.Fatal(err)
		}
		return p, strings.Join(blockSummaries(p.Blocks), "\n")
	}
	first, text := pull(Main{Kind: MainText, Text: "new"})
	for _, want := range []string{`HP 4 (hurt). ["Go","Stay"]`, "Before after", "Offered: Go", "Mood {{= 1 }}"} {
		if !strings.Contains(text, want) {
			t.Errorf("prompt lacks %q:\n%s", want, text)
		}
	}
	if !slices.ContainsFunc(first.Warnings, func(w string) bool { return strings.Contains(w, "left out") }) {
		t.Errorf("a failed expression gave no warning: %q", first.Warnings)
	}

	src.snap = stateSnapshot(9)
	second, text := pull(Main{Kind: MainText, Text: "new"})
	if !strings.Contains(text, "HP 9.") || second.Rebuilt || second.PrefixHash != first.PrefixHash {
		t.Errorf("a changed record: rebuilt=%v, same prefix=%v\n%s", second.Rebuilt, second.PrefixHash == first.PrefixHash, text)
	}

	// Regenerating the reply must not show the model that reply's own choices.
	if _, text = pull(Main{Kind: MainTurnRefs, TurnIDs: []string{"u6"}}); strings.Contains(text, "Offered") {
		t.Errorf("choices of a replaced reply are in the prompt:\n%s", text)
	}
}

func TestPlaceholderLimits(t *testing.T) {
	snap := richSnapshot()
	snap.Card.Instructions[0].Text = "Always {{= stats }}"
	snap.Card.PostInstructions[0].Text = `Luck {{= random(1, 6) }}. {{= stats.x }}`
	snap.Extensions.Values = func(string) (map[string]any, error) { return nil, errors.New("unreadable") }
	p, err := newEngineForTest(newTestClock(), nil).Pull(context.Background(), &memSource{snap: snap}, PullRequest{
		Window: Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "new"}}, Connection: testConn(8192),
	})
	if err != nil {
		t.Fatal(err)
	}
	if text := strings.Join(blockSummaries(p.Blocks), "\n"); !strings.Contains(text, "Luck . ") && !strings.Contains(text, "Luck .") {
		t.Errorf("prompt = %s", text)
	}
	if !slices.Contains(p.Warnings, cachedPlaceholderWarning) || len(p.Warnings) < 3 {
		t.Errorf("warnings = %q", p.Warnings)
	}
}

// A card can list what its pictures are called. The gallery may change without
// a new prefix.
func TestInstructionsListPictureTags(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	src, reads := &memSource{}, 0
	pull := func(moods ...string) (Payload, string) {
		t.Helper()
		snap := richSnapshot()
		snap.Card.PostInstructions[0].Text = `Moods: {{= join(tags("Mara", "expression")) }}. Ids: {{= pictures("Mara") }}.`
		snap.Extensions.Galleries = func(string) ([]pictures.Gallery, error) {
			reads++
			gallery := pictures.Gallery{Name: "Mara", Character: true}
			for _, mood := range moods {
				gallery.Assets = append(gallery.Assets, media.Asset{ID: mood, ShortID: mood + "-1", Tags: []string{"expression:" + mood}})
			}
			return []pictures.Gallery{gallery}, nil
		}
		src.snap = snap
		p, err := eng.Pull(context.Background(), src, PullRequest{
			Window: Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "new"}}, Connection: testConn(8192),
		})
		if err != nil {
			t.Fatal(err)
		}
		return p, strings.Join(blockSummaries(p.Blocks), "\n")
	}
	first, text := pull("calm")
	if !strings.Contains(text, `Moods: calm. Ids: ["Mara, calm-1"].`) {
		t.Errorf("prompt = %s", text)
	}
	if reads != 1 {
		t.Errorf("the galleries were read %d times", reads)
	}
	second, text := pull("calm", "angry")
	if !strings.Contains(text, "Moods: calm, angry.") || second.Rebuilt || second.PrefixHash != first.PrefixHash {
		t.Errorf("a new picture: rebuilt=%v, same prefix=%v\n%s", second.Rebuilt, second.PrefixHash == first.PrefixHash, text)
	}
}
