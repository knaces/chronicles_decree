package extensions_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/storage"
)

const statsDefinition = `{
	"ext_uid": "demo.stats",
	"name": "Demo Stats",
	"namespaces": [{
		"name": "stats",
		"label": "Stats",
		"fields": [{"name": "hp", "type": "number"}, {"name": "mood", "type": "string"}],
		"schema": {
			"type": "object",
			"properties": {
				"hp": {"type": "number", "minimum": 0},
				"mood": {"type": "string", "enum": ["calm", "angry"]}
			},
			"required": ["hp"],
			"additionalProperties": false
		}
	}]
}`

func parseDefs(t *testing.T, raws ...string) []extensions.Definition {
	t.Helper()
	jsonRaws := make([]json.RawMessage, 0, len(raws))
	for _, raw := range raws {
		jsonRaws = append(jsonRaws, json.RawMessage(raw))
	}
	defs, err := extensions.ValidateDefinitions(jsonRaws)
	if err != nil {
		t.Fatalf("ValidateDefinitions: %v", err)
	}
	return defs
}

func openChatDB(t *testing.T) *storage.DB {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "Chat_test.db"), storage.Chat)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func writeDB(t *testing.T, db *storage.DB, fn func(tx storage.Tx) error) error {
	t.Helper()
	return db.Write(context.Background(), fn)
}

func mustWrite(t *testing.T, db *storage.DB, fn func(tx storage.Tx) error) {
	t.Helper()
	if err := db.Write(context.Background(), fn); err != nil {
		t.Fatalf("write tx: %v", err)
	}
}

func readDB(t *testing.T, db *storage.DB, fn func(tx storage.Tx) error) {
	t.Helper()
	if err := db.Read(context.Background(), fn); err != nil {
		t.Fatalf("read tx: %v", err)
	}
}

func newTestClock() (func() time.Time, *int64) {
	now := int64(1000)
	return func() time.Time { return time.UnixMilli(now) }, &now
}

