package uistate_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/uistate"
)

type fakeClock struct {
	ms atomic.Int64
}

func (c *fakeClock) Now() time.Time { return time.UnixMilli(c.ms.Load()).UTC() }
func (c *fakeClock) Set(ms int64)   { c.ms.Store(ms) }

type testEnv struct {
	t    *testing.T
	db   *storage.DB
	bus  *space.NotifyBus
	clk  *fakeClock
	m    *uistate.Manager
	path string
}

func openProfile(t *testing.T, path string) *storage.DB {
	t.Helper()
	db, err := storage.Open(context.Background(), path, storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	return db
}

func newEnv(t *testing.T, opts uistate.Options) *testEnv {
	t.Helper()
	path := filepath.Join(t.TempDir(), "profile.db")
	db := openProfile(t, path)
	t.Cleanup(func() { _ = db.Close() })
	clk := &fakeClock{}
	clk.Set(1_700_000_000_000)
	bus := space.NewNotifyBus()
	t.Cleanup(bus.Close)
	m := uistate.New(db, bus, clk.Now, opts)
	return &testEnv{t: t, db: db, bus: bus, clk: clk, m: m, path: path}
}

func raw(s string) *json.RawMessage {
	r := json.RawMessage(s)
	return &r
}

func mustPut(t *testing.T, m *uistate.Manager, ui, ns, key, scope, value string, rev int64) uistate.Row {
	t.Helper()
	row, err := m.Put(context.Background(), ui, ns, key, uistate.PutRequest{
		Scope:    scope,
		Revision: rev,
		Value:    raw(value),
	})
	if err != nil {
		t.Fatalf("put %s/%s/%s/%s: %v", ui, ns, key, scope, err)
	}
	return row
}

func queryInt(t *testing.T, db *storage.DB, query string, args ...any) int64 {
	t.Helper()
	var n int64
	err := db.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(), query, args...).Scan(&n)
	})
	if err != nil {
		t.Fatalf("query %q: %v", query, err)
	}
	return n
}

func rowTimestamps(t *testing.T, db *storage.DB, ui, ns, key, scope string) (int64, int64) {
	t.Helper()
	var created, updated int64
	err := db.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(),
			`SELECT created_at, updated_at FROM ui_state WHERE ui=? AND namespace=? AND key=? AND scope=?`,
			ui, ns, key, scope,
		).Scan(&created, &updated)
	})
	if err != nil {
		t.Fatalf("timestamps: %v", err)
	}
	return created, updated
}

