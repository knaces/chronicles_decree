package seed_test

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/storage"
)

var fixedNow = time.UnixMilli(1700000000000)

func fixedClock() time.Time { return fixedNow }

const seedAppFixture = `{
  "id": "app", "version": "1", "scope": "application",
  "schema": {
    "type": "object", "additionalProperties": false,
    "properties": {
      "server": {"type": "object", "additionalProperties": false, "properties": {"listen": {"type": "string"}}}
    }
  },
  "values": {"server": {"listen": "127.0.0.1:1"}}
}`

const seedProfileFixture = `{
  "id": "profile", "version": "1", "scope": "profile",
  "schema": {
    "type": "object", "additionalProperties": false,
    "properties": {
      "generation": {
        "type": "object", "additionalProperties": false,
        "properties": {
          "temperature": {"type": "number", "minimum": 0, "maximum": 2},
          "limits": {
            "type": "object", "additionalProperties": false,
            "properties": {"max_tokens": {"type": "integer", "minimum": 1}}
          },
          "stop": {"type": "array", "items": {"type": "string"}}
        }
      },
      "party": {
        "type": "object", "additionalProperties": false,
        "properties": {"enabled": {"type": "boolean"}}
      }
    }
  },
  "values": {
    "generation": {"temperature": 0.7, "limits": {"max_tokens": 800}, "stop": ["\n"]},
    "party": {"enabled": true}
  }
}`

const seedScrollFixture = `{
  "id": "scroll", "version": "1", "scope": "profile",
  "schema": {
    "type": "object", "additionalProperties": false,
    "properties": {
      "scroll": {
        "type": "object", "additionalProperties": false,
        "properties": {"budget": {"type": "integer", "minimum": 1}}
      }
    }
  },
  "values": {"scroll": {"budget": 100}}
}`

const seedCacheFixture = `{
  "id": "cache", "version": "1", "scope": "reference",
  "schema": {
    "type": "object", "additionalProperties": false,
    "properties": {
      "profiles": {
        "type": "array",
        "items": {
          "type": "object", "additionalProperties": false,
          "properties": {
            "id": {"type": "string"},
            "mechanism": {"type": "string", "enum": ["none", "auto-prefix"]}
          }
        }
      },
      "fallback": {"type": "string"}
    }
  },
  "values": {"profiles": [{"id": "generic", "mechanism": "none"}], "fallback": "generic"}
}`

type testEnv struct {
	db  *storage.DB
	pc  *config.ProfileConfig
	m   *seed.Manager
	d   *defaults.Manager
	ctx context.Context
}

func setup(t *testing.T) *testEnv {
	t.Helper()
	return setupEnv(t, "")
}

func setupEnv(t *testing.T, promptbookDefine string) *testEnv {
	t.Helper()
	if promptbookDefine == "" {
		return setupEnvWith(t, nil)
	}
	return setupEnvWith(t, map[string]string{"promptbook.jsonc": promptbookDefine})
}

