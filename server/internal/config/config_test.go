package config_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/storage"
)

var fixedNow = time.UnixMilli(1700000000000)

func fixedClock() time.Time { return fixedNow }

func fp(v float64) *float64 { return &v }

func openDB(t *testing.T, tier storage.Tier) *storage.DB {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), string(tier)+".db"), tier)
	if err != nil {
		t.Fatalf("storage.Open(%s): %v", tier, err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func profileSchema() defaults.Schema {
	return defaults.Schema{
		Type: "object",
		Properties: map[string]defaults.Schema{
			"generation": {
				Type: "object",
				Properties: map[string]defaults.Schema{
					"temperature": {Type: "number", Minimum: fp(0), Maximum: fp(2)},
					"api_slots":   {Type: "integer", Minimum: fp(1)},
					"tags":        {Type: "array", Items: &defaults.Schema{Type: "string"}},
				},
			},
			"scroll": {
				Type: "object",
				Properties: map[string]defaults.Schema{
					"budget": {Type: "integer", Minimum: fp(1)},
				},
			},
		},
	}
}

func appSchema() defaults.Schema {
	return defaults.Schema{
		Type: "object",
		Properties: map[string]defaults.Schema{
			"server": {
				Type: "object",
				Properties: map[string]defaults.Schema{
					"listen": {Type: "string"},
				},
			},
			"auth": {
				Type: "object",
				Properties: map[string]defaults.Schema{
					"throttle": {
						Type: "object",
						Properties: map[string]defaults.Schema{
							"max_attempts":   {Type: "integer", Minimum: fp(1)},
							"window_seconds": {Type: "integer", Minimum: fp(1)},
						},
					},
				},
			},
		},
	}
}

func TestMergeSemantics(t *testing.T) {
	base := map[string]any{
		"a":   map[string]any{"x": 1, "y": 2},
		"b":   map[string]any{"keep": true},
		"arr": []any{1, 2},
		"s":   "old",
		"del": "gone",
	}
	patch := map[string]any{
		"a":   map[string]any{"y": 20, "z": 30, "x": nil},
		"arr": []any{9},
		"s":   "new",
		"del": nil,
		"new": map[string]any{"nested": []any{1}},
	}
	got := config.Merge(base, patch)
	want := map[string]any{
		"a":   map[string]any{"y": 20, "z": 30},
		"b":   map[string]any{"keep": true},
		"arr": []any{9},
		"s":   "new",
		"new": map[string]any{"nested": []any{1}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Merge = %#v, want %#v", got, want)
	}
	// Mutating the result must not alias base or patch.
	got["a"].(map[string]any)["y"] = 999
	got["arr"].([]any)[0] = 777
	got["new"].(map[string]any)["nested"].([]any)[0] = 555
	if base["a"].(map[string]any)["y"] != 2 || base["arr"].([]any)[0] != 1 {
		t.Fatalf("base aliased: %#v", base)
	}
	if patch["a"].(map[string]any)["y"] != 20 || patch["new"].(map[string]any)["nested"].([]any)[0] != 1 {
		t.Fatalf("patch aliased: %#v", patch)
	}
}

func TestApplyClearAndPaths(t *testing.T) {
	base := map[string]any{
		"a": map[string]any{"x": 1, "y": map[string]any{"z": 2}},
		"b": 3,
	}
	cleared := config.ApplyClear(base, []string{"a.y.z", "b", "missing.path"})
	want := map[string]any{"a": map[string]any{"x": 1, "y": map[string]any{}}}
	if !reflect.DeepEqual(cleared, want) {
		t.Fatalf("ApplyClear = %#v, want %#v", cleared, want)
	}
	if base["b"] != 3 {
		t.Fatalf("ApplyClear mutated base: %#v", base)
	}

	v, ok := config.GetPath(base, "a.y.z")
	if !ok || v != 2 {
		t.Fatalf("GetPath = %v, %v", v, ok)
	}
	if _, ok := config.GetPath(base, "a.nope"); ok {
		t.Fatal("GetPath unexpected hit")
	}

	set, err := config.SetPath(base, "a.y.w", []any{1})
	if err != nil {
		t.Fatalf("SetPath: %v", err)
	}
	if v, ok := config.GetPath(set, "a.y.w"); !ok || !reflect.DeepEqual(v, []any{1}) {
		t.Fatalf("SetPath result = %v, %v", v, ok)
	}
	if _, ok := config.GetPath(base, "a.y.w"); ok {
		t.Fatal("SetPath aliased base")
	}
	if _, err := config.SetPath(base, "b.c", 1); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("SetPath through scalar err = %v", err)
	}

	del, existed := config.DeletePath(base, "a.y.z")
	if !existed {
		t.Fatal("DeletePath existed = false")
	}
	if _, ok := config.GetPath(del, "a.y.z"); ok {
		t.Fatal("DeletePath left value")
	}
	if _, ok := config.GetPath(base, "a.y.z"); !ok {
		t.Fatal("DeletePath mutated base")
	}
	if _, existed := config.DeletePath(base, "a.y.none"); existed {
		t.Fatal("DeletePath missing existed = true")
	}
}

func TestExpandPatch(t *testing.T) {
	expanded, err := config.ExpandPatch(map[string]any{
		"generation.temperature": 0.5,
		"generation.api_slots":   2,
		"party":                  map[string]any{"a.b": map[string]any{"c": 1}},
		"gone":                   nil,
	})
	if err != nil {
		t.Fatalf("ExpandPatch: %v", err)
	}
	want := map[string]any{
		"generation": map[string]any{"temperature": 0.5, "api_slots": 2},
		"party":      map[string]any{"a": map[string]any{"b": map[string]any{"c": 1}}},
		"gone":       nil,
	}
	if !reflect.DeepEqual(expanded, want) {
		t.Fatalf("ExpandPatch = %#v, want %#v", expanded, want)
	}
	for _, bad := range []map[string]any{
		{"a": 1, "a.b": 2},
		{"a.b": 1, "a": map[string]any{"b": 2}},
		{"a..b": 1},
		{"": 1},
	} {
		if _, err := config.ExpandPatch(bad); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("ExpandPatch(%#v) err = %v, want validation", bad, err)
		}
	}
}

func TestProfileConfigLoadSaveCASAndPatch(t *testing.T) {
	ctx := context.Background()
	db := openDB(t, storage.Profile)
	pc := config.NewProfileConfig(db, fixedClock, profileSchema())

	snap, err := pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if snap.Revision != 0 || snap.UpdatedAt != 0 || len(snap.Values) != 0 || snap.Values == nil {
		t.Fatalf("absent snapshot = %#v", snap)
	}

	// SaveTx expected 0 creates revision 1.
	err = db.Write(ctx, func(tx storage.Tx) error {
		s, err := pc.SaveTx(ctx, tx, 0, map[string]any{"generation": map[string]any{"api_slots": 2}})
		if err != nil {
			return err
		}
		if s.Revision != 1 || s.UpdatedAt != fixedNow.UnixMilli() {
			t.Fatalf("SaveTx create snapshot = %#v", s)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("SaveTx create: %v", err)
	}
	// SaveTx expected 0 when a row exists conflicts with current snapshot.
	err = db.Write(ctx, func(tx storage.Tx) error {
		_, err := pc.SaveTx(ctx, tx, 0, map[string]any{})
		return err
	})
	if e, ok := apperr.From(err); !ok || e.Code != apperr.CodeConflict {
		t.Fatalf("SaveTx duplicate create err = %v", err)
	} else if cur, ok := e.Details["current"].(config.ConfigSnapshot); !ok || cur.Revision != 1 {
		t.Fatalf("conflict current = %#v", e.Details["current"])
	}

	// Patch with dotted + nested patch, arrays replace, clear wins.
	patch := map[string]any{
		"generation.temperature": 0.7,
		"generation":             map[string]any{"tags": []any{"a", "b"}},
		"generation.api_slots":   3,
	}
	snap, err = pc.Patch(ctx, 1, patch, []string{"generation.api_slots"})
	if err != nil {
		t.Fatalf("Patch: %v", err)
	}
	if snap.Revision != 2 || snap.UpdatedAt != fixedNow.UnixMilli() {
		t.Fatalf("Patch snapshot meta = %#v", snap)
	}
	wantVals := map[string]any{
		"generation": map[string]any{
			"temperature": float64(0.7),
			"tags":        []any{"a", "b"},
		},
	}
	if !reflect.DeepEqual(snap.Values, wantVals) {
		t.Fatalf("Patch values = %#v, want %#v", snap.Values, wantVals)
	}

	// Clear wins over same-path value.
	snap, err = pc.Patch(ctx, 2, map[string]any{"generation.api_slots": 9}, []string{"generation.api_slots"})
	if err != nil {
		t.Fatalf("Patch clear wins: %v", err)
	}
	if _, ok := config.GetPath(snap.Values, "generation.api_slots"); ok {
		t.Fatalf("clear did not win: %#v", snap.Values)
	}

	// Stale revision conflicts and returns current snapshot.
	_, err = pc.Patch(ctx, 2, map[string]any{"generation.temperature": 1.2}, nil)
	e, ok := apperr.From(err)
	if !ok || e.Code != apperr.CodeConflict {
		t.Fatalf("stale Patch err = %v", err)
	}
	cur, ok := e.Details["current"].(config.ConfigSnapshot)
	if !ok || cur.Revision != 3 {
		t.Fatalf("conflict current = %#v", e.Details["current"])
	}

	// Validation failures leave state untouched.
	for name, tc := range map[string]struct {
		patch map[string]any
		clear []string
	}{
		"unknown key":     {patch: map[string]any{"generation.unknown": 1}},
		"wrong type":      {patch: map[string]any{"generation.temperature": "hot"}},
		"unknown clear":   {clear: []string{"generation.nope"}},
		"out of range":    {patch: map[string]any{"generation.temperature": 9.0}},
		"conflicting key": {patch: map[string]any{"generation": 1, "generation.temperature": 0.5}},
	} {
		_, err := pc.Patch(ctx, 3, tc.patch, tc.clear)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", name, err)
		}
	}
	after, err := pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get after failures: %v", err)
	}
	if after.Revision != 3 || !reflect.DeepEqual(after.Values, snap.Values) {
		t.Fatalf("state changed after validation failures: %#v", after)
	}
}

func TestSystemConfigPatchRevisionConflictAndValidation(t *testing.T) {
	ctx := context.Background()
	db := openDB(t, storage.System)
	sc := config.NewSystemConfig(db, fixedClock, appSchema())

	vals, err := sc.GetAll(ctx)
	if err != nil {
		t.Fatalf("GetAll empty: %v", err)
	}
	if len(vals) != 0 || vals == nil {
		t.Fatalf("empty GetAll = %#v", vals)
	}
	rev, err := sc.Revision(ctx)
	if err != nil || rev != 0 {
		t.Fatalf("Revision empty = %d, %v", rev, err)
	}

	snap, err := sc.Patch(ctx, 0, map[string]any{
		"server.listen": ":9090",
		"auth": map[string]any{
			"throttle": map[string]any{"max_attempts": 3, "window_seconds": 60},
		},
	}, nil)
	if err != nil {
		t.Fatalf("Patch create: %v", err)
	}
	if snap.Revision != 1 || snap.UpdatedAt != fixedNow.UnixMilli() {
		t.Fatalf("create snapshot meta = %#v", snap)
	}
	wantTree := map[string]any{
		"server": map[string]any{"listen": ":9090"},
		"auth": map[string]any{
			"throttle": map[string]any{"max_attempts": float64(3), "window_seconds": float64(60)},
		},
	}
	if !reflect.DeepEqual(snap.Values, wantTree) {
		t.Fatalf("create values = %#v, want %#v", snap.Values, wantTree)
	}

	// Rows are per dotted leaf key, all at snapshot revision.
	keys := map[string]int64{}
	err = db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT key, revision FROM system_config ORDER BY key`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var k string
			var r int64
			if err := rows.Scan(&k, &r); err != nil {
				return err
			}
			keys[k] = r
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatalf("read rows: %v", err)
	}
	wantKeys := map[string]int64{
		"auth.throttle.max_attempts":   1,
		"auth.throttle.window_seconds": 1,
		"server.listen":                1,
	}
	if !reflect.DeepEqual(keys, wantKeys) {
		t.Fatalf("rows = %#v, want %#v", keys, wantKeys)
	}

	// Update one key increments global revision.
	snap, err = sc.Patch(ctx, 1, map[string]any{"server.listen": ":9191"}, nil)
	if err != nil {
		t.Fatalf("Patch update: %v", err)
	}
	if snap.Revision != 2 {
		t.Fatalf("update revision = %d, want 2", snap.Revision)
	}
	if v, _ := config.GetPath(snap.Values, "server.listen"); v != ":9191" {
		t.Fatalf("server.listen = %v", v)
	}
	rev, err = sc.Revision(ctx)
	if err != nil || rev != 2 {
		t.Fatalf("Revision = %d, %v", rev, err)
	}

	// Stale expected revision conflicts with current snapshot.
	_, err = sc.Patch(ctx, 1, map[string]any{"server.listen": ":9292"}, nil)
	e, ok := apperr.From(err)
	if !ok || e.Code != apperr.CodeConflict {
		t.Fatalf("stale Patch err = %v", err)
	}
	cur, ok := e.Details["current"].(config.ConfigSnapshot)
	if !ok || cur.Revision != 2 {
		t.Fatalf("conflict current = %#v", e.Details["current"])
	}
	if v, _ := config.GetPath(cur.Values, "server.listen"); v != ":9191" {
		t.Fatalf("conflict current values = %#v", cur.Values)
	}

	// Clear subtree deletes rows and advances revision.
	snap, err = sc.Patch(ctx, 2, nil, []string{"auth.throttle"})
	if err != nil {
		t.Fatalf("Patch clear subtree: %v", err)
	}
	if snap.Revision != 3 {
		t.Fatalf("clear revision = %d, want 3", snap.Revision)
	}
	if _, ok := config.GetPath(snap.Values, "auth.throttle"); ok {
		t.Fatalf("throttle survived clear: %#v", snap.Values)
	}
	if v, _ := config.GetPath(snap.Values, "server.listen"); v != ":9191" {
		t.Fatalf("server.listen lost: %#v", snap.Values)
	}

	// Clear wins over value in the same patch.
	snap, err = sc.Patch(ctx, 3, map[string]any{"auth.throttle.max_attempts": 4}, []string{"auth.throttle.max_attempts"})
	if err != nil {
		t.Fatalf("Patch clear wins: %v", err)
	}
	if _, ok := config.GetPath(snap.Values, "auth.throttle.max_attempts"); ok {
		t.Fatalf("max_attempts survived clear wins: %#v", snap.Values)
	}
	if snap.Revision != 4 {
		t.Fatalf("clear wins revision = %d, want 4", snap.Revision)
	}

	// Validation failures leave revision/values untouched.
	before, err := sc.GetAll(ctx)
	if err != nil {
		t.Fatalf("GetAll: %v", err)
	}
	for name, tc := range map[string]struct {
		patch map[string]any
		clear []string
	}{
		"unknown key":       {patch: map[string]any{"bogus.key": 1}},
		"removed auth mode": {patch: map[string]any{"auth.mode": "multi"}},
		"wrong type":        {patch: map[string]any{"auth.throttle.max_attempts": "many"}},
		"unknown clear":     {clear: []string{"auth.nope"}},
	} {
		_, err := sc.Patch(ctx, 4, tc.patch, tc.clear)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", name, err)
		}
	}
	rev, err = sc.Revision(ctx)
	if err != nil || rev != 4 {
		t.Fatalf("Revision after validation = %d, %v", rev, err)
	}
	after, err := sc.GetAll(ctx)
	if err != nil {
		t.Fatalf("GetAll after validation: %v", err)
	}
	if !reflect.DeepEqual(after, before) {
		t.Fatalf("values changed after validation: %#v vs %#v", after, before)
	}

	// Deleting everything leaves revision 0 and empty tree.
	snap, err = sc.Patch(ctx, 4, nil, []string{"server", "auth"})
	if err != nil {
		t.Fatalf("Patch clear all: %v", err)
	}
	if snap.Revision != 0 || len(snap.Values) != 0 || snap.UpdatedAt != 0 {
		t.Fatalf("clear all snapshot = %#v", snap)
	}
	rev, err = sc.Revision(ctx)
	if err != nil || rev != 0 {
		t.Fatalf("Revision cleared = %d, %v", rev, err)
	}
}

const appFixture = `{
  "id": "app", "version": "1", "scope": "application",
  "schema": {
    "type": "object", "additionalProperties": false,
    "properties": {
      "server": {"type": "object", "additionalProperties": false, "properties": {"listen": {"type": "string"}}},
      "auth": {
        "type": "object", "additionalProperties": false,
        "properties": {
          "throttle": {
            "type": "object", "additionalProperties": false,
            "properties": {"max_attempts": {"type": "integer", "minimum": 1}}
          }
        }
      }
    }
  },
  "values": {
    "server": {"listen": "127.0.0.1:1111"},
    "auth": {"throttle": {"max_attempts": 5}}
  }
}`

const profileFixture = `{
  "id": "profile", "version": "1", "scope": "profile",
  "schema": {
    "type": "object", "additionalProperties": false,
    "properties": {
      "generation": {
        "type": "object", "additionalProperties": false,
        "properties": {
          "temperature": {"type": "number", "minimum": 0, "maximum": 2},
          "api_slots": {"type": "integer", "minimum": 1}
        }
      },
      "party": {"type": "object", "additionalProperties": false, "properties": {}}
    }
  },
  "values": {
    "generation": {"temperature": 0.7, "api_slots": 2},
    "party": {}
  }
}`

const scrollFixture = `{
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

const cacheFixture = `{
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

func writeDefaults(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	cfgDir := filepath.Join(dir, "configs")
	if err := os.MkdirAll(cfgDir, 0o755); err != nil {
		t.Fatalf("mkdir defaults: %v", err)
	}
	files := map[string]string{
		"app.jsonc":     appFixture,
		"profile.jsonc": profileFixture,
		"scroll.jsonc":  scrollFixture,
		"cache.jsonc":   cacheFixture,
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(cfgDir, name), []byte(content), 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}
	return dir
}

func combinedProfileSchema(t *testing.T, d *defaults.Manager) defaults.Schema {
	t.Helper()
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
	return defaults.Schema{Type: "object", Properties: props}
}

func TestResolverPrecedenceAndValidation(t *testing.T) {
	ctx := context.Background()
	dir := writeDefaults(t)
	d, err := defaults.Load(dir)
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	appCat, ok := d.Catalog("app")
	if !ok {
		t.Fatal("app catalog missing")
	}
	sysDB := openDB(t, storage.System)
	sys := config.NewSystemConfig(sysDB, fixedClock, appCat.Schema)
	if _, err := sys.Patch(ctx, 0, map[string]any{
		"server.listen":              ":2222",
		"auth.throttle.max_attempts": 7,
	}, nil); err != nil {
		t.Fatalf("system Patch: %v", err)
	}

	r := config.NewResolver(d, sys, map[string]any{"server.listen": ":3333"})
	appVals, err := r.Application(ctx)
	if err != nil {
		t.Fatalf("Application: %v", err)
	}
	if got, _ := config.GetPath(appVals, "server.listen"); got != ":3333" {
		t.Fatalf("override did not win: %v", got)
	}
	if _, ok := config.GetPath(appVals, "auth.mode"); ok {
		t.Fatal("resolved application config must not contain auth.mode")
	}
	if got, _ := config.GetPath(appVals, "auth.throttle.max_attempts"); got != float64(7) {
		t.Fatalf("system config did not win over default: %v", got)
	}

	badKey := config.NewResolver(d, sys, map[string]any{"bogus.key": 1})
	if _, err := badKey.Application(ctx); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown override key err = %v", err)
	}
	badVal := config.NewResolver(d, sys, map[string]any{"server.listen": 5})
	if _, err := badVal.Application(ctx); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid override value err = %v", err)
	}

	defaultsVals := r.ProfileDefaults()
	if got, _ := config.GetPath(defaultsVals, "generation.temperature"); got != float64(0.7) {
		t.Fatalf("profile default temperature = %v", got)
	}
	if got, _ := config.GetPath(defaultsVals, "scroll.budget"); got != float64(100) {
		t.Fatalf("scroll default budget = %v", got)
	}

	profileDB := openDB(t, storage.Profile)
	pc := config.NewProfileConfig(profileDB, fixedClock, combinedProfileSchema(t, d))
	if _, err := pc.Patch(ctx, 0, map[string]any{
		"generation.api_slots": 4,
		"scroll.budget":        50,
	}, nil); err != nil {
		t.Fatalf("profile Patch: %v", err)
	}
	effective, err := r.ProfileEffective(ctx, pc)
	if err != nil {
		t.Fatalf("ProfileEffective: %v", err)
	}
	if got, _ := config.GetPath(effective, "generation.api_slots"); got != float64(4) {
		t.Fatalf("effective api_slots = %v", got)
	}
	if got, _ := config.GetPath(effective, "generation.temperature"); got != float64(0.7) {
		t.Fatalf("effective inherited temperature = %v", got)
	}
	if got, _ := config.GetPath(effective, "scroll.budget"); got != float64(50) {
		t.Fatalf("effective budget = %v", got)
	}
	// Defaults map must not alias the snapped values.
	defaultsVals["generation"].(map[string]any)["api_slots"] = 999
	if got, _ := config.GetPath(effective, "generation.api_slots"); got != float64(4) {
		t.Fatalf("effective aliased defaults mutation: %v", got)
	}
}

func TestProfileConfigValidatorHook(t *testing.T) {
	ctx := context.Background()

	// Validators observe the prospective merged values with clear winning;
	// registration order is preserved and each call gets a private copy.
	db := openDB(t, storage.Profile)
	pc := config.NewProfileConfig(db, fixedClock, profileSchema())
	notified := 0
	pc.SetNotifier(func() { notified++ })
	pc.AddValidator(nil)

	var order []string
	var observed []map[string]any
	pc.AddValidator(func(_ context.Context, values map[string]any) error {
		order = append(order, "first")
		observed = append(observed, config.Merge(nil, values))
		values["injected"] = true
		return nil
	})
	pc.AddValidator(func(_ context.Context, values map[string]any) error {
		order = append(order, "second")
		if _, ok := values["injected"]; ok {
			t.Fatal("validator received aliased values map")
		}
		return nil
	})

	snap, err := pc.Patch(ctx, 0, map[string]any{
		"generation.temperature": 0.7,
		"generation.api_slots":   3,
		"generation":             map[string]any{"tags": []any{"a"}},
	}, []string{"generation.api_slots"})
	if err != nil {
		t.Fatalf("Patch with validators: %v", err)
	}
	if !reflect.DeepEqual(order, []string{"first", "second"}) {
		t.Fatalf("validator order = %v", order)
	}
	wantObserved := map[string]any{
		"generation": map[string]any{
			"temperature": float64(0.7),
			"tags":        []any{"a"},
		},
	}
	if len(observed) != 1 || !reflect.DeepEqual(observed[0], wantObserved) {
		t.Fatalf("validator observed = %#v, want %#v", observed, wantObserved)
	}
	if _, ok := config.GetPath(snap.Values, "generation.api_slots"); ok {
		t.Fatalf("clear did not win: %#v", snap.Values)
	}
	if _, ok := snap.Values["injected"]; ok {
		t.Fatalf("validator mutation leaked into saved values: %#v", snap.Values)
	}
	if notified != 1 {
		t.Fatalf("notifications = %d, want 1", notified)
	}

	// Typed validator errors are returned unchanged and block save/publish.
	blockErr := apperr.Conflict("connection referenced", map[string]any{"id": "c1"})
	blockCalls := 0
	blockDB := openDB(t, storage.Profile)
	blocked := config.NewProfileConfig(blockDB, fixedClock, profileSchema())
	blockedNotified := 0
	blocked.SetNotifier(func() { blockedNotified++ })
	blocked.AddValidator(func(_ context.Context, values map[string]any) error {
		blockCalls++
		v, ok := config.GetPath(values, "generation.temperature")
		if ok && v == float64(1.2) {
			return blockErr
		}
		return nil
	})
	first, err := blocked.Patch(ctx, 0, map[string]any{"generation.temperature": 0.6}, nil)
	if err != nil {
		t.Fatalf("blocked Patch initial: %v", err)
	}
	_, err = blocked.Patch(ctx, first.Revision, map[string]any{"generation.temperature": 1.2}, nil)
	if err != blockErr {
		t.Fatalf("blocked Patch err = %v, want typed error unchanged", err)
	}
	if _, ok := apperr.From(err); !ok || !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("blocked Patch err not typed conflict: %v", err)
	}
	if blockCalls != 2 {
		t.Fatalf("blockCalls = %d, want 2", blockCalls)
	}
	afterBlocked, err := blocked.Get(ctx)
	if err != nil {
		t.Fatalf("Get after blocked patch: %v", err)
	}
	if afterBlocked.Revision != first.Revision {
		t.Fatalf("blocked patch changed revision: %d vs %d", afterBlocked.Revision, first.Revision)
	}
	if got, _ := config.GetPath(afterBlocked.Values, "generation.temperature"); got != float64(0.6) {
		t.Fatalf("blocked patch changed values: %v", got)
	}
	if blockedNotified != 1 {
		t.Fatalf("blocked patch notified: %d, want 1", blockedNotified)
	}

	// Non-apperr validator failures wrap as internal and block save/publish.
	wrappedDB := openDB(t, storage.Profile)
	wrapped := config.NewProfileConfig(wrappedDB, fixedClock, profileSchema())
	wrappedNotified := 0
	wrapped.SetNotifier(func() { wrappedNotified++ })
	wrapped.AddValidator(func(context.Context, map[string]any) error {
		return errors.New("validator exploded")
	})
	if _, err := wrapped.Patch(ctx, 0, map[string]any{"generation.temperature": 0.5}, nil); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("non-apperr validator err = %v, want internal", err)
	}
	afterWrapped, err := wrapped.Get(ctx)
	if err != nil {
		t.Fatalf("Get after wrapped failure: %v", err)
	}
	if afterWrapped.Revision != 0 || len(afterWrapped.Values) != 0 || wrappedNotified != 0 {
		t.Fatalf("wrapped validator failure changed state: %#v notified=%d", afterWrapped, wrappedNotified)
	}

	// No validators keeps existing behavior, including CAS conflicts.
	plainDB := openDB(t, storage.Profile)
	plain := config.NewProfileConfig(plainDB, fixedClock, profileSchema())
	if _, err := plain.Patch(ctx, 0, map[string]any{"generation.temperature": 0.4}, nil); err != nil {
		t.Fatalf("plain Patch: %v", err)
	}
	if _, err := plain.Patch(ctx, 0, map[string]any{"generation.temperature": 0.8}, nil); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("plain stale Patch err = %v, want conflict", err)
	}
}
