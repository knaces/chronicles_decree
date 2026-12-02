package seed_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/seed"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// skippedVersionKey mirrors the seed package's unexported user.config marker.
const skippedVersionKey = "seed_update_skipped"

func catalog() defaults.Defaults {
	return defaults.Defaults{User: defaults.User{
		PartyGeneration: defaults.PartyGeneration{Single: "PARTY SINGLE"},
		UniverseGeneration: defaults.UniverseGeneration{
			User: defaults.UniverseUserGeneration{FinalInstruct: "UNIVERSE TAIL"},
		},
		Image: defaults.ImageDefaults{
			TextgenPre: "IMAGE PRE", TextgenPost: "IMAGE POST",
			FocusInstructions: map[string]string{"free": "subject"},
			Prompt:            "{{prompt}}",
		},
		DB: "DB INSTRUCTION",
		Guided: defaults.GuidedDefaults{
			Universe: defaults.GuidedPrompt{Template: "GUIDED", Schema: "{}"},
		},
		InstructGrouping: defaults.InstructGrouping{SystemHeader: "<instructions>"},
		PartyPrefix:      "### {{self}}",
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
}

func newStack(t *testing.T) (*seed.Service, *user.Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	users := user.New(store)
	if _, err := users.Update(context.Background(), user.Profile{Name: "User"}); err != nil {
		t.Fatalf("seed profile: %v", err)
	}
	return seed.New(catalog(), store, users), users, store
}

// TestApplyMissingSeedsCatalog pins fresh-profile seeding: every family lands
// in user.config, provenance is recorded, and a second open is a no-op.
func TestApplyMissingSeedsCatalog(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, store := newStack(t)

	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	profile, err := users.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	image, _ := profile.Config["image"].(map[string]any)
	if image["image_width"] != float64(1024) {
		t.Fatalf("image_width = %#v", image["image_width"])
	}
	party, _ := profile.Config["party"].(map[string]any)
	if party["party_response"] != "grouped" {
		t.Fatalf("party_response = %#v", party["party_response"])
	}
	if _, ok := profile.Config["generation"].(map[string]any)["adaptive"]; !ok {
		t.Fatalf("generation adaptive missing: %#v", profile.Config["generation"])
	}

	rows, err := store.ListProfileSeeds(ctx)
	if err != nil {
		t.Fatalf("ListProfileSeeds: %v", err)
	}
	if len(rows) != 12 {
		t.Fatalf("seed rows = %d, want 12", len(rows))
	}
	for _, row := range rows {
		if row.Status != "seeded" {
			t.Fatalf("%s status = %q", row.SeedID, row.Status)
		}
	}

	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("second ApplyMissing: %v", err)
	}
	again, _ := users.Get(ctx)
	if again.Config["image"].(map[string]any)["image_width"] != float64(1024) {
		t.Fatalf("second apply changed the value: %#v", again.Config["image"])
	}
}

// TestApplyMissingKeepsEditedValue pins the upgrade rule: an existing profile
// keeps its own value and is recorded as migrated, never silently reset.
func TestApplyMissingKeepsEditedValue(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, store := newStack(t)

	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_width": 768},
	}}); err != nil {
		t.Fatalf("pre-seed edit: %v", err)
	}
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	profile, _ := users.Get(ctx)
	image := profile.Config["image"].(map[string]any)
	if image["image_width"] != float64(768) {
		t.Fatalf("edited width overwritten: %#v", image["image_width"])
	}
	if image["image_height"] != float64(1024) {
		t.Fatalf("missing leaf not seeded: %#v", image["image_height"])
	}
	rows, _ := store.ListProfileSeeds(ctx)
	for _, row := range rows {
		if row.SeedID == "image" && row.Status != "migrated" {
			t.Fatalf("image status = %q, want migrated", row.Status)
		}
	}
}

