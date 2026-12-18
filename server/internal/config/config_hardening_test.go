package config_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/storage"
)

func TestStaleStoredConfigRejectedAndClearable(t *testing.T) {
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
	if err := sysDB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('auth.stale', 'true', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("insert stale system key: %v", err)
	}
	sys := config.NewSystemConfig(sysDB, fixedClock, appCat.Schema)
	r := config.NewResolver(d, sys, nil)
	if _, err := r.Application(ctx); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Application with stale system key = %v, want validation", err)
	}
	if _, err := sys.Patch(ctx, 1, nil, []string{"auth.stale"}); err != nil {
		t.Fatalf("clear stale system key: %v", err)
	}
	if _, err := r.Application(ctx); err != nil {
		t.Fatalf("Application after clear: %v", err)
	}
	// Unknown clear paths that are not stored remain validation errors.
	if _, err := sys.Patch(ctx, 0, nil, []string{"auth.never-existed"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown clear path = %v, want validation", err)
	}

	// Stored profile config with a stale nested key is rejected at reads but
	// removable via a clear patch.
	profileDB := openDB(t, storage.Profile)
	pc := config.NewProfileConfig(profileDB, fixedClock, combinedProfileSchema(t, d))
	raw, _ := json.Marshal(map[string]any{
		"generation": map[string]any{"temperature": 0.5, "stale": true},
	})
	if err := profileDB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO profile_config (id, data_json, revision, created_at, updated_at) VALUES (1, ?, 5, 1, 1)`, string(raw))
		return err
	}); err != nil {
		t.Fatalf("insert stale profile config: %v", err)
	}
	if _, err := r.ProfileEffective(ctx, pc); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ProfileEffective with stale profile key = %v, want validation", err)
	}
	snap, err := pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if err := pc.ValidateStored(snap.Values); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ValidateStored = %v, want validation", err)
	}
	if _, err := pc.Patch(ctx, 5, nil, []string{"generation.stale"}); err != nil {
		t.Fatalf("clear stale profile key: %v", err)
	}
	eff, err := r.ProfileEffective(ctx, pc)
	if err != nil {
		t.Fatalf("ProfileEffective after clear: %v", err)
	}
	if v, _ := config.GetPath(eff, "generation.temperature"); v != float64(0.5) {
		t.Fatalf("temperature after clear = %v", v)
	}
}

func TestSystemConfigPatchValidatorRunsInTransaction(t *testing.T) {
	ctx := context.Background()
	db := openDB(t, storage.System)
	sc := config.NewSystemConfig(db, fixedClock, appSchema())
	calls := 0
	blockErr := apperr.Conflict("blocked by policy", nil)
	var sawCurrent, sawProspective map[string]any
	var sawRows int
	blocked := true
	sc.AddPatchValidator(func(pctx context.Context, tx storage.Tx, current, prospective map[string]any) error {
		calls++
		if err := tx.QueryRow(pctx, `SELECT COUNT(*) FROM system_config`).Scan(&sawRows); err != nil {
			return err
		}
		sawCurrent = current
		sawProspective = prospective
		if blocked {
			if v, _ := config.GetPath(prospective, "server.listen"); v == ":9999" {
				return blockErr
			}
		}
		return nil
	})
	if _, err := sc.Patch(ctx, 0, map[string]any{"server.listen": ":9999"}, nil); err != blockErr {
		t.Fatalf("blocked patch err = %v, want typed conflict", err)
	}
	if calls != 1 || sawRows != 0 {
		t.Fatalf("validator calls=%d rows=%d", calls, sawRows)
	}
	if v, _ := config.GetPath(sawProspective, "server.listen"); v != ":9999" {
		t.Fatalf("prospective = %#v", sawProspective)
	}
	rev, err := sc.Revision(ctx)
	if err != nil || rev != 0 {
		t.Fatalf("blocked patch changed revision: %d %v", rev, err)
	}
	if _, err := sc.Patch(ctx, 0, map[string]any{"server.listen": ":1111"}, nil); err != nil {
		t.Fatalf("allowed patch: %v", err)
	}
	if calls != 2 || sawRows != 0 {
		t.Fatalf("second validator calls=%d rows=%d", calls, sawRows)
	}
	blocked = false
	snap, err := sc.Patch(ctx, 1, map[string]any{"server.listen": ":2222"}, nil)
	if err != nil {
		t.Fatalf("unblocked patch: %v", err)
	}
	if v, _ := config.GetPath(snap.Values, "server.listen"); v != ":2222" {
		t.Fatalf("server.listen = %v", v)
	}
	if v, _ := config.GetPath(sawCurrent, "server.listen"); v != ":1111" {
		t.Fatalf("validator current = %#v", sawCurrent)
	}
}

func TestSystemConfigEffectsClassification(t *testing.T) {
	effects := config.DefaultAppConfigEffects()
	cases := []struct {
		path    string
		live    bool
		reasons []string
	}{
		{path: "server.listen", reasons: []string{"listen"}},
		{path: "http.max_body_bytes", live: true},
		{path: "http.trusted_proxies", reasons: []string{"http"}},
		{path: "auth.access_ttl_seconds", reasons: []string{"auth"}},
		{path: "auth.throttle.max_attempts", reasons: []string{"auth"}},
		{path: "compression.server.max_per_scan", live: true},
		{path: "companion.port", reasons: []string{"companion"}},
		{path: "unknown.leaf", reasons: []string{"config"}},
	}
	for _, tc := range cases {
		report := effects.Classify([]string{tc.path})
		if report.RestartRequired != (len(tc.reasons) > 0) || report.Live != tc.live || strings.Join(report.RestartReasons, ",") != strings.Join(tc.reasons, ",") {
			t.Fatalf("classify %s = %+v, want live=%v reasons=%v", tc.path, report, tc.live, tc.reasons)
		}
	}
	changed := config.ChangedLeafPaths(
		map[string]any{"server": map[string]any{"listen": ":1"}, "auth": map[string]any{"password_min_length": float64(8)}},
		map[string]any{"server": map[string]any{"listen": ":2"}, "auth": map[string]any{"password_min_length": float64(8)}, "http": map[string]any{"max_body_bytes": float64(1)}},
	)
	if strings.Join(changed, ",") != "http.max_body_bytes,server.listen" {
		t.Fatalf("changed leaves = %v", changed)
	}

	// Every shipped application config leaf has an explicit effect rule.
	d, err := defaults.Load(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("load shipped defaults: %v", err)
	}
	app, ok := d.Catalog("app")
	if !ok {
		t.Fatal("app catalog missing")
	}
	for _, leaf := range collectLeaves(app.Values) {
		report := effects.Classify([]string{leaf})
		if len(report.RestartReasons) == 1 && report.RestartReasons[0] == "config" {
			t.Errorf("shipped app leaf %q has no effect rule", leaf)
		}
	}
}

func collectLeaves(m map[string]any) []string {
	out := []string{}
	for k, v := range m {
		if child, ok := v.(map[string]any); ok {
			for _, leaf := range collectLeaves(child) {
				out = append(out, k+"."+leaf)
			}
			continue
		}
		out = append(out, k)
	}
	return out
}