// setupEnvWith builds the environment over files in defines/, by name.
func setupEnvWith(t *testing.T, defines map[string]string) *testEnv {
	t.Helper()
	dir := t.TempDir()
	cfgDir := filepath.Join(dir, "configs")
	if err := os.MkdirAll(cfgDir, 0o755); err != nil {
		t.Fatalf("mkdir defaults: %v", err)
	}
	for name, content := range map[string]string{
		"app.jsonc":     seedAppFixture,
		"profile.jsonc": seedProfileFixture,
		"scroll.jsonc":  seedScrollFixture,
		"cache.jsonc":   seedCacheFixture,
	} {
		if err := os.WriteFile(filepath.Join(cfgDir, name), []byte(content), 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}
	definesDir := filepath.Join(dir, "defines")
	for name, content := range defines {
		if err := os.MkdirAll(definesDir, 0o755); err != nil {
			t.Fatalf("mkdir defines: %v", err)
		}
		if err := os.WriteFile(filepath.Join(definesDir, name), []byte(content), 0o644); err != nil {
			t.Fatalf("write define %s: %v", name, err)
		}
	}
	return setupEnvFrom(t, dir)
}

func setupEnvFrom(t *testing.T, dir string) *testEnv {
	t.Helper()
	ctx := context.Background()
	d, err := defaults.Load(dir)
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	db, err := storage.Open(ctx, filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	profileCat, ok := d.Catalog("profile")
	if !ok {
		t.Fatal("profile catalog missing")
	}
	scrollCat, ok := d.Catalog("scroll")
	if !ok {
		t.Fatal("scroll catalog missing")
	}
	props := map[string]defaults.Schema{}
	for k, v := range profileCat.Schema.Properties {
		props[k] = v
	}
	for k, v := range scrollCat.Schema.Properties {
		props[k] = v
	}
	combined := defaults.Schema{Type: "object", Properties: props}
	pc := config.NewProfileConfig(db, fixedClock, combined)
	m := seed.New(db, pc, d, fixedClock)
	return &testEnv{db: db, pc: pc, m: m, d: d, ctx: ctx}
}

func provMap(t *testing.T, m *seed.Manager, ctx context.Context) map[string]seed.Provenance {
	t.Helper()
	list, err := m.Provenance(ctx)
	if err != nil {
		t.Fatalf("Provenance: %v", err)
	}
	out := map[string]seed.Provenance{}
	for _, p := range list {
		out[p.Path] = p
	}
	return out
}

func TestApplyMissingIdempotentAndProvenance(t *testing.T) {
	e := setup(t)
	ctx := e.ctx

	start, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if start.Revision != 0 || len(start.Values) != 0 {
		t.Fatalf("initial snapshot = %#v", start)
	}

	applied, err := e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	wantApplied := []string{
		"generation.limits.max_tokens",
		"generation.stop",
		"generation.temperature",
		"party.enabled",
		"scroll.budget",
	}
	if !reflect.DeepEqual(applied, wantApplied) {
		t.Fatalf("applied = %v, want %v", applied, wantApplied)
	}
	snap, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after apply: %v", err)
	}
	if snap.Revision != 3 {
		t.Fatalf("revision after 3 unit writes = %d, want 3", snap.Revision)
	}
	wantValues := map[string]any{
		"generation": map[string]any{
			"temperature": 0.7,
			"limits":      map[string]any{"max_tokens": float64(800)},
			"stop":        []any{"\n"},
		},
		"party":  map[string]any{"enabled": true},
		"scroll": map[string]any{"budget": float64(100)},
	}
	if !reflect.DeepEqual(snap.Values, wantValues) {
		t.Fatalf("values = %#v, want %#v", snap.Values, wantValues)
	}

	provs := provMap(t, e.m, ctx)
	if len(provs) != len(wantApplied) {
		t.Fatalf("provenance len = %d, want %d", len(provs), len(wantApplied))
	}
	for path, p := range provs {
		if p.Status != "seeded" {
			t.Fatalf("%s status = %q, want seeded", path, p.Status)
		}
		if p.SourceVersion != "1" {
			t.Fatalf("%s source version = %q", path, p.SourceVersion)
		}
		if p.UpdatedAt != fixedNow.UnixMilli() {
			t.Fatalf("%s updated_at = %d", path, p.UpdatedAt)
		}
		if p.LeafHash == "" {
			t.Fatalf("%s empty leaf hash", path)
		}
	}
	if provs["generation.temperature"].LeafHash != defaults.LeafHash(float64(0.7)) {
		t.Fatalf("temperature leaf hash mismatch: %#v", provs["generation.temperature"])
	}

	// Idempotent: second call writes nothing and keeps revision.
	applied, err = e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing second: %v", err)
	}
	if len(applied) != 0 {
		t.Fatalf("second applied = %v, want empty", applied)
	}
	snap2, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after second apply: %v", err)
	}
	if snap2.Revision != snap.Revision || !reflect.DeepEqual(snap2.Values, snap.Values) {
		t.Fatalf("second apply changed state: %#v", snap2)
	}

	// Edit one leaf; ApplyMissing must not overwrite it and provenance marks edited.
	snap, err = e.pc.Patch(ctx, snap2.Revision, map[string]any{"generation.temperature": 1.3}, nil)
	if err != nil {
		t.Fatalf("Patch edit: %v", err)
	}
	provs = provMap(t, e.m, ctx)
	if provs["generation.temperature"].Status != "edited" {
		t.Fatalf("edited status = %q", provs["generation.temperature"].Status)
	}
	if provs["scroll.budget"].Status != "seeded" {
		t.Fatalf("scroll status = %q", provs["scroll.budget"].Status)
	}
	applied, err = e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing after edit: %v", err)
	}
	if len(applied) != 0 {
		t.Fatalf("ApplyMissing after edit applied = %v", applied)
	}
	afterEdit, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after edit apply: %v", err)
	}
	if got, _ := config.GetPath(afterEdit.Values, "generation.temperature"); got != float64(1.3) {
		t.Fatalf("edited temperature overwritten: %v", got)
	}
	if afterEdit.Revision != snap.Revision {
		t.Fatalf("ApplyMissing after edit bumped revision: %d vs %d", afterEdit.Revision, snap.Revision)
	}

	// Clear one leaf; provenance marks missing; ApplyMissing restores only that leaf.
	cleared, err := e.pc.Patch(ctx, afterEdit.Revision, nil, []string{"generation.limits.max_tokens"})
	if err != nil {
		t.Fatalf("Patch clear: %v", err)
	}
	if _, ok := config.GetPath(cleared.Values, "generation.limits.max_tokens"); ok {
		t.Fatalf("clear left leaf: %#v", cleared.Values)
	}
	provs = provMap(t, e.m, ctx)
	if provs["generation.limits.max_tokens"].Status != "missing" {
		t.Fatalf("missing status = %q", provs["generation.limits.max_tokens"].Status)
	}
	applied, err = e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing restore: %v", err)
	}
	if !reflect.DeepEqual(applied, []string{"generation.limits.max_tokens"}) {
		t.Fatalf("restore applied = %v", applied)
	}
	restored, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get restored: %v", err)
	}
	if got, ok := config.GetPath(restored.Values, "generation.limits.max_tokens"); !ok || got != float64(800) {
		t.Fatalf("restored max_tokens = %v, %v", got, ok)
	}
	if got, _ := config.GetPath(restored.Values, "generation.temperature"); got != float64(1.3) {
		t.Fatalf("edited temperature lost on restore: %v", got)
	}
	provs = provMap(t, e.m, ctx)
	if provs["generation.limits.max_tokens"].Status != "seeded" {
		t.Fatalf("restored status = %q", provs["generation.limits.max_tokens"].Status)
	}
}