func TestManagerCRUDCASAndOrdering(t *testing.T) {
	ctx := context.Background()
	db := openChatDB(t)
	clock, now := newTestClock()
	mgr := extensions.NewManager(clock)
	defs := parseDefs(t, statsDefinition,
		`{"ext_uid":"alpha.one","namespaces":[{"name":"notes"}]}`)

	var created extensions.Record
	mustWrite(t, db, func(tx storage.Tx) error {
		var err error
		created, err = mgr.Set(ctx, tx, defs, "demo.stats", "stats", "hero",
			json.RawMessage(` { "hp": 10, "mood": "calm" } `), 0)
		return err
	})
	if created.Revision != 1 || created.CreatedAt != 1000 || created.UpdatedAt != 1000 ||
		created.ValueJSON != `{"hp":10,"mood":"calm"}` {
		t.Fatalf("created = %+v", created)
	}

	readDB(t, db, func(tx storage.Tx) error {
		got, err := mgr.Get(ctx, tx, "demo.stats", "stats", "hero")
		if err != nil || got != created {
			t.Fatalf("Get = %+v, %v; want %+v", got, err, created)
		}
		return nil
	})

	// Duplicate create conflicts with current.
	var duplicateErr error
	writeDB(t, db, func(tx storage.Tx) error {
		_, duplicateErr = mgr.Set(ctx, tx, defs, "demo.stats", "stats", "hero",
			json.RawMessage(`{"hp":1}`), 0)
		return duplicateErr
	})
	if !apperr.Is(duplicateErr, apperr.CodeConflict) {
		t.Fatalf("duplicate create = %v; want conflict", duplicateErr)
	}
	if ae, ok := apperr.From(duplicateErr); !ok || ae.Details["current"] == nil {
		t.Fatalf("duplicate conflict details = %v", duplicateErr)
	}

	// Schema/JSON errors do not write.
	badValues := []json.RawMessage{
		json.RawMessage(`{"mood":"calm"}`),
		json.RawMessage(`{"hp":-1}`),
		json.RawMessage(`{"hp":1,"mood":"happy"}`),
		json.RawMessage(`{"hp":1,"extra":true}`),
		json.RawMessage(`{"hp":1} trailing`),
		json.RawMessage(``),
		json.RawMessage(`null`),
	}
	for _, raw := range badValues {
		var err error
		writeDB(t, db, func(tx storage.Tx) error {
			_, err = mgr.Set(ctx, tx, defs, "demo.stats", "stats", "bad", raw, 0)
			return err
		})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("invalid value %s = %v; want validation", string(raw), err)
		}
	}
	readDB(t, db, func(tx storage.Tx) error {
		records, err := mgr.ListRecords(ctx, tx)
		if err != nil {
			return err
		}
		if len(records) != 1 {
			t.Fatalf("records after invalid writes = %+v", records)
		}
		return nil
	})

	// Unknown definition / namespace are NotFound.
	writeDB(t, db, func(tx storage.Tx) error {
		if _, err := mgr.Set(ctx, tx, defs, "missing", "stats", "x", json.RawMessage(`{}`), 0); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("unknown definition = %v; want not_found", err)
		}
		if _, err := mgr.Set(ctx, tx, defs, "demo.stats", "missing", "x", json.RawMessage(`{}`), 0); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("unknown namespace = %v; want not_found", err)
		}
		return nil
	})
	_ = now

	// Update CAS match / mismatch / missing.
	*now = 2000
	mustWrite(t, db, func(tx storage.Tx) error {
		updated, err := mgr.Set(ctx, tx, defs, "demo.stats", "stats", "hero",
			json.RawMessage(`{"hp":20}`), 1)
		if err != nil {
			return err
		}
		if updated.Revision != 2 || updated.CreatedAt != 1000 || updated.UpdatedAt != 2000 ||
			updated.ValueJSON != `{"hp":20}` {
			t.Fatalf("updated = %+v", updated)
		}
		return nil
	})
	var staleErr error
	writeDB(t, db, func(tx storage.Tx) error {
		_, staleErr = mgr.Set(ctx, tx, defs, "demo.stats", "stats", "hero",
			json.RawMessage(`{"hp":30}`), 1)
		return staleErr
	})
	if !apperr.Is(staleErr, apperr.CodeConflict) {
		t.Fatalf("stale update = %v; want conflict", staleErr)
	}
	if ae, _ := apperr.From(staleErr); ae == nil || ae.Details["current"] == nil {
		t.Fatalf("stale conflict missing current: %v", staleErr)
	}
	writeDB(t, db, func(tx storage.Tx) error {
		_, err := mgr.Set(ctx, tx, defs, "demo.stats", "stats", "absent",
			json.RawMessage(`{"hp":1}`), 1)
		if !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("update missing = %v; want not_found", err)
		}
		return nil
	})

	// Upsert path expectedRevision < 0 increments existing and creates absent.
	*now = 3000
	mustWrite(t, db, func(tx storage.Tx) error {
		rec, err := mgr.Set(ctx, tx, defs, "demo.stats", "stats", "hero",
			json.RawMessage(`{"hp":40}`), -1)
		if err != nil || rec.Revision != 3 || rec.CreatedAt != 1000 || rec.UpdatedAt != 3000 {
			t.Fatalf("upsert existing = %+v, %v", rec, err)
		}
		createdAbsent, err := mgr.Set(ctx, tx, defs, "demo.stats", "stats", "sidekick",
			json.RawMessage(`{"hp":5}`), -1)
		if err != nil || createdAbsent.Revision != 1 || createdAbsent.CreatedAt != 3000 {
			t.Fatalf("upsert missing = %+v, %v", createdAbsent, err)
		}
		return nil
	})

	// List ordering across ext_uid, namespace, entry.
	mustWrite(t, db, func(tx storage.Tx) error {
		if _, err := mgr.Set(ctx, tx, defs, "alpha.one", "notes", "b", json.RawMessage(`"B"`), 0); err != nil {
			return err
		}
		if _, err := mgr.Set(ctx, tx, defs, "alpha.one", "notes", "a", json.RawMessage(`"A"`), 0); err != nil {
			return err
		}
		return nil
	})
	readDB(t, db, func(tx storage.Tx) error {
		records, err := mgr.ListRecords(ctx, tx)
		if err != nil {
			return err
		}
		var keys []string
		for _, rec := range records {
			keys = append(keys, rec.ExtUID+"/"+rec.Namespace+"/"+rec.Entry)
		}
		want := "alpha.one/notes/a,alpha.one/notes/b,demo.stats/stats/hero,demo.stats/stats/sidekick"
		if strings.Join(keys, ",") != want {
			t.Fatalf("record order = %v; want %s", keys, want)
		}
		return nil
	})

	// Delete CAS mismatch / match / unconditional / missing.
	var deleteErr error
	writeDB(t, db, func(tx storage.Tx) error {
		_, deleteErr = mgr.Delete(ctx, tx, "demo.stats", "stats", "hero", 2)
		return deleteErr
	})
	if !apperr.Is(deleteErr, apperr.CodeConflict) {
		t.Fatalf("delete stale = %v; want conflict", deleteErr)
	}
	var deleted extensions.Record
	mustWrite(t, db, func(tx storage.Tx) error {
		var err error
		deleted, err = mgr.Delete(ctx, tx, "demo.stats", "stats", "hero", 3)
		return err
	})
	if deleted.Revision != 3 || deleted.ValueJSON != `{"hp":40}` {
		t.Fatalf("deleted = %+v", deleted)
	}
	writeDB(t, db, func(tx storage.Tx) error {
		if _, err := mgr.Delete(ctx, tx, "demo.stats", "stats", "hero", 3); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("delete missing = %v; want not_found", err)
		}
		return nil
	})
	mustWrite(t, db, func(tx storage.Tx) error {
		rec, err := mgr.Delete(ctx, tx, "demo.stats", "stats", "sidekick", -1)
		if err != nil || rec.Entry != "sidekick" {
			t.Fatalf("delete unconditional = %+v, %v", rec, err)
		}
		return nil
	})
	mustWrite(t, db, func(tx storage.Tx) error {
		rec, err := mgr.Delete(ctx, tx, "alpha.one", "notes", "a", 0)
		if err != nil || rec.Entry != "a" {
			t.Fatalf("delete expectedRevision 0 = %+v, %v", rec, err)
		}
		return nil
	})
	readDB(t, db, func(tx storage.Tx) error {
		if _, err := mgr.Get(ctx, tx, "demo.stats", "stats", "hero"); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("Get deleted = %v; want not_found", err)
		}
		return nil
	})
}