// TestListReportsEdited pins status computation from the live profile.
func TestListReportsEdited(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	// Edit the full family the way the profile settings screen does; a partial
	// PATCH replaces a top-level config domain, so seeding siblings relies on
	// the form sending the whole object.
	profile, err := users.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	image := map[string]any{}
	for key, value := range profile.Config["image"].(map[string]any) {
		image[key] = value
	}
	image["image_steps"] = 40
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{"image": image}}); err != nil {
		t.Fatalf("edit: %v", err)
	}
	list, err := svc.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var status *seed.Status
	for i := range list {
		if list[i].ID == "image" {
			status = &list[i]
		}
	}
	if status == nil {
		t.Fatal("image status missing")
	}
	if status.Status != "edited" {
		t.Fatalf("status = %q, want edited", status.Status)
	}
	if len(status.EditedFields) != 1 || status.EditedFields[0] != "image_steps" {
		t.Fatalf("edited fields = %v", status.EditedFields)
	}
}

// TestReimportIsScoped pins the scoped reset: only the selected unit is
// written, preview does not write, and a repeat reports unchanged.
func TestReimportIsScoped(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_steps": 40},
		"party": map[string]any{"chain_limit": 9},
	}}); err != nil {
		t.Fatalf("edit: %v", err)
	}

	preview, err := svc.Reimport(ctx, []string{"image"}, false)
	if err != nil {
		t.Fatalf("preview: %v", err)
	}
	if len(preview.Skipped) != 1 || preview.Skipped[0] != "image" {
		t.Fatalf("preview = %+v", preview)
	}
	profile, _ := users.Get(ctx)
	if profile.Config["image"].(map[string]any)["image_steps"] != float64(40) {
		t.Fatalf("preview wrote: %#v", profile.Config["image"])
	}

	report, err := svc.Reimport(ctx, []string{"image"}, true)
	if err != nil {
		t.Fatalf("reimport: %v", err)
	}
	if len(report.Updated) != 1 || report.Updated[0] != "image" {
		t.Fatalf("report = %+v", report)
	}
	profile, _ = users.Get(ctx)
	if profile.Config["image"].(map[string]any)["image_steps"] != float64(28) {
		t.Fatalf("image not reset: %#v", profile.Config["image"])
	}
	if profile.Config["party"].(map[string]any)["chain_limit"] != float64(9) {
		t.Fatalf("unselected unit changed: %#v", profile.Config["party"])
	}

	again, err := svc.Reimport(ctx, []string{"image"}, true)
	if err != nil {
		t.Fatalf("second reimport: %v", err)
	}
	if len(again.Unchanged) != 1 {
		t.Fatalf("idempotent report = %+v", again)
	}
}

// TestSeedLifecycleResetAndReimport pins the full provenance lifecycle a
// profile goes through: seed -> edit -> reset (whole) -> edit -> scoped
// reimport (one unit) -> unchanged.
func TestSeedLifecycleResetAndReimport(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	edit := func() {
		t.Helper()
		if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
			"image": map[string]any{"image_steps": 40},
			"party": map[string]any{"chain_limit": 9},
		}}); err != nil {
			t.Fatalf("edit: %v", err)
		}
	}
	statusOf := func(list []seed.Status, id string) *seed.Status {
		for i := range list {
			if list[i].ID == id {
				return &list[i]
			}
		}
		return nil
	}

	edit()
	list, err := svc.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if got := statusOf(list, "image"); got == nil || got.Status != "edited" {
		t.Fatalf("image status = %+v", got)
	}
	if got := statusOf(list, "party"); got == nil || got.Status != "edited" {
		t.Fatalf("party status = %+v", got)
	}

	// Reset is the whole-profile re-seed: every edited family returns to the
	// catalog value and provenance goes back to seeded.
	if err := svc.Reset(ctx); err != nil {
		t.Fatalf("Reset: %v", err)
	}
	profile, _ := users.Get(ctx)
	if profile.Config["image"].(map[string]any)["image_steps"] != float64(28) {
		t.Fatalf("reset image = %#v", profile.Config["image"])
	}
	if profile.Config["party"].(map[string]any)["chain_limit"] != float64(4) {
		t.Fatalf("reset party = %#v", profile.Config["party"])
	}
	list, _ = svc.List(ctx)
	for _, id := range []string{"image", "party"} {
		if got := statusOf(list, id); got == nil || got.Status != "seeded" || len(got.EditedFields) != 0 {
			t.Fatalf("%s after reset = %+v", id, got)
		}
	}

	// Scoped reimport leaves siblings alone and is idempotent.
	edit()
	if _, err := svc.Reimport(ctx, []string{"image"}, true); err != nil {
		t.Fatalf("scoped reimport: %v", err)
	}
	profile, _ = users.Get(ctx)
	if profile.Config["image"].(map[string]any)["image_steps"] != float64(28) {
		t.Fatalf("reimport image = %#v", profile.Config["image"])
	}
	if profile.Config["party"].(map[string]any)["chain_limit"] != float64(9) {
		t.Fatalf("reimport touched party: %#v", profile.Config["party"])
	}
	again, err := svc.Reimport(ctx, []string{"image"}, true)
	if err != nil {
		t.Fatalf("second reimport: %v", err)
	}
	if len(again.Updated) != 0 || len(again.Unchanged) != 1 {
		t.Fatalf("second reimport = %+v", again)
	}
}

