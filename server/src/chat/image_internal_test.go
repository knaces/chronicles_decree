package chat

import (
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/defaults"
)

func imageDefaultsForTest() defaults.ImageDefaults {
	return defaults.EnsureUser(defaults.User{}).Image
}

// TestImageSettingsDefaults pins the off-by-default auto trigger and
// the model-variable defaults.
func TestImageSettingsDefaults(t *testing.T) {
	t.Parallel()
	s := defaultImageSettings(imageDefaultsForTest())
	if s.Auto.Enabled {
		t.Fatal("auto image must default off")
	}
	if s.Auto.EveryN != 1 || s.Auto.Probability != 1 || s.Auto.Source != "universe" {
		t.Fatalf("auto defaults = %+v", s.Auto)
	}
	if s.Width != 1024 || s.Height != 1024 || s.Steps != 28 || s.CFG != 6.5 {
		t.Fatalf("image variables = %+v", s)
	}
	if s.MaxTokens != 4000 || s.MaxTurns != 8 {
		t.Fatalf("history minimums = tokens %d turns %d", s.MaxTokens, s.MaxTurns)
	}
}

// TestImageSettingsPatch pins sparse application and the guards that
// keep invalid values from clobbering defaults.
func TestImageSettingsPatch(t *testing.T) {
	t.Parallel()
	s := defaultImageSettings(imageDefaultsForTest())
	enabled := true
	every := 3
	prob := 0.25
	source := "any"
	regex := `dragon`
	style := "watercolor"
	pre := "PRE"
	post := "POST"
	width := 768
	height := 512
	steps := 12
	cfg := 4.5
	prompt := "cinematic: {{prompt}}"
	neg := "blurry"
	conn := int64(7)
	textConn := int64(9)
	s = s.apply(&ImageSettingsPatch{
		Enabled: &enabled, EveryN: &every, Probability: &prob, Source: &source,
		Regex: &regex, Style: &style, TextgenPre: &pre, TextgenPost: &post,
		Width: &width, Height: &height, Steps: &steps, CFG: &cfg,
		Prompt: &prompt, Negative: &neg, ImageConnectionID: &conn,
		ImageTextConnection: &textConn,
	})
	if !s.Auto.Enabled || s.Auto.EveryN != 3 || s.Auto.Probability != 0.25 ||
		s.Auto.Source != "any" || s.Auto.Regex != "dragon" {
		t.Fatalf("auto patch = %+v", s.Auto)
	}
	if s.Style != "watercolor" || s.TextgenPre != "PRE" || s.TextgenPost != "POST" {
		t.Fatalf("prompt patch = %+v", s)
	}
	if s.Width != 768 || s.Height != 512 || s.Steps != 12 || s.CFG != 4.5 {
		t.Fatalf("variables patch = %+v", s)
	}
	if s.Prompt != prompt || s.Negative != "blurry" || s.ImageConnectionID != 7 || s.ImageTextConnection != 9 {
		t.Fatalf("prompt/connection patch = %+v", s)
	}

	// Invalid numbers are ignored (keep the previous value); an explicit
	// connection zero means "none" and overrides the lower layer.
	zero := 0
	zeroID := int64(0)
	badProb := 1.5
	emptyStyle := "   "
	s2 := s.apply(&ImageSettingsPatch{
		EveryN: &zero, Probability: &badProb, Width: &zero, Style: &emptyStyle,
		ImageConnectionID: &zeroID, ImageTextConnection: &zeroID,
	})
	if s2.Auto.EveryN != 3 || s2.Auto.Probability != 0.25 || s2.Width != 768 || s2.Style != "watercolor" {
		t.Fatalf("invalid patch mutated settings: %+v", s2)
	}
	if s2.ImageConnectionID != 0 || s2.ImageTextConnection != 0 {
		t.Fatalf("explicit zero connection ids should disable: %+v", s2)
	}
}

func TestFocusDirective(t *testing.T) {
	t.Parallel()
	cases := []struct{ focus, text, want string }{
		{"environment", "", "Focus on the environment and setting."},
		{"user", "", "Focus on the user's character."},
		{"npc", "", "Focus on the party member named in the scene."},
		{"target", "", "Focus on the most important target or subject in the scene."},
		{"freefocus", "", "Focus on the most visually interesting element of the current scene."},
		{"", "the red door", "Focus: the red door"},
	}
	for _, c := range cases {
		if got := focusDirective(c.focus, c.text); got != c.want {
			t.Fatalf("focusDirective(%q,%q) = %q, want %q", c.focus, c.text, got, c.want)
		}
	}
}

// TestImageAuthGuard pins the remote-only API-key pre-flight: local and
// private endpoints may be unauthenticated, public hosts may not.
func TestImageAuthGuard(t *testing.T) {
	t.Parallel()
	local := &generation{rc: api.ResolvedConnection{Name: "local", Connection: "http://127.0.0.1:8188"}}
	if _, err := requireImageAuth(local); err != nil {
		t.Fatalf("local endpoint rejected: %v", err)
	}
	none := &generation{rc: api.ResolvedConnection{Name: "none", Connection: "https://example.com", AuthScheme: "none"}}
	if _, err := requireImageAuth(none); err != nil {
		t.Fatalf("auth scheme none rejected: %v", err)
	}
	remote := &generation{rc: api.ResolvedConnection{Name: "remote", Connection: "https://api.example.com"}}
	if _, err := requireImageAuth(remote); err == nil {
		t.Fatal("remote endpoint without a secret should fail")
	}
}

func TestLocalProviderBase(t *testing.T) {
	t.Parallel()
	for _, raw := range []string{
		"http://127.0.0.1:8188", "http://localhost:5001", "https://192.168.1.5",
		"http://10.0.0.2:8080", "http://printer.local",
	} {
		if !isLocalProviderBase(raw) {
			t.Fatalf("%q should be local", raw)
		}
	}
	for _, raw := range []string{"https://api.nano-gpt.com", "https://openrouter.ai/api/v1"} {
		if isLocalProviderBase(raw) {
			t.Fatalf("%q should be remote", raw)
		}
	}
}

func TestApplyPromptTemplate(t *testing.T) {
	t.Parallel()
	// An empty template passes the generated description through; before
	// this, an empty template produced an empty prompt.
	if got := applyPromptTemplate("", "a prompt"); got != "a prompt" {
		t.Fatalf("empty template = %q, want the prompt", got)
	}
	if got := applyPromptTemplate("style, {{prompt}}", "a prompt"); got != "style, a prompt" {
		t.Fatalf("template = %q", got)
	}
	// A template without the macro is a prefix: never drop the description.
	if got := applyPromptTemplate("cinematic", "a prompt"); got != "cinematic, a prompt" {
		t.Fatalf("macro-less template = %q", got)
	}
	// Negative templates never absorb the positive description.
	if got := renderNegativePrompt("blurry", "a prompt"); got != "blurry" {
		t.Fatalf("negative template = %q", got)
	}
	if got := renderNegativePrompt("no {{prompt}}", "foxes"); got != "no foxes" {
		t.Fatalf("negative macro = %q", got)
	}
}
