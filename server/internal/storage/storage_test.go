package storage

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
)

func openTest(t *testing.T, tier Tier) *DB {
	t.Helper()
	path := filepath.Join(t.TempDir(), string(tier), "test.db")
	db, err := Open(context.Background(), path, tier)
	if err != nil {
		t.Fatalf("Open(%s): %v", tier, err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func tableNames(t *testing.T, db *DB) []string {
	t.Helper()
	var names []string
	err := db.Read(context.Background(), func(tx Tx) error {
		rows, err := tx.Query(context.Background(), `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				return err
			}
			names = append(names, name)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatalf("table names: %v", err)
	}
	return names
}

func TestOpenBaselineAndReopen(t *testing.T) {
	ctx := context.Background()
	want := map[Tier][]string{
		System:  {"account", "auth_audit", "home_access", "invitation", "public_link", "schema_migration", "secret", "session_family", "signing_key", "system_config"},
		Profile: {"api_config", "character_sheet", "chat", "connection", "entity_favorite", "entity_media", "entity_source", "llm_call", "lorebook", "lorebook_entry", "made_day", "owner_action", "profile_config", "promptbook_entry", "quick_reply", "schema_migration", "secret", "seed_marker", "seed_provenance", "ui_state", "ui_state_event", "ui_state_feed", "universe"},
		Chat:    {"chat_action", "chat_audio", "chat_image", "chat_lorebook_entry", "chat_row", "chat_row_fts", "chat_row_fts_config", "chat_row_fts_content", "chat_row_fts_data", "chat_row_fts_docsize", "chat_row_fts_idx", "chat_settings", "compression_lease", "extension_dataset", "extension_store", "llm_call", "party_member", "party_state", "replaced_row", "schema_migration", "starred_note"},
	}
	wantMaxVersion := map[Tier]int64{System: 11, Profile: 29, Chat: 22}
	for tier, expected := range want {
		t.Run(string(tier), func(t *testing.T) {
			// Nested path verifies parent directory creation.
			path := filepath.Join(t.TempDir(), "nested", "deeper", "tier.db")
			db, err := Open(ctx, path, tier)
			if err != nil {
				t.Fatalf("Open: %v", err)
			}
			if db.Path() != path {
				t.Fatalf("Path() = %q, want %q", db.Path(), path)
			}
			if db.Tier() != tier {
				t.Fatalf("Tier() = %q, want %q", db.Tier(), tier)
			}
			got := tableNames(t, db)
			if strings.Join(got, ",") != strings.Join(expected, ",") {
				t.Fatalf("tables = %v, want %v", got, expected)
			}
			var version int64
			var applied int64
			var count int
			if err := db.Read(ctx, func(tx Tx) error {
				if err := tx.QueryRow(ctx, `SELECT COUNT(*), COALESCE(MAX(version), 0), COALESCE(MIN(applied_at), 0) FROM schema_migration`).Scan(&count, &version, &applied); err != nil {
					return err
				}
				return nil
			}); err != nil {
				t.Fatalf("read schema_migration: %v", err)
			}
			if int64(count) != wantMaxVersion[tier] || version != wantMaxVersion[tier] || applied <= 0 {
				t.Fatalf("schema_migration count=%d version=%d applied=%d", count, version, applied)
			}
			if err := db.Close(); err != nil {
				t.Fatalf("Close: %v", err)
			}

			// Reopen is idempotent: no duplicate migration rows.
			db2, err := Open(ctx, path, tier)
			if err != nil {
				t.Fatalf("reopen: %v", err)
			}
			defer db2.Close()
			if err := db2.Read(ctx, func(tx Tx) error {
				return tx.QueryRow(ctx, `SELECT COUNT(*) FROM schema_migration`).Scan(&count)
			}); err != nil {
				t.Fatalf("reopen counts: %v", err)
			}
			if int64(count) != wantMaxVersion[tier] {
				t.Fatalf("after reopen schema_migration rows = %d, want %d", count, wantMaxVersion[tier])
			}
		})
	}
}

func TestOpenUnknownTier(t *testing.T) {
	db, err := Open(context.Background(), filepath.Join(t.TempDir(), "x.db"), Tier("bogus"))
	if err == nil || db != nil {
		t.Fatalf("Open(bogus) = %v, %v; want error", db, err)
	}
}

func TestPragmas(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	err := db.Read(ctx, func(tx Tx) error {
		var journal string
		var foreignKeys, busyTimeout, synchronous int64
		if err := tx.QueryRow(ctx, `PRAGMA journal_mode`).Scan(&journal); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `PRAGMA foreign_keys`).Scan(&foreignKeys); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `PRAGMA busy_timeout`).Scan(&busyTimeout); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `PRAGMA synchronous`).Scan(&synchronous); err != nil {
			return err
		}
		if journal != "wal" {
			t.Fatalf("journal_mode = %q, want wal", journal)
		}
		if foreignKeys != 1 {
			t.Fatalf("foreign_keys = %d, want 1", foreignKeys)
		}
		if busyTimeout != 5000 {
			t.Fatalf("busy_timeout = %d, want 5000", busyTimeout)
		}
		if synchronous != 1 {
			t.Fatalf("synchronous = %d, want 1 (NORMAL)", synchronous)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("pragmas: %v", err)
	}
}

func TestErrSchemaTooNew(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "too-new.db")
	db, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO schema_migration (version, applied_at) VALUES (?, ?)`, 999, int64(1))
		return err
	}); err != nil {
		t.Fatalf("bump version: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	db2, err := Open(ctx, path, System)
	if db2 != nil {
		_ = db2.Close()
		t.Fatal("Open returned handle for newer schema")
	}
	if err != ErrSchemaTooNew {
		t.Fatalf("Open newer schema error = %v, want ErrSchemaTooNew", err)
	}
}

// Data from before the oldest readable version is refused and stays as it is.
func TestErrSchemaTooOld(t *testing.T) {
	ctx := context.Background()
	for tier, oldest := range oldestReadable {
		path := filepath.Join(t.TempDir(), "old.db")
		sqlDB, err := newSQLDB(ctx, path)
		if err != nil {
			t.Fatal(err)
		}
		if err := migrate(ctx, sqlDB, tierMigrations[tier][:oldest-1]); err != nil {
			t.Fatal(err)
		}
		if _, err := sqlDB.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
			t.Fatal(err)
		}
		if err := sqlDB.Close(); err != nil {
			t.Fatal(err)
		}
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if db, err := Open(ctx, path, tier); db != nil || !errors.Is(err, ErrSchemaTooOld) {
			t.Fatalf("Open old %s = %v, %v; want ErrSchemaTooOld", tier, db, err)
		}
		if err := CheckCompatible(ctx, path, tier); !errors.Is(err, ErrSchemaTooOld) {
			t.Fatalf("CheckCompatible old %s = %v, want ErrSchemaTooOld", tier, err)
		}
		if after, err := os.ReadFile(path); err != nil || !bytes.Equal(before, after) {
			t.Fatalf("the old %s database changed (%v)", tier, err)
		}
	}
}

func TestMigrationRollbackOnFailure(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "migroll.db")
	sqlDB, err := newSQLDB(ctx, path)
	if err != nil {
		t.Fatalf("newSQLDB: %v", err)
	}
	defer sqlDB.Close()

	broken := []migration{
		{version: 1, statements: []string{`CREATE TABLE base_v1 (id INTEGER PRIMARY KEY)`}},
		{version: 2, statements: []string{
			`CREATE TABLE v2_partial (id INTEGER PRIMARY KEY)`,
			`CREATE TABLE v2_partial (id INTEGER PRIMARY KEY)`, // duplicate name fails
		}},
	}
	if err := migrate(ctx, sqlDB, broken); err == nil {
		t.Fatal("migrate with failing v2 should fail")
	}

	// Nothing stays, also not the first step, which worked.
	var left int
	if err := sqlDB.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("tables after a failed migration = %d, %v; want none", left, err)
	}

	fixed := []migration{
		{version: 1, statements: []string{`CREATE TABLE base_v1 (id INTEGER PRIMARY KEY)`}},
		{version: 2, statements: []string{`CREATE TABLE v2_ok (id INTEGER PRIMARY KEY)`}},
	}
	if err := migrate(ctx, sqlDB, fixed); err != nil {
		t.Fatalf("retry migration: %v", err)
	}
	var version int64
	if err := sqlDB.QueryRow(`SELECT COALESCE(MAX(version), 0) FROM schema_migration`).Scan(&version); err != nil {
		t.Fatalf("read retried version: %v", err)
	}
	if version != 2 {
		t.Fatalf("version after retry = %d, want 2", version)
	}
}

// The gallery gets a new table in v27, and every picture moves over as it was.
func TestGalleryMovesToItsNewTable(t *testing.T) {
	ctx := context.Background()
	sqlDB, err := newSQLDB(ctx, filepath.Join(t.TempDir(), "gallery.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	if err := migrate(ctx, sqlDB, tierMigrations[Profile][:26]); err != nil {
		t.Fatal(err)
	}
	columns := `id, short_id, entity_kind, entity_id, storage_path, mime, size_bytes, tags_json, note, made_json, position, created_at, updated_at, revision`
	insert := `INSERT INTO entity_media (` + columns + `) VALUES (?, 's1', ?, 'e', 'p', 'image/png', 7, '["x"]', 'n', '{"m":1}', 3, 11, 12, 5)`
	if _, err := sqlDB.Exec(insert, "a", "character"); err != nil {
		t.Fatal(err)
	}
	read := func() (out string) {
		t.Helper()
		if err := sqlDB.QueryRow(`SELECT json_array(` + columns + `) FROM entity_media WHERE id = 'a'`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := read()
	if err := migrate(ctx, sqlDB, tierMigrations[Profile]); err != nil {
		t.Fatal(err)
	}
	if after := read(); after != before {
		t.Fatalf("picture = %s, want %s", after, before)
	}
	if _, err := sqlDB.Exec(insert, "b", "profile"); err != nil {
		t.Fatalf("own music: %v", err)
	}
	if _, err := sqlDB.Exec(insert, "c", "profile"); err == nil {
		t.Fatal("two files share a short id")
	}
	if _, err := sqlDB.Exec(insert, "d", "other"); err == nil {
		t.Fatal("an unknown owner was accepted")
	}
}

// From v29 on a stored list names each header once, spelled as Go sends it.
func TestStoredHeadersGetCanonicalNames(t *testing.T) {
	ctx := context.Background()
	sqlDB, err := newSQLDB(ctx, filepath.Join(t.TempDir(), "headers.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	if err := migrate(ctx, sqlDB, tierMigrations[Profile][:28]); err != nil {
		t.Fatal(err)
	}
	lists := map[string]string{
		"none":  `{}`,
		"mixed": `{"X-Title":"first","session_ID":"s","x-API-key":"k \"q\"","x-title":"last"}`,
	}
	for id, list := range lists {
		if _, err := sqlDB.Exec(`INSERT INTO api_config (id, name, protocol, base_url, endpoint_mode, auth_mode, extra_headers_json, created_at, updated_at, revision)
			VALUES (?, ?, 'openai', 'https://example.test', 'api', 'bearer', ?, 1, 1, 1)`, id, id, list); err != nil {
			t.Fatal(err)
		}
		if _, err := sqlDB.Exec(`INSERT INTO connection (id, name, api_id, model, context_size, extra_headers_json, created_at, updated_at, revision)
			VALUES (?, ?, ?, 'm', 1, ?, 1, 1, 1)`, id, id, id, list); err != nil {
			t.Fatal(err)
		}
	}
	if err := migrate(ctx, sqlDB, tierMigrations[Profile]); err != nil {
		t.Fatal(err)
	}
	want := map[string]map[string]string{"none": {}, "mixed": {}}
	for name, value := range map[string]string{"x-title": "last", "session_ID": "s", "x-API-key": `k "q"`} {
		want["mixed"][http.CanonicalHeaderKey(name)] = value
	}
	for _, table := range []string{"api_config", "connection"} {
		for id := range lists {
			var raw string
			var got map[string]string
			if err := sqlDB.QueryRow(`SELECT extra_headers_json FROM `+table+` WHERE id = ?`, id).Scan(&raw); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal([]byte(raw), &got); err != nil || !reflect.DeepEqual(got, want[id]) {
				t.Errorf("%s %s = %s (%v), want %v", table, id, raw, err, want[id])
			}
		}
	}
}

func TestWriteCommitAndRollback(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('a', '1', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("commit write: %v", err)
	}
	boom := errors.New("boom")
	err := db.Write(ctx, func(tx Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('b', '2', 1, 1, 1)`); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("Write error = %v, want boom", err)
	}
	var countA, countB int
	if err := db.Read(ctx, func(tx Tx) error {
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM system_config WHERE key = 'a'`).Scan(&countA); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM system_config WHERE key = 'b'`).Scan(&countB)
	}); err != nil {
		t.Fatalf("read after rollback: %v", err)
	}
	if countA != 1 || countB != 0 {
		t.Fatalf("after rollback: a=%d b=%d, want 1 and 0", countA, countB)
	}

	// Panic rolls back too and does not leave the connection stuck in a tx.
	func() {
		defer func() {
			if r := recover(); r == nil {
				t.Fatal("expected panic to propagate")
			}
		}()
		_ = db.Write(ctx, func(tx Tx) error {
			if _, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('c', '3', 1, 1, 1)`); err != nil {
				return err
			}
			panic("kaboom")
		})
	}()
	var countC int
	if err := db.Read(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM system_config WHERE key = 'c'`).Scan(&countC)
	}); err != nil {
		t.Fatalf("read after panic: %v", err)
	}
	if countC != 0 {
		t.Fatal("panic write was not rolled back")
	}
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('d', '4', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("write after panic rollback: %v", err)
	}
}

func TestReadQueryOnlyRejectsWritesAndRestores(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('a', '1', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("seed write: %v", err)
	}
	err := db.Read(ctx, func(tx Tx) error {
		var queryOnly int64
		if err := tx.QueryRow(ctx, `PRAGMA query_only`).Scan(&queryOnly); err != nil {
			return err
		}
		if queryOnly != 1 {
			t.Fatalf("query_only = %d inside Read, want 1", queryOnly)
		}
		var value string
		if err := tx.QueryRow(ctx, `SELECT value_json FROM system_config WHERE key = 'a'`).Scan(&value); err != nil {
			return err
		}
		if value != "1" {
			t.Fatalf("value = %q, want 1", value)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('ro', '1', 1, 1, 1)`); err == nil {
			t.Fatal("write inside Read succeeded")
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	// Connection must be usable for writes after Read.
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('b', '2', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("Write after Read: %v", err)
	}

	// Restoration must also happen when fn returns an error.
	fail := errors.New("read failed")
	if err := db.Read(ctx, func(tx Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('ro2', '1', 1, 1, 1)`); err == nil {
			t.Fatal("write inside failing Read succeeded")
		}
		return fail
	}); !errors.Is(err, fail) {
		t.Fatalf("Read error = %v, want fail", err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('c', '3', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("Write after failing Read: %v", err)
	}
	// Query_only truly restored on the connection, not just on one branch.
	if err := db.Read(ctx, func(tx Tx) error {
		var queryOnly int64
		if err := tx.QueryRow(ctx, `PRAGMA query_only`).Scan(&queryOnly); err != nil {
			return err
		}
		if queryOnly != 1 {
			t.Fatalf("query_only = %d on second Read, want 1", queryOnly)
		}
		return nil
	}); err != nil {
		t.Fatalf("second Read: %v", err)
	}
	var queryOnlyOutside int64
	if err := db.Write(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `PRAGMA query_only`).Scan(&queryOnlyOutside)
	}); err != nil {
		t.Fatalf("check query_only after read: %v", err)
	}
	if queryOnlyOutside != 0 {
		t.Fatalf("query_only left ON after Reads: %d", queryOnlyOutside)
	}
}

func TestRowsAffectedCASAwareness(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('k', '"a"', 10, 10, 1)`)
		return err
	}); err != nil {
		t.Fatalf("insert: %v", err)
	}
	var updated int64 = 20
	if err := db.Write(ctx, func(tx Tx) error {
		res, err := tx.Exec(ctx, `UPDATE system_config SET value_json = ?, revision = revision + 1, updated_at = ? WHERE key = ? AND revision = ?`, `"b"`, updated, "k", 1)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return fmt.Errorf("first update affected %d rows, want 1", n)
		}
		return nil
	}); err != nil {
		t.Fatalf("first CAS update: %v", err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		res, err := tx.Exec(ctx, `UPDATE system_config SET value_json = ?, revision = revision + 1, updated_at = ? WHERE key = ? AND revision = ?`, `"c"`, updated+1, "k", 1)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n != 0 {
			return fmt.Errorf("stale update affected %d rows, want 0", n)
		}
		return nil
	}); err != nil {
		t.Fatalf("stale CAS update: %v", err)
	}
	var value string
	var revision int64
	if err := db.Read(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `SELECT value_json, revision FROM system_config WHERE key = 'k'`).Scan(&value, &revision)
	}); err != nil {
		t.Fatalf("read row: %v", err)
	}
	if value != `"b"` || revision != 2 {
		t.Fatalf("value=%q revision=%d, want \"b\" and 2", value, revision)
	}
}

