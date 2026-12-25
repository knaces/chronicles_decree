package compressor

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

const llmTurn = `Mira slowly, very slowly, and with a certain hesitation that seemed to hang in the air like mist, opened the old wooden door. "Aldric is in the prison at Hollowmere," she whispered, her voice trembling ever so slightly, as voices do. Then she handed you the silver key and looked away toward the window.`

func TestLLMProviderChecksAnswers(t *testing.T) {
	good := `Mira opened the old wooden door. "Aldric is in the prison at Hollowmere," she whispered. She handed you the silver key and looked away.`
	for _, tc := range []struct {
		name, mode, answer, want string
		cut                      bool
	}{
		{name: "trim", mode: "trim", answer: good, want: good},
		{name: "thinking and tags", mode: "trim", answer: "<think>short it</think>\n<turn>\n" + good + "\n</turn>", want: good},
		{name: "summary uses names from before", mode: "summary", answer: "Mira tells Kai that Aldric is held in Hollowmere prison and gives him the silver key.", want: "Mira tells Kai that Aldric is held in Hollowmere prison and gives him the silver key."},
		{name: "empty", mode: "trim", answer: "  "},
		{name: "comment", mode: "trim", answer: "Sure!"},
		{name: "refusal", mode: "summary", answer: "I'm sorry, but I cannot help with rewriting this kind of content."},
		{name: "story goes on", mode: "trim", answer: "You take the key. Outside, thunder rolls across the harbor while guards shout orders and torches flare along the battlements, and nobody notices the shadow."},
		{name: "cut off", mode: "trim", answer: good, cut: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var input string
			p := NewLLMProvider(LLMConfig{Mode: tc.mode, TrimPrompt: "T", SummaryPrompt: "S"}, []string{"Kai knocks."},
				func(_ context.Context, instruction, text string) (string, bool, error) {
					input = instruction + "|" + text
					return tc.answer, !tc.cut, nil
				})
			got, err := p.Compress(context.Background(), llmTurn, 0)
			if (err == nil) != (tc.want != "") || err == nil && got != tc.want {
				t.Fatalf("got %q, %v", got, err)
			}
			if (tc.mode == "summary") != strings.Contains(input, "Kai knocks.") || input[:1] != strings.ToUpper(tc.mode[:1]) {
				t.Fatalf("input = %q", input)
			}
		})
	}
}

// The llm engine runs without a sidecar, a bad answer keeps its turn out for a
// day, and a busy connection counts as no failure.
func TestRunnerLLMEngine(t *testing.T) {
	now := time.Unix(1700000000, 0)
	cfg := Config{Enabled: true, Engines: []EngineConfig{{ID: "llm", Enabled: true}}, LLM: LLMConfig{ConnectionID: "c", Mode: "trim"}}
	scans := 0
	var answer error
	var r *Runner
	r = NewRunner(func(context.Context) (Config, error) { return cfg, nil }, nil,
		func(ctx context.Context, cfg Config, p Provider) error {
			scans++
			if engines := EnginesFor(cfg, p, false); p != nil || len(engines) != 1 || engines[0].ID != "llm" {
				t.Fatalf("provider %v, engines %+v", p, engines)
			}
			if r.Skip(cfg)("text") {
				return nil
			}
			_, err := r.Guard("llm", cfg, NewLLMProvider(cfg.LLM, nil, func(context.Context, string, string) (string, bool, error) {
				return "", true, answer
			})).Compress(ctx, "text", 0)
			if answer != nil && !errors.Is(err, answer) {
				t.Fatalf("err = %v", err)
			}
			return nil
		}, func() time.Time { return now }, func(string, ...any) {})
	answer = ErrNoRoom
	r.tick(context.Background())
	if r.Skip(cfg)("text") || len(r.fails) != 0 {
		t.Fatal("a busy connection counted as a failure")
	}
	answer = nil
	r.tick(context.Background())
	now = now.Add(23 * time.Hour)
	if !r.Skip(cfg)("text") {
		t.Fatal("a rejected answer is paid for again within a day")
	}
	cfg.LLM.ConnectionID = ""
	before := scans
	r.tick(context.Background())
	if scans != before {
		t.Fatal("scanned without a connection")
	}
}