// TestListFlagsOutdatedShipment pins the update-notice contract: a newer
// shipped catalog is reported as outdated, is never applied silently, and only
// an explicit reimport writes it.
func TestListFlagsOutdatedShipment(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, store := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	before, _ := store.ListProfileSeeds(ctx)
	recorded := ""
	for _, row := range before {
		if row.SeedID == "image" {
			recorded = row.SourceVersion
		}
	}
	if recorded == "" {
		t.Fatal("image provenance row missing")
	}

	newer := catalog()
	newer.Profile.Image.Steps = 30
	next := seed.New(newer, store, users)

	list, err := next.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var image *seed.Status
	for i := range list {
		if list[i].ID == "image" {
			image = &list[i]
		}
	}
	if image == nil {
		t.Fatal("image status missing")
	}
	if !image.Outdated {
		t.Fatalf("image not flagged outdated: %+v", image)
	}
	if image.SourceVersion != recorded || image.SourceVersion == "" {
		t.Fatalf("source version = %q, want recorded %q", image.SourceVersion, recorded)
	}

	// Opening the profile again must not silently overwrite the edited value.
	if err := next.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing newer: %v", err)
	}
	profile, _ := users.Get(ctx)
	if profile.Config["image"].(map[string]any)["image_steps"] != float64(28) {
		t.Fatalf("silent overwrite: %#v", profile.Config["image"])
	}

	if _, err := next.Reimport(ctx, []string{"image"}, true); err != nil {
		t.Fatalf("reimport: %v", err)
	}
	profile, _ = users.Get(ctx)
	if profile.Config["image"].(map[string]any)["image_steps"] != float64(30) {
		t.Fatalf("reimport did not apply newer shipment: %#v", profile.Config["image"])
	}
	list, _ = next.List(ctx)
	for i := range list {
		if list[i].ID == "image" && list[i].Outdated {
			t.Fatalf("image still outdated after reimport: %+v", list[i])
		}
	}
}

