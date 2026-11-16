package chat

import "testing"

// TestImageSettingsDefaults pins the off-by-default auto trigger and
// the model-variable defaults.
func TestImageSettingsDefaults(t *testing.T) {
	t.Parallel()
	s := defaultImageSettings()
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
	s := defaultImageSettings()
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

func TestApplyPromptTemplate(t *testing.T) {
	t.Parallel()
	if got := applyPromptTemplate("", "a prompt"); got != "" {
		t.Fatalf("empty template = %q, want empty", got)
	}
	if got := applyPromptTemplate("style, {{prompt}}", "a prompt"); got != "style, a prompt" {
		t.Fatalf("template = %q", got)
	}
}

func TestExtensionForMIME(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"image/png":  ".png",
		"image/jpeg": ".jpg",
		"image/webp": ".webp",
		"image/gif":  ".gif",
		"":           ".png",
	}
	for mime, want := range cases {
		if got := extensionForMIME(mime); got != want {
			t.Fatalf("extensionForMIME(%q) = %q, want %q", mime, got, want)
		}
	}
}