func capTestManager(t *testing.T, db *storage.DB, caps extensions.Caps) (*extensions.Manager, []extensions.Definition) {
	t.Helper()
	clock, _ := newTestClock()
	mgr := extensions.NewManager(clock)
	mgr.SetCaps(caps)
	defs := parseDefs(t, `{"ext_uid":"a","namespaces":[{"name":"ns"}]}`,
		`{"ext_uid":"b","namespaces":[{"name":"ns"}]}`)
	return mgr, defs
}

func assertTooLarge(t *testing.T, err error, limit string, capValue int) {
	t.Helper()
	if !apperr.Is(err, apperr.CodeExtensionTooLarge) {
		t.Fatalf("error = %v; want extension_too_large", err)
	}
	ae, ok := apperr.From(err)
	if !ok || ae.Details["limit"] != limit || ae.Details["cap"] != capValue {
		t.Fatalf("error details = %+v; want limit=%s cap=%d", ae, limit, capValue)
	}
}

func TestManagerCapsAndRollback(t *testing.T) {
	ctx := context.Background()

	t.Run("row bytes", func(t *testing.T) {
		db := openChatDB(t)
		mgr, defs := capTestManager(t, db, extensions.Caps{RowBytes: 10, ExtRows: 10, ExtBytes: 100, ChatRows: 10, ChatBytes: 100})
		mustWrite(t, db, func(tx storage.Tx) error {
			_, err := mgr.Set(ctx, tx, defs, "a", "ns", "ok", json.RawMessage(`"12345678"`), 0)
			return err
		})
		err := writeDB(t, db, func(tx storage.Tx) error {
			_, err := mgr.Set(ctx, tx, defs, "a", "ns", "big", json.RawMessage(`"123456789"`), 0)
			return err
		})
		assertTooLarge(t, err, "row_bytes", 10)
		readDB(t, db, func(tx storage.Tx) error {
			records, err := mgr.ListRecords(ctx, tx)
			if err != nil {
				return err
			}
			if len(records) != 1 || records[0].Entry != "ok" {
				t.Fatalf("records after row cap = %+v", records)
			}
			return nil
		})
	})

	t.Run("ext rows", func(t *testing.T) {
		db := openChatDB(t)
		mgr, defs := capTestManager(t, db, extensions.Caps{RowBytes: 100, ExtRows: 2, ExtBytes: 1000, ChatRows: 10, ChatBytes: 1000})
		mustWrite(t, db, func(tx storage.Tx) error {
			for _, entry := range []string{"a", "b"} {
				if _, err := mgr.Set(ctx, tx, defs, "a", "ns", entry, json.RawMessage(`1`), 0); err != nil {
					return err
				}
			}
			return nil
		})
		err := writeDB(t, db, func(tx storage.Tx) error {
			_, err := mgr.Set(ctx, tx, defs, "a", "ns", "c", json.RawMessage(`1`), 0)
			return err
		})
		assertTooLarge(t, err, "ext_rows", 2)
		readDB(t, db, func(tx storage.Tx) error {
			records, err := mgr.ListRecords(ctx, tx)
			if err != nil {
				return err
			}
			if len(records) != 2 {
				t.Fatalf("records after ext rows cap = %+v", records)
			}
			return nil
		})
	})

	t.Run("ext bytes", func(t *testing.T) {
		db := openChatDB(t)
		mgr, defs := capTestManager(t, db, extensions.Caps{RowBytes: 100, ExtRows: 10, ExtBytes: 20, ChatRows: 10, ChatBytes: 1000})
		mustWrite(t, db, func(tx storage.Tx) error {
			for _, entry := range []string{"a", "b"} {
				if _, err := mgr.Set(ctx, tx, defs, "a", "ns", entry, json.RawMessage(`"12345678"`), 0); err != nil {
					return err
				}
			}
			return nil
		})
		err := writeDB(t, db, func(tx storage.Tx) error {
			_, err := mgr.Set(ctx, tx, defs, "a", "ns", "c", json.RawMessage(`"12345678"`), 0)
			return err
		})
		assertTooLarge(t, err, "ext_bytes", 20)
	})

	t.Run("chat rows", func(t *testing.T) {
		db := openChatDB(t)
		mgr, defs := capTestManager(t, db, extensions.Caps{RowBytes: 100, ExtRows: 10, ExtBytes: 1000, ChatRows: 2, ChatBytes: 1000})
		mustWrite(t, db, func(tx storage.Tx) error {
			if _, err := mgr.Set(ctx, tx, defs, "a", "ns", "x", json.RawMessage(`1`), 0); err != nil {
				return err
			}
			_, err := mgr.Set(ctx, tx, defs, "b", "ns", "x", json.RawMessage(`1`), 0)
			return err
		})
		err := writeDB(t, db, func(tx storage.Tx) error {
			_, err := mgr.Set(ctx, tx, defs, "a", "ns", "y", json.RawMessage(`1`), 0)
			return err
		})
		assertTooLarge(t, err, "chat_rows", 2)
	})

	t.Run("chat bytes", func(t *testing.T) {
		db := openChatDB(t)
		mgr, defs := capTestManager(t, db, extensions.Caps{RowBytes: 100, ExtRows: 10, ExtBytes: 1000, ChatRows: 10, ChatBytes: 20})
		mustWrite(t, db, func(tx storage.Tx) error {
			if _, err := mgr.Set(ctx, tx, defs, "a", "ns", "x", json.RawMessage(`"12345678"`), 0); err != nil {
				return err
			}
			_, err := mgr.Set(ctx, tx, defs, "b", "ns", "x", json.RawMessage(`"12345678"`), 0)
			return err
		})
		err := writeDB(t, db, func(tx storage.Tx) error {
			_, err := mgr.Set(ctx, tx, defs, "a", "ns", "y", json.RawMessage(`"12345678"`), 0)
			return err
		})
		assertTooLarge(t, err, "chat_bytes", 20)
	})
}

