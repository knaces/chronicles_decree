package space

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/quickreplies"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

func writeUniverse(t *testing.T, root, name, note string) {
	t.Helper()
	dir := filepath.Join(root, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"name":"` + name + `","note":"` + note + `","instructions":[]}`
	if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestSpaceImportsCharacterTemplatesExplicitly(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	templates := filepath.Join(t.TempDir(), "templates")
	universeRoot := filepath.Join(templates, "universe")
	writeUniverse(t, universeRoot, "Template", "read only")
	charRoot := filepath.Join(templates, "character")
	heroDir := filepath.Join(charRoot, "Hero")
	if err := os.MkdirAll(heroDir, 0o755); err != nil {
		t.Fatal(err)
	}
	hero := `{"name":"Hero","created_by":"knace","version":"1.0","description":{"content":"Brave."}}`
	if err := os.WriteFile(filepath.Join(heroDir, "hero.json"), []byte(hero), 0o644); err != nil {
		t.Fatal(err)
	}

	open := func() (*Manager, *Space) {
		t.Helper()
		mgr := NewManager(data, universeRoot, charRoot, defaults.Defaults{}, api.NewClient())
		sp, err := mgr.Get(context.Background(), 1)
		if err != nil {
			mgr.Close(context.Background())
			t.Fatalf("space: %v", err)
		}
		return mgr, sp
	}
	mgr, sp := open()
	list, err := sp.Characters.List(context.Background())
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 0 {
		t.Fatalf("characters auto-seeded before the picker: %+v", list)
	}
	if report, err := sp.Characters.SyncTemplates(context.Background(), false); err != nil {
		t.Fatalf("SyncTemplates: %v", err)
	} else if report.Added != 1 {
		t.Fatalf("explicit template sync = %+v", report)
	}
	list, err = sp.Characters.List(context.Background())
	if err != nil {
		t.Fatalf("List after sync: %v", err)
	}
	if len(list) != 1 || list[0].Source != "template" || list[0].SourceKey != "Hero" {
		t.Fatalf("imported characters = %+v", list)
	}
	mgr.Close(context.Background())

	// Reopening the space (restart) must not duplicate the seeded row.
	mgr2, sp2 := open()
	defer mgr2.Close(context.Background())
	list2, err := sp2.Characters.List(context.Background())
	if err != nil {
		t.Fatalf("List after reopen: %v", err)
	}
	if len(list2) != 1 {
		t.Fatalf("re-seeded duplicates = %+v", list2)
	}
}

// TestSpaceResetKeepsConnections pins the reset split: chats/content/prompt
// overrides clear and shipped seeds return, while connections survive unless
// explicitly included.
func TestSpaceResetKeepsConnections(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	templates := filepath.Join(t.TempDir(), "templates")
	preset := defaults.PromptbookPreset{
		Name: "Image trigger", Text: "include one <image> block",
		CreatedBy: "System", Version: "1.0.0",
	}
	rule := regex.Rule{
		ID: "rx_image_tag", Name: "image_tag", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<image[^>]*>`, BoundaryEnd: `</image>`,
		Find: `<image>(.*?)</image>`, Flags: "s", Command: "/image $1",
	}
	base := defaults.Defaults{User: defaults.User{
		Regex:      regex.RuleSet{FromProvider: []regex.Rule{rule}},
		Promptbook: []defaults.PromptbookPreset{preset},
	}}
	mgr := NewManager(data, templates, filepath.Join(templates, "character"), base, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	card, err := sp.Universes.Save(universe.Universe{Name: "Mine", Instructions: nil}, false, "")
	if err != nil {
		t.Fatalf("universe: %v", err)
	}
	if _, err := sp.Universes.AddImage(card.Name, []byte("png"), ".png", "", nil); err != nil {
		t.Fatalf("universe image: %v", err)
	}
	if _, err := sp.Characters.Create(ctx, character.Character{Name: "Mira"}); err != nil {
		t.Fatalf("character: %v", err)
	}
	if _, err := sp.Promptbooks.Upsert(ctx, promptbook.Entry{Name: "Style", Text: "Short."}); err != nil {
		t.Fatalf("promptbook: %v", err)
	}
	if _, err := sp.QuickReplies.Upsert(ctx, quickreplies.QuickReply{Name: "Hi", Text: "Hello"}); err != nil {
		t.Fatalf("quick reply: %v", err)
	}
	if _, err := sp.Store.CreateChat(ctx); err != nil {
		t.Fatalf("chat: %v", err)
	}
	if _, err := sp.Store.Core().ExecContext(ctx,
		`INSERT INTO api (name, connection, api) VALUES ('Test', 'https://example.test', 'openai')`); err != nil {
		t.Fatalf("api: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"ui": map[string]any{"font": "serif"}, "party": map[string]any{"enabled": true},
	}}); err != nil {
		t.Fatalf("profile patch: %v", err)
	}

	report, err := sp.Reset(ctx, false)
	if err != nil {
		t.Fatalf("reset: %v", err)
	}
	if report.Chats != 1 || report.ConnectionsCleared {
		t.Fatalf("report = %+v", report)
	}
	if ids, err := sp.Store.ChatIDs(ctx); err != nil || len(ids) != 0 {
		t.Fatalf("chats after reset = %v %v", ids, err)
	}
	if len(sp.Universes.List()) != 0 {
		t.Fatalf("universes remain: %v", sp.Universes.Names())
	}
	if _, err := os.Stat(filepath.Join(sp.Dir, "media")); !os.IsNotExist(err) {
		t.Fatalf("media folder survived reset: %v", err)
	}
	if list, err := sp.Characters.List(ctx); err != nil || len(list) != 0 {
		t.Fatalf("characters remain: %+v %v", list, err)
	}
	entries, err := sp.Promptbooks.List(ctx)
	if err != nil {
		t.Fatalf("promptbook list: %v", err)
	}
	if len(entries) != 1 || identity.DisplayName(entries[0].Name) != "Image trigger" {
		t.Fatalf("promptbook not re-seeded: %+v", entries)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	if names := promptbook.PresetNames(profile.Config); names["Image trigger"] != entries[0].Name {
		t.Fatalf("reset preset name map = %#v, want %q", names, entries[0].Name)
	}
	if profile.Config["defaults_seeded"] != true || profile.Config["defaults_imported"] != nil {
		t.Fatalf("markers = %#v", profile.Config)
	}
	if raw, _ := json.Marshal(profile.Config["regex"]); !strings.Contains(string(raw), "image_tag") {
		t.Fatalf("regex not re-seeded: %s", raw)
	}
	if _, ok := profile.Config["party"]; ok {
		t.Fatalf("prompt override survived: %#v", profile.Config["party"])
	}
	if _, ok := profile.Config["ui"]; !ok {
		t.Fatalf("UI preference dropped: %#v", profile.Config)
	}
	var apiCount int
	if err := sp.Store.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM api`).Scan(&apiCount); err != nil {
		t.Fatalf("api count: %v", err)
	}
	if apiCount != 1 {
		t.Fatalf("api rows = %d", apiCount)
	}

	if _, err := sp.Reset(ctx, true); err != nil {
		t.Fatalf("reset connections: %v", err)
	}
	if err := sp.Store.Core().QueryRowContext(ctx, `SELECT COUNT(*) FROM api`).Scan(&apiCount); err != nil {
		t.Fatalf("api count 2: %v", err)
	}
	if apiCount != 0 {
		t.Fatalf("api rows after clear = %d", apiCount)
	}
}

// TestMigrateLegacyScrollCompression pins the Phase-2 move: the removed
// scroll.budget.compression value becomes compressor.profile and the old key
// is deleted, even when the seed pass already filled the default profile.
func TestMigrateLegacyScrollCompression(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	base := defaults.Defaults{
		App: defaults.App{Compression: defaults.Compression{
			Enabled: true, Profile: "balanced", Rate: 0.65, KeepTurns: 8, MinChars: 80,
			ChunkSize: 256, ChunkOverlap: 20, Model: "Xenova/test", Quantize: "auto",
		}},
		User: defaults.User{Scroll: defaults.Scroll{
			TurnGrouping: "full_round", PartyTurnGrouping: "party_rows",
		}},
	}
	mgr := NewManager(data, "", "", base, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	scroll, _ := profile.Config["scroll"].(map[string]any)
	budget, _ := scroll["budget"].(map[string]any)
	if budget == nil {
		budget = map[string]any{}
	}
	budget["compression"] = "high"
	scroll["budget"] = budget
	profile.Config["scroll"] = scroll
	compressorConfig, _ := profile.Config["compressor"].(map[string]any)
	if compressorConfig == nil {
		compressorConfig = map[string]any{}
	}
	delete(compressorConfig, "profile")
	profile.Config["compressor"] = compressorConfig
	if _, err := sp.Profile.Update(ctx, profile); err != nil {
		t.Fatalf("seed legacy config: %v", err)
	}

	mgr.migrateLegacyCompressionProfile(ctx, 1, sp.Profile)

	got, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile after migration: %v", err)
	}
	gotScroll, _ := got.Config["scroll"].(map[string]any)
	gotBudget, _ := gotScroll["budget"].(map[string]any)
	if _, ok := gotBudget["compression"]; ok {
		t.Fatalf("legacy compression key survived: %#v", gotBudget)
	}
	gotCompressor, _ := got.Config["compressor"].(map[string]any)
	if gotCompressor["profile"] != "strong" {
		t.Fatalf("compression profile = %#v", gotCompressor["profile"])
	}
}

// TestIdleSpacesCloseAndReopen pins the inactive-profile reaper: an unused
// space closes (checkpointing through Store.Close) and the next Get reopens
// it, while an in-flight request protects the current instance.
func TestIdleSpacesCloseAndReopen(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	mgr := NewManager(data, "", "", defaults.Defaults{}, api.NewClient())
	defer mgr.Close(context.Background())
	mgr.SetIdleTTL(10 * time.Millisecond)
	ctx := context.Background()

	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if !sp.BeginUse() {
		t.Fatal("BeginUse failed")
	}
	time.Sleep(20 * time.Millisecond)
	mgr.ReapNow()
	if again, err := mgr.Get(ctx, 1); err != nil || again != sp {
		t.Fatalf("busy space was reaped: %p vs %p (%v)", again, sp, err)
	}
	sp.EndUse()
	time.Sleep(20 * time.Millisecond)
	mgr.ReapNow()
	if err := sp.Store.Core().PingContext(ctx); err == nil {
		t.Fatal("idle space DB still open after reap")
	}
	fresh, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("get after reap: %v", err)
	}
	if fresh == sp {
		t.Fatal("reaped space was reused")
	}
}

func TestSpaceSeedsProfileDefaults(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	templates := filepath.Join(t.TempDir(), "templates")
	rule := regex.Rule{
		ID: "rx_image_tag", Name: "image_tag", Targets: []string{regex.TargetToUserResponse},
		BoundaryBegin: `<image[^>]*>`, BoundaryEnd: `</image>`,
		Find: `<image>(.*?)</image>`, Flags: "s", Command: "/image $1",
	}
	preset := defaults.PromptbookPreset{
		Name: "Image trigger", Text: "include one <image> block",
		Placement: "post", Scope: []string{"user"},
		CreatedBy: "System", Version: "1.0.0",
	}
	base := defaults.Defaults{User: defaults.User{
		Regex:           regex.RuleSet{FromProvider: []regex.Rule{rule}},
		Promptbook:      []defaults.PromptbookPreset{preset},
		PartyGeneration: defaults.PartyGeneration{Single: "PROFILE BASE"},
	}, Profile: defaults.ProfileSeeds{
		Party: defaults.PartySeed{
			Enabled: true, PartyResponse: "grouped", UniverseResponse: "user",
			Sort: "position", GroupConnection: "party", ChainLimit: 4, Display: "both",
		},
		Image: defaults.ImageSeed{
			Focus: "free", MaxTokens: 4000, MaxTurns: 8,
			Width: 1024, Height: 1024, Steps: 28, CFG: 6.5,
		},
		History: defaults.HistorySeed{
			MainTurns: 200, OlderTurns: 100, MainImages: 50, OlderImages: 50,
			DefaultFilter: "all",
		},
		Generation: defaults.GenerationSeed{
			GlobalQueueMax: 32, PerChatQueueMax: 32,
			Adaptive: defaults.AdaptiveSeed{
				Enabled: true, MinConcurrency: 1, PoolMax: 32,
				IncrementTimerSecs: 60, InitialCooldownSecs: 5,
				MaxCooldownSecs: 60, MaxRetryWaitSecs: 60, MaxAttempts: 5,
			},
		},
	}}
	mgr := NewManager(data, templates, filepath.Join(templates, "character"), base, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()

	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	raw, err := json.Marshal(profile.Config["regex"])
	if err != nil {
		t.Fatalf("marshal regex: %v", err)
	}
	if !strings.Contains(string(raw), `"image_tag"`) || !strings.Contains(string(raw), `"/image $1"`) {
		t.Fatalf("seeded regex = %s", raw)
	}
	if profile.Config["defaults_seeded"] != true {
		t.Fatalf("promptbook seed marker = %#v", profile.Config["defaults_seeded"])
	}
	if sp.Defaults.User.PartyGeneration.Single != "PROFILE BASE" {
		t.Fatalf("profile prompt defaults = %+v", sp.Defaults.User)
	}
	// Prompt text is materialized into user.config (one store), not a snapshot
	// table.
	prompt, ok := profile.Config["party_generation"].(map[string]any)
	if !ok || prompt["single"] != "PROFILE BASE" {
		t.Fatalf("prompt seed = %#v", profile.Config["party_generation"])
	}
	// The numeric seed catalog materializes into user.config on open.
	image, ok := profile.Config["image"].(map[string]any)
	if !ok || image["image_width"] != float64(1024) {
		t.Fatalf("image seed = %#v", profile.Config["image"])
	}
	seeds, err := sp.Store.ListProfileSeeds(ctx)
	if err != nil {
		t.Fatalf("seed rows: %v", err)
	}
	if len(seeds) != 12 {
		t.Fatalf("seed rows = %d, want 12", len(seeds))
	}
	entries, err := sp.Promptbooks.List(ctx)
	if err != nil {
		t.Fatalf("promptbook: %v", err)
	}
	var seeded string
	for _, entry := range entries {
		if identity.DisplayName(entry.Name) == "Image trigger" {
			seeded = entry.Name
			if entry.Text != preset.Text {
				t.Fatalf("preset text = %q", entry.Text)
			}
			if entry.Placement != "post" || len(entry.Scope) != 1 || entry.Scope[0] != "user" {
				t.Fatalf("preset placement/scope = %+v", entry)
			}
		}
	}
	if seeded == "" {
		t.Fatalf("promptbook preset missing: %+v", entries)
	}
	if err := sp.Promptbooks.Delete(ctx, seeded); err != nil {
		t.Fatalf("delete preset: %v", err)
	}

	// The profile now owns both seeds: editing regex to an empty rule set and
	// deleting the preset must not resurrect either on the next open. (An empty
	// object is a no-op under the deep merge, so the empty list is expressed as
	// empty rule arrays rather than a missing key, which would reseed.)
	if _, err := sp.Profile.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"regex": map[string]any{"to_provider": []any{}, "from_provider": []any{}},
	}}); err != nil {
		t.Fatalf("clear regex: %v", err)
	}
	mgr.Close(ctx)
	mgr2 := NewManager(data, templates, filepath.Join(templates, "character"), base, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	profile2, err := sp2.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile 2: %v", err)
	}
	rules, ok := profile2.Config["regex"].(map[string]any)
	if !ok {
		t.Fatalf("regex key missing (would reseed): %#v", profile2.Config["regex"])
	}
	if list, _ := rules["from_provider"].([]any); len(list) != 0 {
		t.Fatalf("regex reseeded after clear: %#v", rules)
	}
	entries2, err := sp2.Promptbooks.List(ctx)
	if err != nil {
		t.Fatalf("promptbook 2: %v", err)
	}
	for _, entry := range entries2 {
		if identity.DisplayName(entry.Name) == "Image trigger" {
			t.Fatalf("deleted preset came back: %+v", entry)
		}
	}
}

// TestSpaceSeedsDefaultPromptbookRefs pins default-attached shipped presets:
// the entry is created and added to the profile reference list, and a later
// deletion is not undone.
func TestSpaceSeedsDefaultPromptbookRefs(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	preset := defaults.PromptbookPreset{
		Name: "User agency", Text: "# {{user}}", DefaultRef: true,
		Placement: "post", Scope: []string{"user"},
		CreatedBy: "System", Version: "1.0.0",
	}
	base := defaults.Defaults{User: defaults.User{Promptbook: []defaults.PromptbookPreset{preset}}}
	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()

	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	var refs []string
	switch v := profile.Config["promptbook"].(type) {
	case []string:
		refs = v
	case []any:
		for _, item := range v {
			if name, ok := item.(string); ok {
				refs = append(refs, name)
			}
		}
	}
	if len(refs) != 1 || identity.DisplayName(refs[0]) != "User agency" {
		t.Fatalf("default promptbook refs = %#v", profile.Config["promptbook"])
	}
	if profile.Config["defaults_promptbook_refs_seeded"] != true {
		t.Fatalf("seed marker = %#v", profile.Config["defaults_promptbook_refs_seeded"])
	}
	if names := promptbook.PresetNames(profile.Config); names["User agency"] != refs[0] {
		t.Fatalf("preset name map = %#v, want %q", names, refs[0])
	}
	entry, err := sp.Promptbooks.Get(ctx, refs[0])
	if err != nil {
		t.Fatalf("seeded entry: %v", err)
	}
	if entry.Placement != promptbook.PlacementPost ||
		len(entry.Scope) != 1 || entry.Scope[0] != promptscope.User {
		t.Fatalf("seeded placement/scope = %+v", entry)
	}
	if err := sp.Promptbooks.Delete(ctx, refs[0]); err != nil {
		t.Fatalf("delete preset: %v", err)
	}

	mgr.Close(ctx)
	mgr2 := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	entries, err := sp2.Promptbooks.List(ctx)
	if err != nil {
		t.Fatalf("promptbook list: %v", err)
	}
	for _, entry := range entries {
		if identity.DisplayName(entry.Name) == "User agency" {
			t.Fatalf("deleted default preset came back: %+v", entry)
		}
	}
}

// TestSpaceBackfillKeepsPromptbookShape pins that the default-ref backfill
// adds the reference but does not rewrite an existing entry's placement/scope.
func TestSpaceBackfillKeepsPromptbookShape(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	preset := defaults.PromptbookPreset{
		Name: "User agency", Text: "# {{user}}", DefaultRef: true,
		Placement: "post", Scope: []string{"user"},
		CreatedBy: "System", Version: "1.0.0",
	}
	base := defaults.Defaults{User: defaults.User{Promptbook: []defaults.PromptbookPreset{preset}}}
	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	entry, err := sp.Promptbooks.Find(ctx, "User agency")
	if err != nil {
		t.Fatalf("find seeded: %v", err)
	}
	if _, err := sp.Promptbooks.Upsert(ctx, promptbook.Entry{
		Name: entry.Name, Text: entry.Text,
		Placement: promptbook.PlacementInstruction,
		Scope:     promptscope.Set{promptscope.User, promptscope.Party, promptscope.Universe},
		CreatedBy: entry.CreatedBy, Version: entry.Version,
	}); err != nil {
		t.Fatalf("edit seeded: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"promptbook":                      []any{},
		"defaults_promptbook_refs_seeded": false,
	}}); err != nil {
		t.Fatalf("profile patch: %v", err)
	}

	mgr.Close(ctx)
	mgr2 := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	got, err := sp2.Promptbooks.Find(ctx, "User agency")
	if err != nil {
		t.Fatalf("find after reopen: %v", err)
	}
	if got.Placement != promptbook.PlacementInstruction || len(got.Scope) != 3 {
		t.Fatalf("entry shape was rewritten: %+v", got)
	}
	profile, err := sp2.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	var refs []string
	switch v := profile.Config["promptbook"].(type) {
	case []string:
		refs = v
	case []any:
		for _, item := range v {
			if name, ok := item.(string); ok {
				refs = append(refs, name)
			}
		}
	}
	if len(refs) != 1 || refs[0] != got.Name {
		t.Fatalf("backfilled refs = %#v", profile.Config["promptbook"])
	}
}

// TestSpaceBackfillsPromptbookPresetNames pins the one-time map backfill for
// profiles seeded before canonical-name provenance existed: existing presets
// map, a deleted preset stays unmapped.
func TestSpaceBackfillsPromptbookPresetNames(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	presets := []defaults.PromptbookPreset{
		{
			Name: "User agency", Text: "# {{user}}", DefaultRef: true,
			Placement: "post", Scope: []string{"user"},
			CreatedBy: "System", Version: "1.0.0",
		},
		{
			Name: "Image trigger", Text: "include one <image> block",
			CreatedBy: "System", Version: "1.0.0",
		},
	}
	base := defaults.Defaults{User: defaults.User{Promptbook: presets}}
	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()

	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	entries, err := sp.Promptbooks.List(ctx)
	if err != nil {
		t.Fatalf("promptbook list: %v", err)
	}
	want := map[string]string{}
	for _, entry := range entries {
		want[identity.DisplayName(entry.Name)] = entry.Name
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	for display, canonical := range want {
		if got := promptbook.PresetNames(profile.Config)[display]; got != canonical {
			t.Fatalf("seeded map[%q] = %q, want %q", display, got, canonical)
		}
	}

	// Simulate a pre-map profile and a deleted preset. Backfill records only
	// the preset that still exists.
	if err := sp.Promptbooks.Delete(ctx, want["Image trigger"]); err != nil {
		t.Fatalf("delete preset: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		promptbook.PresetNamesKey: nil,
	}}); err != nil {
		t.Fatalf("clear map: %v", err)
	}
	mgr.Close(ctx)

	mgr2 := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	profile, err = sp2.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile 2: %v", err)
	}
	names := promptbook.PresetNames(profile.Config)
	if names["User agency"] != want["User agency"] {
		t.Fatalf("backfilled map = %#v", names)
	}
	if _, ok := names["Image trigger"]; ok {
		t.Fatalf("deleted preset was mapped: %#v", names)
	}
}

// TestSpaceAddsNewPartyInstructionFields pins the upgrade path: a shipped unit
// version bump fills a leaf the profile lacks, while an edited sibling stays.
func TestSpaceAddsNewPartyInstructionFields(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	base := defaults.Defaults{User: defaults.User{PartyGeneration: defaults.PartyGeneration{
		Single:       "SHIPPED SINGLE",
		SingleSticky: "SHIPPED SINGLE STICKY",
	}}}
	ctx := context.Background()
	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"party_generation": map[string]any{
			"single":        "MY SINGLE",
			"single_sticky": nil,
		},
	}}); err != nil {
		t.Fatalf("edit prompt: %v", err)
	}
	mgr.Close(ctx)

	// The next build ships a changed unit; the missing leaf is filled from the
	// new catalog and the edited sibling is kept.
	next := base
	next.User.PartyGeneration.SingleSticky = "SHIPPED SINGLE STICKY v2"
	mgr2 := NewManager(data, t.TempDir(), "", next, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	pg := sp2.Defaults.User.PartyGeneration
	if pg.Single != "MY SINGLE" {
		t.Fatalf("edited leaf overwritten: %+v", pg)
	}
	if pg.SingleSticky != "SHIPPED SINGLE STICKY v2" {
		t.Fatalf("new leaf not filled: %+v", pg)
	}
}
func TestSpacesAreIsolated(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	templates := filepath.Join(t.TempDir(), "templates")
	writeUniverse(t, templates, "Template", "read only")

	mgr := NewManager(data, templates, filepath.Join(templates, "character"), defaults.Defaults{}, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()

	one, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 1: %v", err)
	}
	two, err := mgr.Get(ctx, 2)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	if _, err := os.Stat(filepath.Join(one.Dir, storage.ProfileFile)); err != nil {
		t.Fatalf("profile.db missing: %v", err)
	}
	if one.Dir == two.Dir {
		t.Fatal("spaces share a directory")
	}

	if _, ok := one.Universes.Get("Template"); ok {
		t.Fatal("shipped template should not be stored before an explicit import")
	}
	catalog, _, err := one.Universes.TemplateUniverses()
	if err != nil || len(catalog) != 1 {
		t.Fatalf("template catalog = %+v %v", catalog, err)
	}
	installed, action, err := one.Universes.InstallTemplate(catalog[0].Name, "skip")
	if err != nil || action != "added" {
		t.Fatalf("install template = %+v %q %v", installed, action, err)
	}
	if card, ok := one.Universes.Get(installed.Name); !ok || card.Note != "read only" ||
		one.Universes.Source(installed.Name) != "template" {
		t.Fatalf("installed universe = %+v, %v", card, ok)
	}
	if _, err := one.Universes.Save(universe.Universe{Name: "Private", Note: "one"}, false, ""); err != nil {
		t.Fatalf("save private: %v", err)
	}
	privateName := ""
	for _, name := range one.Universes.Names() {
		if identity.DisplayName(name) == "Private" {
			privateName = name
			break
		}
	}
	if privateName == "" {
		t.Fatalf("private universe missing in user 1: %v", one.Universes.Names())
	}
	if _, ok := one.Universes.Get(privateName); !ok {
		t.Fatalf("private universe %q not loadable", privateName)
	}
	if _, ok := two.Universes.Get(privateName); ok {
		t.Fatal("private universe leaked to user 2")
	}
	if _, ok := two.Universes.Get(installed.Name); ok {
		t.Fatal("installed universe leaked to user 2")
	}
	if catalog2, _, err := two.Universes.TemplateUniverses(); err != nil || len(catalog2) != 1 {
		t.Fatalf("user 2 template catalog = %+v %v", catalog2, err)
	}

	id1, err := one.Store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("chat 1: %v", err)
	}
	id2, err := two.Store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("chat 2: %v", err)
	}
	if id1 != 1 || id2 != 1 {
		t.Fatalf("chat ids = %d, %d; want per-space 1", id1, id2)
	}
	if one.Store.DataDir() == two.Store.DataDir() {
		t.Fatal("chat stores share a directory")
	}
}

// TestDeleteRefusesBusySpace pins A-17: account deletion takes the same
// busy/closing reservation as the idle sweeper instead of closing a database
// under a live request.
func TestDeleteRefusesBusySpace(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	mgr := NewManager(data, t.TempDir(), t.TempDir(), defaults.Defaults{}, api.NewClient())
	t.Cleanup(func() { mgr.Close(context.Background()) })
	ctx := context.Background()
	sp, err := mgr.Get(ctx, 7)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if !sp.BeginUse() {
		t.Fatal("BeginUse on an idle space")
	}
	if err := mgr.Delete(ctx, 7); !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("delete busy space = %v, want ErrBusy", err)
	}
	if _, err := os.Stat(filepath.Join(data, "users", "7", storage.ProfileFile)); err != nil {
		t.Fatalf("busy delete removed the profile: %v", err)
	}
	sp.EndUse()
	if err := mgr.Delete(ctx, 7); err != nil {
		t.Fatalf("delete idle space: %v", err)
	}
	if _, err := os.Stat(filepath.Join(data, "users", "7")); !os.IsNotExist(err) {
		t.Fatalf("profile survived delete: %v", err)
	}
}

// TestSpaceConsumesLegacyPromptSnapshot pins the one-time conversion: the key
// relocated by the profile v20 migration becomes the prompt domains, and the key
// is removed.
func TestSpaceConsumesLegacyPromptSnapshot(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	base := defaults.Defaults{User: defaults.User{
		PartyGeneration: defaults.PartyGeneration{Single: "SHIPPED SINGLE"},
		Image:           defaults.ImageDefaults{TextgenPre: "SHIPPED IMAGE"},
	}}
	ctx := context.Background()
	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, user.ProfilePatch{
		Config: map[string]any{"legacy_prompt_snapshot": map[string]any{
			"party_generation": map[string]any{"single": "LEGACY SINGLE"},
			"image":            map[string]any{"textgen_pre": "LEGACY IMAGE"},
		}},
		Clear: []string{"party_generation", "image"},
	}); err != nil {
		t.Fatalf("seed legacy key: %v", err)
	}
	mgr.Close(ctx)

	mgr2 := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	if got := sp2.Defaults.User.PartyGeneration.Single; got != "LEGACY SINGLE" {
		t.Fatalf("party prompt = %q", got)
	}
	if got := sp2.Defaults.User.Image.TextgenPre; got != "LEGACY IMAGE" {
		t.Fatalf("image text = %q", got)
	}
	profile, err := sp2.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	if _, ok := profile.Config["legacy_prompt_snapshot"]; ok {
		t.Fatalf("legacy key survived: %#v", profile.Config["legacy_prompt_snapshot"])
	}
}

// TestSpaceMaterializesScroll pins C3 slice 2: Scroll and the browser
// compression knobs are seeded into user.config, and the effective Scroll
// settings come from that profile value (an edit survives a reopen).
// TestSpaceMaterializesConnectionImageDefaultsOnce pins the one-time backfill:
// an existing image connection snapshots the profile image layer, the marker
// prevents a second sweep, and a profile reset keeps both the marker and the
// stored snapshot.
func TestSpaceMaterializesConnectionImageDefaultsOnce(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	base := defaults.Defaults{User: defaults.User{Image: defaults.ImageDefaults{
		TextgenPre: "PROFILE PRE", TextgenPost: "PROFILE POST",
		FocusInstructions: map[string]string{"free": "FREE REF", "blank": ""},
		Prompt:            "{{prompt}} style", Negative: "blurry",
	}}}
	ctx := context.Background()
	dir := filepath.Join(data, "users", "1")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("prepare store: %v", err)
	}
	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "User"}, ""); err != nil {
		t.Fatalf("prepare profile: %v", err)
	}
	account, err := store.CreateAPI(ctx, storage.APIRecord{
		Name: "openai", Connection: "https://api.openai.com/v1", API: "openai",
	})
	if err != nil {
		t.Fatalf("prepare api: %v", err)
	}
	legacy, err := store.CreateConnection(ctx, storage.ConnectionRecord{
		Type: "image", Name: "legacy", APIID: account.ID, Config: json.RawMessage(`{}`),
	})
	if err != nil {
		t.Fatalf("prepare legacy connection: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("prepare close: %v", err)
	}

	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	got, err := sp.APIs.GetConnection(ctx, legacy.ID)
	if err != nil {
		t.Fatalf("legacy connection: %v", err)
	}
	if got.Config == nil || got.Config.ImageTextgenPre != "PROFILE PRE" ||
		got.Config.ImageWidth != 1024 || got.Config.ImageSteps != 28 || got.Config.ImageCFG != 6.5 {
		t.Fatalf("legacy connection not materialized: %#v", got.Config)
	}
	if got.Config.ImageFocusInstructions["free"] != "FREE REF" {
		t.Fatalf("focus map not materialized: %#v", got.Config.ImageFocusInstructions)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	if profile.Config["connection_image_materialized"] != true {
		t.Fatalf("marker = %#v", profile.Config["connection_image_materialized"])
	}

	// A row created after the sweep is not backfilled by the next open.
	later, err := sp.Store.CreateConnection(ctx, storage.ConnectionRecord{
		Type: "image", Name: "later", APIID: account.ID, Config: json.RawMessage(`{}`),
	})
	if err != nil {
		t.Fatalf("later connection: %v", err)
	}
	mgr.Close(ctx)

	mgr2 := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	laterGot, err := sp2.APIs.GetConnection(ctx, later.ID)
	if err != nil {
		t.Fatalf("later connection: %v", err)
	}
	if laterGot.Config == nil || laterGot.Config.ImageWidth != 0 {
		t.Fatalf("second sweep ran after the marker: %#v", laterGot.Config)
	}
	if _, err := sp2.Reset(ctx, false); err != nil {
		t.Fatalf("reset: %v", err)
	}
	profile, err = sp2.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile after reset: %v", err)
	}
	if profile.Config["connection_image_materialized"] != true {
		t.Fatalf("reset cleared the marker: %#v", profile.Config["connection_image_materialized"])
	}
	kept, err := sp2.APIs.GetConnection(ctx, legacy.ID)
	if err != nil {
		t.Fatalf("connection after reset: %v", err)
	}
	if kept.Config == nil || kept.Config.ImageTextgenPre != "PROFILE PRE" {
		t.Fatalf("reset rewrote the connection snapshot: %#v", kept.Config)
	}
}

func TestSpaceMaterializesScroll(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	base := defaults.Defaults{
		App: defaults.App{Compression: defaults.Compression{
			Enabled: true, Rate: 0.65, KeepTurns: 8, MinChars: 80,
			ChunkSize: 256, ChunkOverlap: 20, Model: "Xenova/distilroberta-base",
		}},
		User: defaults.User{Scroll: defaults.Scroll{
			TurnGrouping:      "full_round",
			PartyTurnGrouping: "party_rows",
			Lore: defaults.LoreBudget{
				Percent: 25, TransientPercent: 40, AppendPercent: 10,
			},
		}},
	}
	ctx := context.Background()
	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	if got := sp.Defaults.User.Scroll.TurnGrouping; got != "full_round" {
		t.Fatalf("seeded scroll grouping = %q", got)
	}
	if got := sp.Defaults.User.Scroll.Lore.Percent; got != 25 {
		t.Fatalf("seeded lore percent = %d", got)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	if _, ok := profile.Config["compressor"].(map[string]any); !ok {
		t.Fatalf("compressor seed missing: %#v", profile.Config["compressor"])
	}
	if _, err := sp.Profile.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"scroll": map[string]any{"turn_grouping": "party_rows"},
	}}); err != nil {
		t.Fatalf("edit scroll: %v", err)
	}
	mgr.Close(ctx)

	mgr2 := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr2.Close(ctx)
	sp2, err := mgr2.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	if got := sp2.Defaults.User.Scroll.TurnGrouping; got != "party_rows" {
		t.Fatalf("edited scroll grouping = %q", got)
	}
}

// TestMaterializeConnectionScrollOnce pins the Phase-3 move: the legacy
// profile budget/cache is copied to chat-capable connections with no
// config.scroll, the new profile lore shape is rebuilt, and the marker keeps a
// reset/reopen from running the copy again.
func TestMaterializeConnectionScrollOnce(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	base := defaults.Defaults{
		Connection: defaults.ConnectionDefaults{Scroll: defaults.ConnectionScroll{
			Budget: defaults.ConnectionBudget{
				Mode: "simple", Preset: "balanced", CurrentTurnPercent: 5,
				RecentRounds: 4, RampMin: 8192, RampMax: 65536,
			},
			Cache: defaults.ScrollCache{
				TTLSecs: 86400, DeathSecs: 604800,
				PreviousResponseID: "auto", PromptCacheKey: "auto",
			},
		}},
		User: defaults.User{Scroll: defaults.Scroll{
			TurnGrouping: "full_round", PartyTurnGrouping: "party_rows",
			Lore: defaults.LoreBudget{
				Percent: 25, TransientPercent: 40, AppendPercent: 10,
			},
		}},
	}
	ctx := context.Background()
	dir := filepath.Join(data, "users", "1")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("prepare store: %v", err)
	}
	legacyConfig := map[string]any{
		"scroll": map[string]any{
			"turn_grouping": "party_rows",
			"cache": map[string]any{
				"ttl_secs": 60, "death_secs": 120,
				"previous_response_id": "off", "prompt_cache_key": "off",
			},
			"lore": map[string]any{"max_tokens": 12000, "max_percent": 25},
			"budget": map[string]any{
				"mode": "advanced", "preset": "traditional", "rebuild_turns": 6,
				"recent_rounds": 9, "lore_tokens": 1000, "lore_percent": 20,
				"lore_transient_percent": 30, "lore_append_percent": 15,
				"allow_lore_overage": true, "shares": map[string]any{"verbatim": 0.5},
				"ramp_min": 1000, "ramp_max": 2000,
			},
		},
	}
	raw, err := json.Marshal(legacyConfig)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.UpdateUser(ctx, storage.UserRecord{ID: 1, Name: "User", Config: string(raw)}, ""); err != nil {
		t.Fatalf("prepare profile: %v", err)
	}
	account, err := store.CreateAPI(ctx, storage.APIRecord{
		Name: "openai", Connection: "https://api.openai.com/v1", API: "openai",
	})
	if err != nil {
		t.Fatalf("prepare api: %v", err)
	}
	plain, err := store.CreateConnection(ctx, storage.ConnectionRecord{
		Type: "chat", Name: "plain", APIID: account.ID, Config: json.RawMessage(`{"model":"m"}`),
	})
	if err != nil {
		t.Fatalf("prepare chat: %v", err)
	}
	image, err := store.CreateConnection(ctx, storage.ConnectionRecord{
		Type: "image", Name: "image", APIID: account.ID, Config: json.RawMessage(`{"model":"img"}`),
	})
	if err != nil {
		t.Fatalf("prepare image: %v", err)
	}
	owned, err := store.CreateConnection(ctx, storage.ConnectionRecord{
		Type: "multimodal", Name: "owned", APIID: account.ID,
		Config: json.RawMessage(`{"model":"mm","scroll":{"budget":{"mode":"simple","recent_rounds":2}}}`),
	})
	if err != nil {
		t.Fatalf("prepare owned: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("prepare close: %v", err)
	}

	mgr := NewManager(data, t.TempDir(), "", base, api.NewClient())
	defer mgr.Close(ctx)
	sp, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space: %v", err)
	}
	profile, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	if profile.Config["connection_scroll_materialized"] != true {
		t.Fatalf("marker = %#v", profile.Config["connection_scroll_materialized"])
	}
	scroll := profile.Config["scroll"].(map[string]any)
	if _, ok := scroll["budget"]; ok {
		t.Fatalf("legacy budget survived: %#v", scroll)
	}
	if _, ok := scroll["cache"]; ok {
		t.Fatalf("legacy cache survived: %#v", scroll)
	}
	lore := scroll["lore"].(map[string]any)
	if lore["tokens"] != float64(1000) || lore["percent"] != float64(20) ||
		lore["transient_percent"] != float64(30) || lore["append_percent"] != float64(15) ||
		lore["allow_overage"] != true {
		t.Fatalf("lore not migrated: %#v", lore)
	}

	got, err := sp.APIs.GetConnection(ctx, plain.ID)
	if err != nil {
		t.Fatalf("plain connection: %v", err)
	}
	if got.Config == nil || got.Config.Scroll == nil {
		t.Fatalf("plain connection not materialized: %+v", got.Config)
	}
	if got.Config.Scroll.Budget.Mode != "simple" ||
		got.Config.Scroll.Budget.Preset != "traditional" ||
		got.Config.Scroll.Budget.RebuildTurns != 6 ||
		got.Config.Scroll.Budget.RecentRounds != 9 ||
		got.Config.Scroll.Cache.TTLSecs != 60 {
		t.Fatalf("copied scroll = %+v", got.Config.Scroll)
	}
	img, err := sp.APIs.GetConnection(ctx, image.ID)
	if err != nil {
		t.Fatalf("image connection: %v", err)
	}
	if img.Config != nil && img.Config.Scroll != nil {
		t.Fatalf("image connection received scroll: %+v", img.Config.Scroll)
	}
	kept, err := sp.APIs.GetConnection(ctx, owned.ID)
	if err != nil {
		t.Fatalf("owned connection: %v", err)
	}
	if kept.Config == nil || kept.Config.Scroll == nil ||
		kept.Config.Scroll.Budget.RecentRounds != 2 {
		t.Fatalf("existing scroll overwritten: %+v", kept.Config.Scroll)
	}

	if _, err := sp.Reset(ctx, false); err != nil {
		t.Fatalf("reset: %v", err)
	}
	profile, err = sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("profile after reset: %v", err)
	}
	if profile.Config["connection_scroll_materialized"] != true {
		t.Fatalf("reset cleared the marker: %#v", profile.Config["connection_scroll_materialized"])
	}
	if got, err := sp.APIs.GetConnection(ctx, plain.ID); err != nil || got.Config.Scroll == nil {
		t.Fatalf("reset rewrote the connection block: %+v (%v)", got.Config, err)
	}
}
