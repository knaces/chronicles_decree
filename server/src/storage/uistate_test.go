package storage_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/storage"
)

// putUIState writes one value row without limits and returns it.
func putUIState(t *testing.T, store *storage.Manager, uiID, namespace, key, scope, value string) storage.UIStateRow {
	t.Helper()
	row, created, err := store.PutUIState(context.Background(), storage.UIStateWrite{
		UIID: uiID, Namespace: namespace, Key: key, Scope: scope,
		Value: json.RawMessage(value), HasValue: true,
	})
	if err != nil {
		t.Fatalf("PutUIState %s: %v", key, err)
	}
	if !created {
		t.Fatalf("PutUIState %s: row already existed", key)
	}
	return row
}

// TestProfileUIStateMigrationFromV20 pins the append-only upgrade: a profile
// at version 20 gets the ui_state table back through v21 and the editor token
// columns through v22.
func TestProfileUIStateMigrationFromV20(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	store, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	ctx := context.Background()
	if _, err := store.Core().ExecContext(ctx, `DROP TABLE ui_state`); err != nil {
		t.Fatalf("drop ui_state: %v", err)
	}
	if _, err := store.Core().ExecContext(ctx, `DELETE FROM schema_version`); err != nil {
		t.Fatalf("clear schema_version: %v", err)
	}
	if _, err := store.Core().ExecContext(ctx, `INSERT INTO schema_version (version) VALUES (20)`); err != nil {
		t.Fatalf("pin version 20: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close v20: %v", err)
	}

	upgraded, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("reopen v20 profile: %v", err)
	}
	t.Cleanup(func() { _ = upgraded.Close() })
	var version int
	if err := upgraded.Core().QueryRow(
		`SELECT COALESCE(MAX(version), 0) FROM schema_version`).Scan(&version); err != nil {
		t.Fatalf("schema_version: %v", err)
	}
	if version != 22 {
		t.Fatalf("schema version = %d, want 22", version)
	}
	var table int
	if err := upgraded.Core().QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'ui_state'`).Scan(&table); err != nil {
		t.Fatalf("ui_state lookup: %v", err)
	}
	if table != 1 {
		t.Fatal("ui_state table was not recreated")
	}
}

// TestPutGetUIState pins create/update revisions and byte accounting.
func TestPutGetUIState(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	value := `{"a":1,"note":"héllo"}`
	created := putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", value)
	if created.Revision != 1 {
		t.Fatalf("revision = %d, want 1", created.Revision)
	}
	if created.SchemaVersion != 1 {
		t.Fatalf("schema version = %d, want 1", created.SchemaVersion)
	}
	if created.Bytes != int64(len(value)) {
		t.Fatalf("bytes = %d, want %d", created.Bytes, len(value))
	}

	got, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "k.1", "ui")
	if err != nil {
		t.Fatalf("GetUIState: %v", err)
	}
	if string(got.Value) != value || got.Revision != 1 || got.Bytes != int64(len(value)) {
		t.Fatalf("row = %+v", got)
	}

	updated, createdNow, err := store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":2}`), HasValue: true, Revision: 1, SchemaVersion: 3,
	})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if createdNow || updated.Revision != 2 || updated.SchemaVersion != 3 {
		t.Fatalf("update = %+v created=%v", updated, createdNow)
	}
	if updated.Bytes != int64(len(`{"a":2}`)) {
		t.Fatalf("updated bytes = %d", updated.Bytes)
	}

	if _, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "missing", "ui"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("missing row = %v, want ErrNotFound", err)
	}
}

// TestPutUIStateRevisions pins the create/update token matrix.
func TestPutUIStateRevisions(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1}`)

	_, _, err := store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":2}`), HasValue: true, Revision: 0,
	})
	var conflict *storage.UIStateConflictError
	if !errors.Is(err, storage.ErrUIStateConflict) || !errors.As(err, &conflict) {
		t.Fatalf("create race = %v", err)
	}
	if conflict.Current == nil || conflict.Current.Revision != 1 {
		t.Fatalf("conflict current = %+v", conflict.Current)
	}

	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":2}`), HasValue: true, Revision: 7,
	})
	if !errors.Is(err, storage.ErrUIStateConflict) {
		t.Fatalf("revision mismatch = %v", err)
	}

	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.9", Scope: "ui",
		Value: json.RawMessage(`{"a":2}`), HasValue: true, Revision: 1,
	})
	if !errors.Is(err, storage.ErrUIStateConflict) {
		t.Fatalf("create with token = %v", err)
	}

	overwritten, _, err := store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":3}`), HasValue: true, Overwrite: true,
	})
	if err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	if overwritten.Revision != 2 {
		t.Fatalf("overwrite revision = %d", overwritten.Revision)
	}
}

