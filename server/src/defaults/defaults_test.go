package defaults

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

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
	if d.Connection.Scroll.Cache.TTLSecs <= 0 ||
		d.Connection.Scroll.Cache.DeathSecs <= 0 ||
		d.Connection.Scroll.Budget.Mode == "" ||
		d.Connection.Scroll.Budget.RecentRounds <= 0 ||
		d.User.Scroll.PartyTurnGrouping == "" ||
		d.User.Scroll.Lore.Percent <= 0 ||
		d.User.Scroll.Lore.TransientPercent <= 0 ||
		d.User.Scroll.Lore.AppendPercent <= 0 {
		t.Fatalf("shipped defaults missing scroll settings: connection=%+v user=%+v",
			d.Connection.Scroll, d.User.Scroll)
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
			"enabled": true, "profile": "light", "model": "Xenova/test",
			"server": {"force_tokens": ["\n", "?"], "drop_consecutive": false}
		}}
	}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.App.Compression.Profile != "light" || d.App.Compression.Model != "Xenova/test" ||
		len(d.App.Compression.Server.ForceTokens) != 2 ||
		d.App.Compression.Server.ForceTokens[0] != "\n" ||
		d.App.Compression.Server.DropConsecutive {
		t.Fatalf("compression = %+v", d.App.Compression)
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

// TestParseKeepsPartialValues pins that Parse never invents shipped text: a
// partial document keeps its zero values, and the shipped files are the only
// source of prompt defaults.
func TestParseKeepsPartialValues(t *testing.T) {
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
		t.Fatalf("group = %q", d.User.PartyGeneration.Group)
	}
	if d.User.PartyGeneration.Single != "" {
		t.Fatalf("Parse invented prompt text: %q", d.User.PartyGeneration.Single)
	}
}

// TestLoadMissingDirFails pins the C1 decision: a missing defaults tree is a
// startup error instead of a silent built-in fallback.
func TestLoadMissingDirFails(t *testing.T) {
	t.Parallel()
	if _, err := Load(filepath.Join(t.TempDir(), "absent")); err == nil {
		t.Fatal("missing defaults directory should fail")
	}
}
