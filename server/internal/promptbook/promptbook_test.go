package promptbook_test

import (
	"context"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/storage"
)

var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

func newManagerWithDB(t *testing.T, hooks promptbook.Hooks) (*promptbook.Manager, *storage.DB) {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return promptbook.New(db, func() time.Time { return testNow }, hooks), db
}

func newManager(t *testing.T, hooks promptbook.Hooks) *promptbook.Manager {
	t.Helper()
	m, _ := newManagerWithDB(t, hooks)
	return m
}

func TestPromptbookCRUDAndResolve(t *testing.T) {
	t.Parallel()
	m := newManager(t, promptbook.Hooks{})
	ctx := context.Background()
	entry, err := m.Create(ctx, promptbook.Input{
		Name: "Style", Placement: "instruction", Text: " Write tersely. ", Scope: []string{"user", "party"},
		CreatedBy: "Alice", Version: "1.0", Tags: []string{"t"},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if entry.Name != "7L7_Style" || entry.DisplayName != "Style" || entry.Text != "Write tersely." || entry.Revision != 1 || entry.Fingerprint == "" {
		t.Fatalf("entry = %+v", entry)
	}
	if len(entry.Scope) != 2 || entry.Scope[0] != "user" || entry.Scope[1] != "party" {
		t.Fatalf("scope = %v", entry.Scope)
	}
	slot, err := m.Create(ctx, promptbook.Input{Name: "Style", Placement: "instruction", Text: "x"})
	if err != nil || slot.Name != "7L70_Style" || slot.DisplayName != "Style" {
		t.Fatalf("slot entry = %+v, %v", slot, err)
	}
	if err := m.Delete(ctx, slot.ID, 1); err != nil {
		t.Fatalf("delete slot entry: %v", err)
	}
	for i, in := range []promptbook.Input{
		{Name: "", Placement: "post", Text: "x"},
		{Name: "7L7_Bad", Placement: "post", Text: "x"},
		{Name: "n", Placement: "post", Text: " "},
		{Name: "n", Placement: "", Text: "x"},
		{Name: "n", Placement: "post", Text: "x", Version: "draft"},
	} {
		if _, err := m.Create(ctx, in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("bad[%d] = %v", i, err)
		}
	}

	second, err := m.Create(ctx, promptbook.Input{Name: "Tone", Placement: "post", Text: "Calm."})
	if err != nil {
		t.Fatal(err)
	}
	list, err := m.List(ctx)
	if err != nil || len(list) != 2 || list[0].Name != "7L7_Style" || list[1].Name != "7L7_Tone" {
		t.Fatalf("List = %+v, %v", list, err)
	}
	// Resolve preserves order and skips missing.
	resolved, err := m.Resolve(ctx, []string{second.ID, "missing", entry.ID})
	if err != nil || len(resolved) != 2 || resolved[0].Name != "7L7_Tone" || resolved[1].Name != "7L7_Style" {
		t.Fatalf("Resolve = %+v, %v", resolved, err)
	}
	// Update CAS.
	updated, err := m.Update(ctx, entry.ID, 1, promptbook.Input{Name: "Style 2", Placement: "post", Text: "Terse.", Note: " For short replies. "})
	if err != nil || updated.Name != "7L7_Style 2" || updated.DisplayName != "Style 2" || updated.Revision != 2 {
		t.Fatalf("Update = %+v, %v", updated, err)
	}
	if stored, err := m.Get(ctx, entry.ID); err != nil || stored.Note != "For short replies." || stored.Fingerprint == entry.Fingerprint {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
	if _, err := m.Update(ctx, entry.ID, 1, promptbook.Input{Name: "X", Placement: "post", Text: "x"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update = %v", err)
	}
	if _, err := m.Update(ctx, second.ID, 1, promptbook.Input{Name: "Style 2", Placement: "post", Text: "x"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("rename collision = %v", err)
	}
	if err := m.Delete(ctx, entry.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale delete = %v", err)
	}
	if err := m.Delete(ctx, entry.ID, 2); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Get(ctx, entry.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get deleted = %v", err)
	}
}

func TestPromptbookHooksAndStrictDecode(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	scopeCalled, placementCalled := false, false
	m := newManager(t, promptbook.Hooks{
		NormalizeScope: func(raw []string) ([]string, error) {
			scopeCalled = true
			if len(raw) == 1 && raw[0] == "bad" {
				return nil, apperr.Validation("invalid scope", "bad")
			}
			return []string{"user"}, nil
		},
		ValidatePlacement: func(placement string) error {
			placementCalled = true
			if placement != "instruction" && placement != "post" {
				return apperr.Validation("invalid placement", placement)
			}
			return nil
		},
	})
	entry, err := m.Create(ctx, promptbook.Input{Name: "Style", Placement: "post", Text: "x", Scope: []string{"party"}})
	if err != nil || !scopeCalled || !placementCalled {
		t.Fatalf("create = %+v, %v scope=%v placement=%v", entry, err, scopeCalled, placementCalled)
	}
	if len(entry.Scope) != 1 || entry.Scope[0] != "user" {
		t.Fatalf("normalized scope = %v", entry.Scope)
	}
	if _, err := m.Create(ctx, promptbook.Input{Name: "Bad", Placement: "middle", Text: "x"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("placement hook = %v", err)
	}
	if _, err := m.Create(ctx, promptbook.Input{Name: "BadScope", Placement: "post", Text: "x", Scope: []string{"bad"}}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("scope hook = %v", err)
	}
	var in promptbook.Input
	if err := library.DecodeStrictJSON([]byte(`{"name":"n","placement":"post","text":"x","card":"c"}`), &in); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("strict decode = %v", err)
	}
}

func TestPromptbookPreparedAndNotifier(t *testing.T) {
	t.Parallel()
	m := newManager(t, promptbook.Hooks{})
	ctx := context.Background()
	prepared, err := m.PrepareImport(promptbook.Input{Name: " Style ", Placement: "post", Text: " Text. "})
	if err != nil || prepared.Input.Name != "7L7_Style" || prepared.Input.Version != "1.0" || prepared.Fingerprint == "" {
		t.Fatalf("PrepareImport = %+v, %v", prepared, err)
	}
	var changes []string
	m.SetNotifier(func(kind, id string) { changes = append(changes, kind+":"+id) })
	entry, err := m.Create(ctx, promptbook.Input{Name: " Style ", Placement: "post", Text: " Text. "})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if entry.Fingerprint != prepared.Fingerprint {
		t.Fatalf("fingerprint = %q, want %q", entry.Fingerprint, prepared.Fingerprint)
	}
	if len(changes) != 1 || changes[0] != "promptbook:"+entry.ID {
		t.Fatalf("changes = %v", changes)
	}
}

func TestPromptbookCreateWithIDTx(t *testing.T) {
	t.Parallel()
	m, db := newManagerWithDB(t, promptbook.Hooks{})
	ctx := context.Background()

	var created promptbook.Entry
	err := db.Write(ctx, func(tx storage.Tx) error {
		var err error
		created, err = m.CreateWithIDTx(ctx, tx, "  user_agency  ", promptbook.Input{
			Name: " User agency ", Placement: "post", Text: " Never write {{user}} actions. ",
			Scope: []string{"user"}, CreatedBy: "System", Version: "1.0.0",
		})
		return err
	})
	if err != nil {
		t.Fatalf("CreateWithIDTx: %v", err)
	}
	if created.ID != "user_agency" || created.Name != "7L7_User agency" || created.DisplayName != "User agency" || created.Text != "Never write {{user}} actions." {
		t.Fatalf("created = %+v", created)
	}
	if created.Placement != "post" || len(created.Scope) != 1 || created.Scope[0] != "user" {
		t.Fatalf("created fields = %+v", created)
	}
	if created.CreatedBy != "System" || created.Version != "1.0.0" || created.Revision != 1 || created.Fingerprint == "" {
		t.Fatalf("created meta = %+v", created)
	}
	prepared, err := m.PrepareImport(promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Never write {{user}} actions.",
		Scope: []string{"user"}, CreatedBy: "System", Version: "1.0.0",
	})
	if err != nil {
		t.Fatalf("PrepareImport: %v", err)
	}
	if created.Fingerprint != prepared.Fingerprint {
		t.Fatalf("fingerprint = %q, want %q", created.Fingerprint, prepared.Fingerprint)
	}
	got, err := m.Get(ctx, "user_agency")
	if err != nil || got.ID != created.ID || got.Fingerprint != created.Fingerprint {
		t.Fatalf("Get stable id = %+v, %v", got, err)
	}

	// Duplicate stable id conflicts carrying the existing entry.
	err = db.Write(ctx, func(tx storage.Tx) error {
		_, err := m.CreateWithIDTx(ctx, tx, "user_agency", promptbook.Input{Name: "Other", Placement: "post", Text: "x"})
		return err
	})
	e, ok := apperr.From(err)
	if !ok || e.Code != apperr.CodeConflict {
		t.Fatalf("duplicate id err = %v", err)
	}
	if cur, ok := e.Details["current"].(promptbook.Entry); !ok || cur.ID != "user_agency" {
		t.Fatalf("duplicate id details = %#v", e.Details)
	}

	// Duplicate name conflicts and leaves no row behind.
	err = db.Write(ctx, func(tx storage.Tx) error {
		_, err := m.CreateWithIDTx(ctx, tx, "image_trigger", promptbook.Input{Name: "User agency", Placement: "post", Text: "x"})
		return err
	})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate name err = %v, want conflict", err)
	}
	if _, err := m.Get(ctx, "image_trigger"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("conflicting create left row: %v", err)
	}

	// Invalid ids reject before insert.
	for name, id := range map[string]string{
		"empty":     "",
		"blank":     "   ",
		"space":     "bad id",
		"slash":     "bad/id",
		"dot":       "bad.id",
		"control":   "bad\tid",
		"non-ascii": "bad\u00e9",
		"too long":  strings.Repeat("a", 65),
	} {
		id := id
		err := db.Write(ctx, func(tx storage.Tx) error {
			_, err := m.CreateWithIDTx(ctx, tx, id, promptbook.Input{Name: "Valid " + name, Placement: "post", Text: "x"})
			return err
		})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", name, err)
		}
	}

	// Input validation still applies to explicit-id creates.
	err = db.Write(ctx, func(tx storage.Tx) error {
		_, err := m.CreateWithIDTx(ctx, tx, "ok_id", promptbook.Input{Name: "", Placement: "post", Text: "x"})
		return err
	})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad input err = %v, want validation", err)
	}

	// Maximum slug length succeeds.
	maxID := strings.Repeat("a", 64)
	err = db.Write(ctx, func(tx storage.Tx) error {
		_, err := m.CreateWithIDTx(ctx, tx, maxID, promptbook.Input{Name: "Max ID", Placement: "instruction", Text: "x"})
		return err
	})
	if err != nil {
		t.Fatalf("max length id: %v", err)
	}
	if _, err := m.Get(ctx, maxID); err != nil {
		t.Fatalf("Get max length id: %v", err)
	}
}

func TestPromptbookReplaceTxRestoresByID(t *testing.T) {
	t.Parallel()
	m, db := newManagerWithDB(t, promptbook.Hooks{})
	ctx := context.Background()

	err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := m.CreateWithIDTx(ctx, tx, "user_agency", promptbook.Input{
			Name: "User agency", Placement: "post", Text: "Never write {{user}} actions.", Scope: []string{"user"},
		})
		return err
	})
	if err != nil {
		t.Fatalf("CreateWithIDTx: %v", err)
	}
	edited, err := m.Update(ctx, "user_agency", 1, promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Edited text.", Scope: []string{"user"},
	})
	if err != nil || edited.Revision != 2 {
		t.Fatalf("Update = %+v, %v", edited, err)
	}
	prepared, err := m.PrepareImport(promptbook.Input{
		Name: "User agency", Placement: "post", Text: "Never write {{user}} actions.", Scope: []string{"user"},
	})
	if err != nil {
		t.Fatalf("PrepareImport: %v", err)
	}
	var restored promptbook.Entry
	err = db.Write(ctx, func(tx storage.Tx) error {
		var err error
		restored, err = m.ReplaceTx(ctx, tx, "user_agency", 2, prepared)
		return err
	})
	if err != nil {
		t.Fatalf("ReplaceTx: %v", err)
	}
	if restored.ID != "user_agency" || restored.Revision != 3 || restored.Text != prepared.Input.Text {
		t.Fatalf("restored = %+v", restored)
	}
	if restored.Fingerprint != prepared.Fingerprint {
		t.Fatalf("restored fingerprint = %q, want %q", restored.Fingerprint, prepared.Fingerprint)
	}
	err = db.Write(ctx, func(tx storage.Tx) error {
		_, err := m.ReplaceTx(ctx, tx, "user_agency", 2, prepared)
		return err
	})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale ReplaceTx err = %v, want conflict", err)
	}
	got, err := m.Get(ctx, "user_agency")
	if err != nil || got.Revision != 3 || !reflect.DeepEqual(got.Scope, []string{"user"}) {
		t.Fatalf("Get restored = %+v, %v", got, err)
	}
}

func TestPromptbookUpdateRejectsTypedDateCodePrefix(t *testing.T) {
	t.Parallel()
	m := newManager(t, promptbook.Hooks{})
	ctx := context.Background()
	created, err := m.Create(ctx, promptbook.Input{Name: "Plain", Placement: "post", Text: "x"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = m.Update(ctx, created.ID, created.Revision, promptbook.Input{Name: "7K1_Typed", Placement: "post", Text: "x"})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("typed prefix err = %v, want validation", err)
	}
	echoed, err := m.Update(ctx, created.ID, created.Revision, promptbook.Input{Name: created.Name, Placement: "post", Text: "x"})
	if err != nil || echoed.Name != created.Name {
		t.Fatalf("canonical echo = %+v, %v", echoed, err)
	}
}