// TestUpdatePromptSkipAndAccept pins the proactive update contract: a new
// shipped catalog prompts once, Skip records the catalog version in
// user.config, a newer shipment prompts again, and Accept clears the prompt by
// reapplying the outdated units without setting the skip marker.
func TestUpdatePromptSkipAndAccept(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, store := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}

	list, update, err := svc.ListUpdate(ctx)
	if err != nil {
		t.Fatalf("ListUpdate: %v", err)
	}
	if update.Prompt || len(update.Outdated) != 0 {
		t.Fatalf("fresh prompt = %+v", update)
	}
	if update.CatalogVersion == "" {
		t.Fatal("catalog version empty")
	}
	if len(list) != 12 {
		t.Fatalf("units = %d, want 12", len(list))
	}
	profile, _ := users.Get(ctx)
	if _, ok := profile.Config[skippedVersionKey]; ok {
		t.Fatalf("unset skip marker was written: %#v", profile.Config)
	}

	// A newer shipped value flags the unit, carries the server-computed diff,
	// and never writes until the user accepts.
	newer := catalog()
	newer.Profile.Image.Steps = 30
	next := seed.New(newer, store, users)
	list, update, err = next.ListUpdate(ctx)
	if err != nil {
		t.Fatalf("ListUpdate newer: %v", err)
	}
	if !update.Prompt || len(update.Outdated) != 1 || update.Outdated[0] != "image" {
		t.Fatalf("newer prompt = %+v", update)
	}
	var image *seed.Status
	for i := range list {
		if list[i].ID == "image" {
			image = &list[i]
		}
	}
	if image == nil || len(image.Diff) != 1 {
		t.Fatalf("image diff = %+v", image)
	}
	if image.Diff[0].Field != "image_steps" ||
		image.Diff[0].Shipped != float64(30) || image.Diff[0].Current != float64(28) {
		t.Fatalf("image diff = %+v", image.Diff[0])
	}

	// Skip records the profile decision and stops prompting for this version.
	_, update, err = next.Skip(ctx)
	if err != nil {
		t.Fatalf("Skip: %v", err)
	}
	if update.Prompt || update.SkippedVersion != update.CatalogVersion {
		t.Fatalf("skip update = %+v", update)
	}
	profile, _ = users.Get(ctx)
	if profile.Config[skippedVersionKey] != update.CatalogVersion {
		t.Fatalf("skip marker = %#v", profile.Config[skippedVersionKey])
	}
	_, again, err := next.ListUpdate(ctx)
	if err != nil {
		t.Fatalf("ListUpdate after skip: %v", err)
	}
	if again.Prompt {
		t.Fatalf("prompt repeated after skip: %+v", again)
	}

	// A newer shipment than the skipped one prompts again.
	newest := catalog()
	newest.Profile.Image.Steps = 32
	third := seed.New(newest, store, users)
	_, update, err = third.ListUpdate(ctx)
	if err != nil {
		t.Fatalf("ListUpdate newest: %v", err)
	}
	if !update.Prompt || update.Outdated[0] != "image" {
		t.Fatalf("new shipment prompt = %+v", update)
	}

	// Accept applies every outdated unit; the prompt clears because provenance
	// now matches the shipment, and the skip marker stays at the old version.
	if _, err := third.Reimport(ctx, update.Outdated, true); err != nil {
		t.Fatalf("accept: %v", err)
	}
	_, accepted, err := third.ListUpdate(ctx)
	if err != nil {
		t.Fatalf("ListUpdate accepted: %v", err)
	}
	if accepted.Prompt || len(accepted.Outdated) != 0 {
		t.Fatalf("accept prompt = %+v", accepted)
	}
	if accepted.SkippedVersion == accepted.CatalogVersion {
		t.Fatalf("accept wrote the skip marker: %+v", accepted)
	}
}

// TestSkipWithNoOutdatedStaysUnset pins the unset record: a profile with no
// pending update never gains a skip marker.
func TestSkipWithNoOutdatedStaysUnset(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, _, err := svc.Skip(ctx); err != nil {
		t.Fatalf("Skip: %v", err)
	}
	profile, _ := users.Get(ctx)
	if _, ok := profile.Config[skippedVersionKey]; ok {
		t.Fatalf("skip marker written with nothing to skip: %#v", profile.Config)
	}
}

// TestReimportRejectsUnknownID pins the boundary validation.
func TestReimportRejectsUnknownID(t *testing.T) {
	t.Parallel()
	svc, _, _ := newStack(t)
	_, err := svc.Reimport(context.Background(), []string{"nope"}, true)
	if !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("err = %v, want validation", err)
	}
}

