package chat

import (
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/defaults"
)

// imageDefaultsForTest returns the shipped image prompt text as a fixture. The
// numeric baseline is defaultImageSettings; the tests only exercise the patch.
func imageDefaultsForTest() defaults.ImageDefaults {
	return defaults.ImageDefaults{}
}

// TestImageSettingsDefaults pins the model-variable defaults.
func TestImageSettingsDefaults(t *testing.T) {
	t.Parallel()
	s := defaultImageSettings(imageDefaultsForTest())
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
		Style: &style, TextgenPre: &pre, TextgenPost: &post,
		Width: &width, Height: &height, Steps: &steps, CFG: &cfg,
		Prompt: &prompt, Negative: &neg, ImageConnectionID: &conn,
		ImageTextConnection: &textConn,
	})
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
	emptyStyle := "   "
	s2 := s.apply(&ImageSettingsPatch{
		Width: &zero, Style: &emptyStyle,
		ImageConnectionID: &zeroID, ImageTextConnection: &zeroID,
	})
	if s2.Width != 768 || s2.Style != "watercolor" {
		t.Fatalf("invalid patch mutated settings: %+v", s2)
	}
	if s2.ImageConnectionID != 0 || s2.ImageTextConnection != 0 {
		t.Fatalf("explicit zero connection ids should disable: %+v", s2)
	}
}

func TestFocusDirective(t *testing.T) {
	t.Parallel()
	instructions := map[string]string{
		"free":   "the free subject",
		"blank":  "",
		"env":    "the environment",
		"user":   "the user",
		"npc":    "the npc",
		"active": "the active participant",
	}
	cases := []struct{ focus, text, want string }{
		{"free", "", "Image focus: the free subject"},
		{"", "", "Image focus: the free subject"},
		{"freefocus", "", "Image focus: the free subject"},
		{"environment", "", "Image focus: the environment"},
		{"participant", "", "Image focus: the active participant"},
		{"target", "", "Image focus: the active participant"},
		{"user", "", "Image focus: the user"},
		{"npc", "", "Image focus: the npc"},
		{"blank", "", ""},
		{"blank", "custom text", "Image focus: custom text"},
		{"", "a quiet harbor", "Image focus: a quiet harbor"},
		{"a low-angle shot of the courier", "", "Image focus: a low-angle shot of the courier"},
		{"unknown", "", "Image focus: unknown"},
	}
	for _, c := range cases {
		if got := focusDirective(c.focus, c.text, instructions); got != c.want {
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
