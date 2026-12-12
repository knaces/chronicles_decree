package uistate_test

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/uistate"
)

func newManager(t *testing.T) *uistate.Manager {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})
	return uistate.New(store)
}

// TestValidationMatrix pins the addressing grammar, including the reserved UI
// ids the static host owns.
func TestValidationMatrix(t *testing.T) {
	t.Parallel()
	validIDs := []string{"default", "ui_alpha", "a", "pl4in", strings.Repeat("a", 32)}
	for _, id := range validIDs {
		if !uistate.ValidateUIID(id) {
			t.Fatalf("ValidateUIID(%q) = false", id)
		}
	}
	invalidIDs := []string{
		"", "admin", "chats", "ui-state", "src", "Upper", "-lead", "_lead",
		"has space", "ui.dot", strings.Repeat("a", 33),
	}
	for _, id := range invalidIDs {
		if uistate.ValidateUIID(id) {
			t.Fatalf("ValidateUIID(%q) = true", id)
		}
	}

	for _, namespace := range []string{"ns_one", "ns-one", "a", strings.Repeat("n", 48)} {
		if !uistate.ValidateNamespace(namespace) {
			t.Fatalf("ValidateNamespace(%q) = false", namespace)
		}
	}
	for _, namespace := range []string{"", "Ns", "1ns", "ns one", strings.Repeat("n", 49)} {
		if uistate.ValidateNamespace(namespace) {
			t.Fatalf("ValidateNamespace(%q) = true", namespace)
		}
	}

	for _, key := range []string{
		"k.1", "k-1", "0start", strings.Repeat("k", 64),
		"safeMode", "lastChatId", "A", "Layout.Shell-1",
	} {
		if !uistate.ValidateKey(key) {
			t.Fatalf("ValidateKey(%q) = false", key)
		}
	}
	for _, key := range []string{"", "chat:7", "_lead", ".lead", "-lead", "has space", strings.Repeat("k", 65)} {
		if uistate.ValidateKey(key) {
			t.Fatalf("ValidateKey(%q) = true", key)
		}
	}

	for _, scope := range []string{"ui", "chat:7", "chat:A-b_c.1", "kind123456789012:1"} {
		if !uistate.ValidateScope(scope) {
			t.Fatalf("ValidateScope(%q) = false", scope)
		}
	}
	for _, scope := range []string{"", "UI", "chat:", "chat", ":7", "chat: space", "chat:7 ", "Chat:7"} {
		if uistate.ValidateScope(scope) {
			t.Fatalf("ValidateScope(%q) = true", scope)
		}
	}
}

// TestCreateUpdateConflicts pins the create, update, overwrite, and restart
// revision rules.
func TestCreateUpdateConflicts(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	created, isNew, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":1}`),
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if !isNew || created.Revision != 1 || created.SchemaVersion != 1 {
		t.Fatalf("created = %+v new=%v", created, isNew)
	}
	if created.Bytes != int64(len(`{"a":1}`)) {
		t.Fatalf("bytes = %d", created.Bytes)
	}

	_, _, err = m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":2}`),
	})
	var conflict *uistate.ConflictError
	if !errors.Is(err, uistate.ErrConflict) || !errors.As(err, &conflict) {
		t.Fatalf("create race = %v", err)
	}
	if conflict.Current == nil || conflict.Current.Revision != 1 {
		t.Fatalf("conflict current = %+v", conflict.Current)
	}

	updated, isNew, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":3}`), Revision: 1, SchemaVersion: 2,
	})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if isNew || updated.Revision != 2 || updated.SchemaVersion != 2 {
		t.Fatalf("updated = %+v new=%v", updated, isNew)
	}

	_, _, err = m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":4}`), Revision: 7,
	})
	if !errors.As(err, &conflict) || conflict.Current == nil || conflict.Current.Revision != 2 {
		t.Fatalf("mismatch = %v", err)
	}

	overwritten, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":5}`), Overwrite: true,
	})
	if err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	if overwritten.Revision != 3 {
		t.Fatalf("overwrite revision = %d", overwritten.Revision)
	}

	if err := m.Delete(ctx, "ui_alpha", "ns_one", "k.1", "ui"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	restarted, isNew, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":6}`),
	})
	if err != nil {
		t.Fatalf("recreate: %v", err)
	}
	if !isNew || restarted.Revision != 1 || restarted.SchemaVersion != 1 {
		t.Fatalf("restarted = %+v new=%v", restarted, isNew)
	}
}

