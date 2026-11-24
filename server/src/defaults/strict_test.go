package defaults

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeDefaults writes one partial defaults file under dir.
func writeDefaults(t *testing.T, dir, rel, body string) {
	t.Helper()
	path := filepath.Join(dir, rel)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestStrictUnknownShippedKey pins the startup failure for a typo: the error
// names the file and the dotted key so the operator can fix it.
func TestStrictUnknownShippedKey(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeDefaults(t, dir, "configs/app.json", `{"app":{"port":8081,"listn":"127.0.0.1"}}`)
	_, err := LoadDir(dir)
	if err == nil {
		t.Fatal("unknown key should fail")
	}
	message := err.Error()
	if !strings.Contains(message, "configs/app.json") || !strings.Contains(message, `"app.listn"`) {
		t.Fatalf("error = %q, want file and dotted key", message)
	}
}

func TestStrictUnknownNestedKey(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeDefaults(t, dir, "defines/instructions.json",
		`{"user":{"party_generation":{"singel":"typo"}}}`)
	_, err := LoadDir(dir)
	if err == nil || !strings.Contains(err.Error(), `"user.party_generation.singel"`) {
		t.Fatalf("error = %v, want the nested dotted key", err)
	}
}

func TestStrictTypeMismatchNamesFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeDefaults(t, dir, "configs/app.json", `{"app":{"port":"eighty"}}`)
	_, err := LoadDir(dir)
	if err == nil {
		t.Fatal("a string port should fail")
	}
	if !strings.Contains(err.Error(), "configs/app.json") || !strings.Contains(err.Error(), "port") {
		t.Fatalf("error = %q, want the file and the field", err)
	}
}

// TestMergeOrderAndProvenance pins defines → configs ordering, file order
// inside a section, and the per-group source map.
func TestMergeOrderAndProvenance(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeDefaults(t, dir, "defines/a.json",
		`{"app":{"port":1,"listen":"a"},"user":{"party_prefix":"A","party_generation":{"single":"S"}}}`)
	writeDefaults(t, dir, "defines/b.json", `{"user":{"party_prefix":"B"}}`)
	writeDefaults(t, dir, "configs/c.json",
		`{"app":{"port":2},"user":{"scroll":{"turn_grouping":"party_rows"}}}`)

	d, err := LoadDir(dir)
	if err != nil {
		t.Fatalf("LoadDir: %v", err)
	}
	if d.App.Port != 2 || d.App.Listen != "a" {
		t.Fatalf("app = %+v, want configs to override defines and keep unset keys", d.App)
	}
	if d.User.PartyPrefix != "B" || d.User.PartyGeneration.Single != "S" {
		t.Fatalf("user = %+v", d.User)
	}
	cases := map[string]string{
		"app":                       "configs/c.json",
		"app.listen":                "defines/a.json",
		"user":                      "configs/c.json",
		"user.party_prefix":         "defines/b.json",
		"user.party_generation":     "defines/a.json",
		"user.scroll":               "configs/c.json",
		"user.scroll.turn_grouping": "configs/c.json",
	}
	for key, want := range cases {
		if got := d.Sources[key]; got != want {
			t.Errorf("sources[%q] = %q, want %q", key, got, want)
		}
	}
}

// TestLoadOverrideConfigs pins the deployment layering: overrides merge after
// the shipped configs, may only touch app.* / user.scroll.*, and are strict.
func TestLoadOverrideConfigs(t *testing.T) {
	t.Parallel()
	shipped := t.TempDir()
	writeDefaults(t, shipped, "defines/instructions.json",
		`{"user":{"party_generation":{"single":"SHIPPED"}}}`)
	writeDefaults(t, shipped, "configs/app.json",
		`{"app":{"port":8080},"user":{"scroll":{"turn_grouping":"full_round","cache":{"ttl_secs":100}}}}`)
	override := t.TempDir()
	writeDefaults(t, override, "local.json",
		`{"app":{"port":9090},"user":{"scroll":{"cache":{"ttl_secs":50}}}}`)

	d, err := LoadWithOverride(shipped, override)
	if err != nil {
		t.Fatalf("LoadWithOverride: %v", err)
	}
	if d.App.Port != 9090 || d.User.Scroll.Cache.TTLSecs != 50 {
		t.Fatalf("override not applied: %+v", d.App)
	}
	if d.User.Scroll.TurnGrouping != "full_round" || d.User.PartyGeneration.Single != "SHIPPED" {
		t.Fatalf("shipped values lost: %+v", d.User)
	}
	if got := d.Sources["app"]; got != "override/local.json" {
		t.Fatalf("app source = %q, want the override file", got)
	}
	if got := d.Sources["user.party_generation"]; got != "defines/instructions.json" {
		t.Fatalf("party_generation source = %q", got)
	}

	// A defines group is rejected from an override: prompt text is
	// shipped-only.
	bad := t.TempDir()
	writeDefaults(t, bad, "image.json", `{"user":{"image":{"prompt":"local"}}}`)
	_, err = LoadWithOverride(shipped, bad)
	if err == nil || !strings.Contains(err.Error(), "user.image") ||
		!strings.Contains(err.Error(), "defines group") {
		t.Fatalf("defines override err = %v", err)
	}

	// Overrides are strict too.
	typo := t.TempDir()
	writeDefaults(t, typo, "app.json", `{"app":{"ports":1}}`)
	_, err = LoadWithOverride(shipped, typo)
	if err == nil || !strings.Contains(err.Error(), `"app.ports"`) {
		t.Fatalf("override typo err = %v", err)
	}
}

