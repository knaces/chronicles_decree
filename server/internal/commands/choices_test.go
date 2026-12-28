package commands

import (
	"context"
	"slices"
	"testing"
)

func TestParseChoices(t *testing.T) {
	for in, want := range map[string][]string{
		"Open the door\n\nRun":                    {"Open the door", "Run"},
		"1. **Open** the door\n2) Run\n- A) Hide": {"Open the door", "Run", "A) Hide"},
		"Open | Run | ":                           {"Open", "Run"},
		"Take the 3.5 mm key\nI. said nothing":    {"Take the 3.5 mm key", "I. said nothing"},
		"Say \"yes | no\"\nLeave":                 {"Say \"yes | no\"", "Leave"},
		" \n ":                                    nil,
	} {
		if got := ParseChoices(in); !slices.Equal(got, want) {
			t.Errorf("ParseChoices(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestChoicesCommand(t *testing.T) {
	r := NewRegistry()
	var gotRow string
	var got []string
	r.SetChoicesExecutor(func(_ context.Context, _, rowID string, choices []string) (string, []string, error) {
		gotRow, got = rowID, choices
		return "row", choices, nil
	})
	run := func(text string, meta RequestMeta) error {
		gotRow, got = "unset", []string{"unset"}
		_, err := r.Execute(context.Background(), text, meta)
		return err
	}
	reply := RequestMeta{ChatID: "c", Context: ContextGenerated, Reply: ReplyContext{RowID: "r1"}}
	if err := run("/choices Go left\nGo right", reply); err != nil || gotRow != "r1" || !slices.Equal(got, []string{"Go left", "Go right"}) {
		t.Errorf("generated: %v %q %q", err, gotRow, got)
	}
	if err := run("/choices turn=r9 A | B", RequestMeta{ChatID: "c", Context: ContextComposer}); err != nil || gotRow != "r9" || len(got) != 2 {
		t.Errorf("composer: %v %q %q", err, gotRow, got)
	}
	if err := run("/choices none", reply); err != nil || got != nil {
		t.Errorf("none: %v %q", err, got)
	}
	for _, bad := range []struct {
		text string
		meta RequestMeta
	}{{"/choices", reply}, {"/choices A | B", RequestMeta{ChatID: "c", Context: ContextGenerated}}} {
		if err := run(bad.text, bad.meta); err == nil {
			t.Errorf("%q in %+v was accepted", bad.text, bad.meta)
		}
	}
}

func TestTailTag(t *testing.T) {
	r := NewActionRegistry()
	for _, tag := range []ActionTag{
		{Tag: "expression", Commands: true, Command: "expression", Inline: true},
		{Tag: "choices", Commands: true, Command: "choices", Tail: true},
	} {
		if err := r.Register(tag); err != nil {
			t.Fatal(err)
		}
	}
	for in, want := range map[string][]string{
		"Story.\n<choices>\nA\nB\n</choices>":                {"/choices A\nB"},
		"Story.\n<choices>\nA\nB":                            {"/choices A\nB"},
		"Story.\n<Choices>\nA\n<expression>joy</expression>": {"/expression joy", "/choices A"},
		"<choices>A</choices>\nStory.":                       {"/choices A"},
		"Story.<choices></choices>":                          nil,
	} {
		out := TransformResponse(ResponseTransform{Actions: r}, ResponseInput{Text: in, Final: true})
		var got []string
		for _, cmd := range out.Commands {
			got = append(got, cmd.Text)
		}
		if out.Text != "Story." || !slices.Equal(got, want) {
			t.Errorf("%q = %q %+v, want %q", in, out.Text, out.Commands, want)
		}
	}
	if got, hidden := r.StreamGate("Story.<choices>\nA\nB"); got != "Story." || !hidden {
		t.Errorf("StreamGate = %q %v", got, hidden)
	}
}
