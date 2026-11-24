package defaults

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseAppliesFallbacks(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{
		// annotated template
		"app": {"port": 9000, "listen": "0.0.0.0"},
		"user": {"party_generation": {"group": "GROUP"}}
	}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.App.Port != 9000 || d.App.Listen != "0.0.0.0" {
		t.Fatalf("app = %+v", d.App)
	}
	if d.User.PartyGeneration.Group != "GROUP" {
		t.Fatalf("group pre = %q", d.User.PartyGeneration.Group)
	}
	if d.User.PartyGeneration.Single == "" {
		t.Fatal("single pre fallback missing")
	}
}

func TestParseDefaultsOnEmpty(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.App.Port != 8080 || d.App.Listen != "127.0.0.1" {
		t.Fatalf("app defaults = %+v", d.App)
	}
}

func TestLoadShippedGuidedTemplates(t *testing.T) {
	t.Parallel()
	d, err := Load(filepath.Join("..", "..", "..", "defaults"))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	for _, scope := range []struct {
		name     string
		template string
		schema   string
	}{
		{"universe", d.User.Guided.Universe.Template, d.User.Guided.Universe.Schema},
		{"scenario", d.User.Guided.Scenario.Template, d.User.Guided.Scenario.Schema},
		{"greeting", d.User.Guided.Greeting.Template, d.User.Guided.Greeting.Schema},
	} {
		if !strings.Contains(scope.template, "{{IF UR:") {
			t.Fatalf("%s template missing the UR marker", scope.name)
		}
		if strings.TrimSpace(scope.schema) == "" {
			t.Fatalf("%s schema missing", scope.name)
		}
		if got := d.Sources["user.guided."+scope.name+".template"]; got != "defines/guided_"+scope.name+".txt" {
			t.Fatalf("%s template source = %q", scope.name, got)
		}
	}
	if strings.Contains(d.User.Guided.Scenario.Template, "{{USER_REQUEST}}") {
		t.Fatal("scenario template still uses the retired USER_REQUEST variable")
	}
}