func TestSkipMarker(t *testing.T) {
	e := setup(t)
	ctx := e.ctx
	hash := e.m.CatalogHash()
	if len(hash) != 64 {
		t.Fatalf("CatalogHash len = %d (%q)", len(hash), hash)
	}
	skipped, err := e.m.Skipped(ctx, hash)
	if err != nil || skipped {
		t.Fatalf("Skipped initial = %v, %v", skipped, err)
	}
	if err := e.m.Skip(ctx, "deadbeef"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Skip wrong hash err = %v", err)
	}
	skipped, err = e.m.Skipped(ctx, "deadbeef")
	if err != nil || skipped {
		t.Fatalf("Skipped invalid = %v, %v", skipped, err)
	}
	if err := e.m.Skip(ctx, hash); err != nil {
		t.Fatalf("Skip: %v", err)
	}
	skipped, err = e.m.Skipped(ctx, hash)
	if err != nil || !skipped {
		t.Fatalf("Skipped after skip = %v, %v", skipped, err)
	}
	skipped, err = e.m.Skipped(ctx, "other")
	if err != nil || skipped {
		t.Fatalf("Skipped other = %v, %v", skipped, err)
	}
	var skippedAt int64
	err = e.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT skipped_at FROM seed_marker WHERE catalog_hash = ?`, hash).Scan(&skippedAt)
	})
	if err != nil {
		t.Fatalf("read marker: %v", err)
	}
	if skippedAt != fixedNow.UnixMilli() {
		t.Fatalf("skipped_at = %d, want %d", skippedAt, fixedNow.UnixMilli())
	}
}

func TestReimportValidationAndSubtreeReset(t *testing.T) {
	e := setup(t)
	ctx := e.ctx
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	snap, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}

	// Simulate an edited profile containing profile-only keys under a unit.
	edited := config.Merge(snap.Values, map[string]any{
		"generation": map[string]any{
			"temperature": 1.5,
			"legacy":      "old-key",
			"limits":      map[string]any{"extra": true},
		},
		"scroll": map[string]any{"budget": 42},
	})
	snap, err = saveProfile(e, snap.Revision, edited)
	if err != nil {
		t.Fatalf("save edited profile: %v", err)
	}
	provs := provMap(t, e.m, ctx)
	if provs["generation.temperature"].Status != "edited" || provs["scroll.budget"].Status != "edited" {
		t.Fatalf("edited provenance = %#v %#v", provs["generation.temperature"], provs["scroll.budget"])
	}

	// Unknown ids (including mixed valid+unknown) fail validation with nothing changed.
	for name, call := range map[string]struct {
		units  []string
		leaves []string
	}{
		"unknown unit":        {units: []string{"nope"}},
		"unknown leaf":        {leaves: []string{"generation.nope"}},
		"valid unit bad leaf": {units: []string{"generation"}, leaves: []string{"bogus.leaf"}},
	} {
		_, err := e.m.Reimport(ctx, call.units, call.leaves)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", name, err)
		}
	}
	afterBad, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after bad reimport: %v", err)
	}
	if afterBad.Revision != snap.Revision || !reflect.DeepEqual(afterBad.Values, snap.Values) {
		t.Fatalf("invalid reimport changed state: %#v", afterBad)
	}

	// Unit reset restores shipped leaves and drops profile-only keys at every depth.
	applied, err := e.m.Reimport(ctx, []string{"generation"}, nil)
	if err != nil {
		t.Fatalf("Reimport generation: %v", err)
	}
	wantApplied := []string{
		"generation.limits.max_tokens",
		"generation.stop",
		"generation.temperature",
	}
	if !reflect.DeepEqual(applied, wantApplied) {
		t.Fatalf("unit reimport applied = %v, want %v", applied, wantApplied)
	}
	afterUnit, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after unit reimport: %v", err)
	}
	if got, _ := config.GetPath(afterUnit.Values, "generation.temperature"); got != float64(0.7) {
		t.Fatalf("temperature not reset: %v", got)
	}
	if got, ok := config.GetPath(afterUnit.Values, "generation.limits.max_tokens"); !ok || got != float64(800) {
		t.Fatalf("max_tokens = %v, %v", got, ok)
	}
	if got, ok := config.GetPath(afterUnit.Values, "generation.stop"); !ok || !reflect.DeepEqual(got, []any{"\n"}) {
		t.Fatalf("stop = %v, %v", got, ok)
	}
	if _, ok := config.GetPath(afterUnit.Values, "generation.legacy"); ok {
		t.Fatalf("profile-only legacy key survived subtree reset: %#v", afterUnit.Values)
	}
	if _, ok := config.GetPath(afterUnit.Values, "generation.limits.extra"); ok {
		t.Fatalf("profile-only nested key survived subtree reset: %#v", afterUnit.Values)
	}
	if got, _ := config.GetPath(afterUnit.Values, "scroll.budget"); got != float64(42) {
		t.Fatalf("unselected scroll.budget changed: %v", got)
	}
	if got, _ := config.GetPath(afterUnit.Values, "party.enabled"); got != true {
		t.Fatalf("unselected party.enabled changed: %v", got)
	}
	provs = provMap(t, e.m, ctx)
	for _, path := range wantApplied {
		if provs[path].Status != "seeded" {
			t.Fatalf("%s status after unit reimport = %q", path, provs[path].Status)
		}
	}
	if provs["scroll.budget"].Status != "edited" {
		t.Fatalf("scroll.budget status after unit reimport = %q", provs["scroll.budget"].Status)
	}

	// Leaf reimport resets only the selected leaf; other edits stay.
	partyEdited := config.Merge(afterUnit.Values, map[string]any{
		"party": map[string]any{"enabled": false},
	})
	afterParty, err := saveProfile(e, afterUnit.Revision, partyEdited)
	if err != nil {
		t.Fatalf("edit party: %v", err)
	}
	applied, err = e.m.Reimport(ctx, nil, []string{"scroll.budget"})
	if err != nil {
		t.Fatalf("Reimport leaf: %v", err)
	}
	if !reflect.DeepEqual(applied, []string{"scroll.budget"}) {
		t.Fatalf("leaf reimport applied = %v", applied)
	}
	afterLeaf, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after leaf reimport: %v", err)
	}
	if got, _ := config.GetPath(afterLeaf.Values, "scroll.budget"); got != float64(100) {
		t.Fatalf("scroll.budget not reset: %v", got)
	}
	if got, _ := config.GetPath(afterLeaf.Values, "party.enabled"); got != false {
		t.Fatalf("unselected party.enabled changed: %v", got)
	}
	if afterLeaf.Revision != afterParty.Revision+1 {
		t.Fatalf("leaf reimport revision = %d, want %d", afterLeaf.Revision, afterParty.Revision+1)
	}
	provs = provMap(t, e.m, ctx)
	if provs["scroll.budget"].Status != "seeded" {
		t.Fatalf("scroll.budget status after leaf reimport = %q", provs["scroll.budget"].Status)
	}
	if provs["party.enabled"].Status != "edited" {
		t.Fatalf("party.enabled status after leaf reimport = %q", provs["party.enabled"].Status)
	}
}

func saveProfile(e *testEnv, expectedRevision int64, values map[string]any) (config.ConfigSnapshot, error) {
	var out config.ConfigSnapshot
	err := e.db.Write(e.ctx, func(tx storage.Tx) error {
		s, err := e.pc.SaveTx(e.ctx, tx, expectedRevision, values)
		if err != nil {
			return err
		}
		out = s
		return nil
	})
	return out, err
}

func TestResetProfile(t *testing.T) {
	e := setup(t)
	ctx := e.ctx
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	snap, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if _, err := e.pc.Patch(ctx, snap.Revision, map[string]any{"generation.temperature": 1.9}, nil); err != nil {
		t.Fatalf("Patch edit: %v", err)
	}
	hash := e.m.CatalogHash()
	if err := e.m.Skip(ctx, hash); err != nil {
		t.Fatalf("Skip: %v", err)
	}

	if err := e.m.ResetProfile(ctx, seed.ResetOptions{DropSecrets: true}); err != nil {
		t.Fatalf("ResetProfile: %v", err)
	}
	after, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after reset: %v", err)
	}
	if after.Revision == 0 {
		t.Fatalf("reset left profile config empty")
	}
	if got, _ := config.GetPath(after.Values, "generation.temperature"); got != float64(0.7) {
		t.Fatalf("reset did not restore shipped temperature: %v", got)
	}
	if got, _ := config.GetPath(after.Values, "scroll.budget"); got != float64(100) {
		t.Fatalf("reset did not reseed scroll.budget: %v", got)
	}
	if got, _ := config.GetPath(after.Values, "party.enabled"); got != true {
		t.Fatalf("reset did not reseed party.enabled: %v", got)
	}
	provs := provMap(t, e.m, ctx)
	if len(provs) != 5 {
		t.Fatalf("provenance len after reset = %d, want 5", len(provs))
	}
	for path, p := range provs {
		if p.Status != "seeded" {
			t.Fatalf("%s status after reset = %q", path, p.Status)
		}
	}
	skipped, err := e.m.Skipped(ctx, hash)
	if err != nil || skipped {
		t.Fatalf("skip marker survived reset: %v, %v", skipped, err)
	}

	// Second reset with opposite keep flags is accepted and leaves seeded state.
	if err := e.m.ResetProfile(ctx, seed.ResetOptions{DropConnections: true}); err != nil {
		t.Fatalf("ResetProfile drop connections: %v", err)
	}
	after2, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after second reset: %v", err)
	}
	if got, _ := config.GetPath(after2.Values, "generation.temperature"); got != float64(0.7) {
		t.Fatalf("second reset temperature = %v", got)
	}
}