func TestReadSnapshotEmptyNonNil(t *testing.T) {
	ctx := context.Background()
	db := openChatDB(t)
	mgr := extensions.NewManager(nil)
	readDB(t, db, func(tx storage.Tx) error {
		snap, err := mgr.ReadSnapshot(ctx, tx, nil)
		if err != nil {
			return err
		}
		if snap == nil || snap.Definitions == nil || snap.Records == nil ||
			len(snap.Definitions) != 0 || len(snap.Records) != 0 {
			t.Fatalf("empty snapshot = %+v; want non-nil empty snapshot", snap)
		}
		return nil
	})
}

func TestCloneConflictRollsBackDestination(t *testing.T) {
	ctx := context.Background()
	src := openChatDB(t)
	dst := openChatDB(t)
	mgr := extensions.NewManager(nil)
	defs := parseDefs(t, `{"ext_uid":"a","namespaces":[{"name":"ns"}]}`)
	mustWrite(t, src, func(tx storage.Tx) error {
		if _, err := mgr.Set(ctx, tx, defs, "a", "ns", "one", json.RawMessage(`1`), 0); err != nil {
			return err
		}
		_, err := mgr.Set(ctx, tx, defs, "a", "ns", "two", json.RawMessage(`2`), 0)
		return err
	})
	mustWrite(t, dst, func(tx storage.Tx) error {
		_, err := mgr.Set(ctx, tx, defs, "a", "ns", "two", json.RawMessage(`99`), 0)
		return err
	})
	err := src.Read(ctx, func(srcTx storage.Tx) error {
		return dst.Write(ctx, func(dstTx storage.Tx) error {
			return mgr.Clone(ctx, srcTx, dstTx)
		})
	})
	if err == nil {
		t.Fatal("Clone into non-empty destination succeeded; want conflict")
	}
	readDB(t, dst, func(tx storage.Tx) error {
		records, lerr := mgr.ListRecords(ctx, tx)
		if lerr != nil {
			return lerr
		}
		if len(records) != 1 || records[0].Entry != "two" || records[0].ValueJSON != `99` {
			t.Fatalf("destination after failed clone = %+v; want original only", records)
		}
		return nil
	})
}