// TestReadUIStateFilters pins namespace/key/scope selection and ordering.
func TestReadUIStateFilters(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"v":1}`)
	putUIState(t, store, "ui_alpha", "ns_one", "k.2", "ui", `{"v":2}`)
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "chat:7", `{"v":3}`)
	putUIState(t, store, "ui_alpha", "ns_two", "k.1", "ui", `{"v":4}`)
	putUIState(t, store, "ui_beta", "ns_one", "k.1", "ui", `{"v":5}`)

	rows, err := store.ReadUIState(ctx, "ui_alpha",
		[]string{"ui", "chat:7"},
		map[string][]string{"ns_one": {"k.1"}})
	if err != nil {
		t.Fatalf("ReadUIState: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("rows = %+v", rows)
	}
	if rows[0].Scope != "chat:7" || rows[1].Scope != "ui" {
		t.Fatalf("scopes = %q, %q", rows[0].Scope, rows[1].Scope)
	}

	rows, err = store.ReadUIState(ctx, "ui_alpha", []string{"ui"}, map[string][]string{"ns_one": nil})
	if err != nil {
		t.Fatalf("namespace-wide read: %v", err)
	}
	if len(rows) != 2 || rows[0].Key != "k.1" || rows[1].Key != "k.2" {
		t.Fatalf("namespace rows = %+v", rows)
	}

	rows, err = store.ReadUIState(ctx, "ui_alpha", []string{"ui"}, map[string][]string{"ns_two": {"k.1"}})
	if err != nil || len(rows) != 1 || rows[0].Namespace != "ns_two" {
		t.Fatalf("single namespace = %+v, err=%v", rows, err)
	}

	empty, err := store.ReadUIState(ctx, "ui_alpha", []string{"ui"}, map[string][]string{})
	if err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("empty select = %+v, err=%v", empty, err)
	}

	none, err := store.ReadUIState(ctx, "ui_alpha", []string{"ui"}, map[string][]string{"ns_one": {"k.9"}})
	if err != nil || none == nil || len(none) != 0 {
		t.Fatalf("missing key = %+v, err=%v", none, err)
	}
}

// TestIndexUIState pins metadata-only listing and filters.
func TestIndexUIState(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1}`)
	putUIState(t, store, "ui_alpha", "ns_one", "k.2", "chat:7", `{"a":2}`)
	putUIState(t, store, "ui_alpha", "ns_two", "k.1", "ui", `{"a":3}`)
	putUIState(t, store, "ui_beta", "ns_one", "k.1", "ui", `{"a":4}`)

	all, err := store.IndexUIState(ctx, "ui_alpha", "", "")
	if err != nil {
		t.Fatalf("IndexUIState: %v", err)
	}
	if len(all) != 3 {
		t.Fatalf("all = %+v", all)
	}
	for _, row := range all {
		if row.Bytes == 0 {
			t.Fatalf("index row missing bytes: %+v", row)
		}
	}

	scoped, err := store.IndexUIState(ctx, "ui_alpha", "ui", "")
	if err != nil || len(scoped) != 2 {
		t.Fatalf("scope filter = %+v, err=%v", scoped, err)
	}
	narrowed, err := store.IndexUIState(ctx, "ui_alpha", "ui", "ns_one")
	if err != nil || len(narrowed) != 1 || narrowed[0].Key != "k.1" {
		t.Fatalf("namespace filter = %+v, err=%v", narrowed, err)
	}
}

