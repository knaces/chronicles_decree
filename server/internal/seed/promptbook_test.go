package seed_test

import (
	"context"
	"reflect"
	"sort"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/storage"
)

const seedPromptbookFixture = `{
  "version": "1",
  "entries": [
    {
      "id": "user_agency",
      "name": "User agency",
      "note": "Early instruction establishing user agency.",
      "text": "Never decide {{user}}'s words, thoughts, or actions.",
      "placement": "post",
      "scope": ["user"],
      "created_by": "System",
      "version": "1.0.0"
    },
    {
      "id": "image_trigger",
      "name": "Image trigger",
      "note": "Optional image instruction.",
      "text": "Include one <image> tag when visual detail helps.",
      "placement": "post",
      "scope": ["user"],
      "created_by": "System",
      "version": "1.0.0"
    }
  ]
}`

func newPBTestEnv(t *testing.T) (*testEnv, *promptbook.Manager) {
	t.Helper()
	e := setupEnv(t, seedPromptbookFixture)
	pb := promptbook.New(e.db, fixedClock, promptbook.Hooks{})
	e.m.SetPromptbook(pb)
	return e, pb
}

func pbEntries(t *testing.T, ctx context.Context, pb *promptbook.Manager) map[string]promptbook.Entry {
	t.Helper()
	list, err := pb.List(ctx)
	if err != nil {
		t.Fatalf("promptbook.List: %v", err)
	}
	out := map[string]promptbook.Entry{}
	for _, entry := range list {
		out[entry.ID] = entry
	}
	return out
}

func shippedPromptbookFingerprint(t *testing.T, ctx context.Context, pb *promptbook.Manager, in promptbook.Input) string {
	t.Helper()
	prepared, err := pb.PrepareImport(in)
	if err != nil {
		t.Fatalf("PrepareImport: %v", err)
	}
	return prepared.Fingerprint
}

func TestApplyMissingPromptbookSeeds(t *testing.T) {
	e, pb := newPBTestEnv(t)
	ctx := e.ctx
	var notifications []string
	var notifyReadErr error
	pb.SetNotifier(func(kind, id string) {
		notifications = append(notifications, kind+":"+id)
		if _, err := pb.Get(ctx, id); err != nil {
			notifyReadErr = err
		}
	})

	applied, err := e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	wantApplied := []string{
		"generation.limits.max_tokens",
		"generation.stop",
		"generation.temperature",
		"party.enabled",
		"promptbook.image_trigger",
		"promptbook.user_agency",
		"scroll.budget",
	}
	if !reflect.DeepEqual(applied, wantApplied) {
		t.Fatalf("applied = %v, want %v", applied, wantApplied)
	}
	if notifyReadErr != nil {
		t.Fatalf("promptbook notifier fired before commit: %v", notifyReadErr)
	}
	sort.Strings(notifications)
	wantNotifications := []string{"promptbook:image_trigger", "promptbook:user_agency"}
	if !reflect.DeepEqual(notifications, wantNotifications) {
		t.Fatalf("notifications = %v, want %v", notifications, wantNotifications)
	}

	entries := pbEntries(t, ctx, pb)
	if len(entries) != 2 {
		t.Fatalf("promptbook entries = %d, want 2: %#v", len(entries), entries)
	}
	ua := entries["user_agency"]
	if ua.Name != "User agency" || ua.Text != "Never decide {{user}}'s words, thoughts, or actions." ||
		ua.Placement != "post" || !reflect.DeepEqual(ua.Scope, []string{"user"}) ||
		ua.CreatedBy != "System" || ua.Version != "1.0.0" || ua.Revision != 1 {
		t.Fatalf("user_agency = %+v", ua)
	}
	it := entries["image_trigger"]
	if it.Name != "Image trigger" || it.Text != "Include one <image> tag when visual detail helps." ||
		it.Placement != "post" || !reflect.DeepEqual(it.Scope, []string{"user"}) ||
		it.CreatedBy != "System" || it.Version != "1.0.0" || it.Revision != 1 {
		t.Fatalf("image_trigger = %+v", it)
	}
	uaFP := shippedPromptbookFingerprint(t, ctx, pb, promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Never decide {{user}}'s words, thoughts, or actions.",
		Scope: []string{"user"}, CreatedBy: "System", Version: "1.0.0",
	})
	if ua.Fingerprint != uaFP {
		t.Fatalf("user_agency fingerprint = %q, want %q", ua.Fingerprint, uaFP)
	}

	provs := provMap(t, e.m, ctx)
	if len(provs) != len(wantApplied) {
		t.Fatalf("provenance len = %d, want %d", len(provs), len(wantApplied))
	}
	for id, entry := range entries {
		p, ok := provs["promptbook."+id]
		if !ok {
			t.Fatalf("missing provenance for promptbook.%s", id)
		}
		if p.Unit != "promptbook" || p.Status != "seeded" || p.SourceVersion != "1" ||
			p.LeafHash != entry.Fingerprint || p.UpdatedAt != fixedNow.UnixMilli() {
			t.Fatalf("promptbook.%s provenance = %+v", id, p)
		}
	}
	snap, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get profile: %v", err)
	}
	if _, ok := config.GetPath(snap.Values, "promptbook"); ok {
		t.Fatalf("promptbook unit leaked into profile config values: %#v", snap.Values)
	}

	// Idempotent rerun creates nothing, keeps revisions, and does not notify.
	notifications = nil
	applied, err = e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing second: %v", err)
	}
	if len(applied) != 0 {
		t.Fatalf("second applied = %v, want empty", applied)
	}
	if len(notifications) != 0 {
		t.Fatalf("idempotent ApplyMissing notified: %v", notifications)
	}
	after := pbEntries(t, ctx, pb)
	for id, entry := range after {
		if entry.Revision != 1 || entry.Fingerprint != entries[id].Fingerprint || entry.Text != entries[id].Text {
			t.Fatalf("idempotent rerun changed %s: %+v", id, entry)
		}
	}
	snap2, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get profile after second apply: %v", err)
	}
	if snap2.Revision != snap.Revision {
		t.Fatalf("promptbook apply changed profile revision: %d vs %d", snap2.Revision, snap.Revision)
	}
}

