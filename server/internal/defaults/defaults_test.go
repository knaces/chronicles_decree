package defaults

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/regex"
	vals "chronicles-decree/server/internal/values"
)

func TestParseJSONCValid(t *testing.T) {
	src := "\ufeff" + `{
  // line comment
  "quoted": "text with // not a comment and /* still a string */",
  "block": /* inline comment */ 1,
  "trail": [1, 2, 3,],
  "obj": {"a": 1, /* nested */ },
  "raw": <<<He said "hello" and left.
C:\path\to\file
see http://example.test/a//b and /* keep */ this>>>, // trailing comment
  "empty": <<<>>>,
  "literal": "<<<not a delimiter>>>",
  "unicode": "\u0041\u00e9\ud83d\ude00",
  "negative": -1.25e2,
  "bool": true,
  "nothing": null,
}`
	v, err := ParseJSONC([]byte(src))
	if err != nil {
		t.Fatalf("ParseJSONC: %v", err)
	}
	root, ok := v.(map[string]any)
	if !ok {
		t.Fatalf("root = %T, want object", v)
	}
	if got := root["quoted"]; got != "text with // not a comment and /* still a string */" {
		t.Errorf("quoted = %q", got)
	}
	if got := root["block"]; got != float64(1) {
		t.Errorf("block = %v", got)
	}
	if arr, ok := root["trail"].([]any); !ok || len(arr) != 3 || arr[2] != float64(3) {
		t.Errorf("trail = %#v", root["trail"])
	}
	if obj, ok := root["obj"].(map[string]any); !ok || obj["a"] != float64(1) {
		t.Errorf("obj = %#v", root["obj"])
	}
	wantRaw := "He said \"hello\" and left.\nC:\\path\\to\\file\nsee http://example.test/a//b and /* keep */ this"
	if got := root["raw"]; got != wantRaw {
		t.Errorf("raw = %q, want %q", got, wantRaw)
	}
	if got := root["empty"]; got != "" {
		t.Errorf("empty = %q, want empty", got)
	}
	if got := root["literal"]; got != "<<<not a delimiter>>>" {
		t.Errorf("literal = %q", got)
	}
	if got := root["unicode"]; got != "A\u00e9\U0001F600" {
		t.Errorf("unicode = %q", got)
	}
	if got := root["negative"]; got != float64(-125) {
		t.Errorf("negative = %v", got)
	}
	if got := root["bool"]; got != true {
		t.Errorf("bool = %v", got)
	}
	if root["nothing"] != nil {
		t.Errorf("nothing = %v, want nil", root["nothing"])
	}
}