// TestLoadOverrideWithoutShippedTree keeps a bare data directory bootable: the
// fallbacks fill the omitted groups and the override still applies.
func TestLoadOverrideWithoutShippedTree(t *testing.T) {
	t.Parallel()
	override := t.TempDir()
	writeDefaults(t, override, "app.json", `{"app":{"port":9191}}`)
	d, err := LoadWithOverride(filepath.Join(t.TempDir(), "absent"), override)
	if err != nil {
		t.Fatalf("LoadWithOverride: %v", err)
	}
	if d.App.Port != 9191 {
		t.Fatalf("port = %d, want the override", d.App.Port)
	}
	if d.User.PartyGeneration.Single == "" {
		t.Fatal("fallback prompts missing")
	}
}

// TestMissingSectionsFallBack pins that a partial tree never zeroes a group.
func TestMissingSectionsFallBack(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	writeDefaults(t, dir, "configs/app.json", `{"app":{"port":7000}}`)
	d, err := LoadDir(dir)
	if err != nil {
		t.Fatalf("LoadDir: %v", err)
	}
	if d.App.Port != 7000 {
		t.Fatalf("port = %d", d.App.Port)
	}
	if d.User.PartyGeneration.Single == "" || d.User.Image.TextgenPre == "" ||
		d.User.Scroll.Cache.TTLSecs <= 0 {
		t.Fatalf("fallbacks missing for omitted defines: %+v", d.User)
	}
}

// TestShippedConfigGolden pins the shipped runtime configuration (the configs
// half: app + scroll) as a snapshot. Prompt text is covered by the key
// reference in docs/generated/defaults.md, so editing instructions does not
// churn this test.
func TestShippedConfigGolden(t *testing.T) {
	t.Parallel()
	dir := filepath.Join("..", "..", "..", "defaults")
	if _, err := os.Stat(dir); err != nil {
		t.Skipf("shipped defaults not present: %v", err)
	}
	d, err := LoadDir(dir)
	if err != nil {
		t.Fatalf("shipped defaults: %v", err)
	}
	payload, err := json.MarshalIndent(map[string]any{"app": d.App, "scroll": d.User.Scroll}, "", "  ")
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	const golden = `{
  "app": {
    "port": 8080,
    "listen": "127.0.0.1",
    "sqlite": {
      "synchronous": "normal",
      "busy_timeout_ms": 5000,
      "cache_size_kib": 8000,
      "temp_store": "memory",
      "mmap_size_mb": 16
    },
    "spaces": {
      "idle_minutes": 30
    },
    "debug": {
      "reset_pre_auth": true
    },
    "companion": {
      "autolaunch": true,
      "listen": "127.0.0.1",
      "port": 8099,
      "python": "",
      "venv": ""
    },
    "compression": {
      "enabled": true,
      "rate": 0.65,
      "keep_turns": 8,
      "min_chars": 80,
      "chunk_size": 256,
      "chunk_overlap": 20,
      "model": "Xenova/distilroberta-base",
      "quantize": "auto",
      "server": {
        "enabled": true,
        "provider": "auto",
        "model": "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
        "quantize": "auto",
        "timeout_secs": 60,
        "max_per_scan": 4,
        "force_tokens": [
          "\n",
          "\"",
          "*",
          "!",
          "?",
          "I",
          "you",
          "he",
          "she",
          "they"
        ],
        "drop_consecutive": true
      }
    }
  },
  "scroll": {
    "turn_grouping": "full_round",
    "party_turn_grouping": "party_rows",
    "cache": {
      "ttl_secs": 86400,
      "death_secs": 604800,
      "previous_response_id": "auto",
      "prompt_cache_key": "auto"
    },
    "lore": {
      "max_tokens": 12000,
      "max_percent": 25,
      "compress_rate": 0.65
    },
    "budget": {
      "mode": "simple",
      "preset": "balanced",
      "compression": "middle",
      "current_turn_percent": 5,
      "recent_rounds": 4,
      "lore_percent": 25,
      "lore_transient_percent": 40,
      "lore_append_percent": 10,
      "shares": {},
      "ramp_min": 8192,
      "ramp_max": 65536
    }
  }
}`
	if string(payload) != golden {
		t.Fatalf("shipped config changed; update the golden only with a deliberate defaults edit:\n%s", payload)
	}
}

// TestShippedDefaultsProvenance loads the repository tree through the strict
// path and pins the group labels GET /defaults reports.
func TestShippedDefaultsProvenance(t *testing.T) {
	t.Parallel()
	dir := filepath.Join("..", "..", "..", "defaults")
	if _, err := os.Stat(dir); err != nil {
		t.Skipf("shipped defaults not present: %v", err)
	}
	d, err := LoadDir(dir)
	if err != nil {
		t.Fatalf("shipped defaults: %v", err)
	}
	cases := map[string]string{
		"app":                      "configs/app.json",
		"app.sqlite":               "configs/app.json",
		"app.companion":            "configs/app.json",
		"app.compression":          "configs/app.json",
		"user":                     "configs/scroll.json",
		"user.party_generation":    "defines/instructions.json",
		"user.universe_generation": "defines/instructions.json",
		"user.instruct_grouping":   "defines/formatting.json",
		"user.party_prefix":        "defines/formatting.json",
		"user.scroll":              "configs/scroll.json",
	}
	for key, want := range cases {
		if got := d.Sources[key]; got != want {
			t.Errorf("sources[%q] = %q, want %q", key, got, want)
		}
	}
	// Every effective key resolves to a source or a built-in fallback, so the
	// UI never shows a blank origin.
	if d.Sources["user.image"] == "" || d.Sources["user.scroll.budget"] == "" {
		t.Fatalf("missing source labels: %+v", d.Sources)
	}
}