func TestErrNoRowsAndRowsIteration(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	var missing string
	err := db.Read(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `SELECT value_json FROM system_config WHERE key = 'missing'`).Scan(&missing)
	})
	if err != ErrNoRows || !errors.Is(err, ErrNoRows) {
		t.Fatalf("missing row error = %v, want ErrNoRows", err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		for _, k := range []string{"b", "a"} {
			if _, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES (?, '1', 1, 1, 1)`, k); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("insert rows: %v", err)
	}
	var keys []string
	err = db.Read(ctx, func(tx Tx) error {
		rows, err := tx.Query(ctx, `SELECT key FROM system_config ORDER BY key`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err != nil {
				return err
			}
			keys = append(keys, k)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatalf("query rows: %v", err)
	}
	if !sort.StringsAreSorted(keys) || strings.Join(keys, ",") != "a,b" {
		t.Fatalf("keys = %v, want [a b]", keys)
	}
}

func TestConstraintMapping(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	insertAccount := `INSERT INTO account (id, username, is_admin, active, password_hash, created_at, updated_at, revision) VALUES (?, ?, 0, 1, '', 1, 1, 1)`
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, insertAccount, "a1", "Alice")
		return err
	}); err != nil {
		t.Fatalf("insert account: %v", err)
	}
	// UNIQUE COLLATE NOCASE on username.
	err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, insertAccount, "a2", "alice")
		return err
	})
	if err != ErrConstraint || !errors.Is(err, ErrConstraint) {
		t.Fatalf("duplicate username error = %v, want ErrConstraint", err)
	}
	// Foreign key violation.
	err = db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO session_family (id, account_id, signing_key_id, issued_at, expires_at, created_at, updated_at) VALUES ('f1', 'missing', 'k1', 1, 2, 1, 1)`)
		return err
	})
	if err != ErrConstraint || !errors.Is(err, ErrConstraint) {
		t.Fatalf("fk violation error = %v, want ErrConstraint", err)
	}
	var count int
	if err := db.Read(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM account`).Scan(&count)
	}); err != nil {
		t.Fatalf("count accounts: %v", err)
	}
	if count != 1 {
		t.Fatalf("account count = %d, want 1", count)
	}
}

func TestBusyMapping(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "busy.db")
	dbA, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("open A: %v", err)
	}
	defer dbA.Close()
	dbB, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("open B: %v", err)
	}
	defer dbB.Close()

	// Drop B's busy timeout on its single pooled connection so lock contention
	// fails immediately and deterministically.
	conn, err := dbB.sql.Conn(ctx)
	if err != nil {
		t.Fatalf("B conn: %v", err)
	}
	if _, err := conn.ExecContext(ctx, `PRAGMA busy_timeout = 0`); err != nil {
		conn.Close()
		t.Fatalf("B busy_timeout: %v", err)
	}
	if err := conn.Close(); err != nil {
		t.Fatalf("B conn close: %v", err)
	}

	err = dbA.Write(ctx, func(tx Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('a', '1', 1, 1, 1)`); err != nil {
			return err
		}
		busyErr := dbB.Write(ctx, func(tx2 Tx) error {
			_, err := tx2.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('b', '2', 1, 1, 1)`)
			return err
		})
		if busyErr != ErrBusy || !errors.Is(busyErr, ErrBusy) {
			return fmt.Errorf("concurrent write error = %v, want ErrBusy", busyErr)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("busy mapping: %v", err)
	}
}

func TestCheckpointAndClose(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "close.db")
	db, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('a', '1', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := db.Checkpoint(ctx); err != nil {
		t.Fatalf("Checkpoint: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if err := db.Write(ctx, func(tx Tx) error { return nil }); err == nil {
		t.Fatal("Write after Close succeeded")
	}
	// Data persisted across close.
	db2, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer db2.Close()
	var value string
	if err := db2.Read(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `SELECT value_json FROM system_config WHERE key = 'a'`).Scan(&value)
	}); err != nil {
		t.Fatalf("read after reopen: %v", err)
	}
	if value != "1" {
		t.Fatalf("value = %q, want 1", value)
	}
}

func TestSystemSchemaEntities(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	err := db.Write(ctx, func(tx Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO signing_key (id, secret, created_at, retired_at) VALUES ('k1', 'secret', 1, 0)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO account (id, username, is_admin, active, password_hash, created_at, updated_at, revision) VALUES ('a1', 'admin', 1, 1, 'hash', 1, 2, 1)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO session_family (id, account_id, device_id, signing_key_id, refresh_hash, generation, issued_at, expires_at, grace_until, stepup_at, bound_user_agent, bound_ip_prefix, revoked_at, created_at, updated_at, revision) VALUES ('f1', 'a1', 'dev', 'k1', 'rh', 2, 10, 20, 0, 15, 'ua', '127.0.0', 0, 10, 20, 3)`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO invitation (id, account_id, token_hash, expires_at, accepted_at, created_at, updated_at, revision) VALUES ('i1', 'a1', 'th', 100, 0, 1, 1, 1)`)
		return err
	})
	if err != nil {
		t.Fatalf("insert system entities: %v", err)
	}
	var deviceID string
	var generation int64
	var stepupAt int64
	var revokedAt int64
	if err := db.Read(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `SELECT device_id, generation, stepup_at, revoked_at FROM session_family WHERE id = 'f1'`).Scan(&deviceID, &generation, &stepupAt, &revokedAt)
	}); err != nil {
		t.Fatalf("read session_family: %v", err)
	}
	if deviceID != "dev" || generation != 2 || stepupAt != 15 || revokedAt != 0 {
		t.Fatalf("session_family = %q,%d,%d,%d", deviceID, generation, stepupAt, revokedAt)
	}
	// Deleting the account cascades to families and invitations.
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM account WHERE id = 'a1'`)
		return err
	}); err != nil {
		t.Fatalf("delete account: %v", err)
	}
	var families, invites int
	if err := db.Read(ctx, func(tx Tx) error {
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM session_family`).Scan(&families); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM invitation`).Scan(&invites)
	}); err != nil {
		t.Fatalf("count after cascade: %v", err)
	}
	if families != 0 || invites != 0 {
		t.Fatalf("cascade left families=%d invites=%d", families, invites)
	}
}