// TestUIStateUsage pins the per-UI row/byte counters.
func TestUIStateUsage(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	usage, err := store.UIStateUsage(ctx, "ui_alpha")
	if err != nil {
		t.Fatalf("UIStateUsage empty: %v", err)
	}
	if usage.Rows != 0 || usage.Bytes != 0 {
		t.Fatalf("empty usage = %+v", usage)
	}
	first := putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1}`)
	second := putUIState(t, store, "ui_alpha", "ns_one", "k.2", "ui", `{"a":22}`)
	putUIState(t, store, "ui_beta", "ns_one", "k.1", "ui", `{"a":1}`)

	usage, err = store.UIStateUsage(ctx, "ui_alpha")
	if err != nil {
		t.Fatalf("UIStateUsage: %v", err)
	}
	if usage.Rows != 2 || usage.Bytes != first.Bytes+second.Bytes {
		t.Fatalf("usage = %+v", usage)
	}
}

// TestListUIStateUsage pins the per-ui aggregate: ordering, counts, bytes,
// and the empty table.
func TestListUIStateUsage(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	empty, err := store.ListUIStateUsage(ctx)
	if err != nil {
		t.Fatalf("ListUIStateUsage empty: %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("empty usage = %+v", empty)
	}

	alpha := putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1}`)
	betaOne := putUIState(t, store, "ui_beta", "ns_one", "k.1", "ui", `{"b":22}`)
	betaTwo := putUIState(t, store, "ui_beta", "ns_two", "k.2", "chat:7", `{"c":333}`)

	got, err := store.ListUIStateUsage(ctx)
	if err != nil {
		t.Fatalf("ListUIStateUsage: %v", err)
	}
	want := []storage.UIStateUISummary{
		{UIID: "ui_alpha", Rows: 1, Bytes: alpha.Bytes},
		{UIID: "ui_beta", Rows: 2, Bytes: betaOne.Bytes + betaTwo.Bytes},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("usage = %+v, want %+v", got, want)
	}
}

// TestOpenProfileReadOnly pins that the inspection path never creates or
// writes a profile and still serves the aggregate read.
func TestOpenProfileReadOnly(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if _, err := storage.OpenProfileReadOnly(dir); err == nil {
		t.Fatal("missing profile opened read-only")
	}
	if _, err := os.Stat(filepath.Join(dir, storage.ProfileFile)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("read-only open created profile.db: %v", err)
	}

	write, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	row := putUIState(t, write, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1}`)
	if err := write.Close(); err != nil {
		t.Fatalf("close writer: %v", err)
	}

	ro, err := storage.OpenProfileReadOnly(dir)
	if err != nil {
		t.Fatalf("OpenProfileReadOnly: %v", err)
	}
	var queryOnly int
	if err := ro.Core().QueryRow(`PRAGMA query_only`).Scan(&queryOnly); err != nil {
		t.Fatalf("query_only: %v", err)
	}
	if queryOnly != 1 {
		t.Fatalf("query_only = %d, want 1", queryOnly)
	}
	if _, err := ro.Core().ExecContext(context.Background(), `DELETE FROM ui_state`); err == nil {
		t.Fatal("read-only profile accepted a write")
	}
	usage, err := ro.ListUIStateUsage(context.Background())
	if err != nil {
		t.Fatalf("ListUIStateUsage read-only: %v", err)
	}
	if len(usage) != 1 || usage[0].UIID != "ui_alpha" || usage[0].Rows != 1 {
		t.Fatalf("read-only usage = %+v", usage)
	}
	if err := ro.Close(); err != nil {
		t.Fatalf("close read-only: %v", err)
	}

	check, err := storage.Open(dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	t.Cleanup(func() { _ = check.Close() })
	if got, err := check.GetUIState(context.Background(), "ui_alpha", "ns_one", "k.1", "ui"); err != nil ||
		string(got.Value) != `{"a":1}` || got.Bytes != row.Bytes {
		t.Fatalf("row after inspection = %+v, err=%v", got, err)
	}
}

// TestUIStateLimitsRollback pins that a rejected write leaves the row and the
// counters untouched.
func TestUIStateLimitsRollback(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	original := putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1}`)

	// One document larger than the per-UI byte cap is rejected as too large.
	_, _, err := store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":2}`), HasValue: true, Revision: 1,
		Limits: storage.UIStateLimits{BytesPerUI: 4},
	})
	var tooLarge *storage.UIStateTooLargeError
	if !errors.Is(err, storage.ErrUIStateTooLarge) || !errors.As(err, &tooLarge) {
		t.Fatalf("oversized value = %v", err)
	}
	if tooLarge.Cap != 4 || tooLarge.Bytes != int64(len(`{"a":2}`)) {
		t.Fatalf("too large = %+v", tooLarge)
	}

	// Aggregate growth past the cap is a limit error. The new document is
	// smaller than the cap, but both rows together are not.
	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.2", Scope: "ui",
		Value: json.RawMessage(`{"b":2}`), HasValue: true,
		Limits: storage.UIStateLimits{BytesPerUI: original.Bytes + 3},
	})
	var limit *storage.UIStateLimitError
	if !errors.Is(err, storage.ErrUIStateLimit) || !errors.As(err, &limit) || limit.Limit != "bytesPerUI" {
		t.Fatalf("bytes cap = %v", err)
	}

	// Row cap: one existing row, cap of one, a second row is rejected.
	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.2", Scope: "ui",
		Value: json.RawMessage(`{"b":2}`), HasValue: true,
		Limits: storage.UIStateLimits{RowsPerUI: 1},
	})
	if !errors.Is(err, storage.ErrUIStateLimit) {
		t.Fatalf("rows cap = %v", err)
	}

	// Profile cap counts every UI id.
	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_beta", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"c":3}`), HasValue: true,
		Limits: storage.UIStateLimits{BytesPerProfile: original.Bytes},
	})
	if !errors.Is(err, storage.ErrUIStateLimit) {
		t.Fatalf("profile cap = %v", err)
	}

	row, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "k.1", "ui")
	if err != nil {
		t.Fatalf("row after rejected writes: %v", err)
	}
	if string(row.Value) != `{"a":1}` || row.Revision != 1 {
		t.Fatalf("row changed by rejected write: %+v", row)
	}
	if _, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "k.2", "ui"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("rejected insert left a row: %v", err)
	}
	if _, err := store.GetUIState(ctx, "ui_beta", "ns_one", "k.1", "ui"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("profile cap left a row: %v", err)
	}
}