// TestReimportFieldsResetsOnlySelectedLeaf pins the per-field reset: the
// selected leaf returns to the catalog value, an edited sibling survives, and
// the edited status/diff still names the survivor.
func TestReimportFieldsResetsOnlySelectedLeaf(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_steps": 40, "image_width": 768},
	}}); err != nil {
		t.Fatalf("edit: %v", err)
	}
	report, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"image"},
		Fields: map[string][]string{"image": {"image_steps"}},
	}, true)
	if err != nil {
		t.Fatalf("ReimportFields: %v", err)
	}
	if len(report.Updated) != 1 || report.Updated[0] != "image" {
		t.Fatalf("report = %+v", report)
	}
	profile, _ := users.Get(ctx)
	image := profile.Config["image"].(map[string]any)
	if image["image_steps"] != float64(28) {
		t.Fatalf("image_steps = %#v", image["image_steps"])
	}
	if image["image_width"] != float64(768) {
		t.Fatalf("unselected leaf changed: %#v", image["image_width"])
	}
	// The image_text unit shares the image domain; its text must survive.
	if image["image_textgen_pre"] != "IMAGE PRE" {
		t.Fatalf("image text lost: %#v", image["image_textgen_pre"])
	}

	list, err := svc.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var status *seed.Status
	for i := range list {
		if list[i].ID == "image" {
			status = &list[i]
		}
	}
	if status == nil {
		t.Fatal("image status missing")
	}
	if len(status.EditedFields) != 1 || status.EditedFields[0] != "image_width" {
		t.Fatalf("edited fields = %v", status.EditedFields)
	}
	if len(status.Diff) != 1 || status.Diff[0].Field != "image_width" ||
		status.Diff[0].Shipped != float64(1024) || status.Diff[0].Current != float64(768) {
		t.Fatalf("edited diff = %+v", status.Diff)
	}
}

// TestReimportFieldsNestedAndScalar pins leaf paths for a nested object and
// the domain alias for a scalar unit.
func TestReimportFieldsNestedAndScalar(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"guided": map[string]any{"universe": map[string]any{"template": "CUSTOM"}},
		"db":     "CUSTOM DB",
	}}); err != nil {
		t.Fatalf("edit: %v", err)
	}
	if _, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs: []string{"guided", "db"},
		Fields: map[string][]string{
			"guided": {"universe.template"},
			"db":     {"db"},
		},
	}, true); err != nil {
		t.Fatalf("ReimportFields: %v", err)
	}
	profile, _ := users.Get(ctx)
	guided := profile.Config["guided"].(map[string]any)
	universe := guided["universe"].(map[string]any)
	if universe["template"] != "GUIDED" || universe["schema"] != "{}" {
		t.Fatalf("guided = %#v", universe)
	}
	if profile.Config["db"] != "DB INSTRUCTION" {
		t.Fatalf("db = %#v", profile.Config["db"])
	}
}

// TestReimportFieldsOutdatedKeepsVersion pins the partial-reset rule: resetting
// one leaf of an outdated unit does not silence the update prompt until every
// leaf matches the new shipment.
func TestReimportFieldsOutdatedKeepsVersion(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, store := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_steps": 40, "image_width": 768},
	}}); err != nil {
		t.Fatalf("edit: %v", err)
	}
	newer := catalog()
	newer.Profile.Image.Steps = 30
	next := seed.New(newer, store, users)
	if _, err := next.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"image"},
		Fields: map[string][]string{"image": {"image_width"}},
	}, true); err != nil {
		t.Fatalf("partial reset: %v", err)
	}
	list, _ := next.List(ctx)
	for _, status := range list {
		if status.ID != "image" {
			continue
		}
		if !status.Outdated {
			t.Fatalf("partial reset silenced outdated: %+v", status)
		}
	}
	if _, err := next.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"image"},
		Fields: map[string][]string{"image": {"image_steps"}},
	}, true); err != nil {
		t.Fatalf("second reset: %v", err)
	}
	list, _ = next.List(ctx)
	for _, status := range list {
		if status.ID != "image" {
			continue
		}
		if status.Outdated || len(status.EditedFields) != 0 {
			t.Fatalf("complete reset did not settle: %+v", status)
		}
	}
	profile, _ := users.Get(ctx)
	if got := profile.Config["image"].(map[string]any)["image_steps"]; got != float64(30) {
		t.Fatalf("image_steps = %#v", got)
	}
}

// TestReimportFieldsSharedDomain pins one call selecting leaves from two units
// that share a config domain; the later unit must not drop the earlier value.
func TestReimportFieldsSharedDomain(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_steps": 40, "image_textgen_pre": "CUSTOM PRE"},
	}}); err != nil {
		t.Fatalf("edit: %v", err)
	}
	if _, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs: []string{"image", "image_text"},
		Fields: map[string][]string{
			"image":      {"image_steps"},
			"image_text": {"image_textgen_pre"},
		},
	}, true); err != nil {
		t.Fatalf("ReimportFields: %v", err)
	}
	profile, _ := users.Get(ctx)
	image := profile.Config["image"].(map[string]any)
	if image["image_steps"] != float64(28) || image["image_textgen_pre"] != "IMAGE PRE" {
		t.Fatalf("shared domain = %#v", image)
	}
}