func TestProfileSchemaEntities(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, Profile)
	err := db.Write(ctx, func(tx Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO profile_config (id, data_json, revision, created_at, updated_at) VALUES (1, '{}', 1, 5, 5)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO seed_provenance (unit, path, status, source_version, leaf_hash, updated_at) VALUES ('generation', 'generation.temperature', 'seeded', '1', 'abc', 5)`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO seed_marker (catalog_hash, skipped_at) VALUES ('hash', 5)`)
		return err
	})
	if err != nil {
		t.Fatalf("insert profile entities: %v", err)
	}
	// Single-row profile_config check.
	err = db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO profile_config (id, data_json, revision, created_at, updated_at) VALUES (2, '{}', 1, 5, 5)`)
		return err
	})
	if err != ErrConstraint {
		t.Fatalf("profile_config id=2 error = %v, want ErrConstraint", err)
	}
	var data string
	var revision, skippedAt int64
	if err := db.Read(ctx, func(tx Tx) error {
		if err := tx.QueryRow(ctx, `SELECT data_json, revision FROM profile_config WHERE id = 1`).Scan(&data, &revision); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT skipped_at FROM seed_marker WHERE catalog_hash = 'hash'`).Scan(&skippedAt)
	}); err != nil {
		t.Fatalf("read profile rows: %v", err)
	}
	if data != "{}" || revision != 1 || skippedAt != 5 {
		t.Fatalf("profile rows = %q %d %d", data, revision, skippedAt)
	}
}

