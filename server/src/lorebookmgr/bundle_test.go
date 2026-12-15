package lorebookmgr_test

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/storage"
)

// TestBookBundleIdentity pins export/import on the identity model: identical
// content is a duplicate, a higher version updates in place, and copy allocates
// the next date-code slot (not a numeric suffix).
func TestBookBundleIdentity(t *testing.T) {
	t.Parallel()
	m, store, _ := newStack(t)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	m.SetNow(func() time.Time { return now })
	ctx := context.Background()
	canonical := identity.Prefix(now) + "_Lore"

	if _, err := m.PutBook(ctx, target(lorebookmgr.TypeUser, "Lore"), map[string]lorebooks.Spec{"a": spec("alpha", "gate")}, ""); err != nil {
		t.Fatalf("PutBook: %v", err)
	}
	if _, err := store.PutLorebookBook(ctx, storage.LorebookBookRecord{
		Scope: "user", Name: canonical, Note: "meta", CreatedBy: "author", Version: "1.0",
	}); err != nil {
		t.Fatalf("metadata: %v", err)
	}

	exported, err := m.ExportBook(ctx, canonical)
	if err != nil {
		t.Fatalf("ExportBook: %v", err)
	}
	if exported.Name != canonical || exported.CreatedBy != "author" || exported.Version != "1.0" ||
		exported.Note != "meta" {
		t.Fatalf("exported = %+v", exported)
	}

	if _, action, err := m.ImportBook(ctx, exported, library.ModeSkip); err != nil || action != library.ActionDuplicate {
		t.Fatalf("identical import = %q, %v", action, err)
	}

	changed := exported
	changed.Entries = map[string]lorebooks.Spec{"a": spec("alpha changed", "gate")}
	if _, action, err := m.ImportBook(ctx, changed, library.ModeSkip); err != nil || action != library.ActionSkipped {
		t.Fatalf("changed skip = %q, %v", action, err)
	}

	upgraded := changed
	upgraded.Version = "1.1"
	if _, action, err := m.ImportBook(ctx, upgraded, library.ModeSkip); err != nil || action != library.ActionUpdated {
		t.Fatalf("upgrade = %q, %v", action, err)
	}

	copied, action, err := m.ImportBook(ctx, changed, library.ModeCopy)
	if err != nil {
		t.Fatalf("copy: %v", err)
	}
	if action != library.ActionRenamed {
		t.Fatalf("copy action = %q", action)
	}
	if copied.Name == canonical || identity.DisplayName(copied.Name) != "Lore" {
		t.Fatalf("copy name = %q", copied.Name)
	}
	if _, err := store.GetLorebookBook(ctx, "user", copied.Name); err != nil {
		t.Fatalf("copied book missing: %v", err)
	}
}