func TestApplyMissingPromptbookEditedNotOverwritten(t *testing.T) {
	e, pb := newPBTestEnv(t)
	ctx := e.ctx
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	edited, err := pb.Update(ctx, "user_agency", 1, promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Edited user agency.", Scope: []string{"user"},
	})
	if err != nil || edited.Revision != 2 {
		t.Fatalf("Update = %+v, %v", edited, err)
	}
	provs := provMap(t, e.m, ctx)
	if provs["promptbook.user_agency"].Status != "edited" {
		t.Fatalf("edited status = %q", provs["promptbook.user_agency"].Status)
	}
	if provs["promptbook.image_trigger"].Status != "seeded" {
		t.Fatalf("image_trigger status = %q", provs["promptbook.image_trigger"].Status)
	}

	var notifications []string
	pb.SetNotifier(func(kind, id string) { notifications = append(notifications, kind+":"+id) })
	applied, err := e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing after edit: %v", err)
	}
	if len(applied) != 0 {
		t.Fatalf("ApplyMissing after edit applied = %v", applied)
	}
	if len(notifications) != 0 {
		t.Fatalf("ApplyMissing after edit notified: %v", notifications)
	}
	entries := pbEntries(t, ctx, pb)
	if entries["user_agency"].Text != "Edited user agency." || entries["user_agency"].Revision != 2 ||
		entries["user_agency"].Fingerprint != edited.Fingerprint {
		t.Fatalf("ApplyMissing overwrote edited entry: %+v", entries["user_agency"])
	}
	if entries["image_trigger"].Text != "Include one <image> tag when visual detail helps." || entries["image_trigger"].Revision != 1 {
		t.Fatalf("ApplyMissing changed seeded entry: %+v", entries["image_trigger"])
	}
	provs = provMap(t, e.m, ctx)
	if provs["promptbook.user_agency"].Status != "edited" || provs["promptbook.image_trigger"].Status != "seeded" {
		t.Fatalf("provenance after edit apply = %#v %#v", provs["promptbook.user_agency"], provs["promptbook.image_trigger"])
	}
}