func TestParseJSONCEdgeCases(t *testing.T) {
	cases := []struct {
		name string
		src  string
	}{
		{name: "empty", src: "  // only comment\n"},
		{name: "unterminated block comment", src: "{\n  \"a\": 1\n} /* open"},
		{name: "unterminated string", src: "{\n  \"a\": \"oops\n}"},
		{name: "unterminated text block", src: "{\n  \"a\": <<<open}"},
		{name: "duplicate key", src: "{\n  \"a\": 1,\n  \"a\": 2\n}"},
		{name: "trailing content", src: "{}\n[]"},
		{name: "invalid escape", src: `{"a": "\q"}`},
		{name: "raw control char", src: "{\"a\": \"line\nbreak\"}"},
		{name: "leading zero", src: `{"a": 01}`},
		{name: "missing colon", src: `{"a" 1}`},
		{name: "unquoted key", src: `{a: 1}`},
		{name: "unterminated array", src: `[1, 2`},
		{name: "unexpected slash", src: `{"a": / 1}`},
		{name: "lone low surrogate", src: `{"a": "\udc00"}`},
		{name: "invalid literal", src: `{"a": tru}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ParseJSONC([]byte(tc.src))
			if err == nil {
				t.Fatalf("expected error for %q", tc.src)
			}
			var pe *ParseError
			if !errors.As(err, &pe) {
				t.Fatalf("error = %T %v, want *ParseError", err, err)
			}
			if pe.Line < 1 || pe.Column < 1 {
				t.Errorf("line/column = %d:%d, want >= 1", pe.Line, pe.Column)
			}
			if !strings.Contains(err.Error(), "line ") || !strings.Contains(err.Error(), "column ") {
				t.Errorf("error %q missing line/column", err)
			}
		})
	}
}

func TestParseJSONCErrorLineColumn(t *testing.T) {
	src := "{\n  \"a\": 1,\n  \"b\": ,\n}"
	_, err := ParseJSONC([]byte(src))
	if err == nil {
		t.Fatal("expected error")
	}
	var pe *ParseError
	if !errors.As(err, &pe) {
		t.Fatalf("error type = %T", err)
	}
	if pe.Line != 3 {
		t.Errorf("line = %d, want 3 (err %v)", pe.Line, err)
	}
}

func TestParseJSONCTextBlockQuotesAndDelimiters(t *testing.T) {
	v, err := ParseJSONC([]byte(`{"a": <<<<tag> hello >>>, "b": <<<one > two>> >>>}`))
	if err != nil {
		t.Fatalf("ParseJSONC: %v", err)
	}
	root := v.(map[string]any)
	if got := root["a"]; got != "<tag> hello " {
		t.Errorf("a = %q", got)
	}
	if got := root["b"]; got != "one > two>> " {
		t.Errorf("b = %q", got)
	}
}

const minimalApp = `{
  "id": "app",
  "version": "1",
  "scope": "application",
  "schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "server": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "listen": {"type": "string"}
        }
      }
    }
  },
  "values": {
    "server": {"listen": "127.0.0.1:8080"}
  }
}`

const minimalProfile = `{
  "id": "profile",
  "version": "1",
  "scope": "profile",
  "schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "generation": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "temperature": {"type": "number", "minimum": 0, "maximum": 2}
        }
      }
    }
  },
  "values": {
    "generation": {"temperature": 0.8}
  }
}`

const minimalScroll = `{
  "id": "scroll",
  "version": "1",
  "scope": "profile",
  "schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "scroll": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "rebuild_turns": {"type": "integer", "minimum": 0}
        }
      }
    }
  },
  "values": {
    "scroll": {"rebuild_turns": 0}
  }
}`

const minimalCache = `{
  "id": "cache",
  "version": "1",
  "scope": "reference",
  "schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "profiles": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "id": { "type": "string" },
            "mechanism": { "type": "string", "enum": ["none", "auto-prefix"] },
            "bands": {
              "type": "array",
              "optional": true,
              "items": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "from_secs": { "type": "integer", "minimum": 0 },
                  "until_secs": { "type": "integer", "optional": true, "minimum": 0 },
                  "action": { "type": "string", "enum": ["none", "probe", "refresh", "compact"] }
                }
              }
            }
          }
        }
      },
      "fallback": { "type": "string" }
    }
  },
  "values": {
    "profiles": [{"id": "generic", "mechanism": "none"}],
    "fallback": "generic"
  }
}`

func writeDefaults(t *testing.T, app, profile, scroll, cache string) string {
	t.Helper()
	dir := t.TempDir()
	configs := filepath.Join(dir, "configs")
	if err := os.MkdirAll(configs, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"app.jsonc":     app,
		"profile.jsonc": profile,
		"scroll.jsonc":  scroll,
		"cache.jsonc":   cache,
	}
	for name, content := range files {
		if content == "" {
			continue
		}
		if err := os.WriteFile(filepath.Join(configs, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestLoadShippedDefaults(t *testing.T) {
	dir := filepath.Join("..", "..", "defaults")
	m, err := Load(dir)
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	if got := filepath.Clean(m.Dirs()); got != filepath.Clean(dir) {
		abs, _ := filepath.Abs(dir)
		if got != filepath.Clean(abs) {
			t.Errorf("Dirs() = %q, want %q", got, dir)
		}
	}
	cats := m.Catalogs()
	if len(cats) != 4 {
		t.Fatalf("catalogs = %d, want 4", len(cats))
	}
	wantIDs := []string{"app", "profile", "scroll", "cache"}
	wantScopes := []string{"application", "profile", "profile", "reference"}
	wantSources := []string{"configs/app.jsonc", "configs/profile.jsonc", "configs/scroll.jsonc", "configs/cache.jsonc"}
	for i, cat := range cats {
		if cat.ID != wantIDs[i] {
			t.Errorf("catalog[%d].ID = %q, want %q", i, cat.ID, wantIDs[i])
		}
		if cat.Scope != wantScopes[i] {
			t.Errorf("catalog[%d].Scope = %q, want %q", i, cat.Scope, wantScopes[i])
		}
		if cat.Source != wantSources[i] {
			t.Errorf("catalog[%d].Source = %q, want %q", i, cat.Source, wantSources[i])
		}
		wantVersion := map[string]string{"app": "12", "profile": "28", "scroll": "9", "cache": "4"}[cat.ID]
		if cat.Version != wantVersion {
			t.Errorf("catalog[%d].Version = %q, want %s", i, cat.Version, wantVersion)
		}
		if err := cat.Schema.ValidateValue(cat.Values); err != nil {
			t.Errorf("catalog[%s] values invalid: %v", cat.ID, err)
		}
		if got, ok := m.Catalog(cat.ID); !ok || got.ID != cat.ID {
			t.Errorf("Catalog(%q) not found", cat.ID)
		}
	}
	if _, ok := m.Catalog("missing"); ok {
		t.Error("Catalog(missing) unexpectedly found")
	}

	app, _ := m.Catalog("app")
	assertPathValue(t, app.Values, "server.listen", "127.0.0.1:8080")
	assertPathValue(t, app.Values, "http.max_body_bytes", float64(256<<20))
	authValues := app.Values["auth"].(map[string]any)
	if _, ok := authValues["mode"]; ok {
		t.Error("app defaults must not configure auth.mode")
	}
	authSchema := app.Schema.Properties["auth"]
	if _, ok := authSchema.Properties["mode"]; ok {
		t.Error("app schema must not declare auth.mode")
	}
	assertPathValue(t, app.Values, "auth.access_ttl_seconds", float64(900))
	assertPathValue(t, app.Values, "auth.refresh_ttl_seconds", float64(2592000))
	assertPathValue(t, app.Values, "auth.refresh_grace_seconds", float64(30))
	assertPathValue(t, app.Values, "auth.invite_ttl_seconds", float64(259200))
	assertPathValue(t, app.Values, "auth.password_min_length", float64(8))
	assertPathValue(t, app.Values, "auth.throttle.max_attempts", float64(5))
	assertPathValue(t, app.Values, "auth.throttle.window_seconds", float64(300))
	assertPathValue(t, app.Values, "auth.throttle.lockout_seconds", float64(900))

	profile, _ := m.Catalog("profile")
	for _, section := range []string{"generation", "party", "image", "history", "compression", "guided", "prompting"} {
		val, ok := profile.Values[section]
		if !ok {
			t.Errorf("profile catalog missing section %q", section)
			continue
		}
		if _, ok := val.(map[string]any); !ok {
			t.Errorf("profile section %q = %T, want object", section, val)
		}
	}
	generation := profile.Values["generation"].(map[string]any)
	if generation["api_slots"] != float64(0) || generation["connection_slots"] != float64(0) ||
		generation["max_global_jobs"] != float64(32) || generation["max_chat_jobs"] != float64(32) {
		t.Errorf("generation defaults = %#v", generation)
	}
	assertPathValue(t, profile.Values, "generation.adaptive.enabled", true)
	assertPathValue(t, profile.Values, "generation.adaptive.min_concurrency", float64(1))
	assertPathValue(t, profile.Values, "generation.adaptive.pool_max", float64(0))
	assertPathValue(t, profile.Values, "generation.adaptive.increment_timer_secs", float64(60))
	assertPathValue(t, profile.Values, "generation.adaptive.initial_cooldown_secs", float64(5))
	assertPathValue(t, profile.Values, "generation.adaptive.max_cooldown_secs", float64(60))
	assertPathValue(t, profile.Values, "generation.adaptive.max_retry_wait_secs", float64(60))
	assertPathValue(t, profile.Values, "generation.adaptive.max_attempts", float64(5))
	assertPathValue(t, profile.Values, "chat.connection_id", "")
	assertPathValue(t, profile.Values, "image.connection_id", "")
	assertPathValue(t, profile.Values, "image.max_tokens", float64(4000))
	assertPathValue(t, profile.Values, "image.max_turns", float64(8))
	assertPathValue(t, profile.Values, "image.width", float64(1024))
	assertPathValue(t, profile.Values, "image.height", float64(1024))
	assertPathValue(t, profile.Values, "image.steps", float64(28))
	assertPathValue(t, profile.Values, "image.cfg", float64(6.5))
	assertPathValue(t, profile.Values, "history.main_turns", float64(200))
	assertPathValue(t, profile.Values, "history.older_turns", float64(100))
	assertPathValue(t, profile.Values, "history.main_images", float64(50))
	assertPathValue(t, profile.Values, "history.older_images", float64(50))
	assertPathValue(t, profile.Values, "party.role.response_connection_id", "")
	assertPathValue(t, profile.Values, "party.role.generation_connection_id", "")
	assertPathValue(t, profile.Values, "guided.connection_id", "")
	for _, kind := range []string{"universe", "scenario", "greeting", "character", "lorebook", "lore_entry", "document"} {
		assertPathValue(t, profile.Values, "guided."+kind+".template", "")
		assertPathValue(t, profile.Values, "guided."+kind+".schema", "")
	}
	catalog, _ := m.Catalog("profile")
	responseRules := responseRegexRules(t, catalog)
	if len(responseRules) != 4 {
		t.Fatalf("response regex rules = %d, want 4", len(responseRules))
	}
	if reword := responseRules[3]; reword.ID != "reword_replies" || reword.Command != "/reword" || reword.IsEnabled() {
		t.Errorf("reword rule = %#v, want it shipped off", reword)
	}
	imageRule, musicRule, preplanRule := responseRules[0], responseRules[1], responseRules[2]
	if musicRule.ID != "music_tag" || musicRule.Command != "/music $1" || !musicRule.CaptureOnce || !musicRule.IsEnabled() ||
		musicRule.Note == "" || !slices.Equal(musicRule.Targets, []string{"to_user_response"}) {
		t.Errorf("music_tag rule = %#v", musicRule)
	}
	if imageRule.ID != "image_tag" || imageRule.Name != "image_tag" || imageRule.Flags != "i" ||
		imageRule.BoundaryBegin != "<image" || imageRule.BoundaryEnd != "/image>" ||
		imageRule.Find != `<image(?:\s[^<>\n]*>|>|\s)([\s\S]*?)<?\s*/image>` || imageRule.Command != "/image $1" ||
		!imageRule.CaptureOnce || imageRule.Enabled == nil || !*imageRule.Enabled {
		t.Errorf("image_tag rule = %#v", imageRule)
	}
	if imageRule.Note == "" {
		t.Error("image_tag note is empty")
	}
	if preplanRule.ID != "preplan_summary" || preplanRule.Name != "preplan_summary" || preplanRule.Flags != "i" ||
		preplanRule.BoundaryBegin != "<preplan" || preplanRule.BoundaryEnd != "/preplan>" ||
		preplanRule.Find != `<preplan(?:\s[^<>\n]*>|>|\s)([\s\S]*?)<?\s*/preplan>` || preplanRule.Command != "/lastreply self $1" ||
		!preplanRule.CaptureOnce || preplanRule.Enabled == nil || !*preplanRule.Enabled {
		t.Errorf("preplan_summary rule = %#v", preplanRule)
	}
	if preplanRule.Note == "" {
		t.Error("preplan_summary note is empty")
	}
	assertForgivingTags(t, responseRules[:3])
	wantImageTargets := []string{"to_user_response"}
	if !slices.Equal(imageRule.Targets, wantImageTargets) {
		t.Errorf("image_tag targets = %v, want %v", imageRule.Targets, wantImageTargets)
	}
	wantPreplanTargets := []string{"to_user_response", "to_party_response", "to_party_generation"}
	if !slices.Equal(preplanRule.Targets, wantPreplanTargets) {
		t.Errorf("preplan_summary targets = %v, want %v", preplanRule.Targets, wantPreplanTargets)
	}
	requestRules := regexListFromValues(t, profile.Values, "prompting.regex.request")
	if len(requestRules) != 0 {
		t.Errorf("request regex rules = %d, want 0", len(requestRules))
	}

	scroll, _ := m.Catalog("scroll")
	if _, ok := scroll.Values["scroll"].(map[string]any); !ok {
		t.Errorf("scroll values = %#v", scroll.Values)
	}
	assertPathValue(t, scroll.Values, "scroll.turn_grouping", "full_round")
	assertPathValue(t, scroll.Values, "scroll.party_turn_grouping", "party_rows")
	assertPathValue(t, scroll.Values, "scroll.lore.percent", float64(15))
	assertPathValue(t, scroll.Values, "scroll.lore.append_percent", float64(15))
	assertPathValue(t, scroll.Values, "scroll.connection.budget.mode", "simple")
	assertPathValue(t, scroll.Values, "scroll.connection.budget.preset", "balanced")
	assertPathValue(t, scroll.Values, "scroll.connection.cache.ttl_secs", float64(86400))
	assertPathValue(t, scroll.Values, "scroll.connection.cache.billing_mode", "payg")
	assertPathValue(t, scroll.Values, "scroll.connection.cache.keepalive", "auto")
	assertPathValue(t, scroll.Values, "scroll.connection.cache.breakpoints", "auto")
	assertPathValue(t, scroll.Values, "scroll.connection.cache.breakpoint_ttl", "5m")
	if _, ok := scroll.Values["scroll"].(map[string]any)["connection"].(map[string]any)["cache"].(map[string]any)["override"]; ok {
		t.Error("shipped scroll cache override must be absent")
	}

	cache, ok := m.Catalog("cache")
	if !ok {
		t.Fatal("cache catalog missing")
	}
	assertPathValue(t, cache.Values, "fallback", "generic-memory")
	profiles, ok := cache.Values["profiles"].([]any)
	if !ok || len(profiles) != 11 {
		t.Fatalf("cache profiles = %#v, want 11", cache.Values["profiles"])
	}
	wantProfileIDs := []string{"breakpoint-5m", "breakpoint-1h", "deepseek-disk", "openai-30m", "deepseek-routed", "glm-memory", "qwen-memory", "kimi-5m", "gemini-implicit", "mimo-hybrid", "generic-memory"}
	for i, raw := range profiles {
		p, _ := raw.(map[string]any)
		if p["id"] != wantProfileIDs[i] {
			t.Errorf("cache profile[%d].id = %v, want %q", i, p["id"], wantProfileIDs[i])
		}
	}
	parsedCache, ok := m.CacheCatalog()
	if !ok {
		t.Fatal("CacheCatalog missing")
	}
	if parsedCache.Fallback != "generic-memory" || len(parsedCache.Profiles) != 11 ||
		parsedCache.Profiles[2].ID != "deepseek-disk" || parsedCache.Profiles[2].Mechanism != "disk-prefix" ||
		parsedCache.Profiles[10].Bands[1].UntilSecs != nil {
		t.Fatalf("parsed cache catalog = %+v", parsedCache)
	}
	assertPathValue(t, profile.Values, "compression.keep_turns", float64(8))
	// Browser compression downloads a large model, so it ships opt-in.
	engines := profile.Values["compression"].(map[string]any)["engines"]
	if want := []any{
		map[string]any{"id": "browser", "enabled": false},
		map[string]any{"id": "server", "enabled": true},
	}; !reflect.DeepEqual(engines, want) {
		t.Errorf("compression engines = %v, want %v", engines, want)
	}
	assertPathValue(t, profile.Values, "compression.min_chars", float64(80))
	assertPathValue(t, profile.Values, "compression.use_server", true)
	assertPathValue(t, profile.Values, "compression.server_profile", "balanced")
	assertPathValue(t, profile.Values, "compression.server_rate", 0.65)
	assertPathValue(t, profile.Values, "party.user_character_id", "")
	if book, ok := profile.Values["prompting"].(map[string]any)["promptbook"].([]any); !ok || len(book) != 0 {
		t.Errorf("prompting.promptbook = %#v, want empty array", profile.Values["prompting"])
	}
	if books, ok := profile.Values["prompting"].(map[string]any)["lorebook"].([]any); !ok || len(books) != 0 {
		t.Errorf("prompting.lorebook = %#v, want empty array", profile.Values["prompting"])
	}
	assertPathValue(t, profile.Values, "prompting.scene.final_role", "system")
	assertPathValue(t, profile.Values, "prompting.scene.image_model", "")
	assertPathValue(t, profile.Values, "prompting.party.example", "")
	assertPathValue(t, profile.Values, "prompting.party.member_info", "")
	assertPathValue(t, profile.Values, "prompting.party.instruction_append", "")
	assertPathValue(t, profile.Values, "prompting.universe.party_header", "<party_turn>")
	assertPathValue(t, profile.Values, "prompting.universe.party_footer", "</party_turn>")
	assertPathValue(t, profile.Values, "prompting.universe.party_post_name", "party")
	assertPathValue(t, profile.Values, "prompting.universe.party_final_name", "final")
	assertPathValue(t, profile.Values, "chat.new_type", "auto")
	assertPathValue(t, profile.Values, "chat.internet_pictures", "ask")
	assertPathValue(t, profile.Values, "party.world_advance", "none")
	assertPathValue(t, profile.Values, "image.text_connection_id", "")
	assertPathValue(t, profile.Values, "prompting.image.style", "")
	assertPathValue(t, profile.Values, "prompting.image.focus", "free")
	assertPathValue(t, profile.Values, "prompting.image.focus_instructions.blank", "")
	assertPathValue(t, app.Values, "compression.server.enabled", true)
	assertPathValue(t, app.Values, "compression.server.timeout_secs", float64(60))

	units := m.ProfileUnits()
	wantUnitIDs := []string{"chat", "compression", "expressions", "generation", "guided", "history", "image", "music", "party", "prompting", "reword", "speech", "usage", "vectors", "scroll"}
	if len(units) != len(wantUnitIDs) {
		t.Fatalf("ProfileUnits len = %d, want %d: %#v", len(units), len(wantUnitIDs), unitIDs(units))
	}
	for i, u := range units {
		if u.ID != wantUnitIDs[i] {
			t.Errorf("unit[%d] = %q, want %q", i, u.ID, wantUnitIDs[i])
		}
		wantVersion := "28"
		if u.ID == "scroll" {
			wantVersion = "9"
		}
		if u.Version != wantVersion {
			t.Errorf("unit %q version = %q, want %s", u.ID, u.Version, wantVersion)
		}
		if err := u.Schema.ValidateValue(u.Values); err != nil {
			t.Errorf("unit %q values invalid: %v", u.ID, err)
		}
	}
	if units[len(units)-1].ID != "scroll" {
		t.Errorf("last unit = %q, want scroll", units[len(units)-1].ID)
	}
	if got := m.CatalogHash(); len(got) != 64 {
		t.Errorf("CatalogHash = %q, want 64 hex chars", got)
	}
	if defs := m.Defines(); len(defs) != 10 {
		t.Errorf("Defines = %d, want 10", len(defs))
	}
	if got := m.PromptbookVersion(); got != "1" {
		t.Errorf("PromptbookVersion = %q, want 1", got)
	}
}

func assertPathValue(t *testing.T, m map[string]any, dotted string, want any) {
	t.Helper()
	var cur any = m
	for _, part := range strings.Split(dotted, ".") {
		obj, ok := cur.(map[string]any)
		if !ok {
			t.Fatalf("%s: %q is not an object", dotted, part)
		}
		next, ok := obj[part]
		if !ok {
			t.Fatalf("%s: missing key %q", dotted, part)
		}
		cur = next
	}
	if cur != want {
		t.Errorf("%s = %#v, want %#v", dotted, cur, want)
	}
}

func unitIDs(units []Unit) []string {
	ids := make([]string, len(units))
	for i, u := range units {
		ids[i] = u.ID
	}
	return ids
}

func TestLoadMissingDirectoryAndFiles(t *testing.T) {
	if _, err := Load(filepath.Join(t.TempDir(), "nope")); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("missing dir error = %v", err)
	}
	dir := writeDefaults(t, minimalApp, "", minimalScroll, minimalCache)
	_, err := Load(dir)
	if err == nil {
		t.Fatal("expected missing catalog error")
	}
	if !strings.Contains(err.Error(), "configs/profile.jsonc") {
		t.Errorf("error = %v, want file name", err)
	}
	dir = writeDefaults(t, "", minimalProfile, minimalScroll, minimalCache)
	if _, err := Load(dir); err == nil || !strings.Contains(err.Error(), "configs/app.jsonc") {
		t.Errorf("missing app error = %v", err)
	}
	dir = writeDefaults(t, minimalApp, minimalProfile, "", minimalCache)
	if _, err := Load(dir); err == nil || !strings.Contains(err.Error(), "configs/scroll.jsonc") {
		t.Errorf("missing scroll error = %v", err)
	}
	dir = writeDefaults(t, minimalApp, minimalProfile, minimalScroll, "")
	if _, err := Load(dir); err == nil || !strings.Contains(err.Error(), "configs/cache.jsonc") {
		t.Errorf("missing cache error = %v", err)
	}
}

func TestLoadStrictErrors(t *testing.T) {
	cases := []struct {
		name     string
		app      string
		profile  string
		scroll   string
		cache    string
		wantSubs []string
	}{
		{
			name:     "jsonc syntax",
			app:      strings.Replace(minimalApp, `"scope": "application",`, `"scope": "application"`, 1),
			wantSubs: []string{"configs/app.jsonc", "line "},
		},
		{
			name:     "unknown catalog key",
			app:      strings.Replace(minimalApp, `"version": "1",`, `"version": "1", "extra": true,`, 1),
			wantSubs: []string{"configs/app.jsonc", "extra", "unknown catalog key"},
		},
		{
			name:     "missing catalog key",
			app:      strings.Replace(minimalApp, `"version": "1",`, ``, 1),
			wantSubs: []string{"configs/app.jsonc", "version", "missing required catalog key"},
		},
		{
			name:     "wrong id type",
			app:      strings.Replace(minimalApp, `"id": "app"`, `"id": 1`, 1),
			wantSubs: []string{"configs/app.jsonc", "id", "expected string"},
		},
		{
			name:     "wrong id value",
			app:      strings.Replace(minimalApp, `"id": "app"`, `"id": "profile"`, 1),
			wantSubs: []string{"configs/app.jsonc", "id"},
		},
		{
			name:     "wrong scope",
			profile:  strings.Replace(minimalProfile, `"scope": "profile"`, `"scope": "application"`, 1),
			wantSubs: []string{"configs/profile.jsonc", "scope"},
		},
		{
			name:     "unknown schema keyword",
			app:      strings.Replace(minimalApp, `"listen": {"type": "string"}`, `"listen": {"type": "string", "bogus": 1}`, 1),
			wantSubs: []string{"configs/app.jsonc", "schema.server.listen.bogus", "unknown schema keyword"},
		},
		{
			name:     "unknown schema type",
			app:      strings.Replace(minimalApp, `"listen": {"type": "string"}`, `"listen": {"type": "str"}`, 1),
			wantSubs: []string{"configs/app.jsonc", "schema.server.listen.type"},
		},
		{
			name:     "schema keyword wrong type",
			app:      strings.Replace(minimalApp, `"listen": {"type": "string"}`, `"listen": {"type": "string", "optional": "yes"}`, 1),
			wantSubs: []string{"configs/app.jsonc", "schema.server.listen.optional"},
		},
		{
			name:     "array schema missing items",
			app:      strings.Replace(minimalApp, `"listen": {"type": "string"}`, `"listen": {"type": "array"}`, 1),
			wantSubs: []string{"configs/app.jsonc", "schema.server.listen.items"},
		},
		{
			name:     "properties on scalar schema",
			app:      strings.Replace(minimalApp, `"listen": {"type": "string"}`, `"listen": {"type": "string", "properties": {}}`, 1),
			wantSubs: []string{"configs/app.jsonc", "schema.server.listen.properties"},
		},
		{
			name:     "enum value wrong type",
			app:      strings.Replace(minimalApp, `"listen": {"type": "string"}`, `"listen": {"type": "string", "enum": ["a", 1]}`, 1),
			wantSubs: []string{"configs/app.jsonc", "schema.server.listen.enum[1]"},
		},
		{
			name:     "unknown value property",
			app:      strings.Replace(minimalApp, `"listen": "127.0.0.1:8080"`, `"listen": "127.0.0.1:8080", "extra": 1`, 1),
			wantSubs: []string{"configs/app.jsonc", "values.server.extra", "unknown property"},
		},
		{
			name:     "missing required value property",
			app:      strings.Replace(minimalApp, `"server": {"listen": "127.0.0.1:8080"}`, `"server": {}`, 1),
			wantSubs: []string{"configs/app.jsonc", "values.server.listen", "missing required property"},
		},
		{
			name:     "wrong value type",
			app:      strings.Replace(minimalApp, `"listen": "127.0.0.1:8080"`, `"listen": 1`, 1),
			wantSubs: []string{"configs/app.jsonc", "values.server.listen", "expected string"},
		},
		{
			name:     "number below minimum",
			profile:  strings.Replace(minimalProfile, `"temperature": 0.8`, `"temperature": -1`, 1),
			wantSubs: []string{"configs/profile.jsonc", "values.generation.temperature", "minimum"},
		},
		{
			name:     "integer type rejects fraction",
			scroll:   strings.Replace(minimalScroll, `"rebuild_turns": 0`, `"rebuild_turns": 1.5`, 1),
			wantSubs: []string{"configs/scroll.jsonc", "values.scroll.rebuild_turns", "expected integer"},
		},
		{
			name: "enum rejects unknown value",
			app: strings.Replace(
				strings.Replace(minimalApp,
					`"listen": {"type": "string"}`,
					`"listen": {"type": "string"}, "mode": {"type": "string", "enum": ["single", "multi"]}`, 1),
				`"listen": "127.0.0.1:8080"`,
				`"listen": "127.0.0.1:8080", "mode": "triple"`, 1),
			wantSubs: []string{"configs/app.jsonc", "values.server.mode", "enum"},
		},
		{
			name: "scroll catalog extra section",
			scroll: strings.Replace(minimalScroll,
				`"properties": {
      "scroll": {`,
				`"properties": {
      "other": {"type": "object", "additionalProperties": false, "properties": {}},
      "scroll": {`, 1),
			wantSubs: []string{"configs/scroll.jsonc", "schema.properties"},
		},
		{
			name: "catalog root open object",
			app: strings.Replace(minimalApp,
				`"schema": {
    "type": "object",
    "additionalProperties": false,`,
				`"schema": {
    "type": "object",
    "additionalProperties": true,`, 1),
			wantSubs: []string{"configs/app.jsonc", "schema.additionalProperties"},
		},
		{
			name:     "cache wrong scope",
			cache:    strings.Replace(minimalCache, `"scope": "reference"`, `"scope": "profile"`, 1),
			wantSubs: []string{"configs/cache.jsonc", "scope"},
		},
		{
			name:     "cache wrong id",
			cache:    strings.Replace(minimalCache, `"id": "cache"`, `"id": "scroll"`, 1),
			wantSubs: []string{"configs/cache.jsonc", "id"},
		},
		{
			name:     "cache unknown field rejected by hook",
			cache:    strings.Replace(minimalCache, `"fallback": "generic"`, `"fallback": "generic", "extra": 1`, 1),
			wantSubs: []string{"configs/cache.jsonc", "cachekeep", "unknown field"},
		},
		{
			name:     "cache wrong value type rejected by hook",
			cache:    strings.Replace(minimalCache, `"profiles": [{"id": "generic", "mechanism": "none"}]`, `"profiles": "generic"`, 1),
			wantSubs: []string{"configs/cache.jsonc", "cachekeep", "cannot unmarshal string"},
		},
		{
			name:     "cache unknown mechanism rejected by hook",
			cache:    strings.Replace(minimalCache, `"mechanism": "none"`, `"mechanism": "telepathy"`, 1),
			wantSubs: []string{"configs/cache.jsonc", "cachekeep", "unknown mechanism"},
		},
		{
			name: "cache reversed band rejected by hook",
			cache: strings.Replace(minimalCache,
				`"profiles": [{"id": "generic", "mechanism": "none"}]`,
				`"profiles": [{"id": "generic", "mechanism": "none", "bands": [{"from_secs": 10, "until_secs": 5, "action": "probe"}]}]`, 1),
			wantSubs: []string{"configs/cache.jsonc", "cachekeep", "until_secs"},
		},
		{
			name: "cache overlapping bands rejected by hook",
			cache: strings.Replace(minimalCache,
				`"profiles": [{"id": "generic", "mechanism": "none"}]`,
				`"profiles": [{"id": "generic", "mechanism": "none", "bands": [{"from_secs": 0, "until_secs": 10, "action": "none"}, {"from_secs": 5, "until_secs": 20, "action": "probe"}]}]`, 1),
			wantSubs: []string{"configs/cache.jsonc", "cachekeep", "overlaps"},
		},
		{
			name:     "cache fallback missing profile rejected by hook",
			cache:    strings.Replace(minimalCache, `"fallback": "generic"`, `"fallback": "nope"`, 1),
			wantSubs: []string{"configs/cache.jsonc", "cachekeep", "does not reference a profile"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			app, profile, scroll, cache := tc.app, tc.profile, tc.scroll, tc.cache
			if app == "" {
				app = minimalApp
			}
			if profile == "" {
				profile = minimalProfile
			}
			if scroll == "" {
				scroll = minimalScroll
			}
			if cache == "" {
				cache = minimalCache
			}
			dir := writeDefaults(t, app, profile, scroll, cache)
			_, err := Load(dir)
			if err == nil {
				t.Fatal("expected strict validation error")
			}
			for _, sub := range tc.wantSubs {
				if !strings.Contains(err.Error(), sub) {
					t.Errorf("error %q missing %q", err.Error(), sub)
				}
			}
		})
	}
}

func TestLoadOptionalProperty(t *testing.T) {
	profile := `{
	  "id": "profile",
	  "version": "2",
	  "scope": "profile",
	  "schema": {
	    "type": "object",
	    "additionalProperties": false,
	    "properties": {
	      "generation": {
	        "type": "object",
	        "additionalProperties": false,
	        "properties": {
	          "temperature": {"type": "number", "optional": true},
	          "model": {"type": "string"}
	        }
	      }
	    }
	  },
	  "values": {"generation": {"model": "m"}}
	}`
	dir := writeDefaults(t, minimalApp, profile, minimalScroll, minimalCache)
	m, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	units := m.ProfileUnits()
	var gen *Unit
	for i := range units {
		if units[i].ID == "generation" {
			gen = &units[i]
		}
	}
	if gen == nil {
		t.Fatal("generation unit missing")
	}
	if _, exists := gen.Values["temperature"]; exists {
		t.Errorf("optional absent value leaked: %#v", gen.Values)
	}
	if gen.Version != "2" {
		t.Errorf("unit version = %q, want 2", gen.Version)
	}
}

func TestDefinesLoader(t *testing.T) {
	dir := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
	m, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := m.Defines(); got == nil || len(got) != 0 {
		t.Errorf("absent defines = %#v, want empty non-nil slice", got)
	}

	defines := filepath.Join(dir, "defines")
	nested := filepath.Join(defines, "nested")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(defines, "b.txt"), "hello\r\nworld")
	write(filepath.Join(defines, "a.jsonc"), "// comment\n{\"x\": 1, \"text\": <<<hi>>>,}\n")
	write(filepath.Join(nested, "c.jsonc"), `{"y": "z"}`)
	write(filepath.Join(nested, "d.md"), "raw markdown")

	m, err = Load(dir)
	if err != nil {
		t.Fatalf("Load with defines: %v", err)
	}
	defs := m.Defines()
	if len(defs) != 4 {
		t.Fatalf("defines = %d, want 4", len(defs))
	}
	wantPaths := []string{"a.jsonc", "b.txt", "nested/c.jsonc", "nested/d.md"}
	for i, def := range defs {
		if def.Path != wantPaths[i] {
			t.Errorf("defines[%d].Path = %q, want %q", i, def.Path, wantPaths[i])
		}
	}
	if defs[0].Format != "jsonc" || defs[0].JSON["x"] != float64(1) || defs[0].JSON["text"] != "hi" || defs[0].Text != "" {
		t.Errorf("a.jsonc define = %#v", defs[0])
	}
	if defs[1].Format != "text" || defs[1].Text != "hello\r\nworld" || defs[1].JSON != nil {
		t.Errorf("b.txt define = %#v", defs[1])
	}
	if defs[2].Format != "jsonc" || defs[2].JSON["y"] != "z" {
		t.Errorf("nested/c.jsonc define = %#v", defs[2])
	}
	if defs[3].Format != "text" || defs[3].Text != "raw markdown" {
		t.Errorf("nested/d.md define = %#v", defs[3])
	}
	defs[0].JSON["x"] = float64(999)
	if again := m.Defines(); again[0].JSON["x"] != float64(1) {
		t.Errorf("Defines returned aliased JSON: %#v", again[0].JSON)
	}
}

func TestDefinesErrors(t *testing.T) {
	dir := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
	defines := filepath.Join(dir, "defines")
	if err := os.MkdirAll(defines, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(defines, "bad.jsonc"), []byte("{\n  \"x\": [1, 2,\n}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Fatal("expected invalid define error")
	} else {
		for _, sub := range []string{"defines/bad.jsonc", "line "} {
			if !strings.Contains(err.Error(), sub) {
				t.Errorf("error %q missing %q", err, sub)
			}
		}
	}

	if err := os.WriteFile(filepath.Join(defines, "bad.jsonc"), []byte(`[1, 2]`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil || !strings.Contains(err.Error(), "defines/bad.jsonc") || !strings.Contains(err.Error(), "object") {
		t.Errorf("non-object define error = %v", err)
	}
}

func TestManagerReturnsCopies(t *testing.T) {
	dir := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
	m, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	cats := m.Catalogs()
	cats[0].Values["server"].(map[string]any)["listen"] = "mutated"
	fresh, _ := m.Catalog("app")
	if got := fresh.Values["server"].(map[string]any)["listen"]; got != "127.0.0.1:8080" {
		t.Errorf("Catalogs aliased internal values: %v", got)
	}
	units := m.ProfileUnits()
	units[0].Values["temperature"] = float64(42)
	freshUnits := m.ProfileUnits()
	if got := freshUnits[0].Values["temperature"]; got != float64(0.8) {
		t.Errorf("ProfileUnits aliased internal values: %v", got)
	}
}

func TestValidateValueSchema(t *testing.T) {
	schema := Schema{
		Type: "object",
		Properties: map[string]Schema{
			"name":  {Type: "string", Enum: []any{"a", "b"}},
			"count": {Type: "integer", Minimum: floatPtr(1), Maximum: floatPtr(5)},
			"ratio": {Type: "number", Minimum: floatPtr(0)},
			"flag":  {Type: "boolean"},
			"empty": {Type: "null"},
			"tags":  {Type: "array", Items: &Schema{Type: "string"}},
			"nested": {
				Type: "object",
				Properties: map[string]Schema{
					"label": {Type: "string", Optional: true},
					"value": {Type: "integer"},
				},
			},
		},
	}
	valid := map[string]any{
		"name":   "a",
		"count":  float64(2),
		"ratio":  float64(0.5),
		"flag":   true,
		"empty":  nil,
		"tags":   []any{"x", "y"},
		"nested": map[string]any{"value": float64(1)},
	}
	if err := schema.ValidateValue(valid); err != nil {
		t.Fatalf("valid value rejected: %v", err)
	}
	// Whole float integers are accepted for integer type.
	valid["count"] = float64(5)
	if err := schema.ValidateValue(valid); err != nil {
		t.Fatalf("integral float rejected: %v", err)
	}

	bad := []struct {
		name string
		mut  func(map[string]any)
		want string
	}{
		{"enum", func(m map[string]any) { m["name"] = "c" }, "name"},
		{"integer fraction", func(m map[string]any) { m["count"] = 2.5 }, "count"},
		{"minimum", func(m map[string]any) { m["count"] = 0.0 }, "count"},
		{"maximum", func(m map[string]any) { m["count"] = 6.0 }, "count"},
		{"number wrong type", func(m map[string]any) { m["ratio"] = "0.5" }, "ratio"},
		{"boolean wrong type", func(m map[string]any) { m["flag"] = "true" }, "flag"},
		{"null wrong type", func(m map[string]any) { m["empty"] = "x" }, "empty"},
		{"array item wrong", func(m map[string]any) { m["tags"] = []any{"x", 2} }, "tags[1]"},
		{"array wrong type", func(m map[string]any) { m["tags"] = "x" }, "tags"},
		{"missing required nested", func(m map[string]any) { m["nested"] = map[string]any{} }, "nested.value"},
		{"unknown top-level", func(m map[string]any) { m["extra"] = 1 }, "extra"},
		{"unknown nested", func(m map[string]any) { m["nested"] = map[string]any{"value": 1.0, "x": 2} }, "nested.x"},
		{"nested wrong type", func(m map[string]any) { m["nested"] = map[string]any{"value": "1"} }, "nested.value"},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			clone := vals.CloneJSONMap(valid)
			tc.mut(clone)
			err := schema.ValidateValue(clone)
			if err == nil {
				t.Fatal("expected validation error")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Errorf("error %q missing path %q", err, tc.want)
			}
		})
	}
}

func TestValidatePatch(t *testing.T) {
	schema := Schema{
		Type: "object",
		Properties: map[string]Schema{
			"generation": {
				Type: "object",
				Properties: map[string]Schema{
					"temperature": {Type: "number", Minimum: floatPtr(0), Maximum: floatPtr(2)},
					"model":       {Type: "string", Optional: true},
					"options": {
						Type: "object",
						Properties: map[string]Schema{
							"max_tokens": {Type: "integer", Minimum: floatPtr(1)},
						},
					},
				},
			},
			"list": {Type: "array", Items: &Schema{Type: "integer"}},
		},
	}
	accepted := []struct {
		name  string
		patch map[string]any
		clear []string
	}{
		{"empty", nil, nil},
		{"nested partial", map[string]any{"generation": map[string]any{"temperature": 0.7}}, nil},
		{"dotted", map[string]any{"generation.temperature": 0.7}, nil},
		{"dotted and nested mix", map[string]any{
			"generation":       map[string]any{"temperature": 0.7},
			"generation.model": "m",
		}, nil},
		{"deep dotted", map[string]any{"generation.options.max_tokens": 50.0}, nil},
		{"null delete leaf", map[string]any{"generation": map[string]any{"model": nil}}, nil},
		{"null delete object", map[string]any{"generation": nil}, nil},
		{"dotted null delete", map[string]any{"generation.model": nil}, nil},
		{"array replacement", map[string]any{"list": []any{1.0, 2.0, 3.0}}, nil},
		{"clear leaf", nil, []string{"generation.temperature"}},
		{"clear subtree", nil, []string{"generation", "generation.options"}},
		{"clear and patch overlap", map[string]any{"generation.temperature": 0.5}, []string{"generation.temperature"}},
	}
	for _, tc := range accepted {
		t.Run("accept/"+tc.name, func(t *testing.T) {
			if err := schema.ValidatePatch(tc.patch, tc.clear); err != nil {
				t.Errorf("ValidatePatch rejected: %v", err)
			}
		})
	}

	rejected := []struct {
		name  string
		patch map[string]any
		clear []string
		want  string
	}{
		{"unknown top", map[string]any{"bogus": 1}, nil, "bogus"},
		{"unknown nested", map[string]any{"generation": map[string]any{"bogus": 1}}, nil, "generation.bogus"},
		{"unknown dotted", map[string]any{"generation.bogus": 1}, nil, "generation.bogus"},
		{"wrong leaf type", map[string]any{"generation": map[string]any{"temperature": "hot"}}, nil, "generation.temperature"},
		{"below minimum", map[string]any{"generation.temperature": -1.0}, nil, "generation.temperature"},
		{"array wrong item", map[string]any{"list": []any{1.0, "x"}}, nil, "list[1]"},
		{"array wrong type", map[string]any{"list": "nope"}, nil, "list"},
		{"conflict leaf then path", map[string]any{"generation": 1.0, "generation.temperature": 0.5}, nil, "conflicting"},
		{"conflict dotted then nested leaf", map[string]any{"generation.temperature": 0.5, "generation": map[string]any{"temperature": 0.5}}, nil, "conflicting"},
		{"path through scalar", map[string]any{"generation.temperature.x": 1}, nil, "generation.temperature"},
		{"empty key", map[string]any{"": 1}, nil, "empty"},
		{"empty segment", map[string]any{"generation..temperature": 1}, nil, "generation..temperature"},
		{"clear unknown", nil, []string{"nope"}, "nope"},
		{"clear through scalar", nil, []string{"generation.temperature.x"}, "generation.temperature"},
		{"clear empty", nil, []string{""}, "empty"},
		{"clear empty segment", nil, []string{"generation..temperature"}, "clear path"},
	}
	for _, tc := range rejected {
		t.Run("reject/"+tc.name, func(t *testing.T) {
			err := schema.ValidatePatch(tc.patch, tc.clear)
			if err == nil {
				t.Fatal("expected error")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Errorf("error %q missing %q", err, tc.want)
			}
		})
	}
}

func TestCatalogHash(t *testing.T) {
	units := []Unit{{ID: "b", Version: "2"}, {ID: "a", Version: "1"}}
	wantSum := sha256.Sum256([]byte("a@1\nb@2"))
	want := hex.EncodeToString(wantSum[:])
	if got := CatalogHash(units); got != want {
		t.Errorf("CatalogHash = %q, want %q", got, want)
	}
	reversed := []Unit{{ID: "a", Version: "1"}, {ID: "b", Version: "2"}}
	if got := CatalogHash(reversed); got != want {
		t.Errorf("CatalogHash order-dependent: %q vs %q", got, want)
	}
	changed := []Unit{{ID: "a", Version: "2"}, {ID: "b", Version: "2"}}
	if got := CatalogHash(changed); got == want {
		t.Error("CatalogHash unchanged after version bump")
	}
	emptySum := sha256.Sum256(nil)
	if got := CatalogHash(nil); got != hex.EncodeToString(emptySum[:]) {
		t.Errorf("CatalogHash(nil) = %q, want %q", got, hex.EncodeToString(emptySum[:]))
	}
}

func TestLeafHashNormalization(t *testing.T) {
	a := LeafHash("hello  \nworld  \r\n")
	b := LeafHash("hello\nworld\n")
	if a != b {
		t.Errorf("normalized strings hash differently: %q vs %q", a, b)
	}
	if a == LeafHash("hello\nworld") {
		t.Error("trailing newline should affect hash")
	}
	if LeafHash("x") == LeafHash("y") {
		t.Error("different strings hashed equal")
	}
	if len(a) != 64 {
		t.Errorf("hash length = %d, want 64", len(a))
	}

	m1 := map[string]any{"b": "line  \r\nnext", "a": float64(1)}
	m2 := map[string]any{"a": float64(1), "b": "line\nnext"}
	if LeafHash(m1) != LeafHash(m2) {
		t.Error("map key order or nested string normalization affected hash")
	}
	arr1 := []any{"a  ", map[string]any{"k": "v\r\n"}}
	arr2 := []any{"a", map[string]any{"k": "v\n"}}
	if LeafHash(arr1) != LeafHash(arr2) {
		t.Error("array normalization affected hash")
	}
	if LeafHash(float64(1)) != LeafHash(int(1)) {
		t.Error("numeric representation changed leaf hash")
	}
	if LeafHash(nil) == LeafHash("") {
		t.Error("nil and empty string hashed equal")
	}
}

func writeDefine(t *testing.T, dir, rel, content string) {
	t.Helper()
	full := filepath.Join(dir, "defines", filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func regexListFromValues(t *testing.T, values map[string]any, dotted string) []regex.Rule {
	t.Helper()
	var cur any = values
	for _, part := range strings.Split(dotted, ".") {
		obj, ok := cur.(map[string]any)
		if !ok {
			t.Fatalf("%s: %q is not an object", dotted, part)
		}
		next, ok := obj[part]
		if !ok {
			t.Fatalf("%s: missing key %q", dotted, part)
		}
		cur = next
	}
	data, err := json.Marshal(cur)
	if err != nil {
		t.Fatalf("%s: marshal: %v", dotted, err)
	}
	var rules []regex.Rule
	if err := json.Unmarshal(data, &rules); err != nil {
		t.Fatalf("%s: decode rules: %v", dotted, err)
	}
	return rules
}

// ResponseRegexRules is for the tests outside of the package.
var ResponseRegexRules = responseRegexRules

func responseRegexRules(t *testing.T, cat Catalog) []regex.Rule {
	t.Helper()
	return regexListFromValues(t, cat.Values, "prompting.regex.response")
}

func TestShippedGuidedDefines(t *testing.T) {
	dir := filepath.Join("..", "..", "defaults")
	m, err := Load(dir)
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	defs := m.GuidedDefines()
	wantKinds := []string{"character", "document", "greeting", "lore_entry", "lorebook", "music", "scenario", "universe"}
	gotKinds := make([]string, len(defs))
	for i, def := range defs {
		gotKinds[i] = def.Kind
	}
	if !slices.Equal(gotKinds, wantKinds) {
		t.Fatalf("guided kinds = %v, want %v", gotKinds, wantKinds)
	}
	allowed := map[string]bool{
		"BRIEF": true, "SCHEMA": true, "CONTEXT": true,
		"user": true, "universe": true, "self": true, "party": true,
		"allparty": true, "allnotuser": true, "firstnotuser": true, "image_model": true,
	}
	placeholderRe := regexp.MustCompile(`\{\{[^{}]*\}\}`)
	bannedTokens := []string{
		"universe_schema", "scenario_schema", "greeting_schema",
		"{{METADATA}}", "{{INSTRUCTIONS}}", "{{LORE}}", "{{CHARACTERS}}",
		"{{EXAMPLES}}", "{{EXISTING_GREETINGS}}", "{{SCENARIO}}",
		"{{IF", "{{END}}", "{{input}}", "{{brief}}",
		"first_messages", "to_provider", "from_provider", "instruct_grouping",
	}
	for _, def := range defs {
		if def.Version != "1" {
			t.Errorf("%s version = %q, want 1", def.Kind, def.Version)
		}
		if strings.TrimSpace(def.Template) == "" {
			t.Errorf("%s template is empty", def.Kind)
		}
		if def.Kind == "greeting" && !strings.Contains(def.Template, "exactly one opening unless the brief asks for more") {
			t.Error("greeting template does not ask for one opening")
		}
		if count := strings.Count(def.Template, "{{BRIEF}}"); count != 1 {
			t.Errorf("%s template has %d {{BRIEF}} markers, want 1", def.Kind, count)
		}
		matches := placeholderRe.FindAllString(def.Template, -1)
		for _, match := range matches {
			name := strings.TrimSuffix(strings.TrimPrefix(match, "{{"), "}}")
			if !allowed[name] {
				t.Errorf("%s template uses disallowed placeholder %q", def.Kind, match)
			}
		}
		remainder := placeholderRe.ReplaceAllString(def.Template, "")
		if strings.Contains(remainder, "{{") || strings.Contains(remainder, "}}") {
			t.Errorf("%s template has stray braces", def.Kind)
		}
		for _, token := range bannedTokens {
			if strings.Contains(def.Template, token) {
				t.Errorf("%s template contains banned token %q", def.Kind, token)
			}
		}
		if !strings.Contains(strings.ToLower(def.Template), "only one json object") {
			t.Errorf("%s template must require one JSON object", def.Kind)
		}
		for _, r := range def.Template {
			if r > 127 {
				t.Errorf("%s template contains non-ASCII rune %U", def.Kind, r)
				break
			}
		}
		if len(def.Schema) == 0 {
			t.Errorf("%s schema is empty", def.Kind)
		}
		if def.Schema["type"] != "object" {
			t.Errorf("%s schema type = %v, want object", def.Kind, def.Schema["type"])
		}
		encoded, err := json.Marshal(def.Schema)
		if err != nil {
			t.Errorf("%s schema marshal: %v", def.Kind, err)
			continue
		}
		if strings.Contains(string(encoded), "{{") {
			t.Errorf("%s schema contains template braces", def.Kind)
		}
	}
	// Mutating returned schemas must not affect subsequent reads.
	if len(defs) > 0 {
		defs[0].Schema["mutated"] = true
		if again := m.GuidedDefines(); len(again) > 0 {
			if _, exists := again[0].Schema["mutated"]; exists {
				t.Error("GuidedDefines aliased schema map")
			}
		}
	}
}

func TestGuidedDefineValidation(t *testing.T) {
	valid := `{"kind":"universe","version":"1","template":"Return only one JSON object. {{SCHEMA}} {{BRIEF}}","schema":{"type":"object","properties":{"name":{"type":"string"}}}}`
	cases := []struct {
		name     string
		rel      string
		content  string
		wantSubs []string
	}{
		{
			name:     "unknown key",
			rel:      "guided_universe.jsonc",
			content:  strings.Replace(valid, `"version":"1",`, `"version":"1","extra":true,`, 1),
			wantSubs: []string{"defines/guided_universe.jsonc", "extra", "unknown guided define key"},
		},
		{
			name:     "missing schema",
			rel:      "guided_universe.jsonc",
			content:  `{"kind":"universe","version":"1","template":"t"}`,
			wantSubs: []string{"defines/guided_universe.jsonc", "schema", "missing required guided define key"},
		},
		{
			name:     "kind mismatch",
			rel:      "guided_universe.jsonc",
			content:  strings.Replace(valid, `"kind":"universe"`, `"kind":"scenario"`, 1),
			wantSubs: []string{"defines/guided_universe.jsonc", "kind:", "does not match file name kind"},
		},
		{
			name:     "empty template",
			rel:      "guided_scenario.jsonc",
			content:  `{"kind":"scenario","version":"1","template":"","schema":{"type":"object"}}`,
			wantSubs: []string{"defines/guided_scenario.jsonc", "template", "must not be empty"},
		},
		{
			name:     "empty schema",
			rel:      "guided_greeting.jsonc",
			content:  `{"kind":"greeting","version":"1","template":"t","schema":{}}`,
			wantSubs: []string{"defines/guided_greeting.jsonc", "schema", "must not be empty"},
		},
		{
			name:     "schema wrong type",
			rel:      "guided_character.jsonc",
			content:  `{"kind":"character","version":"1","template":"t","schema":"nope"}`,
			wantSubs: []string{"defines/guided_character.jsonc", "schema", "expected object"},
		},
		{
			name:     "empty kind suffix",
			rel:      "guided_.jsonc",
			content:  `{"kind":"universe","version":"1","template":"t","schema":{"type":"object"}}`,
			wantSubs: []string{"defines/guided_.jsonc", "kind", "guided_"},
		},
		{
			name:     "malformed template grammar",
			rel:      "guided_universe.jsonc",
			content:  `{"kind":"universe","version":"1","template":"missing split marker {{SCHEMA}}","schema":{"type":"object","properties":{"name":{"type":"string"}}}}`,
			wantSubs: []string{"defines/guided_universe.jsonc", "template", "BRIEF"},
		},
		{
			name:     "unterminated template tag",
			rel:      "guided_universe.jsonc",
			content:  `{"kind":"universe","version":"1","template":"{{IF CONTEXT}}oops {{BRIEF}}","schema":{"type":"object","properties":{"name":{"type":"string"}}}}`,
			wantSubs: []string{"defines/guided_universe.jsonc", "template"},
		},
		{
			name:     "invalid schema grammar",
			rel:      "guided_universe.jsonc",
			content:  `{"kind":"universe","version":"1","template":"Return only one JSON object. {{SCHEMA}} {{BRIEF}}","schema":{"type":"object","bad":1}}`,
			wantSubs: []string{"defines/guided_universe.jsonc", "schema"},
		},
		{
			name:     "unresolved template variable",
			rel:      "guided_universe.jsonc",
			content:  `{"kind":"universe","version":"1","template":"Return only one JSON object. {{NOPE}} {{BRIEF}}","schema":{"type":"object","properties":{"name":{"type":"string"}}}}`,
			wantSubs: []string{"defines/guided_universe.jsonc", "template", "NOPE"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
			writeDefine(t, dir, tc.rel, tc.content)
			_, err := Load(dir)
			if err == nil {
				t.Fatal("expected guided define validation error")
			}
			for _, sub := range tc.wantSubs {
				if !strings.Contains(err.Error(), sub) {
					t.Errorf("error %q missing %q", err.Error(), sub)
				}
			}
		})
	}
}

func TestPromptbookSeeds(t *testing.T) {
	dir := filepath.Join("..", "..", "defaults")
	m, err := Load(dir)
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	if got := m.PromptbookVersion(); got != "1" {
		t.Errorf("PromptbookVersion = %q, want 1", got)
	}
	seeds := m.PromptbookSeeds()
	if len(seeds) != 4 {
		t.Fatalf("PromptbookSeeds = %d, want 4: %#v", len(seeds), seeds)
	}
	choices, image, music, agency := seeds[0], seeds[1], seeds[2], seeds[3]
	if music.ID != "music_trigger" || music.Name != "7L7_Music trigger" || music.Placement != "post" ||
		!strings.Contains(music.Text, "<music>") || !slices.Equal(music.Scope, []string{"user"}) {
		t.Errorf("seeds[2] = %#v, want music_trigger", music)
	}
	if choices.ID != "choices" || choices.Placement != "post" || !strings.Contains(choices.Text, "<choices>") ||
		!slices.Equal(choices.Scope, []string{"user", "universe"}) {
		t.Errorf("seeds[0] = %#v, want choices", choices)
	}
	if image.ID != "image_trigger" || image.Name != "7L7_Image trigger" {
		t.Errorf("seeds[1] = %#v, want image_trigger", image)
	}
	if image.Placement != "post" || image.CreatedBy != "System" || image.Version != "1.0.0" {
		t.Errorf("image seed metadata = %#v", image)
	}
	if !slices.Equal(image.Scope, []string{"user"}) {
		t.Errorf("image scope = %v, want [user]", image.Scope)
	}
	if !strings.Contains(image.Text, "<image>") {
		t.Errorf("image seed text = %#v", image)
	}
	if agency.ID != "user_agency" || agency.Name != "7L7_User agency" {
		t.Errorf("seeds[3] = %#v, want user_agency", agency)
	}
	if agency.Placement != "post" || agency.CreatedBy != "System" || agency.Version != "1.0.0" {
		t.Errorf("agency seed metadata = %#v", agency)
	}
	if !slices.Equal(agency.Scope, []string{"user"}) {
		t.Errorf("agency scope = %v, want [user]", agency.Scope)
	}
	if !strings.Contains(agency.Text, "{{user}}") || !strings.Contains(agency.Text, "Never decide") {
		t.Errorf("agency seed text = %#v", agency)
	}
	// Returned scopes are cloned.
	seeds[0].Scope[0] = "mutated"
	if again := m.PromptbookSeeds(); again[0].Scope[0] != "user" {
		t.Errorf("PromptbookSeeds aliased scope: %v", again[0].Scope)
	}

	// Missing promptbook define yields empty version/seeds.
	noDefines := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
	plain, err := Load(noDefines)
	if err != nil {
		t.Fatalf("Load without defines: %v", err)
	}
	if got := plain.PromptbookVersion(); got != "" {
		t.Errorf("PromptbookVersion without define = %q, want empty", got)
	}
	if got := plain.PromptbookSeeds(); len(got) != 0 {
		t.Errorf("PromptbookSeeds without define = %#v, want empty", got)
	}
}

func TestPromptbookValidation(t *testing.T) {
	entry := func(id, name string) string {
		return `{"id":"` + id + `","name":"` + name + `","text":"T","placement":"post"}`
	}
	cases := []struct {
		name     string
		content  string
		wantSubs []string
	}{
		{
			name:     "unknown entry key",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"post","default_ref":true}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].default_ref", "unknown promptbook entry key"},
		},
		{
			name:     "unknown root key",
			content:  `{"version":"1","extra":true,"entries":[]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "extra", "unknown promptbook key"},
		},
		{
			name:     "missing text",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","placement":"post"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].text", "missing required promptbook entry key"},
		},
		{
			name:     "empty name",
			content:  `{"version":"1","entries":[{"id":"a","name":"","text":"T","placement":"post"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].name", "must not be empty"},
		},
		{
			name:     "bad placement",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"middle"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].placement", "instruction"},
		},
		{
			name:     "duplicate id",
			content:  `{"version":"1","entries":[` + entry("a", "A") + `,` + entry("a", "B") + `]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[1].id", "duplicate id"},
		},
		{
			name:     "duplicate name",
			content:  `{"version":"1","entries":[` + entry("a", "A") + `,` + entry("b", "A") + `]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[1].name", "duplicate name"},
		},
		{
			name:     "id whitespace",
			content:  `{"version":"1","entries":[` + entry("bad id", "A") + `]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].id", "whitespace"},
		},
		{
			name:     "id too long",
			content:  `{"version":"1","entries":[` + entry(strings.Repeat("a", 65), "A") + `]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].id", "64"},
		},
		{
			name:     "scope wrong type",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"post","scope":"user"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].scope", "expected array"},
		},
		{
			name:     "scope item wrong type",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"post","scope":["user",1]}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].scope[1]", "expected string"},
		},
		{
			name:     "optional field wrong type",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"post","created_by":1}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].created_by", "expected string"},
		},
		{
			name:     "removed note key",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"post","note":"x"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].note", "unknown promptbook entry key"},
		},
		{
			name:     "entries wrong type",
			content:  `{"version":"1","entries":{}}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries", "expected array"},
		},
		{
			name:     "empty version",
			content:  `{"version":"","entries":[]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "version", "must not be empty"},
		},
		{
			name:     "entry not object",
			content:  `{"version":"1","entries":["x"]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0]", "expected object"},
		},
		{
			name:     "whitespace name",
			content:  `{"version":"1","entries":[{"id":"a","name":"   ","text":"T","placement":"post"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].name", "must not be empty"},
		},
		{
			name:     "whitespace text",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":" \t ","placement":"post"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].text", "must not be empty"},
		},
		{
			name:     "invalid id characters",
			content:  `{"version":"1","entries":[{"id":"bad/id","name":"A","text":"T","placement":"post"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].id"},
		},
		{
			name:     "invalid scope surface",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"post","scope":["storyteller"]}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].scope"},
		},
		{
			name:     "invalid version",
			content:  `{"version":"1","entries":[{"id":"a","name":"A","text":"T","placement":"post","version":"1.x"}]}`,
			wantSubs: []string{"defines/promptbook.jsonc", "entries[0].version", "invalid version"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
			writeDefine(t, dir, "promptbook.jsonc", tc.content)
			_, err := Load(dir)
			if err == nil {
				t.Fatal("expected promptbook validation error")
			}
			for _, sub := range tc.wantSubs {
				if !strings.Contains(err.Error(), sub) {
					t.Errorf("error %q missing %q", err.Error(), sub)
				}
			}
		})
	}

	// Empty entries array is valid.
	dir := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
	writeDefine(t, dir, "promptbook.jsonc", `{"version":"1","entries":[]}`)
	m, err := Load(dir)
	if err != nil {
		t.Fatalf("Load empty promptbook: %v", err)
	}
	if got := m.PromptbookVersion(); got != "1" {
		t.Errorf("PromptbookVersion = %q, want 1", got)
	}
	if got := m.PromptbookSeeds(); len(got) != 0 {
		t.Errorf("PromptbookSeeds = %#v, want empty", got)
	}
}

func TestExclusiveMinimumAndProfileV4Patch(t *testing.T) {
	parsed, err := parseSchema(map[string]any{"type": "number", "exclusiveMinimum": float64(0)}, "cfg")
	if err != nil {
		t.Fatalf("parseSchema exclusiveMinimum: %v", err)
	}
	if parsed.ExclusiveMinimum == nil || *parsed.ExclusiveMinimum != 0 {
		t.Fatalf("ExclusiveMinimum = %v, want 0", parsed.ExclusiveMinimum)
	}
	encoded, err := parsed.MarshalJSON()
	if err != nil {
		t.Fatalf("MarshalJSON: %v", err)
	}
	if !strings.Contains(string(encoded), `"exclusiveMinimum":0`) {
		t.Errorf("MarshalJSON = %s, missing exclusiveMinimum", encoded)
	}
	if _, err := parseSchema(map[string]any{"type": "string", "exclusiveMinimum": float64(0)}, "cfg"); err == nil || !strings.Contains(err.Error(), "exclusiveMinimum") {
		t.Errorf("exclusiveMinimum on string schema error = %v", err)
	}
	if _, err := parseSchema(map[string]any{"type": "number", "exclusiveMinimum": "0"}, "cfg"); err == nil || !strings.Contains(err.Error(), "exclusiveMinimum") {
		t.Errorf("non-numeric exclusiveMinimum error = %v", err)
	}
	schema := Schema{
		Type: "object",
		Properties: map[string]Schema{
			"cfg": {Type: "number", ExclusiveMinimum: floatPtr(0)},
		},
	}
	if err := schema.ValidateValue(map[string]any{"cfg": float64(0.5)}); err != nil {
		t.Errorf("value above exclusiveMinimum rejected: %v", err)
	}
	for _, bad := range []float64{0, -1} {
		err := schema.ValidateValue(map[string]any{"cfg": bad})
		if err == nil {
			t.Fatalf("value %v accepted at exclusiveMinimum", bad)
		}
		if !strings.Contains(err.Error(), "cfg") || !strings.Contains(err.Error(), "exclusiveMinimum") {
			t.Errorf("exclusiveMinimum error = %v", err)
		}
	}

	dir := filepath.Join("..", "..", "defaults")
	m, err := Load(dir)
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	cat, _ := m.Catalog("profile")
	values := vals.CloneJSONMap(cat.Values)
	values["image"].(map[string]any)["cfg"] = float64(0)
	err = cat.Schema.ValidateValue(values)
	if err == nil || !strings.Contains(err.Error(), "image.cfg") || !strings.Contains(err.Error(), "exclusiveMinimum") {
		t.Errorf("image.cfg=0 validation error = %v", err)
	}
	values["image"].(map[string]any)["cfg"] = float64(6.5)
	if err := cat.Schema.ValidateValue(values); err != nil {
		t.Errorf("image.cfg=6.5 rejected: %v", err)
	}
	if err := cat.Schema.ValidatePatch(map[string]any{"image.cfg": 6.5}, nil); err != nil {
		t.Errorf("patch image.cfg=6.5 rejected: %v", err)
	}
	err = cat.Schema.ValidatePatch(map[string]any{"image.cfg": float64(0)}, nil)
	if err == nil || !strings.Contains(err.Error(), "image.cfg") || !strings.Contains(err.Error(), "exclusiveMinimum") {
		t.Errorf("patch image.cfg=0 error = %v", err)
	}
	if err := cat.Schema.ValidatePatch(map[string]any{
		"generation.adaptive.max_attempts":  5.0,
		"party.role.response_connection_id": "c1",
		"guided.universe.template":          "t",
		"history.main_turns":                100.0,
	}, nil); err != nil {
		t.Errorf("valid v4 patch rejected: %v", err)
	}
}

func TestCatalogHashIncludesPromptbookVersion(t *testing.T) {
	dir := writeDefaults(t, minimalApp, minimalProfile, minimalScroll, minimalCache)
	m, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	base := m.CatalogHash()
	writeDefine(t, dir, "promptbook.jsonc", `{"version":"1","entries":[]}`)
	m1, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	h1 := m1.CatalogHash()
	if h1 == base {
		t.Error("CatalogHash unchanged after adding promptbook define")
	}
	writeDefine(t, dir, "promptbook.jsonc", `{"version":"2","entries":[]}`)
	m2, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if h2 := m2.CatalogHash(); h2 == h1 {
		t.Error("CatalogHash unchanged after promptbook version bump")
	}
}

func floatPtr(v float64) *float64 { return &v }

// TestShippedCacheCatalogDecisions proves the shipped cache catalog seed data
// is not inert: the seeded economics pass the landed cachekeep gates with
// realistic pricing (input 1.0, cache_read 0.1, cache_creation 1.25) and
// prefix sizes. Gate failures here fix the seed values, never the engine.
func TestShippedCacheCatalogDecisions(t *testing.T) {
	m, err := Load(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	cat, ok := m.CacheCatalog()
	if !ok {
		t.Fatal("CacheCatalog missing")
	}
	pricing := cachekeep.Pricing{
		InputCostPerToken:              floatPtr(1.0),
		OutputCostPerToken:             floatPtr(2.0),
		CacheReadInputCostPerToken:     floatPtr(0.1),
		CacheCreationInputCostPerToken: floatPtr(1.25),
	}
	desc := func(endpoint, model string) cachekeep.Descriptor {
		return cachekeep.Descriptor{Protocol: "openai", Endpoint: endpoint, Model: model}
	}
	resolve := func(d cachekeep.Descriptor) cachekeep.Policy {
		t.Helper()
		policy, err := cachekeep.Resolve(cachekeep.ResolveInput{
			Descriptor: d, Pricing: pricing, Catalog: cat,
		})
		if err != nil {
			t.Fatalf("Resolve: %v", err)
		}
		return policy
	}
	decide := func(policy cachekeep.Policy, idleSecs int64, base, prefix int64, billing cachekeep.BillingMode, keepalive cachekeep.Keepalive) cachekeep.Decision {
		t.Helper()
		return cachekeep.Decide(cachekeep.DecideInput{
			IdleSecs: idleSecs, ActiveIntent: true, EntryState: cachekeep.EntryStateWarm,
			BillingMode: billing, Keepalive: keepalive,
			Policy: policy, BaseTokens: base, PrefixTokens: prefix,
		})
	}

	// mimo-hybrid: refresh band (600-900s) passes the economics gate at a
	// realistic 20k prefix (proves max_probe_tokens 100000 and warm-ratio 2.0
	// do not silently deny refresh).
	mimo := resolve(desc("", "mimo-large-32b"))
	if mimo.ProfileID != "mimo-hybrid" {
		t.Fatalf("mimo profile = %q", mimo.ProfileID)
	}
	if got := decide(mimo, 700, 2000, 20000, cachekeep.BillingPayG, cachekeep.KeepaliveAuto); got.Action != cachekeep.ActionRefresh {
		t.Fatalf("mimo 700s decision = %q reason %q denied %v", got.Action, got.Reason, got.Denied)
	}

	// Breakpoint profiles match only the TTL the connection sends, whatever the
	// model name, and refresh just before that TTL ends.
	breakpoint := func(ttl string) cachekeep.Policy {
		d := desc("", "mimo-large-32b")
		d.BreakpointTTL = ttl
		return resolve(d)
	}
	for _, tc := range []struct {
		ttl, profile           string
		none, refresh, compact int64
	}{
		{"5m", "breakpoint-5m", 200, 260, 300},
		{"1h", "breakpoint-1h", 2000, 3300, 3600},
	} {
		policy := breakpoint(tc.ttl)
		if policy.ProfileID != tc.profile {
			t.Fatalf("breakpoint %s profile = %q", tc.ttl, policy.ProfileID)
		}
		for idle, want := range map[int64]cachekeep.Action{
			tc.none: cachekeep.ActionNone, tc.refresh: cachekeep.ActionRefresh, tc.compact: cachekeep.ActionCompact,
		} {
			if got := decide(policy, idle, 2000, 60000, cachekeep.BillingPayG, cachekeep.KeepaliveAuto); got.Action != want {
				t.Fatalf("%s at %ds = %q reason %q denied %v, want %q", tc.profile, idle, got.Action, got.Reason, got.Denied, want)
			}
		}
	}

	// Rows with a probe: asked from 4 minutes on where it pays, built anew when
	// the prompt is gone for sure. A plan that counts cached tokens in full never
	// pays for the question.
	for _, tc := range []struct {
		endpoint, model, profile string
		gone                     int64
	}{
		{"openrouter.ai/api/v1", "deepseek/deepseek-v4.1-flash", "deepseek-routed", 1800},
		{"api.nano-gpt.com/api/v1", "z-ai/glm-5.3", "glm-memory", 600},
		{"openrouter.ai/api/v1", "moonshotai/kimi-k3.2-flash", "kimi-5m", 480},
	} {
		policy := resolve(desc(tc.endpoint, tc.model))
		if policy.ProfileID != tc.profile || policy.GoneAfterSecs() != tc.gone {
			t.Errorf("%s: %q gone after %d s", tc.model, policy.ProfileID, policy.GoneAfterSecs())
		}
		for idle, want := range map[int64]cachekeep.Action{239: cachekeep.ActionNone, 240: cachekeep.ActionProbe, tc.gone - 1: cachekeep.ActionProbe, tc.gone: cachekeep.ActionCompact} {
			if got := decide(policy, idle, 6000, 20000, cachekeep.BillingPayG, cachekeep.KeepaliveAuto); got.Action != want {
				t.Errorf("%s at %d s = %q (%v), want %q", tc.model, idle, got.Action, got.Denied, want)
			}
		}
		if got := decide(policy, 240, 6000, 20000, cachekeep.BillingSubscription, cachekeep.KeepaliveAuto); got.Action != cachekeep.ActionCompact {
			t.Errorf("%s on a subscription = %q", tc.model, got.Action)
		}
		// The start is nearly the whole prompt: nothing to save.
		if got := decide(policy, 240, 6000, 6200, cachekeep.BillingPayG, cachekeep.KeepaliveAuto); got.Action != cachekeep.ActionNone {
			t.Errorf("%s with a short chat = %q", tc.model, got.Action)
		}
	}

	// The other rows: the prompt counts as kept, then it is built anew.
	for _, tc := range []struct {
		endpoint, model, profile string
		gone                     int64
	}{
		{"api.deepseek.com/v1", "deepseek-chat", "deepseek-disk", 86400},
		{"api.openai.com/v1", "gpt-5.6-luna", "openai-30m", 1800},
		{"api.nano-gpt.com/api/v1", "openai/gpt-5.6-luna", "openai-30m", 1800},
		{"api.nano-gpt.com/api/v1", "openai/gpt-5.5", "generic-memory", 480},
		{"api.nano-gpt.com/api/v1", "qwen/qwen3.8-flash", "qwen-memory", 2400},
		{"openrouter.ai/api/v1", "google/gemini-3.7-flash", "gemini-implicit", 480},
		{"api.x.ai/v1", "grok-4.3", "generic-memory", 480},
		{"example.test/v1", "some-model", "generic-memory", 480},
	} {
		policy := resolve(desc(tc.endpoint, tc.model))
		if policy.ProfileID != tc.profile || policy.GoneAfterSecs() != tc.gone {
			t.Errorf("%s %s: %q gone after %d s, want %q %d", tc.endpoint, tc.model, policy.ProfileID, policy.GoneAfterSecs(), tc.profile, tc.gone)
		}
		for idle, want := range map[int64]cachekeep.Action{0: cachekeep.ActionNone, tc.gone - 1: cachekeep.ActionNone, tc.gone: cachekeep.ActionCompact} {
			if got := decide(policy, idle, 2000, 20000, cachekeep.BillingPayG, cachekeep.KeepaliveAuto); got.Action != want {
				t.Errorf("%s at %d s = %q, want %q", tc.model, idle, got.Action, want)
			}
		}
	}

	// Subscription billing turns a refresh band into compact; keepalive off
	// yields none.
	if got := decide(mimo, 700, 2000, 20000, cachekeep.BillingSubscription, cachekeep.KeepaliveAuto); got.Action != cachekeep.ActionCompact {
		t.Fatalf("mimo subscription decision = %q, want compact", got.Action)
	}
	if got := decide(mimo, 700, 2000, 20000, cachekeep.BillingPayG, cachekeep.KeepaliveOff); got.Action != cachekeep.ActionNone {
		t.Fatalf("mimo keepalive-off decision = %q, want none", got.Action)
	}
}

// Models get the tag slightly wrong; the shipped rules still take the block out.
// A reply without the closing tag is saved whole.
func assertForgivingTags(t *testing.T, rules []regex.Rule) {
	t.Helper()
	engine, errs := regex.Compile(rules)
	if len(errs) != 0 {
		t.Fatal(errs)
	}
	for tag, command := range map[string]string{"preplan": "/lastreply self ", "image": "/image ", "music": "/music "} {
		for _, block := range []string{
			"<T>a | b</T>", "<t>a | b</T>", `<T type="x">a | b</T>`, "<T >a | b</T>", "<T\na | b</T>",
			"<T a | b</T>", "<T>a | b/T>", "<T>a | b< /T>",
		} {
			block = strings.NewReplacer("T", strings.ToUpper(tag), "t", tag).Replace(block)
			// Held back from the end of the start marker on, however it is split.
			for cut := len(tag) + 1; cut < len(block); cut++ {
				if got, _ := engine.ResponseStream("Hi "+block[:cut], regex.TargetToUserResponse); got != "Hi " {
					t.Errorf("%q streams %q", block[:cut], got)
				}
			}
			text, commands := engine.ApplyResponse("Hi "+block+"there", regex.TargetToUserResponse)
			if text != "Hi there" || len(commands) != 1 || strings.Join(strings.Fields(commands[0].Text), " ") != command+"a | b" {
				t.Errorf("%q = %q, %+v", block, text, commands)
			}
		}
		for _, reply := range []string{"Hi <" + tag + ">a | b and the story", "<" + tag + "ning>a</" + tag + "ning>"} {
			if text, commands := engine.ApplyResponse(reply, regex.TargetToUserResponse); text != reply || len(commands) != 0 {
				t.Errorf("%q = %q, %+v", reply, text, commands)
			}
		}
	}
}