// TestPatch pins patch merging on the real driver, null deletion, and the
// rejection paths.
func TestPatch(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	if _, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Value: json.RawMessage(`{"a":1,"b":{"c":2}}`),
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}
	patched, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Patch: json.RawMessage(`{"b":{"d":3},"e":null}`), Revision: 1,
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
		t.Fatalf("null patch kept the key: %#v", merged)
	}
	b, _ := merged["b"].(map[string]any)
	if b["c"] != float64(2) || b["d"] != float64(3) {
		t.Fatalf("nested merge = %#v", b)
	}
	if patched.Bytes != int64(len(patched.Value)) || patched.Revision != 2 {
		t.Fatalf("patched = %+v", patched)
	}

	read, err := m.Get(ctx, "ui_alpha", "ns_one", "k.1", "ui")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if string(read.Value) != string(patched.Value) {
		t.Fatalf("read back %q, want %q", read.Value, patched.Value)
	}

	if _, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Patch: json.RawMessage(`{"x":1}`), Revision: 2,
	}); err != nil {
		// null deletion removes "e"; the merged object stays patchable.
		t.Fatalf("second patch: %v", err)
	}

	_, _, err = m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Patch: json.RawMessage(`[1,2]`), Revision: 3,
	})
	if !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("array patch = %v", err)
	}
	_, _, err = m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui",
		Patch: json.RawMessage(`null`), Revision: 3,
	})
	if !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("null patch = %v", err)
	}

	_, _, err = m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.2", Scope: "ui",
		Patch: json.RawMessage(`{"a":1}`),
	})
	if !errors.Is(err, uistate.ErrMissing) {
		t.Fatalf("patch absent = %v", err)
	}

	if _, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.3", Scope: "ui",
		Value: json.RawMessage(`5`),
	}); err != nil {
		t.Fatalf("seed scalar: %v", err)
	}
	_, _, err = m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.3", Scope: "ui",
		Patch: json.RawMessage(`{"a":1}`), Revision: 1,
	})
	if !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("scalar current = %v", err)
	}
}

// TestPutValidation pins the exactly-one-of rule and value checks.
func TestPutValidation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	address := uistate.PutRequest{Namespace: "ns_one", Key: "k.1", Scope: "ui"}

	if _, _, err := m.Put(ctx, "ui_alpha", address); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("empty request = %v", err)
	}
	two := address
	two.Value = json.RawMessage(`{}`)
	two.Patch = json.RawMessage(`{}`)
	if _, _, err := m.Put(ctx, "ui_alpha", two); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("value+patch = %v", err)
	}
	badValue := address
	badValue.Value = json.RawMessage(`{`)
	if _, _, err := m.Put(ctx, "ui_alpha", badValue); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("invalid value = %v", err)
	}
	badScope := address
	badScope.Value = json.RawMessage(`{}`)
	badScope.Scope = "Chat:7"
	if _, _, err := m.Put(ctx, "ui_alpha", badScope); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("invalid scope = %v", err)
	}
	badID := address
	badID.Value = json.RawMessage(`{}`)
	if _, _, err := m.Put(ctx, "admin", badID); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("reserved id = %v", err)
	}

	// Zero tokens keep their meaning (create/expect-absent revision, storage
	// default schema version); negative tokens are rejected outright.
	for _, tc := range []struct {
		name          string
		revision      int64
		schemaVersion int64
	}{
		{"negative revision", -1, 0},
		{"negative schema version", 0, -1},
	} {
		req := address
		req.Value = json.RawMessage(`{}`)
		req.Revision = tc.revision
		req.SchemaVersion = tc.schemaVersion
		if _, _, err := m.Put(ctx, "ui_alpha", req); !errors.Is(err, uistate.ErrValidation) {
			t.Fatalf("%s = %v", tc.name, err)
		}
	}
}