func TestReimportPromptbookUnitAndLeaf(t *testing.T) {
	e, pb := newPBTestEnv(t)
	ctx := e.ctx
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := pb.Update(ctx, "user_agency", 1, promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Edited UA", Scope: []string{"user"},
	}); err != nil {
		t.Fatalf("edit UA: %v", err)
	}
	if _, err := pb.Update(ctx, "image_trigger", 1, promptbook.Input{
		Name: "Image trigger", Placement: "instruction", Text: "Edited IT", Scope: []string{"user"},
	}); err != nil {
		t.Fatalf("edit IT: %v", err)
	}
	snapBefore, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get profile: %v", err)
	}

	// Unknown promptbook ids fail validation with nothing changed.
	for name, call := range map[string]struct {
		units  []string
		leaves []string
	}{
		"unknown promptbook leaf":        {leaves: []string{"promptbook.nope"}},
		"valid unit bad promptbook leaf": {units: []string{"promptbook"}, leaves: []string{"promptbook.nope"}},
		"valid leaf bad promptbook leaf": {leaves: []string{"promptbook.user_agency", "promptbook.nope"}},
	} {
		_, err := e.m.Reimport(ctx, call.units, call.leaves)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", name, err)
		}
	}
	afterBad := pbEntries(t, ctx, pb)
	if afterBad["user_agency"].Text != "Edited UA" || afterBad["image_trigger"].Text != "Edited IT" {
		t.Fatalf("invalid reimport changed entries: %#v", afterBad)
	}

	// Unit reimport restores shipped values in place, bumps revisions, and
	// does not touch profile config.
	var notifications []string
	var notifyReadErr error
	pb.SetNotifier(func(kind, id string) {
		notifications = append(notifications, kind+":"+id)
		if _, err := pb.Get(ctx, id); err != nil {
			notifyReadErr = err
		}
	})
	profileNotified := 0
	e.pc.SetNotifier(func() { profileNotified++ })
	applied, err := e.m.Reimport(ctx, []string{"promptbook"}, nil)
	if err != nil {
		t.Fatalf("Reimport promptbook unit: %v", err)
	}
	wantApplied := []string{"promptbook.image_trigger", "promptbook.user_agency"}
	if !reflect.DeepEqual(applied, wantApplied) {
		t.Fatalf("unit applied = %v, want %v", applied, wantApplied)
	}
	if notifyReadErr != nil {
		t.Fatalf("promptbook notifier fired before commit: %v", notifyReadErr)
	}
	sort.Strings(notifications)
	if !reflect.DeepEqual(notifications, []string{"promptbook:image_trigger", "promptbook:user_agency"}) {
		t.Fatalf("unit notifications = %v", notifications)
	}
	if profileNotified != 0 {
		t.Fatalf("promptbook-only reimport notified profile config: %d", profileNotified)
	}
	entries := pbEntries(t, ctx, pb)
	if ua := entries["user_agency"]; ua.Text != "Never decide {{user}}'s words, thoughts, or actions." ||
		ua.Placement != "post" || !reflect.DeepEqual(ua.Scope, []string{"user"}) || ua.Revision != 3 {
		t.Fatalf("restored user_agency = %+v", ua)
	}
	if it := entries["image_trigger"]; it.Text != "Include one <image> tag when visual detail helps." ||
		it.Placement != "post" || !reflect.DeepEqual(it.Scope, []string{"user"}) || it.Revision != 3 {
		t.Fatalf("restored image_trigger = %+v", it)
	}
	snapAfter, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get profile after reimport: %v", err)
	}
	if snapAfter.Revision != snapBefore.Revision || !reflect.DeepEqual(snapAfter.Values, snapBefore.Values) {
		t.Fatalf("promptbook reimport changed profile config: %#v vs %#v", snapAfter, snapBefore)
	}
	provs := provMap(t, e.m, ctx)
	for _, id := range []string{"image_trigger", "user_agency"} {
		p := provs["promptbook."+id]
		if p.Status != "seeded" || p.SourceVersion != "1" || p.LeafHash != entries[id].Fingerprint {
			t.Fatalf("promptbook.%s provenance after unit reimport = %+v", id, p)
		}
	}

	// Leaf reimport restores only the selected entry.
	if _, err := pb.Update(ctx, "user_agency", 3, promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Edited UA 2", Scope: []string{"user"},
	}); err != nil {
		t.Fatalf("edit UA 2: %v", err)
	}
	if _, err := pb.Update(ctx, "image_trigger", 3, promptbook.Input{
		Name: "Image trigger", Placement: "post", Text: "Edited IT 2", Scope: []string{"user"},
	}); err != nil {
		t.Fatalf("edit IT 2: %v", err)
	}
	notifications = nil
	applied, err = e.m.Reimport(ctx, nil, []string{"promptbook.user_agency"})
	if err != nil {
		t.Fatalf("Reimport promptbook leaf: %v", err)
	}
	if !reflect.DeepEqual(applied, []string{"promptbook.user_agency"}) {
		t.Fatalf("leaf applied = %v", applied)
	}
	if !reflect.DeepEqual(notifications, []string{"promptbook:user_agency"}) {
		t.Fatalf("leaf notifications = %v", notifications)
	}
	entries = pbEntries(t, ctx, pb)
	if ua := entries["user_agency"]; ua.Text != "Never decide {{user}}'s words, thoughts, or actions." || ua.Revision != 5 {
		t.Fatalf("leaf-restored user_agency = %+v", ua)
	}
	if it := entries["image_trigger"]; it.Text != "Edited IT 2" || it.Revision != 4 {
		t.Fatalf("unselected image_trigger changed: %+v", it)
	}
	provs = provMap(t, e.m, ctx)
	if provs["promptbook.user_agency"].Status != "seeded" || provs["promptbook.image_trigger"].Status != "edited" {
		t.Fatalf("provenance after leaf reimport = %#v %#v", provs["promptbook.user_agency"], provs["promptbook.image_trigger"])
	}
}