func TestW5ActionAndMediaSchemas(t *testing.T) {
	ctx := context.Background()

	profile := openTest(t, Profile)
	err := profile.Write(ctx, func(tx Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, state, seq, created_at, updated_at) VALUES ('a1', 'character', 'c1', 'k1', 'h1', 'image.generate', 'queued', 1, 1, 1)`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO entity_media (id, entity_kind, entity_id, storage_path, mime, created_at, updated_at) VALUES ('m1', 'character', 'c1', 'gallery/character/c1/m1.png', 'image/png', 1, 1)`); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		t.Fatalf("insert profile action and media rows: %v", err)
	}
	profileCases := []struct {
		name string
		sql  string
	}{
		{"duplicate owner_action key", `INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, state, seq, created_at, updated_at) VALUES ('a2', 'character', 'c1', 'k1', 'h2', 'image.generate', 'queued', 2, 1, 1)`},
		{"owner_action state check", `INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, state, seq, created_at, updated_at) VALUES ('a3', 'character', 'c1', 'k3', 'h3', 'image.generate', 'bogus', 3, 1, 1)`},
		{"owner_action owner_kind check", `INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, state, seq, created_at, updated_at) VALUES ('a4', 'lorebook', 'c1', 'k4', 'h4', 'image.generate', 'queued', 4, 1, 1)`},
		{"entity_media entity_kind check", `INSERT INTO entity_media (id, entity_kind, entity_id, storage_path, mime, created_at, updated_at) VALUES ('m2', 'lorebook', 'c1', 'p', 'image/png', 1, 1)`},
	}
	for _, tc := range profileCases {
		err := profile.Write(ctx, func(tx Tx) error {
			_, err := tx.Exec(ctx, tc.sql)
			return err
		})
		if !errors.Is(err, ErrConstraint) {
			t.Errorf("%s error = %v, want ErrConstraint", tc.name, err)
		}
	}
	var actionState, mediaTags, mediaNote string
	var actionRevision, mediaSize int64
	if err := profile.Read(ctx, func(tx Tx) error {
		if err := tx.QueryRow(ctx, `SELECT state, revision FROM owner_action WHERE id = 'a1'`).Scan(&actionState, &actionRevision); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT tags_json, note, size_bytes FROM entity_media WHERE id = 'm1'`).Scan(&mediaTags, &mediaNote, &mediaSize)
	}); err != nil {
		t.Fatalf("read profile action and media rows: %v", err)
	}
	if actionState != "queued" || actionRevision != 1 || mediaTags != "[]" || mediaNote != "" || mediaSize != 0 {
		t.Fatalf("profile action and media defaults = %q %d %q %q %d", actionState, actionRevision, mediaTags, mediaNote, mediaSize)
	}

	chat := openTest(t, Chat)
	err = chat.Write(ctx, func(tx Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO chat_action (id, idempotency_key, body_hash, type, state, seq, created_at, updated_at) VALUES ('ca1', 'ik1', 'h1', 'image', 'queued', 1, 1, 1)`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO chat_image (id, position, status, width, height, created_at, updated_at) VALUES ('ci1', 1000, 'queued', 1024, 1024, 1, 1)`)
		return err
	})
	if err != nil {
		t.Fatalf("insert chat action and media rows: %v", err)
	}
	chatCases := []struct {
		name string
		sql  string
	}{
		{"duplicate chat_action idempotency_key", `INSERT INTO chat_action (id, idempotency_key, body_hash, type, state, seq, created_at, updated_at) VALUES ('ca2', 'ik1', 'h2', 'image', 'queued', 2, 1, 1)`},
		{"chat_action state check", `INSERT INTO chat_action (id, idempotency_key, body_hash, type, state, seq, created_at, updated_at) VALUES ('ca3', 'ik3', 'h3', 'image', 'bogus', 3, 1, 1)`},
		{"chat_image status check", `INSERT INTO chat_image (id, position, status, width, height, created_at, updated_at) VALUES ('ci2', 2000, 'bogus', 1024, 1024, 1, 1)`},
		{"chat_image origin check", `INSERT INTO chat_image (id, position, status, origin, width, height, created_at, updated_at) VALUES ('ci3', 3000, 'queued', 'bogus', 1024, 1024, 1, 1)`},
	}
	for _, tc := range chatCases {
		err := chat.Write(ctx, func(tx Tx) error {
			_, err := tx.Exec(ctx, tc.sql)
			return err
		})
		if !errors.Is(err, ErrConstraint) {
			t.Errorf("%s error = %v, want ErrConstraint", tc.name, err)
		}
	}
	var actionPayload, actionOutcome, imageOrigin, imageVariant string
	var actionTerminal int64
	var imageAnchor sql.NullString
	var imageRevision int64
	if err := chat.Read(ctx, func(tx Tx) error {
		if err := tx.QueryRow(ctx, `SELECT payload_json, outcome_json, terminal_at FROM chat_action WHERE id = 'ca1'`).Scan(&actionPayload, &actionOutcome, &actionTerminal); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT anchor_turn_id, variant_of, origin, revision FROM chat_image WHERE id = 'ci1'`).Scan(&imageAnchor, &imageVariant, &imageOrigin, &imageRevision)
	}); err != nil {
		t.Fatalf("read chat action and media rows: %v", err)
	}
	if actionPayload != "{}" || actionOutcome != "{}" || actionTerminal != 0 || imageAnchor.Valid || imageVariant != "" || imageOrigin != "manual" || imageRevision != 1 {
		t.Fatalf("chat action and media defaults = %q %q %d anchor=%v %q %q %d", actionPayload, actionOutcome, actionTerminal, imageAnchor, imageVariant, imageOrigin, imageRevision)
	}
}