// TestUIStatePatch pins json_patch running on the driver: merge, null delete,
// non-object rejection, and byte accounting of the patched document.
func TestUIStatePatch(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1,"b":{"c":2}}`)

	patched, _, err := store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Patch: json.RawMessage(`{"b":{"d":3},"e":null}`), HasPatch: true, Revision: 1,
	})
	if err != nil {
		t.Fatalf("patch: %v", err)
	}
	var merged map[string]any
	if err := json.Unmarshal(patched.Value, &merged); err != nil {
		t.Fatalf("patched value %q: %v", patched.Value, err)
	}
	if merged["a"] != float64(1) {
		t.Fatalf("merged = %#v", merged)
	}
	if _, ok := merged["e"]; ok {
		t.Fatalf("null patch did not delete the key: %#v", merged)
	}
	b, _ := merged["b"].(map[string]any)
	if b["c"] != float64(2) || b["d"] != float64(3) {
		t.Fatalf("nested merge = %#v", b)
	}
	if patched.Bytes != int64(len(patched.Value)) {
		t.Fatalf("patched bytes = %d, len = %d", patched.Bytes, len(patched.Value))
	}
	if patched.Revision != 2 || patched.SchemaVersion != 1 {
		t.Fatalf("patch metadata = %+v", patched)
	}

	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Patch: json.RawMessage(`[1,2]`), HasPatch: true, Revision: 2,
	})
	if !errors.Is(err, storage.ErrUIStateNotObject) {
		t.Fatalf("array patch = %v", err)
	}

	putUIState(t, store, "ui_alpha", "ns_one", "k.2", "ui", `5`)
	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.2", Scope: "ui",
		Patch: json.RawMessage(`{"a":1}`), HasPatch: true, Revision: 1,
	})
	if !errors.Is(err, storage.ErrUIStateNotObject) {
		t.Fatalf("scalar current = %v", err)
	}

	_, _, err = store.PutUIState(ctx, storage.UIStateWrite{
		UIID: "ui_alpha", Namespace: "ns_one", Key: "k.3", Scope: "ui",
		Patch: json.RawMessage(`{"a":1}`), HasPatch: true,
	})
	if !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("patch on absent row = %v", err)
	}
}

// TestUIStateQueryPlans pins the scoped read and scope delete index use.
func TestUIStateQueryPlans(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"a":1}`)

	// A namespace-wide select cannot use the primary key (key is
	// unconstrained), so it must fall back to the (ui_id, scope) index.
	read := explainQueryPlan(t, store.Core(),
		`SELECT ui_id, namespace, key, scope, revision, schema_version, updated_at, bytes, value
		   FROM ui_state
		  WHERE ui_id = ? AND ((namespace = ? AND scope IN (?)))
		  ORDER BY namespace, key, scope`,
		"ui_alpha", "ns_one", "ui")
	if !strings.Contains(strings.Join(read, " "), "idx_ui_state_ui_scope") {
		t.Fatalf("scoped read plan = %v", read)
	}
	for _, row := range read {
		if strings.Contains(row, "SCAN ui_state") {
			t.Fatalf("scoped read scans the table: %v", read)
		}
	}

	deleted := explainQueryPlan(t, store.Core(), `DELETE FROM ui_state WHERE scope = ?`, "chat:7")
	if !strings.Contains(strings.Join(deleted, " "), "idx_ui_state_scope") {
		t.Fatalf("scope delete plan = %v", deleted)
	}
	if len(deleted) == 0 {
		t.Fatal("scope delete has no plan rows")
	}
}