func TestReimportPromptbookNameConflictValidation(t *testing.T) {
	e, pb := newPBTestEnv(t)
	ctx := e.ctx
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	entries := pbEntries(t, ctx, pb)
	if err := pb.Delete(ctx, "user_agency", entries["user_agency"].Revision); err != nil {
		t.Fatalf("Delete seeded entry: %v", err)
	}
	custom, err := pb.Create(ctx, promptbook.Input{Name: "User agency", Placement: "post", Text: "Custom agency."})
	if err != nil || custom.ID == "user_agency" {
		t.Fatalf("Create custom = %+v, %v", custom, err)
	}
	provs := provMap(t, e.m, ctx)
	if provs["promptbook.user_agency"].Status != "missing" {
		t.Fatalf("deleted seed status = %q, want missing", provs["promptbook.user_agency"].Status)
	}
	snapBefore, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get profile: %v", err)
	}

	// Reimport rejects the collision typed and changes nothing.
	for _, leaves := range [][]string{nil, {"promptbook.user_agency"}} {
		_, err = e.m.Reimport(ctx, []string{"promptbook"}, leaves)
		typed, ok := apperr.From(err)
		if !ok || typed.Code != apperr.CodeValidation || typed.Message != "promptbook seed name conflict" {
			t.Fatalf("conflict reimport err = %v", err)
		}
		if typed.Details["detail"] != "promptbook.user_agency" {
			t.Fatalf("conflict detail = %#v", typed.Details)
		}
	}
	entries = pbEntries(t, ctx, pb)
	if _, exists := entries["user_agency"]; exists {
		t.Fatalf("conflict reimport created user_agency: %#v", entries)
	}
	if entries[custom.ID].Text != "Custom agency." {
		t.Fatalf("conflict reimport changed custom entry: %#v", entries[custom.ID])
	}
	if entries["image_trigger"].Text != "Include one <image> tag when visual detail helps." {
		t.Fatalf("conflict reimport changed image_trigger: %#v", entries["image_trigger"])
	}
	snapAfter, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get profile after conflict: %v", err)
	}
	if snapAfter.Revision != snapBefore.Revision || !reflect.DeepEqual(snapAfter.Values, snapBefore.Values) {
		t.Fatalf("conflict reimport changed profile config: %#v vs %#v", snapAfter, snapBefore)
	}

	// ApplyMissing skips the conflicting seed without error and keeps missing.
	applied, err := e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing with name collision: %v", err)
	}
	if len(applied) != 0 {
		t.Fatalf("ApplyMissing with name collision applied = %v", applied)
	}
	if _, err := pb.Get(ctx, "user_agency"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ApplyMissing created colliding seed: %v", err)
	}
	entries = pbEntries(t, ctx, pb)
	if entries[custom.ID].Text != "Custom agency." {
		t.Fatalf("ApplyMissing changed custom entry: %#v", entries[custom.ID])
	}
	provs = provMap(t, e.m, ctx)
	if provs["promptbook.user_agency"].Status != "missing" {
		t.Fatalf("name conflict provenance = %q, want missing", provs["promptbook.user_agency"].Status)
	}
}