func TestSchemaSQL(t *testing.T) {
	sys := SchemaSQL(System)
	if len(sys) != 11 {
		t.Fatalf("System SchemaSQL len = %d, want 11", len(sys))
	}
	for _, want := range []string{"schema_migration", "system_config", "account", "session_family", "signing_key", "invitation"} {
		if !strings.Contains(sys[0], "CREATE TABLE "+want) && !strings.Contains(sys[0], "CREATE TABLE IF NOT EXISTS "+want) {
			t.Errorf("System baseline missing table %s", want)
		}
	}
	if !strings.Contains(sys[1], "CREATE TABLE auth_audit") {
		t.Error("System migration 2 missing auth_audit")
	}
	if !strings.Contains(sys[2], "CREATE TABLE auth_state") {
		t.Error("System migration 3 missing auth_state")
	}
	if !strings.Contains(sys[2], "CREATE TABLE auth_dormant") {
		t.Error("System migration 3 missing auth_dormant")
	}
	for _, want := range []string{
		"DROP TABLE auth_state",
		"DROP TABLE auth_dormant",
		"DELETE FROM system_config WHERE key = 'auth.mode'",
	} {
		if !strings.Contains(sys[3], want) {
			t.Errorf("System migration 4 missing %s", want)
		}
	}
	prof := SchemaSQL(Profile)
	if len(prof) != 29 {
		t.Fatalf("Profile SchemaSQL len = %d, want 29", len(prof))
	}
	for _, want := range []string{"profile_config", "seed_provenance", "seed_marker"} {
		if !strings.Contains(prof[0], "CREATE TABLE "+want) {
			t.Errorf("Profile baseline missing table %s", want)
		}
	}
	for _, want := range []string{"secret", "api_config", "connection", "universe", "character_sheet", "lorebook", "lorebook_entry", "promptbook_entry", "quick_reply", "ui_state", "ui_state_event", "ui_state_feed"} {
		if !strings.Contains(prof[1], "CREATE TABLE "+want) {
			t.Errorf("Profile migration 2 missing table %s", want)
		}
	}
	if !strings.Contains(prof[2], "CREATE TABLE chat") {
		t.Error("Profile migration 3 missing chat")
	}
	if !strings.Contains(prof[2], "CREATE INDEX idx_chat_updated ON chat(updated_at DESC, id)") {
		t.Error("Profile migration 3 missing idx_chat_updated")
	}
	for _, want := range []string{"owner_action", "entity_media"} {
		if !strings.Contains(prof[3], "CREATE TABLE "+want) {
			t.Errorf("Profile migration 4 missing table %s", want)
		}
	}
	for _, want := range []string{
		"CREATE INDEX idx_owner_action_state ON owner_action(owner_kind, owner_id, state, seq)",
		"CREATE INDEX idx_entity_media_owner ON entity_media(entity_kind, entity_id, created_at, id)",
	} {
		if !strings.Contains(prof[3], want) {
			t.Errorf("Profile migration 4 missing %s", want)
		}
	}
	for _, want := range []string{
		"ALTER TABLE api_config ADD COLUMN name TEXT NOT NULL DEFAULT ''",
		"UPDATE api_config SET name = CASE",
	} {
		if !strings.Contains(prof[5], want) {
			t.Errorf("Profile migration 6 missing %s", want)
		}
	}
	chat := SchemaSQL(Chat)
	if len(chat) != 22 || !strings.Contains(chat[0], "schema_migration") || strings.Contains(chat[0], "CREATE TABLE account") {
		t.Fatalf("Chat baseline = %v", chat)
	}
	for _, want := range []string{"chat_settings", "chat_row", "compression_lease", "chat_lorebook_entry", "starred_note", "party_state", "party_member", "extension_store"} {
		if !strings.Contains(chat[1], "CREATE TABLE "+want) {
			t.Errorf("Chat migration 2 missing table %s", want)
		}
	}
	for _, want := range []string{"idx_chat_row_position", "idx_chat_lorebook_entry_book", "idx_starred_note_position", "idx_party_member_position"} {
		if !strings.Contains(chat[1], "CREATE INDEX "+want) {
			t.Errorf("Chat migration 2 missing index %s", want)
		}
	}
	if !strings.Contains(chat[1], "CREATE VIRTUAL TABLE chat_row_fts USING fts5") {
		t.Error("Chat migration 2 missing chat_row_fts virtual table")
	}
	for _, want := range []string{"chat_action", "chat_image"} {
		if !strings.Contains(chat[2], "CREATE TABLE "+want) {
			t.Errorf("Chat migration 3 missing table %s", want)
		}
	}
	if !strings.Contains(chat[3], "ADD COLUMN variants_json") || !strings.Contains(chat[3], "ADD COLUMN variant_index") {
		t.Errorf("Chat migration 4 = %s", chat[3])
	}
	for _, want := range []string{
		"CREATE INDEX idx_chat_action_state_seq ON chat_action(state, seq)",
		"CREATE INDEX idx_chat_image_position ON chat_image(position, id)",
		"CREATE INDEX idx_chat_image_variant ON chat_image(variant_of)",
	} {
		if !strings.Contains(chat[2], want) {
			t.Errorf("Chat migration 3 missing %s", want)
		}
	}
	if got := SchemaSQL(Tier("bogus")); got != nil {
		t.Fatalf("SchemaSQL(bogus) = %v, want nil", got)
	}
	for tierName, ddl := range map[Tier][]string{System: sys, Profile: prof, Chat: chat} {
		for _, versionDDL := range ddl {
			if !strings.HasSuffix(strings.TrimSpace(versionDDL), ";") {
				t.Errorf("%s DDL does not end with semicolon", tierName)
			}
		}
	}
}