// TestOversizedValue pins the per-UI byte cap with the shipped limits.
func TestOversizedValue(t *testing.T) {
	m := newManager(t)
	ctx := context.Background()
	limits := m.Limits()
	if limits.BytesPerUI <= 0 {
		t.Fatalf("limits = %+v", limits)
	}
	huge := json.RawMessage(`"` + strings.Repeat("a", int(limits.BytesPerUI)) + `"`)
	_, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "ui", Value: huge,
	})
	var tooLarge *uistate.TooLargeError
	if !errors.Is(err, uistate.ErrTooLarge) || !errors.As(err, &tooLarge) {
		t.Fatalf("oversized value = %v", err)
	}
	if tooLarge.Cap != limits.BytesPerUI || tooLarge.Bytes != int64(len(huge)) {
		t.Fatalf("too large = %+v", tooLarge)
	}
	if _, err := m.Get(ctx, "ui_alpha", "ns_one", "k.1", "ui"); !errors.Is(err, uistate.ErrMissing) {
		t.Fatalf("rejected value left a row: %v", err)
	}
}

// TestReadIndex pins scoped reads, dedupe, fan-out bound, and index/usage.
func TestReadIndex(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	seed := []uistate.PutRequest{
		{Namespace: "ns_one", Key: "k.1", Scope: "ui", Value: json.RawMessage(`{"v":1}`)},
		{Namespace: "ns_one", Key: "k.2", Scope: "ui", Value: json.RawMessage(`{"v":2}`)},
		{Namespace: "ns_one", Key: "k.1", Scope: "chat:7", Value: json.RawMessage(`{"v":3}`)},
		{Namespace: "ns_two", Key: "k.1", Scope: "ui", Value: json.RawMessage(`{"v":4}`)},
	}
	for _, req := range seed {
		if _, _, err := m.Put(ctx, "ui_alpha", req); err != nil {
			t.Fatalf("seed %+v: %v", req, err)
		}
	}

	result, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: []string{"ui", "chat:7", "ui"},
		Select: map[string][]string{"ns_one": {"k.1"}},
	})
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if result.Limits != m.Limits() {
		t.Fatalf("limits = %+v", result.Limits)
	}
	if len(result.Rows) != 2 {
		t.Fatalf("rows = %+v", result.Rows)
	}

	result, err = m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: []string{"ui"},
		Select: map[string][]string{"ns_one": nil, "ns_two": nil},
	})
	if err != nil {
		t.Fatalf("Read namespace-wide: %v", err)
	}
	if len(result.Rows) != 3 {
		t.Fatalf("namespace-wide rows = %+v", result.Rows)
	}
	if result.Rows[0].Namespace != "ns_one" || result.Rows[0].Key != "k.1" ||
		result.Rows[2].Namespace != "ns_two" {
		t.Fatalf("ordering = %+v", result.Rows)
	}

	if _, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{Select: map[string][]string{"ns_one": nil}}); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("empty scopes = %v", err)
	}
	tooMany := make([]string, 0, 9)
	for i := 0; i < 9; i++ {
		tooMany = append(tooMany, "chat:"+strconv.Itoa(i))
	}
	if _, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: tooMany, Select: map[string][]string{"ns_one": nil},
	}); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("too many scopes = %v", err)
	}
	if _, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: []string{"ui"}, Select: map[string][]string{"NS": nil},
	}); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("bad namespace = %v", err)
	}
	if _, err := m.Read(ctx, "ui_alpha", uistate.ReadRequest{
		Scopes: []string{"ui"}, Select: map[string][]string{"ns_one": {"BAD:key"}},
	}); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("bad key = %v", err)
	}
	if _, err := m.Read(ctx, "admin", uistate.ReadRequest{
		Scopes: []string{"ui"}, Select: map[string][]string{"ns_one": nil},
	}); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("reserved id = %v", err)
	}

	index, err := m.Index(ctx, "ui_alpha", "ui", "")
	if err != nil {
		t.Fatalf("Index: %v", err)
	}
	if index.Limits != m.Limits() || len(index.Rows) != 3 {
		t.Fatalf("index = %+v", index)
	}
	if index.Rows[0].Namespace != "ns_one" || index.Rows[0].Key != "k.1" ||
		index.Rows[0].Scope != "ui" || index.Rows[0].Revision != 1 ||
		index.Rows[0].SchemaVersion != 1 || index.Rows[0].Bytes == 0 ||
		index.Rows[0].UpdatedAt == 0 {
		t.Fatalf("index row metadata = %+v", index.Rows[0])
	}
	if index.Usage.Rows != 4 || index.Usage.Bytes == 0 {
		t.Fatalf("usage = %+v", index.Usage)
	}
	narrowed, err := m.Index(ctx, "ui_alpha", "ui", "ns_one")
	if err != nil || len(narrowed.Rows) != 2 {
		t.Fatalf("narrowed = %+v, err=%v", narrowed, err)
	}
	if _, err := m.Index(ctx, "ui_alpha", "Chat:7", ""); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("bad scope filter = %v", err)
	}
}