func TestLoadRejectsUnknownGuidedTemplate(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	defines := filepath.Join(root, "defines")
	if err := os.MkdirAll(defines, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(defines, "guided_typo.txt"), []byte("{{IF UR:x}}"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, err := Load(root); err == nil {
		t.Fatal("unknown guided template should fail startup")
	}
}

func TestInstructGroupingParseAndMerge(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{
		"user": {"instruct_grouping": {
			"instruct_system_header": "<rules>",
			"instruct_system_footer": "</rules>",
			"instruct_scenario_header": "<scenario>",
			"instruct_scenario_footer": "</scenario>"
		}}
	}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.User.InstructGrouping.SystemHeader != "<rules>" ||
		d.User.InstructGrouping.ScenarioFooter != "</scenario>" {
		t.Fatalf("grouping = %+v", d.User.InstructGrouping)
	}

	// Present keys win (including explicit empties); absent keys inherit.
	merged := MergeInstructGrouping(d.User.InstructGrouping, map[string]any{
		"instruct_system_footer": "",
		"instruct_static_header": "<refs>",
	})
	if merged.SystemHeader != "<rules>" || merged.SystemFooter != "" {
		t.Fatalf("merged system = %+v", merged)
	}
	if merged.StaticHeader != "<refs>" || merged.ScenarioHeader != "<scenario>" {
		t.Fatalf("merged inheritance = %+v", merged)
	}
	// Malformed input leaves the base untouched.
	if got := MergeInstructGrouping(d.User.InstructGrouping, "nope"); got != d.User.InstructGrouping {
		t.Fatalf("malformed merge = %+v", got)
	}
}

func TestCompanionDefaults(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{"app":{"companion":{"autolaunch":true,"listen":"127.0.0.1","port":8099,"python":"/usr/bin/python3.12","venv":"/opt/llm"}}}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if !d.App.Companion.AutoLaunch || d.App.Companion.Listen != "127.0.0.1" || d.App.Companion.Port != 8099 {
		t.Fatalf("companion = %+v", d.App.Companion)
	}
	if d.App.Companion.Python != "/usr/bin/python3.12" || d.App.Companion.Venv != "/opt/llm" {
		t.Fatalf("companion overrides = %+v", d.App.Companion)
	}
	empty, _ := Parse([]byte(`{}`))
	if empty.App.Companion.Port != 8099 || empty.App.Companion.Listen != "127.0.0.1" ||
		empty.App.Companion.AutoLaunch {
		t.Fatalf("companion fallback = %+v", empty.App.Companion)
	}
}

func TestSQLiteDefaults(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.App.SQLite.BusyTimeoutMS != 5000 || d.App.SQLite.CacheSizeKiB != 8000 ||
		d.App.SQLite.TempStore != "memory" || d.App.SQLite.MmapSizeMB != 16 ||
		d.App.Spaces.IdleMinutes != 30 {
		t.Fatalf("sqlite/spaces defaults = %+v / %+v", d.App.SQLite, d.App.Spaces)
	}
	custom, err := Parse([]byte(`{"app":{"sqlite":{"cache_size_kib":4000,"mmap_size_mb":-1},"spaces":{"idle_minutes":5}}}`))
	if err != nil {
		t.Fatalf("Parse custom: %v", err)
	}
	if custom.App.SQLite.CacheSizeKiB != 4000 || custom.App.SQLite.MmapSizeMB != -1 ||
		custom.App.Spaces.IdleMinutes != 5 {
		t.Fatalf("custom = %+v / %+v", custom.App.SQLite, custom.App.Spaces)
	}
}

func TestLoadDirMergesDefinesThenConfigs(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	write := func(rel, body string) {
		t.Helper()
		path := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// defines load first (alphabetical), configs last and win.
	write("defines/a.json", `{"app":{"port":1,"listen":"a"},"user":{"party_prefix":"A"}}`)
	write("defines/b.json", `{"user":{"party_prefix":"B"}}`)
	write("configs/c.json", `{"app":{"port":2},"user":{"scroll":{"turn_grouping":"party_rows"}}}`)

	d, err := Load(dir)
	if err != nil {
		t.Fatalf("Load dir: %v", err)
	}
	if d.App.Port != 2 || d.App.Listen != "a" {
		t.Fatalf("app = %+v, want configs to override defines and keep unset keys", d.App)
	}
	if d.User.PartyPrefix != "B" || d.User.Scroll.TurnGrouping != "party_rows" {
		t.Fatalf("user = %+v", d.User)
	}
}

func TestLoadDirMissingSectionsFallBack(t *testing.T) {
	t.Parallel()
	d, err := Load(filepath.Join(t.TempDir(), "absent"))
	if err != nil {
		t.Fatalf("missing defaults dir: %v", err)
	}
	if d.App.Port == 0 && d.User.PartyPrefix == "" {
		t.Fatalf("fallbacks missing: %+v", d)
	}
}

func TestShippedDefaultsParse(t *testing.T) {
	t.Parallel()
	dir := filepath.Join("..", "..", "..", "defaults")
	if _, err := os.Stat(dir); err != nil {
		t.Skipf("shipped defaults not present: %v", err)
	}
	d, err := Load(dir)
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	if d.User.PartyGeneration.Single == "" || d.User.PartyGeneration.Group == "" {
		t.Fatalf("shipped defaults missing base prompts: %+v", d.User)
	}
	if d.User.PartyGeneration.PostInstruct == "" {
		t.Fatalf("shipped defaults missing party post instruction: %+v", d.User)
	}
	if d.User.PartyGeneration.SingleSticky == "" || d.User.PartyGeneration.GroupSticky == "" {
		t.Fatalf("shipped defaults missing sticky party instructions: %+v", d.User)
	}
	if d.User.PartyGeneration.PostInstructPiggyback == "" {
		t.Fatalf("shipped defaults missing piggyback post instruction: %+v", d.User)
	}
	if len(d.User.UniverseGeneration.Party.Pacing.Select) == 0 {
		t.Fatalf("shipped defaults missing party pacing: %+v", d.User)
	}
	if d.User.UniverseGeneration.Party.PostInstruct == "" ||
		d.User.UniverseGeneration.Party.FinalInstruct == "" {
		t.Fatalf("shipped defaults missing universe party prompts: %+v", d.User)
	}
	if d.User.InstructGrouping.SystemHeader == "" || d.User.InstructGrouping.VolatileFooter == "" {
		t.Fatalf("shipped defaults missing instruction grouping: %+v", d.User.InstructGrouping)
	}
	if d.User.UniverseGeneration.User.FinalInstruct == "" {
		t.Fatal("shipped defaults missing universe user final instruction")
	}
	if d.User.Scroll.Cache.TTLSecs <= 0 ||
		d.User.Scroll.Cache.DeathSecs <= 0 ||
		d.User.Scroll.PartyTurnGrouping == "" ||
		d.User.Scroll.Budget.Mode == "" ||
		d.User.Scroll.Budget.RecentRounds <= 0 ||
		d.User.Scroll.Lore.MaxTokens <= 0 ||
		d.User.Scroll.Lore.MaxPercent <= 0 {
		t.Fatalf("shipped defaults missing scroll settings: %+v", d.User.Scroll)
	}
	if d.App.Companion.Port == 0 || d.App.Companion.Listen == "" {
		t.Fatalf("shipped defaults missing companion config: %+v", d.App.Companion)
	}
	if d.User.Image.TextgenPre == "" || d.User.Image.TextgenPost == "" {
		t.Fatalf("shipped defaults missing image textgen wrappers: %+v", d.User.Image)
	}
	if !strings.Contains(d.User.Image.Prompt, "{{prompt}}") {
		t.Fatalf("shipped image prompt template must include {{prompt}}: %q", d.User.Image.Prompt)
	}
	for _, focus := range []string{"free", "blank", "env", "user", "npc", "active"} {
		if _, ok := d.User.Image.FocusInstructions[focus]; !ok {
			t.Fatalf("shipped image focus instructions missing %q: %+v", focus, d.User.Image.FocusInstructions)
		}
	}
	if d.User.Image.FocusInstructions["blank"] != "" {
		t.Fatalf("blank focus must be empty: %+v", d.User.Image.FocusInstructions)
	}
	if !strings.Contains(d.User.Image.TextgenPre, "10 to 15") {
		t.Fatalf("shipped image textgen pre lost the tag instruction: %q", d.User.Image.TextgenPre)
	}
}

// TestEnsureUserBackfillsFocusInstructions pins the profile-snapshot backfill:
// stored keys win (including an explicit empty "blank"), missing keys inherit.
func TestEnsureUserBackfillsFocusInstructions(t *testing.T) {
	t.Parallel()
	u := EnsureUser(User{Image: ImageDefaults{
		FocusInstructions: map[string]string{"npc": "custom npc", "blank": ""},
	}})
	if u.Image.FocusInstructions["npc"] != "custom npc" {
		t.Fatalf("npc override lost: %+v", u.Image.FocusInstructions)
	}
	if u.Image.FocusInstructions["blank"] != "" {
		t.Fatalf("explicit blank was overwritten: %+v", u.Image.FocusInstructions)
	}
	if u.Image.FocusInstructions["active"] == "" {
		t.Fatalf("missing focus instruction was not backfilled: %+v", u.Image.FocusInstructions)
	}
}

func TestPacingDirective(t *testing.T) {
	t.Parallel()
	p := Pacing{Select: []string{"a", "b"}}
	if got := p.Directive(); got != "a" {
		t.Fatalf("default index = %q", got)
	}
	p.Index = 5
	if got := p.Directive(); got != "b" {
		t.Fatalf("clamp high = %q", got)
	}
	p.Index = -2
	if got := p.Directive(); got != "a" {
		t.Fatalf("clamp low = %q", got)
	}
	p.Select = nil
	if got := p.Directive(); got != "" {
		t.Fatalf("empty list = %q", got)
	}
}

func TestParseCompressionDefaults(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{
		"app": {"compression": {
			"enabled": true, "model": "Xenova/test",
			"server": {"force_tokens": ["\n", "?"], "drop_consecutive": false}
		}}
	}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.App.Compression.Model != "Xenova/test" ||
		len(d.App.Compression.Server.ForceTokens) != 2 ||
		d.App.Compression.Server.ForceTokens[0] != "\n" ||
		d.App.Compression.Server.DropConsecutive {
		t.Fatalf("compression = %+v", d.App.Compression)
	}
}

func TestCompressionFallbackHasLLMLinguaKnobs(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if len(d.App.Compression.Server.ForceTokens) != len(defaultForceTokens) ||
		!d.App.Compression.Server.DropConsecutive ||
		d.App.Compression.Model == "" {
		t.Fatalf("fallback compression = %+v", d.App.Compression)
	}
}

func TestParsePartyWrap(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{"user":{"party_prefix":"### {{self}}","party_suffix":"END"}}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.User.PartyPrefix != "### {{self}}" || d.User.PartySuffix != "END" {
		t.Fatalf("party wrap = %q / %q", d.User.PartyPrefix, d.User.PartySuffix)
	}
}

// TestMergeScrollExplicitBudgetZeros pins new-style budget ownership: an
// explicit mode makes lore caps literal, so 0 disables a side instead of
// inheriting the shipped default.
func TestMergeScrollExplicitBudgetZeros(t *testing.T) {
	t.Parallel()
	base := EnsureUser(User{}).Scroll
	stored := map[string]any{
		"lore": map[string]any{"max_tokens": 12000, "max_percent": 25},
		"budget": map[string]any{
			"mode": "advanced", "lore_tokens": 0, "lore_percent": 0,
			"allow_lore_overage": false,
			"recent_rounds":      4,
		},
	}
	merged := MergeScroll(base, stored)
	if merged.Budget.LoreTokens != 0 || merged.Budget.LorePercent != 0 {
		t.Fatalf("lore caps = %d/%d, want explicit 0/0", merged.Budget.LoreTokens, merged.Budget.LorePercent)
	}
	if merged.Budget.AllowLoreOverage {
		t.Fatal("allow_lore_overage should be explicit false")
	}
	if merged.Budget.RecentRounds != 4 {
		t.Fatalf("recent rounds = %d", merged.Budget.RecentRounds)
	}
	// Legacy-only profiles still migrate their lore caps.
	legacy := MergeScroll(base, map[string]any{
		"lore": map[string]any{"max_tokens": 5000, "max_percent": 20},
	})
	if legacy.Budget.LoreTokens != 5000 || legacy.Budget.LorePercent != 20 {
		t.Fatalf("legacy lore migration = %d/%d", legacy.Budget.LoreTokens, legacy.Budget.LorePercent)
	}
}