func TestInitCloneAndSnapshot(t *testing.T) {
	ctx := context.Background()
	clock, now := newTestClock()
	mgr := extensions.NewManager(clock)
	defs := parseDefs(t,
		`{"ext_uid":"ext.a","name":"Alpha","namespaces":[{"name":"stats","label":"Stats","fields":[{"name":"hp"}],"schema":{"type":"object","properties":{"hp":{"type":"number"}},"required":["hp"]}}],"init":{"stats":{"zero":{"hp":0},"hero":{"hp":10}}},"prompt":{"order":5}}`,
		`{"ext_uid":"ext.b","title":"Beta Title","namespaces":[{"name":"bag"}],"init":{"bag":{"sword":1}},"prompt":{"enabled":false}}`)
	src := openChatDB(t)
	mustWrite(t, src, func(tx storage.Tx) error {
		return mgr.InitTx(ctx, tx, defs)
	})
	readDB(t, src, func(tx storage.Tx) error {
		records, err := mgr.ListRecords(ctx, tx)
		if err != nil {
			return err
		}
		if len(records) != 3 {
			t.Fatalf("init records = %+v", records)
		}
		if records[0].Entry != "hero" || records[0].ValueJSON != `{"hp":10}` || records[0].Revision != 1 ||
			records[0].CreatedAt != 1000 || records[1].Entry != "zero" ||
			records[2].ExtUID != "ext.b" || records[2].Entry != "sword" {
			t.Fatalf("init records order/values = %+v", records)
		}
		return nil
	})

	// Idempotent init keeps updated existing records.
	*now = 2000
	mustWrite(t, src, func(tx storage.Tx) error {
		if _, err := mgr.Set(ctx, tx, defs, "ext.a", "stats", "hero", json.RawMessage(`{"hp":20}`), -1); err != nil {
			return err
		}
		return mgr.InitTx(ctx, tx, defs)
	})
	readDB(t, src, func(tx storage.Tx) error {
		hero, err := mgr.Get(ctx, tx, "ext.a", "stats", "hero")
		if err != nil {
			return err
		}
		if hero.Revision != 2 || hero.ValueJSON != `{"hp":20}` {
			t.Fatalf("init overwrote existing record: %+v", hero)
		}
		return nil
	})

	// Delete a record before cloning: clone must not re-init it.
	mustWrite(t, src, func(tx storage.Tx) error {
		_, err := mgr.Delete(ctx, tx, "ext.a", "stats", "zero", -1)
		return err
	})
	dst := openChatDB(t)
	if err := src.Read(ctx, func(srcTx storage.Tx) error {
		return dst.Write(ctx, func(dstTx storage.Tx) error {
			return mgr.Clone(ctx, srcTx, dstTx)
		})
	}); err != nil {
		t.Fatalf("Clone: %v", err)
	}
	var srcRecords, dstRecords []extensions.Record
	readDB(t, src, func(tx storage.Tx) error {
		var err error
		srcRecords, err = mgr.ListRecords(ctx, tx)
		return err
	})
	readDB(t, dst, func(tx storage.Tx) error {
		var err error
		dstRecords, err = mgr.ListRecords(ctx, tx)
		return err
	})
	if len(srcRecords) != 2 || len(dstRecords) != 2 || srcRecords[0] != dstRecords[0] || srcRecords[1] != dstRecords[1] {
		t.Fatalf("clone mismatch src=%+v dst=%+v", srcRecords, dstRecords)
	}
	for _, rec := range dstRecords {
		if rec.Entry == "zero" {
			t.Fatal("clone re-ran init for deleted key")
		}
	}

	// Snapshot maps definitions and retains records under missing definitions.
	oldMgrDefs := parseDefs(t, statsDefinition, `{"ext_uid":"ext.removed","namespaces":[{"name":"old"}]}`)
	mustWrite(t, dst, func(tx storage.Tx) error {
		_, err := mgr.Set(ctx, tx, oldMgrDefs, "ext.removed", "old", "raw", json.RawMessage(`{"x":1}`), 0)
		return err
	})
	readDB(t, dst, func(tx storage.Tx) error {
		snap, err := mgr.ReadSnapshot(ctx, tx, defs)
		if err != nil {
			return err
		}
		if len(snap.Definitions) != 2 {
			t.Fatalf("snapshot defs = %+v", snap.Definitions)
		}
		a, b := snap.Definitions[0], snap.Definitions[1]
		if a.ExtUID != "ext.a" || a.Name != "Alpha" || !a.Enabled || a.Scope != "" ||
			a.BudgetPriority != 5 || len(a.Namespaces) != 1 ||
			a.Namespaces[0].Namespace != "stats" || a.Namespaces[0].Label != "Stats" ||
			len(a.Namespaces[0].Fields) != 1 || a.Namespaces[0].Fields[0] != "hp" ||
			a.SectionLabels["stats"] != "Stats" || !a.Surfaces.Includes(promptscope.User) {
			t.Fatalf("snapshot def a = %+v", a)
		}
		if b.ExtUID != "ext.b" || b.Name != "Beta Title" || b.Enabled {
			t.Fatalf("snapshot def b = %+v", b)
		}
		foundMissing := false
		for _, rec := range snap.Records {
			if rec.ExtUID == "ext.removed" && rec.Entry == "raw" {
				foundMissing = true
			}
		}
		if !foundMissing {
			t.Fatalf("snapshot missing raw record: %+v", snap.Records)
		}
		for _, def := range snap.Definitions {
			if def.ExtUID == "ext.removed" {
				t.Fatal("snapshot injected definition for removed ext")
			}
		}
		return nil
	})
}