// TestDeleteScopes pins single, namespace, UI, and scope deletes, including
// the zero-row no-op.
func TestDeleteScopes(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	for _, uiID := range []string{"ui_alpha", "ui_beta"} {
		for _, key := range []string{"k.1", "k.2"} {
			if _, _, err := m.Put(ctx, uiID, uistate.PutRequest{
				Namespace: "ns_one", Key: key, Scope: "chat:7",
				Value: json.RawMessage(`{"v":1}`),
			}); err != nil {
				t.Fatalf("seed %s/%s: %v", uiID, key, err)
			}
		}
		if _, _, err := m.Put(ctx, uiID, uistate.PutRequest{
			Namespace: "ns_one", Key: "k.1", Scope: "ui",
			Value: json.RawMessage(`{"v":2}`),
		}); err != nil {
			t.Fatalf("seed ui %s: %v", uiID, err)
		}
	}

	removed, err := m.DeleteScope(ctx, "chat:7")
	if err != nil {
		t.Fatalf("DeleteScope: %v", err)
	}
	if removed != 4 {
		t.Fatalf("removed = %d, want 4", removed)
	}
	if again, err := m.DeleteScope(ctx, "chat:7"); err != nil || again != 0 {
		t.Fatalf("second DeleteScope = %d, err=%v", again, err)
	}

	if err := m.Delete(ctx, "ui_alpha", "ns_one", "missing", "ui"); err != nil {
		t.Fatalf("missing row delete = %v", err)
	}
	if removed, err := m.DeleteNamespace(ctx, "ui_alpha", "ns_one", "ui"); err != nil || removed != 1 {
		t.Fatalf("DeleteNamespace = %d, err=%v", removed, err)
	}
	if err := m.Delete(ctx, "ui_alpha", "ns_one", "k.1", "chat:7"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if removed, err := m.DeleteUI(ctx, "ui_beta"); err != nil || removed != 1 {
		t.Fatalf("DeleteUI = %d, err=%v", removed, err)
	}
	if _, err := m.Index(ctx, "ui_beta", "", ""); err != nil {
		t.Fatalf("index after DeleteUI: %v", err)
	}
	if _, err := m.DeleteScope(ctx, "Chat:7"); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("bad scope delete = %v", err)
	}
}

// TestRelabel pins move, no-op, collision, and overwrite through the manager.
func TestRelabel(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	if _, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "chat:7",
		Value: json.RawMessage(`{"v":"alpha"}`),
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}

	moved, err := m.Relabel(ctx, "ui_alpha", "ui_beta", false)
	if err != nil || moved != 1 {
		t.Fatalf("Relabel = %d, err=%v", moved, err)
	}
	if _, err := m.Get(ctx, "ui_beta", "ns_one", "k.1", "chat:7"); err != nil {
		t.Fatalf("moved row: %v", err)
	}
	if noop, err := m.Relabel(ctx, "ui_alpha", "ui_beta", false); err != nil || noop != 0 {
		t.Fatalf("no-op = %d, err=%v", noop, err)
	}

	if _, _, err := m.Put(ctx, "ui_alpha", uistate.PutRequest{
		Namespace: "ns_one", Key: "k.1", Scope: "chat:7",
		Value: json.RawMessage(`{"v":"collide"}`),
	}); err != nil {
		t.Fatalf("seed collision: %v", err)
	}
	if _, err := m.Relabel(ctx, "ui_alpha", "ui_beta", false); !errors.Is(err, uistate.ErrRelabelConflict) {
		t.Fatalf("collision = %v", err)
	}
	overwritten, err := m.Relabel(ctx, "ui_alpha", "ui_beta", true)
	if err != nil || overwritten != 1 {
		t.Fatalf("overwrite = %d, err=%v", overwritten, err)
	}
	row, err := m.Get(ctx, "ui_beta", "ns_one", "k.1", "chat:7")
	if err != nil || !strings.Contains(string(row.Value), "collide") {
		t.Fatalf("overwritten row = %+v, err=%v", row, err)
	}
	if _, err := m.Relabel(ctx, "admin", "ui_beta", false); !errors.Is(err, uistate.ErrValidation) {
		t.Fatalf("reserved source = %v", err)
	}
}
