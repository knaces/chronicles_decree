package lorebookmgr_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/storage"
)

// TestMigrateLegacyBookNames pins the space-open migration: a plain user book
// gets today's code, its entries follow, and every chat attachment is rewritten.
func TestMigrateLegacyBookNames(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	m.SetNow(func() time.Time { return now })
	ctx := context.Background()

	raw, err := json.Marshal(spec("legacy", "gate"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutLorebookBook(ctx, storage.LorebookBookRecord{
		Scope: "user", Name: "Mira",
	}); err != nil {
		t.Fatalf("legacy book: %v", err)
	}
	if _, err := store.PutCoreLorebook(ctx, storage.LorebookRecord{
		Scope: "user", Book: "Mira", Name: "legacy", Config: string(raw), Enabled: true,
	}, ""); err != nil {
		t.Fatalf("legacy entry: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "lorebook.refs", `["Mira"]`); err != nil {
		t.Fatalf("legacy refs: %v", err)
	}

	if err := m.MigrateLegacyNames(ctx); err != nil {
		t.Fatalf("MigrateLegacyNames: %v", err)
	}

	canonical := identity.Prefix(now) + "_Mira"
	if _, err := store.GetLorebookBook(ctx, "user", canonical); err != nil {
		t.Fatalf("canonical book not found: %v", err)
	}
	entries, err := store.ListCoreLorebooks(ctx, "user", canonical)
	if err != nil || len(entries) != 1 {
		t.Fatalf("entries after migration = %+v, %v", entries, err)
	}
	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("settings: %v", err)
	}
	if got := settings["lorebook.refs"]; !strings.Contains(got, canonical) || strings.Contains(got, `"Mira"`) {
		t.Fatalf("refs after migration = %s", got)
	}
}

// TestMigrateLegacyBookNamesLeavesCanonical keeps already-prefixed books stable.
func TestMigrateLegacyBookNamesLeavesCanonical(t *testing.T) {
	t.Parallel()
	m, store, _ := newStack(t)
	m.SetNow(func() time.Time { return time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC) })
	ctx := context.Background()
	if _, err := store.PutLorebookBook(ctx, storage.LorebookBookRecord{
		Scope: "user", Name: "7L7_Mira",
	}); err != nil {
		t.Fatal(err)
	}
	if err := m.MigrateLegacyNames(ctx); err != nil {
		t.Fatalf("MigrateLegacyNames: %v", err)
	}
	if _, err := store.GetLorebookBook(ctx, "user", "7L7_Mira"); err != nil {
		t.Fatalf("canonical book moved: %v", err)
	}
}