// TestReimportFieldsOnMissingRow pins a field reset before the unit was ever
// seeded: only the selected leaf comes from the catalog and the profile keeps
// its legacy siblings.
func TestReimportFieldsOnMissingRow(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, store := newStack(t)
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"image": map[string]any{"image_steps": 40, "image_width": 768},
	}}); err != nil {
		t.Fatalf("edit: %v", err)
	}
	if _, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"image"},
		Fields: map[string][]string{"image": {"image_steps"}},
	}, true); err != nil {
		t.Fatalf("ReimportFields: %v", err)
	}
	profile, _ := users.Get(ctx)
	image := profile.Config["image"].(map[string]any)
	if image["image_steps"] != float64(28) || image["image_width"] != float64(768) {
		t.Fatalf("legacy profile = %#v", image)
	}
	rows, _ := store.ListProfileSeeds(ctx)
	if len(rows) != 1 || rows[0].SeedID != "image" {
		t.Fatalf("provenance = %+v", rows)
	}
}

// TestReimportFieldsEmptyShippedLeaf pins an explicit empty shipped string:
// it must be a tracked leaf so the profile editor can badge it and reset it to
// the shipped empty value.
func TestReimportFieldsEmptyShippedLeaf(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, users, _ := newStack(t)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"universe_generation": map[string]any{
			"user": map[string]any{"header": "CUSTOM HEADER"},
		},
	}}); err != nil {
		t.Fatalf("edit: %v", err)
	}
	list, _ := svc.List(ctx)
	for _, status := range list {
		if status.ID != "universe_generation" {
			continue
		}
		found := false
		for _, field := range status.EditedFields {
			if field == "user.header" {
				found = true
			}
		}
		if !found {
			t.Fatalf("empty shipped leaf not tracked: %+v", status)
		}
	}
	if _, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"universe_generation"},
		Fields: map[string][]string{"universe_generation": {"user.header"}},
	}, true); err != nil {
		t.Fatalf("reset empty leaf: %v", err)
	}
	profile, _ := users.Get(ctx)
	universe := profile.Config["universe_generation"].(map[string]any)
	userBlock := universe["user"].(map[string]any)
	if userBlock["header"] != "" {
		t.Fatalf("header = %#v", userBlock["header"])
	}
}

// TestReimportFieldsSubtreeResetsScrollBudget pins the object-subtree reset:
// the shipped budget omits zero leaves and has an empty shares map, so a
// budget reset replaces the whole subtree instead of merging individual
// leaves and leaving profile-only keys behind.
func TestReimportFieldsSubtreeResetsScrollBudget(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	cat := catalog()
	cat.User.Scroll = defaults.Scroll{
		TurnGrouping:      "full_round",
		PartyTurnGrouping: "party_rows",
		Cache:             defaults.ScrollCache{TTLSecs: 86400, DeathSecs: 604800},
		Lore:              defaults.ScrollLore{MaxTokens: 12000, MaxPercent: 25},
		Budget: defaults.Budget{
			Mode: "simple", Preset: "balanced", Compression: "middle",
			CurrentTurnPercent: 5, RecentRounds: 4,
			LorePercent: 25, LoreTransientPercent: 40, LoreAppendPercent: 10,
			RampMin: 8192, RampMax: 65536,
		},
	}
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "User"}); err != nil {
		t.Fatalf("seed profile: %v", err)
	}
	svc := seed.New(cat, store, users)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := users.Patch(ctx, user.ProfilePatch{Config: map[string]any{
		"scroll": map[string]any{
			"turn_grouping": "party_rows",
			"budget": map[string]any{
				"rebuild_turns": 12,
				"recent_rounds": 9,
				"shares":        map[string]any{"verbatim": 0.5},
			},
		},
	}}); err != nil {
		t.Fatalf("edit scroll: %v", err)
	}
	if _, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"scroll"},
		Fields: map[string][]string{"scroll": {"budget"}},
	}, true); err != nil {
		t.Fatalf("budget reset: %v", err)
	}
	profile, _ := users.Get(ctx)
	scroll := profile.Config["scroll"].(map[string]any)
	budget := scroll["budget"].(map[string]any)
	if budget["recent_rounds"] != float64(4) {
		t.Fatalf("recent_rounds = %#v", budget["recent_rounds"])
	}
	if _, present := budget["rebuild_turns"]; present {
		t.Fatalf("zero leaf should stay absent: %#v", budget)
	}
	shares, _ := budget["shares"].(map[string]any)
	if len(shares) != 0 {
		t.Fatalf("profile shares survived budget reset: %#v", shares)
	}
	// A subtree reset must not touch sibling scroll values.
	if scroll["turn_grouping"] != "party_rows" {
		t.Fatalf("turn_grouping reset with budget: %#v", scroll["turn_grouping"])
	}
}