func TestResetProfilePromptbook(t *testing.T) {
	e, pb := newPBTestEnv(t)
	ctx := e.ctx
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if _, err := pb.Update(ctx, "user_agency", 1, promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Edited before reset.", Scope: []string{"user"},
	}); err != nil {
		t.Fatalf("edit UA: %v", err)
	}
	if _, err := pb.Create(ctx, promptbook.Input{Name: "Custom PB", Placement: "post", Text: "Custom."}); err != nil {
		t.Fatalf("create custom: %v", err)
	}
	e.m.RegisterResetHook("libraries", func(ctx context.Context, tx storage.Tx, _ seed.ResetOptions) error {
		return pb.ResetTx(ctx, tx)
	})
	if err := e.m.ResetProfile(ctx, seed.ResetOptions{DropSecrets: true}); err != nil {
		t.Fatalf("ResetProfile: %v", err)
	}
	entries := pbEntries(t, ctx, pb)
	if len(entries) != 2 {
		t.Fatalf("entries after reset = %d, want 2: %#v", len(entries), entries)
	}
	for _, entry := range entries {
		if entry.Name == "Custom PB" {
			t.Fatalf("custom promptbook entry survived reset")
		}
		if entry.Revision != 1 {
			t.Fatalf("%s revision after reset = %d, want 1", entry.ID, entry.Revision)
		}
	}
	if entries["user_agency"].Text != "Never decide {{user}}'s words, thoughts, or actions." {
		t.Fatalf("user_agency not reseeded: %+v", entries["user_agency"])
	}
	if entries["image_trigger"].Text != "Include one <image> tag when visual detail helps." {
		t.Fatalf("image_trigger not reseeded: %+v", entries["image_trigger"])
	}
	provs := provMap(t, e.m, ctx)
	if len(provs) != 7 {
		t.Fatalf("provenance len after reset = %d, want 7", len(provs))
	}
	for path, p := range provs {
		if p.Status != "seeded" {
			t.Fatalf("%s status after reset = %q", path, p.Status)
		}
	}
}

func TestPromptbookSeedNoOpWithoutManagerOrDefine(t *testing.T) {
	ctx := context.Background()

	// Define present but no promptbook manager wired: config seeding only.
	e := setupEnv(t, seedPromptbookFixture)
	applied, err := e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing without manager: %v", err)
	}
	wantConfig := []string{
		"generation.limits.max_tokens",
		"generation.stop",
		"generation.temperature",
		"party.enabled",
		"scroll.budget",
	}
	if !reflect.DeepEqual(applied, wantConfig) {
		t.Fatalf("applied without manager = %v, want %v", applied, wantConfig)
	}
	provs := provMap(t, e.m, ctx)
	if len(provs) != len(wantConfig) {
		t.Fatalf("provenance without manager len = %d", len(provs))
	}
	if _, err := e.m.Reimport(ctx, []string{"promptbook"}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Reimport without manager err = %v, want validation", err)
	}
	if _, err := e.m.Reimport(ctx, nil, []string{"promptbook.user_agency"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Reimport leaf without manager err = %v, want validation", err)
	}

	// Manager wired but no shipped define: no promptbook entries or provenance.
	e2 := setup(t)
	pb := promptbook.New(e2.db, fixedClock, promptbook.Hooks{})
	e2.m.SetPromptbook(pb)
	applied, err = e2.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing without define: %v", err)
	}
	if !reflect.DeepEqual(applied, wantConfig) {
		t.Fatalf("applied without define = %v, want %v", applied, wantConfig)
	}
	entries := pbEntries(t, ctx, pb)
	if len(entries) != 0 {
		t.Fatalf("entries without define = %#v", entries)
	}
	provs = provMap(t, e2.m, ctx)
	if len(provs) != len(wantConfig) {
		t.Fatalf("provenance without define len = %d", len(provs))
	}
	if _, ok := provs["promptbook.user_agency"]; ok {
		t.Fatalf("promptbook provenance without define: %#v", provs["promptbook.user_agency"])
	}
	if _, err := e2.m.Reimport(ctx, []string{"promptbook"}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Reimport without define err = %v, want validation", err)
	}
}