func dbEvents(t *testing.T, db *storage.DB) []uistate.Event {
	t.Helper()
	var out []uistate.Event
	err := db.Read(context.Background(), func(tx storage.Tx) error {
		rows, err := tx.Query(context.Background(),
			`SELECT seq, op, ui, namespace, key, scope, revision, created_at
			 FROM ui_state_event ORDER BY seq ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var ev uistate.Event
			if err := rows.Scan(&ev.Seq, &ev.Op, &ev.UI, &ev.Namespace, &ev.Key, &ev.Scope, &ev.Revision, &ev.CreatedAt); err != nil {
				return err
			}
			out = append(out, ev)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatalf("db events: %v", err)
	}
	return out
}

func nextSeq(t *testing.T, db *storage.DB) int64 {
	t.Helper()
	return queryInt(t, db,
		`SELECT COALESCE((SELECT next_seq FROM ui_state_feed WHERE id = 1), 1)`)
}

func startFeed(ctx context.Context, m *uistate.Manager, after int64) (<-chan uistate.Event, <-chan error) {
	events := make(chan uistate.Event, 64)
	done := make(chan error, 1)
	go func() {
		err := m.Feed(ctx, after, func(ev uistate.Event) error {
			events <- ev
			return nil
		})
		done <- err
	}()
	return events, done
}

func awaitEvent(t *testing.T, ch <-chan uistate.Event) uistate.Event {
	t.Helper()
	select {
	case ev := <-ch:
		return ev
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for feed event")
		return uistate.Event{}
	}
}

func awaitFeedDone(t *testing.T, ch <-chan error) error {
	t.Helper()
	select {
	case err := <-ch:
		return err
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for feed to stop")
		return nil
	}
}

func TestAddressGrammarAndReadDefaults(t *testing.T) {
	t.Parallel()
	for _, ui := range []string{"ui_alpha", "default", "a", "pl4in", "UI", "0start", strings.Repeat("a", 64)} {
		if !uistate.ValidateUI(ui) {
			t.Fatalf("ValidateUI(%q) = false", ui)
		}
	}
	for _, ui := range []string{"", "-lead", "_lead", ".lead", "has space", "a/b", "a:b", strings.Repeat("a", 65)} {
		if uistate.ValidateUI(ui) {
			t.Fatalf("ValidateUI(%q) = true", ui)
		}
	}
	for _, ns := range []string{"ns_one", "ns-one", "ns.one", "a", strings.Repeat("n", 48)} {
		if !uistate.ValidateNamespace(ns) {
			t.Fatalf("ValidateNamespace(%q) = false", ns)
		}
	}
	for _, ns := range []string{"", "Ns", "1ns", "ns one", "ns:one", strings.Repeat("n", 49)} {
		if uistate.ValidateNamespace(ns) {
			t.Fatalf("ValidateNamespace(%q) = true", ns)
		}
	}
	for _, key := range []string{"k.1", "k-1", "0start", "safeMode", "A", strings.Repeat("k", 64)} {
		if !uistate.ValidateKey(key) {
			t.Fatalf("ValidateKey(%q) = false", key)
		}
	}
	for _, key := range []string{"", "_lead", ".lead", "-lead", "has space", "chat:7", strings.Repeat("k", 65)} {
		if uistate.ValidateKey(key) {
			t.Fatalf("ValidateKey(%q) = true", key)
		}
	}
	for _, scope := range []string{"ui", "chat:7", "chat:A-b_c.1", "kind123456789012:1"} {
		if !uistate.ValidateScope(scope) {
			t.Fatalf("ValidateScope(%q) = false", scope)
		}
	}
	for _, scope := range []string{"", "UI", "chat:", "chat", ":7", "chat: space", "Chat:7", "a2345678901234567:1"} {
		if uistate.ValidateScope(scope) {
			t.Fatalf("ValidateScope(%q) = true", scope)
		}
	}

	env := newEnv(t, uistate.Options{})
	m := env.m
	ctx := context.Background()
	if got := m.Limits(); got != uistate.DefaultLimits {
		t.Fatalf("Limits() = %+v, want defaults", got)
	}

	// Pure read on an empty profile.
	res, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Select: map[string][]string{"ns_one": nil},
	})
	if err != nil {
		t.Fatalf("Read empty: %v", err)
	}
	if res.UI != "ui_alpha" || res.Limits != uistate.DefaultLimits || res.Rows == nil || len(res.Rows) != 0 {
		t.Fatalf("empty read = %+v", res)
	}
	if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state`); n != 0 {
		t.Fatalf("read created %d rows", n)
	}

	// Default scope "ui" on write/read/delete.
	created := mustPut(t, m, "ui_alpha", "ns_one", "k1", "", `{"v":1}`, 0)
	if created.Scope != "ui" {
		t.Fatalf("default scope = %q", created.Scope)
	}
	mustPut(t, m, "ui_alpha", "ns_one", "k2", "chat:7", `{"v":2}`, 0)
	res, err = m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Select: map[string][]string{"ns_one": nil},
	})
	if err != nil {
		t.Fatalf("Read default scope: %v", err)
	}
	if len(res.Rows) != 1 || res.Rows[0].Key != "k1" || res.Rows[0].Scope != "ui" {
		t.Fatalf("default scope read = %+v", res.Rows)
	}
	got, err := m.Get(ctx, "ui_alpha", "ns_one", "k1", "")
	if err != nil || got.Scope != "ui" {
		t.Fatalf("Get default scope = %+v, err=%v", got, err)
	}

	// Invalid read addresses and bounds.
	for _, tc := range []struct {
		name string
		ui   string
		req  uistate.ReadRequest
	}{
		{"bad ui", "bad ui", uistate.ReadRequest{Select: map[string][]string{"ns_one": nil}}},
		{"bad namespace", "ui_alpha", uistate.ReadRequest{Select: map[string][]string{"NS": nil}}},
		{"bad key", "ui_alpha", uistate.ReadRequest{Select: map[string][]string{"ns_one": {"BAD:key"}}}},
		{"bad scope", "ui_alpha", uistate.ReadRequest{Scopes: []string{"Chat:7"}, Select: map[string][]string{"ns_one": nil}}},
		{"empty select", "ui_alpha", uistate.ReadRequest{Scopes: []string{"ui"}}},
	} {
		if _, err := m.Read(ctx, tc.ui, tc.req); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", tc.name, err)
		}
	}
	tooMany := []string{"ui"}
	for i := 0; i < 8; i++ {
		tooMany = append(tooMany, "chat:"+string(rune('0'+i)))
	}
	if _, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: tooMany, Select: map[string][]string{"ns_one": nil},
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("9 scopes: err = %v, want validation", err)
	}
	eight := tooMany[:8]
	if _, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: eight, Select: map[string][]string{"ns_one": nil},
	}); err != nil {
		t.Fatalf("8 scopes: %v", err)
	}

	// Sorting namespace, key, scope; dedupe of scopes/keys.
	mustPut(t, m, "ui_alpha", "ns_a", "b", "ui", `1`, 0)
	mustPut(t, m, "ui_alpha", "ns_a", "a", "ui", `1`, 0)
	mustPut(t, m, "ui_alpha", "ns_a", "a", "chat:7", `1`, 0)
	mustPut(t, m, "ui_alpha", "ns_b", "a", "ui", `1`, 0)
	sorted, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: []string{"ui", "chat:7", "ui"},
		Select: map[string][]string{"ns_b": nil, "ns_a": {"a", "b", "a"}},
	})
	if err != nil {
		t.Fatalf("Read sorted: %v", err)
	}
	var order []string
	for _, row := range sorted.Rows {
		order = append(order, row.Namespace+"/"+row.Key+"/"+row.Scope)
	}
	want := []string{"ns_a/a/chat:7", "ns_a/a/ui", "ns_a/b/ui", "ns_b/a/ui"}
	if strings.Join(order, ",") != strings.Join(want, ",") {
		t.Fatalf("order = %v, want %v", order, want)
	}

	// Delete with default scope resolves "ui".
	if err := m.Delete(ctx, "ui_alpha", "ns_one", "k1", ""); err != nil {
		t.Fatalf("Delete default scope: %v", err)
	}

	// JSON tags are snake_case.
	limJSON, _ := json.Marshal(uistate.DefaultLimits)
	if !strings.Contains(string(limJSON), `"rows_per_ui"`) || !strings.Contains(string(limJSON), `"row_bytes"`) {
		t.Fatalf("limits json = %s", limJSON)
	}
	rowJSON, _ := json.Marshal(created)
	if !strings.Contains(string(rowJSON), `"schema_version"`) || !strings.Contains(string(rowJSON), `"updated_at"`) {
		t.Fatalf("row json = %s", rowJSON)
	}
}