// TestReimportFieldsRejectsUnknownField pins the field boundary and the
// selected-unit rule.
func TestReimportFieldsRejectsUnknownField(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	svc, _, _ := newStack(t)
	if _, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"image"},
		Fields: map[string][]string{"image": {"nope"}},
	}, true); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unknown field err = %v", err)
	}
	if _, err := svc.ReimportFields(ctx, seed.ReimportRequest{
		IDs:    []string{"image"},
		Fields: map[string][]string{"party": {"enabled"}},
	}, true); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unselected fields err = %v", err)
	}
}

// TestApplyMissingSeedsScrollAndCompressor pins the C3 slice-2 units: Scroll is
// materialized whole and the browser compression knobs become a profile value.
func TestApplyMissingSeedsScrollAndCompressor(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	cat := catalog()
	cat.User.Scroll = defaults.Scroll{
		TurnGrouping:      "full_round",
		PartyTurnGrouping: "party_rows",
		Cache: defaults.ScrollCache{
			TTLSecs: 86400, DeathSecs: 604800,
			PreviousResponseID: "auto", PromptCacheKey: "auto",
		},
		Lore: defaults.ScrollLore{MaxTokens: 12000, MaxPercent: 25},
		Budget: defaults.Budget{
			Mode: "simple", Preset: "balanced", Compression: "middle",
			CurrentTurnPercent: 5, RecentRounds: 4,
			LorePercent: 25, LoreTransientPercent: 40, LoreAppendPercent: 10,
			RampMin: 8192, RampMax: 65536,
		},
	}
	cat.App.Compression = defaults.Compression{
		Enabled: true, Rate: 0.65, KeepTurns: 8, MinChars: 80,
		ChunkSize: 256, ChunkOverlap: 20,
		Model: "Xenova/distilroberta-base", Quantize: "auto",
	}
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "User"}); err != nil {
		t.Fatalf("seed profile: %v", err)
	}
	svc := seed.New(cat, store, users)
	if err := svc.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	profile, _ := users.Get(ctx)
	scroll, _ := profile.Config["scroll"].(map[string]any)
	if scroll["turn_grouping"] != "full_round" {
		t.Fatalf("scroll = %#v", scroll)
	}
	// 0 = auto survives materialization: the zero-valued budget leaves are
	// omitted, so the runtime reads 0 with its documented meaning.
	budget, _ := scroll["budget"].(map[string]any)
	if _, present := budget["rebuild_turns"]; present {
		t.Fatalf("zero budget leaf should stay absent: %#v", budget)
	}
	compressor, _ := profile.Config["compressor"].(map[string]any)
	if compressor["model"] != "Xenova/distilroberta-base" {
		t.Fatalf("compressor = %#v", compressor)
	}
	if compressor["keepTurns"] != float64(8) {
		t.Fatalf("compressor keepTurns = %#v", compressor["keepTurns"])
	}
	if _, ok := compressor["keep_turns"]; ok {
		t.Fatalf("compressor used the legacy snake_case key: %#v", compressor)
	}
	if _, ok := compressor["server"]; ok {
		t.Fatalf("server block must stay application config: %#v", compressor)
	}
	list, err := svc.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 14 {
		t.Fatalf("units = %d, want 14", len(list))
	}
}