// TestRelabelUIState pins move, no-op, collision, and overwrite.
func TestRelabelUIState(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"v":"alpha"}`)
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "chat:7", `{"v":"alpha-chat"}`)

	moved, err := store.RelabelUIState(ctx, "ui_alpha", "ui_beta", false)
	if err != nil {
		t.Fatalf("relabel: %v", err)
	}
	if moved != 2 {
		t.Fatalf("moved = %d, want 2", moved)
	}
	if _, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "k.1", "ui"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("source row survived: %v", err)
	}
	if row, err := store.GetUIState(ctx, "ui_beta", "ns_one", "k.1", "ui"); err != nil ||
		!strings.Contains(string(row.Value), "alpha") {
		t.Fatalf("target row = %+v, err=%v", row, err)
	}

	noop, err := store.RelabelUIState(ctx, "ui_alpha", "ui_beta", false)
	if err != nil || noop != 0 {
		t.Fatalf("no-op relabel = %d, err=%v", noop, err)
	}

	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"v":"collide"}`)
	if _, err := store.RelabelUIState(ctx, "ui_alpha", "ui_beta", false); !errors.Is(err, storage.ErrRelabelConflict) {
		t.Fatalf("collision = %v, want ErrRelabelConflict", err)
	}
	if row, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "k.1", "ui"); err != nil ||
		!strings.Contains(string(row.Value), "collide") {
		t.Fatalf("collision moved the source: %+v, err=%v", row, err)
	}

	overwritten, err := store.RelabelUIState(ctx, "ui_alpha", "ui_beta", true)
	if err != nil {
		t.Fatalf("overwrite relabel: %v", err)
	}
	if overwritten != 1 {
		t.Fatalf("overwrite moved = %d, want 1", overwritten)
	}
	row, err := store.GetUIState(ctx, "ui_beta", "ns_one", "k.1", "ui")
	if err != nil || !strings.Contains(string(row.Value), "collide") {
		t.Fatalf("overwritten target = %+v, err=%v", row, err)
	}
	if row, err := store.GetUIState(ctx, "ui_beta", "ns_one", "k.1", "chat:7"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("overwrite kept the old target row: %+v, err=%v", row, err)
	}
}

// TestDeleteChatClearsUIStateScope pins the delete order: the chat scope rows
// of every UI id go before the chat file does, other scopes stay.
func TestDeleteChatClearsUIStateScope(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	otherID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat other: %v", err)
	}
	scope := "chat:" + strconv.FormatInt(chatID, 10)
	otherScope := "chat:" + strconv.FormatInt(otherID, 10)
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", scope, `{"v":1}`)
	putUIState(t, store, "ui_beta", "ns_one", "k.1", scope, `{"v":2}`)
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", otherScope, `{"v":3}`)
	putUIState(t, store, "ui_alpha", "ns_one", "k.1", "ui", `{"v":4}`)

	if err := store.DeleteChat(ctx, chatID); err != nil {
		t.Fatalf("DeleteChat: %v", err)
	}
	for _, uiID := range []string{"ui_alpha", "ui_beta"} {
		if _, err := store.GetUIState(ctx, uiID, "ns_one", "k.1", scope); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("%s chat scope row survived: %v", uiID, err)
		}
	}
	if _, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "k.1", otherScope); err != nil {
		t.Fatalf("other chat scope removed: %v", err)
	}
	if _, err := store.GetUIState(ctx, "ui_alpha", "ns_one", "k.1", "ui"); err != nil {
		t.Fatalf("ui scope removed: %v", err)
	}
	if _, err := store.Chat(ctx, chatID); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("chat file survived: %v", err)
	}
}

// explainQueryPlan returns the detail column of every plan row.
func explainQueryPlan(t *testing.T, db *sql.DB, query string, args ...any) []string {
	t.Helper()
	rows, err := db.Query(`EXPLAIN QUERY PLAN `+query, args...)
	if err != nil {
		t.Fatalf("explain %q: %v", query, err)
	}
	defer func() { _ = rows.Close() }()
	var details []string
	for rows.Next() {
		var id, parent, aux int64
		var detail string
		if err := rows.Scan(&id, &parent, &aux, &detail); err != nil {
			t.Fatalf("scan plan: %v", err)
		}
		details = append(details, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("explain %q: %v", query, err)
	}
	return details
}