func TestPutPatchCASAndJSON(t *testing.T) {
	t.Parallel()
	env := newEnv(t, uistate.Options{})
	m := env.m
	ctx := context.Background()
	const ui, ns, key = "ui_alpha", "ns_one", "k.1"

	// Create at revision 0 with non-compact input -> compact stored bytes.
	first := mustPut(t, m, ui, ns, key, "ui", `{ "a" : 1 }`, 0)
	if first.Revision != 1 || string(first.Value) != `{"a":1}` || first.Bytes != 7 {
		t.Fatalf("created = %+v value=%s", first, first.Value)
	}

	// Create on existing -> conflict carrying current row.
	_, err := m.Put(ctx, ui, ns, key, uistate.PutRequest{Scope: "ui", Revision: 0, Value: raw(`{"a":2}`)})
	ae, ok := apperr.From(err)
	if !ok || ae.Code != apperr.CodeUIStateConflict {
		t.Fatalf("create conflict = %v", err)
	}
	if ae.Details == nil {
		t.Fatalf("conflict missing details")
	}
	cur, ok := ae.Details["current"].(uistate.Row)
	if !ok || cur.Revision != 1 || string(cur.Value) != `{"a":1}` {
		t.Fatalf("conflict current = %#v", ae.Details["current"])
	}

	// Update missing with positive revision -> conflict with null current.
	_, err = m.Put(ctx, ui, ns, "missing", uistate.PutRequest{Scope: "ui", Revision: 5, Value: raw(`{}`)})
	ae, ok = apperr.From(err)
	if !ok || ae.Code != apperr.CodeUIStateConflict {
		t.Fatalf("missing update = %v", err)
	}
	if v, exists := ae.Details["current"]; !exists || v != nil {
		t.Fatalf("missing current detail = %#v exists=%v", v, exists)
	}

	// Matching update bumps revision/updated_at and preserves created_at.
	env.clk.Set(1_700_000_001_000)
	updated, err := m.Put(ctx, ui, ns, key, uistate.PutRequest{
		Scope: "ui", Revision: 1, SchemaVersion: 4, Value: raw(`{"a":2}`),
	})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if updated.Revision != 2 || updated.SchemaVersion != 4 || string(updated.Value) != `{"a":2}` {
		t.Fatalf("updated = %+v", updated)
	}
	createdAt, updatedAt := rowTimestamps(t, env.db, ui, ns, key, "ui")
	if createdAt != 1_700_000_000_000 || updatedAt != 1_700_000_001_000 {
		t.Fatalf("timestamps = %d,%d", createdAt, updatedAt)
	}
	if updated.UpdatedAt != updatedAt {
		t.Fatalf("row updated_at = %d, db %d", updated.UpdatedAt, updatedAt)
	}

	// Mismatched revision -> conflict with current revision 2.
	_, err = m.Put(ctx, ui, ns, key, uistate.PutRequest{Scope: "ui", Revision: 1, Value: raw(`{"a":3}`)})
	ae, _ = apperr.From(err)
	if ae == nil || ae.Code != apperr.CodeUIStateConflict {
		t.Fatalf("mismatch = %v", err)
	}
	cur = ae.Details["current"].(uistate.Row)
	if cur.Revision != 2 {
		t.Fatalf("mismatch current = %+v", cur)
	}

	// Stale expected revision against the live row conflicts; the SQL CAS
	// predicate (`DO UPDATE ... WHERE ui_state.revision = ?`) is the
	// enforcement, and a matching revision still updates through it.
	_, err = m.Put(ctx, ui, ns, key, uistate.PutRequest{Scope: "ui", Revision: 1, Value: raw(`{"a":9}`)})
	ae, ok = apperr.From(err)
	if !ok || ae.Code != apperr.CodeUIStateConflict {
		t.Fatalf("stale revision = %v", err)
	}
	if cur = ae.Details["current"].(uistate.Row); cur.Revision != 2 {
		t.Fatalf("stale current = %+v", cur)
	}
	predMatch, err := m.Put(ctx, ui, ns, key, uistate.PutRequest{Scope: "ui", Revision: 2, Value: raw(`{"a":9}`)})
	if err != nil || predMatch.Revision != 3 {
		t.Fatalf("predicate-matched update = %+v, err=%v", predMatch, err)
	}

	// Overwrite bypasses the compare.
	overwritten, err := m.Put(ctx, ui, ns, key, uistate.PutRequest{
		Scope: "ui", Revision: 99, Overwrite: true, Value: raw(`{"a":3}`),
	})
	if err != nil || overwritten.Revision != 3 {
		t.Fatalf("overwrite = %+v, err=%v", overwritten, err)
	}
	// Overwrite also creates when absent.
	createdOverwrite, err := m.Put(ctx, ui, ns, "k.over", uistate.PutRequest{
		Scope: "ui", Revision: 42, Overwrite: true, Value: raw(`true`),
	})
	if err != nil || createdOverwrite.Revision != 1 {
		t.Fatalf("overwrite create = %+v, err=%v", createdOverwrite, err)
	}

	// Exactly one of value/patch; negative tokens.
	addr := uistate.PutRequest{Scope: "ui"}
	for _, tc := range []struct {
		name string
		req  uistate.PutRequest
	}{
		{"neither", addr},
		{"both", uistate.PutRequest{Scope: "ui", Value: raw(`{}`), Patch: raw(`{}`)}},
		{"bad value", uistate.PutRequest{Scope: "ui", Value: raw(`{`)}},
		{"negative revision", uistate.PutRequest{Scope: "ui", Revision: -1, Value: raw(`{}`)}},
		{"negative schema", uistate.PutRequest{Scope: "ui", SchemaVersion: -1, Value: raw(`{}`)}},
	} {
		if _, err := m.Put(ctx, ui, ns, "v."+strings.ReplaceAll(tc.name, " ", "_"), tc.req); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", tc.name, err)
		}
	}

	// RFC 7396 patches: recursive merge, null deletion, arrays/scalars replace.
	const pkey = "p.1"
	mustPut(t, m, ui, ns, pkey, "ui", `{"a":1,"b":{"c":2,"d":null},"e":[1,2]}`, 0)
	patched, err := m.Put(ctx, ui, ns, pkey, uistate.PutRequest{
		Scope:    "ui",
		Revision: 1,
		Patch:    raw(`{"a":null,"b":{"c":null,"e":3},"f":[4,{"x":1}],"missing":null}`),
	})
	if err != nil {
		t.Fatalf("patch: %v", err)
	}
	wantPatch := `{"b":{"d":null,"e":3},"e":[1,2],"f":[4,{"x":1}]}`
	if string(patched.Value) != wantPatch {
		t.Fatalf("patched = %s, want %s", patched.Value, wantPatch)
	}
	if patched.Revision != 2 || patched.Bytes != int64(len(wantPatch)) {
		t.Fatalf("patched meta = %+v", patched)
	}
	patched2, err := m.Put(ctx, ui, ns, pkey, uistate.PutRequest{
		Scope:    "ui",
		Revision: 2,
		Patch:    raw(`{"b":{"d":null},"f":{"k":"v"},"e":null}`),
	})
	if err != nil {
		t.Fatalf("second patch: %v", err)
	}
	if string(patched2.Value) != `{"b":{"e":3},"f":{"k":"v"}}` {
		t.Fatalf("patched2 = %s", patched2.Value)
	}

	// Object guard and patch validation.
	for _, p := range []string{`[1,2]`, `null`, `5`, `"x"`, `{`} {
		if _, err := m.Put(ctx, ui, ns, pkey, uistate.PutRequest{Scope: "ui", Revision: 3, Patch: raw(p)}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("patch %s: err = %v, want validation", p, err)
		}
	}
	if _, err := m.Put(ctx, ui, ns, "absent", uistate.PutRequest{Scope: "ui", Patch: raw(`{"a":1}`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch absent: err = %v, want validation", err)
	}
	for _, tv := range []struct {
		key   string
		value string
	}{
		{"scalar", `5`},
		{"array", `[1,2]`},
		{"nullv", `null`},
	} {
		mustPut(t, m, ui, ns, tv.key, "ui", tv.value, 0)
		if _, err := m.Put(ctx, ui, ns, tv.key, uistate.PutRequest{Scope: "ui", Revision: 1, Patch: raw(`{"a":1}`)}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("patch target %s: err = %v, want validation", tv.key, err)
		}
		got, err := m.Get(ctx, ui, ns, tv.key, "ui")
		if err != nil || string(got.Value) != tv.value {
			t.Fatalf("target %s unchanged = %+v, err=%v", tv.key, got, err)
		}
	}

	// Value accepts JSON null and any JSON type; schema_version is stored as given.
	for _, tv := range []struct {
		key    string
		value  string
		schema int64
	}{
		{"null.value", `null`, 0},
		{"num", `42`, 7},
		{"str", `"hello"`, 0},
		{"arr", `[true,false,null]`, 3},
	} {
		v := json.RawMessage(tv.value)
		row, err := m.Put(ctx, ui, ns, tv.key, uistate.PutRequest{
			Scope: "ui", Value: &v, SchemaVersion: tv.schema,
		})
		if err != nil {
			t.Fatalf("value %s: %v", tv.key, err)
		}
		if string(row.Value) != tv.value || row.SchemaVersion != tv.schema || row.Bytes != int64(len(tv.value)) {
			t.Fatalf("value %s row = %+v", tv.key, row)
		}
		got, err := m.Get(ctx, ui, ns, tv.key, "ui")
		if err != nil || string(got.Value) != tv.value || got.SchemaVersion != tv.schema {
			t.Fatalf("value %s get = %+v, err=%v", tv.key, got, err)
		}
	}

	// Delete then recreate resets the revision to 1.
	if err := m.Delete(ctx, ui, ns, key, "ui"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	recreated := mustPut(t, m, ui, ns, key, "ui", `{"a":6}`, 0)
	if recreated.Revision != 1 || recreated.SchemaVersion != 0 {
		t.Fatalf("recreated = %+v", recreated)
	}
}

func TestCapsAndRollback(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("row bytes", func(t *testing.T) {
		env := newEnv(t, uistate.Options{Limits: uistate.Limits{RowBytes: 10}})
		_, err := env.m.Put(ctx, "ui_alpha", "ns_one", "k1", uistate.PutRequest{
			Scope: "ui", Value: raw(`{"a":12345}`),
		})
		ae, ok := apperr.From(err)
		if !ok || ae.Code != apperr.CodeUIStateTooLarge {
			t.Fatalf("row cap err = %v", err)
		}
		if ae.Details["bytes"] != int64(11) || ae.Details["cap"] != int64(10) {
			t.Fatalf("row cap details = %#v", ae.Details)
		}
		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state`); n != 0 {
			t.Fatalf("row cap left %d rows", n)
		}
		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state_event`); n != 0 {
			t.Fatalf("row cap left %d events", n)
		}
		if next := nextSeq(t, env.db); next != 1 {
			t.Fatalf("row cap advanced next_seq to %d", next)
		}
	})

	t.Run("rows per ui", func(t *testing.T) {
		env := newEnv(t, uistate.Options{Limits: uistate.Limits{RowsPerUI: 2}})
		mustPut(t, env.m, "ui_alpha", "ns_one", "k1", "ui", `1`, 0)
		mustPut(t, env.m, "ui_alpha", "ns_one", "k2", "ui", `1`, 0)
		_, err := env.m.Put(ctx, "ui_alpha", "ns_one", "k3", uistate.PutRequest{
			Scope: "ui", Value: raw(`1`),
		})
		ae, ok := apperr.From(err)
		if !ok || ae.Code != apperr.CodeUIStateTooLarge {
			t.Fatalf("rows cap err = %v", err)
		}
		if ae.Details["limit"] != "rows_per_ui" || ae.Details["cap"] != int64(2) || ae.Details["current"] != int64(3) {
			t.Fatalf("rows cap details = %#v", ae.Details)
		}
		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state`); n != 2 {
			t.Fatalf("rows cap left %d rows", n)
		}
		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state_event`); n != 2 {
			t.Fatalf("rows cap left %d events", n)
		}
		// Updating an existing row keeps the row count unchanged.
		if _, err := env.m.Put(ctx, "ui_alpha", "ns_one", "k1", uistate.PutRequest{
			Scope: "ui", Revision: 1, Value: raw(`2`),
		}); err != nil {
			t.Fatalf("update at row cap: %v", err)
		}
	})

	t.Run("bytes per ui", func(t *testing.T) {
		env := newEnv(t, uistate.Options{Limits: uistate.Limits{BytesPerUI: 10, RowBytes: 100}})
		mustPut(t, env.m, "ui_alpha", "ns_one", "k1", "ui", `{"a":1}`, 0) // 7 bytes
		_, err := env.m.Put(ctx, "ui_alpha", "ns_one", "k2", uistate.PutRequest{
			Scope: "ui", Value: raw(`{"a":1}`),
		})
		ae, ok := apperr.From(err)
		if !ok || ae.Code != apperr.CodeUIStateTooLarge {
			t.Fatalf("bytes cap err = %v", err)
		}
		if ae.Details["limit"] != "bytes_per_ui" || ae.Details["cap"] != int64(10) || ae.Details["current"] != int64(14) {
			t.Fatalf("bytes cap details = %#v", ae.Details)
		}
		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state`); n != 1 {
			t.Fatalf("bytes cap left %d rows", n)
		}
		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state_event`); n != 1 {
			t.Fatalf("bytes cap left %d events", n)
		}
		// Update projection subtracts old bytes: 7 -> 8 bytes fits.
		if _, err := env.m.Put(ctx, "ui_alpha", "ns_one", "k1", uistate.PutRequest{
			Scope: "ui", Revision: 1, Value: raw(`{"a":12}`), // 8 bytes
		}); err != nil {
			t.Fatalf("update within bytes cap: %v", err)
		}
		_, err = env.m.Put(ctx, "ui_alpha", "ns_one", "k1", uistate.PutRequest{
			Scope: "ui", Revision: 2, Value: raw(`{"a":123}`), // 9 bytes fits, then force 11
		})
		if err != nil {
			t.Fatalf("update 9 bytes: %v", err)
		}
		_, err = env.m.Put(ctx, "ui_alpha", "ns_one", "k1", uistate.PutRequest{
			Scope: "ui", Revision: 3, Value: raw(`{"a":12345}`), // 11 bytes > 10
		})
		ae, _ = apperr.From(err)
		if ae == nil || ae.Code != apperr.CodeUIStateTooLarge || ae.Details["current"] != int64(11) {
			t.Fatalf("bytes cap update = %v", err)
		}
		// Another UI is not counted against ui_alpha's cap.
		mustPut(t, env.m, "ui_beta", "ns_one", "k1", "ui", `{"a":123}`, 0)
	})

	t.Run("bytes per profile", func(t *testing.T) {
		env := newEnv(t, uistate.Options{Limits: uistate.Limits{
			BytesPerUI: 100, BytesPerProfile: 12, RowBytes: 100,
		}})
		mustPut(t, env.m, "ui_a", "ns_one", "k1", "ui", `{"a":1}`, 0) // 7 bytes
		_, err := env.m.Put(ctx, "ui_b", "ns_one", "k1", uistate.PutRequest{
			Scope: "ui", Value: raw(`{"a":1}`), // projected 14 > 12
		})
		ae, ok := apperr.From(err)
		if !ok || ae.Code != apperr.CodeUIStateTooLarge {
			t.Fatalf("profile cap err = %v", err)
		}
		if ae.Details["limit"] != "bytes_per_profile" || ae.Details["cap"] != int64(12) || ae.Details["current"] != int64(14) {
			t.Fatalf("profile cap details = %#v", ae.Details)
		}
		if _, err := env.m.Get(ctx, "ui_b", "ns_one", "k1", "ui"); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("profile cap left row: %v", err)
		}
		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state_event`); n != 1 {
			t.Fatalf("profile cap left %d events", n)
		}
		if next := nextSeq(t, env.db); next != 2 {
			t.Fatalf("profile cap advanced next_seq to %d", next)
		}
	})
}

func TestDeletes(t *testing.T) {
	t.Parallel()
	env := newEnv(t, uistate.Options{})
	m := env.m
	ctx := context.Background()

	if err := m.Delete(ctx, "ui_a", "ns_one", "missing", "ui"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("delete missing = %v", err)
	}

	// Single delete event carries revision and address.
	mustPut(t, m, "ui_a", "ns_one", "k1", "ui", `1`, 0)
	if _, err := m.Put(ctx, "ui_a", "ns_one", "k1", uistate.PutRequest{Scope: "ui", Revision: 1, Value: raw(`2`)}); err != nil {
		t.Fatalf("bump: %v", err)
	}
	if err := m.Delete(ctx, "ui_a", "ns_one", "k1", "ui"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	events := dbEvents(t, env.db)
	last := events[len(events)-1]
	if last.Op != "delete" || last.UI != "ui_a" || last.Namespace != "ns_one" || last.Key != "k1" ||
		last.Scope != "ui" || last.Revision != 2 || last.Seq != 3 {
		t.Fatalf("delete event = %+v", last)
	}

	// DeleteNamespace: one delete event per row ordered by key, revisions kept.
	mustPut(t, m, "ui_a", "ns_two", "k3", "ui", `1`, 0)
	mustPut(t, m, "ui_a", "ns_two", "k1", "ui", `1`, 0)
	if _, err := m.Put(ctx, "ui_a", "ns_two", "k1", uistate.PutRequest{Scope: "ui", Revision: 1, Value: raw(`2`)}); err != nil {
		t.Fatalf("bump ns_two: %v", err)
	}
	mustPut(t, m, "ui_a", "ns_two", "k2", "ui", `1`, 0)
	mustPut(t, m, "ui_a", "ns_two", "keep", "chat:7", `1`, 0)
	before := len(dbEvents(t, env.db))
	count, err := m.DeleteNamespace(ctx, "ui_a", "ns_two", "ui")
	if err != nil || count != 3 {
		t.Fatalf("DeleteNamespace = %d, err=%v", count, err)
	}
	after := dbEvents(t, env.db)
	added := after[before:]
	if len(added) != 3 {
		t.Fatalf("namespace delete events = %+v", added)
	}
	baseSeq := after[before-1].Seq
	for i, key := range []string{"k1", "k2", "k3"} {
		ev := added[i]
		if ev.Op != "delete" || ev.Key != key || ev.Scope != "ui" || ev.Namespace != "ns_two" || ev.UI != "ui_a" {
			t.Fatalf("ns delete event %d = %+v", i, ev)
		}
		if ev.Seq != baseSeq+int64(i+1) {
			t.Fatalf("ns delete seq %d = %d, want %d", i, ev.Seq, baseSeq+int64(i+1))
		}
	}
	if added[0].Revision != 2 {
		t.Fatalf("k1 delete revision = %d, want 2", added[0].Revision)
	}
	// Other scope row survives.
	if _, err := m.Get(ctx, "ui_a", "ns_two", "keep", "chat:7"); err != nil {
		t.Fatalf("kept row: %v", err)
	}
	// Zero-row namespace delete appends no event.
	beforeZero := len(dbEvents(t, env.db))
	count, err = m.DeleteNamespace(ctx, "ui_a", "ns_two", "ui")
	if err != nil || count != 0 || len(dbEvents(t, env.db)) != beforeZero {
		t.Fatalf("zero namespace delete = %d, err=%v events=%d->%d", count, err, beforeZero, len(dbEvents(t, env.db)))
	}
	if _, err := m.DeleteNamespace(ctx, "bad ui", "ns", "ui"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad namespace delete = %v", err)
	}

	// DeleteScope: across UIs, one scope_removed event, even when zero rows.
	mustPut(t, m, "ui_a", "ns_three", "k1", "chat:9", `1`, 0)
	mustPut(t, m, "ui_b", "ns_three", "k1", "chat:9", `1`, 0)
	mustPut(t, m, "ui_b", "ns_three", "k2", "chat:10", `1`, 0)
	beforeScope := len(dbEvents(t, env.db))
	removed, err := m.DeleteScope(ctx, "chat:9")
	if err != nil || removed != 2 {
		t.Fatalf("DeleteScope = %d, err=%v", removed, err)
	}
	afterScope := dbEvents(t, env.db)
	if len(afterScope) != beforeScope+1 {
		t.Fatalf("scope events = %+v", afterScope[beforeScope:])
	}
	sev := afterScope[len(afterScope)-1]
	if sev.Op != "scope_removed" || sev.Scope != "chat:9" || sev.UI != "" || sev.Namespace != "" ||
		sev.Key != "" || sev.Revision != 0 {
		t.Fatalf("scope_removed event = %+v", sev)
	}
	if _, err := m.Get(ctx, "ui_b", "ns_three", "k1", "chat:9"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("scope row survived: %v", err)
	}
	if _, err := m.Get(ctx, "ui_b", "ns_three", "k2", "chat:10"); err != nil {
		t.Fatalf("other scope row missing: %v", err)
	}
	// Zero-row scope delete still emits scope_removed and advances seq.
	removed, err = m.DeleteScope(ctx, "chat:9")
	if err != nil || removed != 0 {
		t.Fatalf("zero DeleteScope = %d, err=%v", removed, err)
	}
	events = dbEvents(t, env.db)
	last = events[len(events)-1]
	if last.Op != "scope_removed" || last.Scope != "chat:9" || last.Seq != sev.Seq+1 {
		t.Fatalf("zero scope event = %+v (prev seq %d)", last, sev.Seq)
	}
	if _, err := m.DeleteScope(ctx, "Chat:9"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad scope delete = %v", err)
	}
}

func TestFeedReplayAndReopen(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "profile.db")
	db := openProfile(t, path)
	t.Cleanup(func() { _ = db.Close() })
	clk := &fakeClock{}
	clk.Set(1_700_000_000_000)
	bus := space.NewNotifyBus()
	t.Cleanup(bus.Close)
	m := uistate.New(db, bus, clk.Now, uistate.Options{})
	ctx := context.Background()

	mustPut(t, m, "ui_a", "ns", "k1", "ui", `1`, 0) // seq 1
	mustPut(t, m, "ui_a", "ns", "k1", "ui", `2`, 1) // wait: revision 1 update -> seq 2
	mustPut(t, m, "ui_b", "ns", "k1", "ui", `3`, 0) // seq 3

	events := dbEvents(t, db)
	if len(events) != 3 {
		t.Fatalf("events = %+v", events)
	}
	for i, ev := range events {
		if ev.Seq != int64(i+1) {
			t.Fatalf("event %d seq = %d", i, ev.Seq)
		}
	}
	if events[0].Op != "put" || events[0].Revision != 1 ||
		events[1].Revision != 2 || events[2].UI != "ui_b" {
		t.Fatalf("events = %+v", events)
	}

	// Reopen the database: sequence continues monotonically.
	if err := db.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	db = openProfile(t, path)
	m = uistate.New(db, bus, clk.Now, uistate.Options{})
	mustPut(t, m, "ui_a", "ns", "k2", "ui", `4`, 0)
	events = dbEvents(t, db)
	if len(events) != 4 || events[3].Seq != 4 {
		t.Fatalf("events after reopen = %+v", events)
	}

	// Replay from cursor 2: only seq 3 and 4.
	cctx, cancel := context.WithCancel(ctx)
	ch, done := startFeed(cctx, m, 2)
	ev3 := awaitEvent(t, ch)
	ev4 := awaitEvent(t, ch)
	if ev3.Seq != 3 || ev4.Seq != 4 || ev4.Key != "k2" {
		t.Fatalf("replay = %+v %+v", ev3, ev4)
	}
	cancel()
	if err := awaitFeedDone(t, done); err != nil {
		t.Fatalf("feed done: %v", err)
	}

	// Canceled context returns cleanly.
	canceled, stop := context.WithCancel(ctx)
	stop()
	if err := m.Feed(canceled, 4, func(uistate.Event) error { return nil }); err != nil {
		t.Fatalf("Feed canceled = %v", err)
	}
	// Waiting feed exits cleanly on cancellation.
	wctx, wcancel := context.WithCancel(ctx)
	_, wdone := startFeed(wctx, m, 4)
	wcancel()
	if err := awaitFeedDone(t, wdone); err != nil {
		t.Fatalf("waiting Feed canceled = %v", err)
	}
}

func TestFeedLiveNilNotifyBus(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "profile.db")
	db := openProfile(t, path)
	t.Cleanup(func() { _ = db.Close() })
	clk := &fakeClock{}
	clk.Set(1_700_000_000_000)
	// Nil notify bus and polling disabled: the in-process signal must deliver
	// local commits to Feed deterministically.
	m := uistate.New(db, nil, clk.Now, uistate.Options{PollInterval: -1})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	ch, done := startFeed(ctx, m, 0)
	mustPut(t, m, "ui_a", "ns", "k1", "ui", `1`, 0)
	ev := awaitEvent(t, ch)
	if ev.Seq != 1 || ev.Op != "put" || ev.Key != "k1" {
		t.Fatalf("live event = %+v", ev)
	}
	mustPut(t, m, "ui_a", "ns", "k1", "ui", `2`, 1)
	ev = awaitEvent(t, ch)
	if ev.Seq != 2 || ev.Revision != 2 {
		t.Fatalf("live update = %+v", ev)
	}
	if err := m.Delete(ctx, "ui_a", "ns", "k1", "ui"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	ev = awaitEvent(t, ch)
	if ev.Seq != 3 || ev.Op != "delete" {
		t.Fatalf("live delete = %+v", ev)
	}
	cancel()
	if err := awaitFeedDone(t, done); err != nil {
		t.Fatalf("feed done: %v", err)
	}
}

func TestFeedLiveNotifyBusAcrossManagers(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "profile.db")
	db := openProfile(t, path)
	t.Cleanup(func() { _ = db.Close() })
	clk := &fakeClock{}
	clk.Set(1_700_000_000_000)
	bus := space.NewNotifyBus()
	t.Cleanup(bus.Close)
	owner := uistate.New(db, bus, clk.Now, uistate.Options{PollInterval: -1})
	listener := uistate.New(db, bus, clk.Now, uistate.Options{PollInterval: -1})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ch, done := startFeed(ctx, listener, 0)

	if _, err := owner.Put(ctx, "ui_a", "ns", "k1", uistate.PutRequest{
		Scope: "ui", Value: raw(`1`),
	}); err != nil {
		t.Fatalf("owner put: %v", err)
	}
	ev := awaitEvent(t, ch)
	if ev.Seq != 1 || ev.Key != "k1" {
		t.Fatalf("bus live event = %+v", ev)
	}
	if _, err := owner.Put(ctx, "ui_a", "ns", "k2", uistate.PutRequest{
		Scope: "ui", Value: raw(`1`),
	}); err != nil {
		t.Fatalf("owner put2: %v", err)
	}
	ev = awaitEvent(t, ch)
	if ev.Seq != 2 || ev.Key != "k2" {
		t.Fatalf("bus live event2 = %+v", ev)
	}
	cancel()
	if err := awaitFeedDone(t, done); err != nil {
		t.Fatalf("feed done: %v", err)
	}
}

func TestDeleteScopeTx(t *testing.T) {
	t.Parallel()
	env := newEnv(t, uistate.Options{})
	ctx := context.Background()
	ch, unsub := env.bus.Subscribe(uistate.TopicChanged)
	defer unsub()
	awaitNotify := func() {
		t.Helper()
		select {
		case <-ch:
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for bus event")
		}
	}
	expectNoNotify := func() {
		t.Helper()
		select {
		case ev := <-ch:
			t.Fatalf("DeleteScopeTx published %+v", ev)
		default:
		}
	}

	mustPut(t, env.m, "ui_a", "ns", "k1", "chat:7", `1`, 0)
	mustPut(t, env.m, "ui_b", "ns", "k1", "chat:7", `2`, 0)
	mustPut(t, env.m, "ui_a", "ns", "k2", "chat:8", `3`, 0)
	mustPut(t, env.m, "ui_a", "ns", "k3", "ui", `4`, 0)
	for i := 0; i < 4; i++ {
		awaitNotify()
	}

	var removed int64
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		n, err := env.m.DeleteScopeTx(ctx, tx, "chat:7")
		removed = n
		return err
	}); err != nil {
		t.Fatalf("DeleteScopeTx: %v", err)
	}
	if removed != 2 {
		t.Fatalf("DeleteScopeTx removed = %d, want 2", removed)
	}
	events := dbEvents(t, env.db)
	if len(events) != 5 {
		t.Fatalf("events after scope delete = %+v", events)
	}
	sev := events[len(events)-1]
	if sev.Op != "scope_removed" || sev.Scope != "chat:7" || sev.UI != "" || sev.Namespace != "" ||
		sev.Key != "" || sev.Revision != 0 || sev.Seq != 5 {
		t.Fatalf("scope_removed event = %+v", sev)
	}
	for _, tc := range []struct{ ui, ns, key string }{{"ui_a", "ns", "k1"}, {"ui_b", "ns", "k1"}} {
		if _, err := env.m.Get(ctx, tc.ui, tc.ns, tc.key, "chat:7"); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("scope row %s/%s/%s survived: %v", tc.ui, tc.ns, tc.key, err)
		}
	}
	if _, err := env.m.Get(ctx, "ui_a", "ns", "k2", "chat:8"); err != nil {
		t.Fatalf("other scope row missing: %v", err)
	}
	// DeleteScopeTx never publishes; the caller publishes after commit.
	expectNoNotify()

	// Zero-row scope delete still appends scope_removed and advances the feed.
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		n, err := env.m.DeleteScopeTx(ctx, tx, "chat:7")
		removed = n
		return err
	}); err != nil {
		t.Fatalf("zero-row DeleteScopeTx: %v", err)
	}
	if removed != 0 {
		t.Fatalf("zero-row DeleteScopeTx removed = %d, want 0", removed)
	}
	events = dbEvents(t, env.db)
	if len(events) != 6 {
		t.Fatalf("events after zero-row scope delete = %+v", events)
	}
	if last := events[len(events)-1]; last.Op != "scope_removed" || last.Scope != "chat:7" || last.Seq != 6 {
		t.Fatalf("zero-row scope_removed event = %+v", last)
	}
	expectNoNotify()

	// Empty scope normalizes to the default "ui" scope.
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		n, err := env.m.DeleteScopeTx(ctx, tx, "")
		removed = n
		return err
	}); err != nil {
		t.Fatalf("default-scope DeleteScopeTx: %v", err)
	}
	if removed != 1 {
		t.Fatalf("default-scope DeleteScopeTx removed = %d, want 1", removed)
	}
	events = dbEvents(t, env.db)
	if last := events[len(events)-1]; last.Op != "scope_removed" || last.Scope != "ui" {
		t.Fatalf("default-scope scope_removed event = %+v", last)
	}
	if _, err := env.m.Get(ctx, "ui_a", "ns", "k3", "ui"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("default scope row survived: %v", err)
	}
	expectNoNotify()

	// Validation matches DeleteScope and appends no event.
	var badErr error
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, badErr = env.m.DeleteScopeTx(ctx, tx, "Chat:7")
		return nil
	}); err != nil {
		t.Fatalf("invalid-scope DeleteScopeTx tx: %v", err)
	}
	if !apperr.Is(badErr, apperr.CodeValidation) {
		t.Fatalf("invalid-scope DeleteScopeTx err = %v, want validation", badErr)
	}
	if len(dbEvents(t, env.db)) != len(events) {
		t.Fatalf("invalid-scope DeleteScopeTx appended events")
	}
	expectNoNotify()
}

func TestNotifyBusPublish(t *testing.T) {
	t.Parallel()
	env := newEnv(t, uistate.Options{})
	ch, unsub := env.bus.Subscribe(uistate.TopicChanged)
	defer unsub()

	awaitBus := func(t *testing.T) space.Event {
		t.Helper()
		select {
		case ev := <-ch:
			return ev
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for notify bus event")
			return space.Event{}
		}
	}
	expectNoBus := func(t *testing.T) {
		t.Helper()
		select {
		case ev := <-ch:
			t.Fatalf("unexpected notify %+v", ev)
		default:
		}
	}

	ctx := context.Background()
	mustPut(t, env.m, "ui_a", "ns", "k1", "ui", `1`, 0)
	ev := awaitBus(t)
	if ev.Topic != uistate.TopicChanged || ev.Payload != int64(1) {
		t.Fatalf("put notify = %+v", ev)
	}

	// Failed conflict does not publish.
	if _, err := env.m.Put(ctx, "ui_a", "ns", "k1", uistate.PutRequest{
		Scope: "ui", Revision: 7, Value: raw(`2`),
	}); !apperr.Is(err, apperr.CodeUIStateConflict) {
		t.Fatalf("conflict err = %v", err)
	}
	expectNoBus(t)

	if err := env.m.Delete(ctx, "ui_a", "ns", "k1", "ui"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	ev = awaitBus(t)
	if ev.Payload != int64(2) {
		t.Fatalf("delete notify = %+v", ev)
	}

	// Zero-row namespace delete does not publish.
	if n, err := env.m.DeleteNamespace(ctx, "ui_a", "ns", "ui"); err != nil || n != 0 {
		t.Fatalf("empty namespace delete = %d, err=%v", n, err)
	}
	expectNoBus(t)

	// Zero-row scope delete publishes.
	if n, err := env.m.DeleteScope(ctx, "chat:99"); err != nil || n != 0 {
		t.Fatalf("scope delete = %d, err=%v", n, err)
	}
	ev = awaitBus(t)
	if ev.Payload != int64(3) {
		t.Fatalf("scope notify = %+v", ev)
	}

	// PublishChanged wakes subscribers directly.
	env.m.PublishChanged()
	ev = awaitBus(t)
	if ev.Topic != uistate.TopicChanged {
		t.Fatalf("PublishChanged = %+v", ev)
	}
}

func TestFeedStaleFutureRetentionAndResetHook(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("retention window and stale or future cursors", func(t *testing.T) {
		env := newEnv(t, uistate.Options{FeedRetention: 3, PollInterval: -1})
		m := env.m
		for i := 1; i <= 5; i++ {
			mustPut(t, m, "ui_a", "ns", "k"+string(rune('0'+i)), "ui", `1`, 0)
		}
		events := dbEvents(t, env.db)
		if len(events) != 3 || events[0].Seq != 3 || events[1].Seq != 4 || events[2].Seq != 5 {
			t.Fatalf("retained events = %+v", events)
		}
		if next := nextSeq(t, env.db); next != 6 {
			t.Fatalf("next_seq = %d", next)
		}

		// Boundary cursor = oldest-1 replays the full retained window.
		cctx, cancel := context.WithCancel(ctx)
		ch, done := startFeed(cctx, m, 2)
		for want := int64(3); want <= 5; want++ {
			ev := awaitEvent(t, ch)
			if ev.Seq != want {
				t.Fatalf("boundary replay seq = %d, want %d", ev.Seq, want)
			}
		}
		cancel()
		if err := awaitFeedDone(t, done); err != nil {
			t.Fatalf("boundary feed: %v", err)
		}

		// Cursor older than retention -> single synthetic reset at last seq.
		env.clk.Set(1_700_000_009_000)
		cctx, cancel = context.WithCancel(ctx)
		ch, done = startFeed(cctx, m, 1)
		ev := awaitEvent(t, ch)
		if ev.Op != "reset" || ev.Seq != 5 || ev.UI != "" || ev.Namespace != "" || ev.Key != "" || ev.Scope != "" {
			t.Fatalf("stale reset = %+v", ev)
		}
		cancel()
		if err := awaitFeedDone(t, done); err != nil {
			t.Fatalf("stale feed: %v", err)
		}

		// Future cursor -> single synthetic reset at last seq.
		cctx, cancel = context.WithCancel(ctx)
		ch, done = startFeed(cctx, m, 6)
		ev = awaitEvent(t, ch)
		if ev.Op != "reset" || ev.Seq != 5 {
			t.Fatalf("future reset = %+v", ev)
		}
		cancel()
		if err := awaitFeedDone(t, done); err != nil {
			t.Fatalf("future feed: %v", err)
		}

		// Stale reset then streams future events.
		cctx, cancel = context.WithCancel(ctx)
		ch, done = startFeed(cctx, m, 1)
		ev = awaitEvent(t, ch)
		if ev.Op != "reset" || ev.Seq != 5 {
			t.Fatalf("stale-then-live reset = %+v", ev)
		}
		mustPut(t, m, "ui_a", "ns", "k6", "ui", `1`, 0)
		ev = awaitEvent(t, ch)
		if ev.Seq != 6 || ev.Op != "put" || ev.Key != "k6" {
			t.Fatalf("stale-then-live next = %+v", ev)
		}
		cancel()
		if err := awaitFeedDone(t, done); err != nil {
			t.Fatalf("stale-then-live feed: %v", err)
		}
		// Window stayed contiguous after pruning seq 3.
		events = dbEvents(t, env.db)
		if len(events) != 3 || events[0].Seq != 4 || events[1].Seq != 5 || events[2].Seq != 6 {
			t.Fatalf("post-live retained = %+v", events)
		}

		// Negative cursor is validation.
		if err := m.Feed(ctx, -1, func(uistate.Event) error { return nil }); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("negative cursor = %v", err)
		}
	})

	t.Run("fresh feed cursors", func(t *testing.T) {
		env := newEnv(t, uistate.Options{PollInterval: -1})
		m := env.m
		// Future cursor on empty feed -> reset seq 0.
		cctx, cancel := context.WithCancel(ctx)
		ch, done := startFeed(cctx, m, 1)
		ev := awaitEvent(t, ch)
		if ev.Op != "reset" || ev.Seq != 0 {
			t.Fatalf("fresh future reset = %+v", ev)
		}
		cancel()
		if err := awaitFeedDone(t, done); err != nil {
			t.Fatalf("fresh future feed: %v", err)
		}
		// Cursor 0 on empty feed waits without reset and cancels cleanly.
		cctx, cancel = context.WithCancel(ctx)
		ch, done = startFeed(cctx, m, 0)
		select {
		case ev := <-ch:
			t.Fatalf("unexpected event on empty feed: %+v", ev)
		default:
		}
		cancel()
		if err := awaitFeedDone(t, done); err != nil {
			t.Fatalf("fresh empty feed: %v", err)
		}
	})

	t.Run("reset hook coherent feed", func(t *testing.T) {
		env := newEnv(t, uistate.Options{PollInterval: -1})
		m := env.m
		mustPut(t, m, "ui_a", "ns", "k1", "ui", `1`, 0) // seq 1
		mustPut(t, m, "ui_b", "ns", "k1", "ui", `1`, 0) // seq 2

		// Start a live wait at the last seq; reset hook + PublishChanged wakes it.
		cctx, cancel := context.WithCancel(ctx)
		defer cancel()
		ch, done := startFeed(cctx, m, 2)

		if err := env.db.Write(ctx, func(tx storage.Tx) error {
			return m.ResetTx(ctx, tx)
		}); err != nil {
			t.Fatalf("ResetTx: %v", err)
		}
		// ResetTx itself does not publish; integration calls PublishChanged.
		m.PublishChanged()
		ev := awaitEvent(t, ch)
		if ev.Op != "reset" || ev.Seq != 3 {
			t.Fatalf("reset hook live event = %+v", ev)
		}
		cancel()
		if err := awaitFeedDone(t, done); err != nil {
			t.Fatalf("reset hook feed: %v", err)
		}

		if n := queryInt(t, env.db, `SELECT COUNT(*) FROM ui_state`); n != 0 {
			t.Fatalf("reset left %d rows", n)
		}
		events := dbEvents(t, env.db)
		if len(events) != 1 || events[0].Seq != 3 || events[0].Op != "reset" || events[0].UI != "" || events[0].Key != "" {
			t.Fatalf("reset events = %+v", events)
		}
		if next := nextSeq(t, env.db); next != 4 {
			t.Fatalf("reset next_seq = %d", next)
		}

		// Old cursor 0 is stale -> synthetic reset at seq 3.
		cctx2, cancel2 := context.WithCancel(ctx)
		ch2, done2 := startFeed(cctx2, m, 0)
		ev = awaitEvent(t, ch2)
		if ev.Op != "reset" || ev.Seq != 3 {
			t.Fatalf("old cursor after reset = %+v", ev)
		}
		cancel2()
		if err := awaitFeedDone(t, done2); err != nil {
			t.Fatalf("old cursor feed: %v", err)
		}

		// Cursor at old last seq replays the persisted reset event.
		cctx3, cancel3 := context.WithCancel(ctx)
		ch3, done3 := startFeed(cctx3, m, 2)
		ev = awaitEvent(t, ch3)
		if ev.Op != "reset" || ev.Seq != 3 {
			t.Fatalf("current cursor after reset = %+v", ev)
		}
		cancel3()
		if err := awaitFeedDone(t, done3); err != nil {
			t.Fatalf("current cursor feed: %v", err)
		}

		// New writes after reset continue from seq 4.
		mustPut(t, m, "ui_c", "ns", "k1", "ui", `1`, 0)
		events = dbEvents(t, env.db)
		if len(events) != 2 || events[0].Seq != 3 || events[0].Op != "reset" ||
			events[1].Seq != 4 || events[1].Op != "put" {
			t.Fatalf("post-reset events = %+v", events)
		}
	})
}

func TestPublishChangedWakesNilBusFeed(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "profile.db")
	db := openProfile(t, path)
	t.Cleanup(func() { _ = db.Close() })
	clk := &fakeClock{}
	clk.Set(1_700_000_000_000)
	owner := uistate.New(db, nil, clk.Now, uistate.Options{PollInterval: -1})
	listener := uistate.New(db, nil, clk.Now, uistate.Options{PollInterval: -1})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ch, done := startFeed(ctx, listener, 0)

	if _, err := owner.Put(ctx, "ui_a", "ns", "k1", uistate.PutRequest{
		Scope: "ui", Value: raw(`1`),
	}); err != nil {
		t.Fatalf("owner put: %v", err)
	}
	listener.PublishChanged()
	ev := awaitEvent(t, ch)
	if ev.Seq != 1 || ev.Key != "k1" {
		t.Fatalf("published wake event = %+v", ev)
	}
	cancel()
	if err := awaitFeedDone(t, done); err != nil {
		t.Fatalf("feed done: %v", err)
	}
}
