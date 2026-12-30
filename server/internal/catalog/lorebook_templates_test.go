package catalog_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/catalog"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
)

// A shipped lorebook is listed with the notes of its entries, arrives only when
// asked for, and knows its source like a shipped card.
func TestLorebookTemplate(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "lorebooks"), 0o755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(root, "lorebooks", "weather.json")
	writeFile(t, file, `{"name":"7L7_Weather","note":"By chance.","entries":[
		{"key":"Rain","position":0,"spec":{"description":"It rains.","note":"Change the chance."}}]}`)
	f := newFixture(t, root, nil)
	listed := func() catalog.TemplateItem {
		t.Helper()
		list, err := f.service.ListTemplates(ctx)
		if err != nil || len(list.Lorebooks) != 1 {
			t.Fatalf("list = %+v, %v", list, err)
		}
		return list.Lorebooks[0]
	}
	item := listed()
	if item.Imported || item.DisplayName != "Weather" || item.Description != "By chance." || item.Lore != 1 ||
		len(item.Entries) != 1 || item.Entries[0] != (catalog.TemplateEntry{Name: "Rain", Note: "Change the chance."}) {
		t.Fatalf("before the import = %+v", item)
	}
	request := catalog.TemplateImportRequest{Lorebooks: []string{item.Name}, Mode: library.ModeSkip}
	if res, err := f.service.ImportTemplates(ctx, request); err != nil || res.Tally.Added != 1 {
		t.Fatalf("import = %+v, %v", res, err)
	}
	if item = listed(); !item.Imported || item.Edited || item.Newer {
		t.Fatalf("after the import = %+v", item)
	}

	book, err := f.lorebooks.GetBookByName(ctx, item.Name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.lorebooks.CreateEntry(ctx, book.ID, lorebook.EntryInput{Key: "Snow", Spec: json.RawMessage(`{"description":"It snows."}`)}); err != nil {
		t.Fatal(err)
	}
	if item = listed(); !item.Edited {
		t.Fatalf("after an edit = %+v", item)
	}
	if res, err := f.service.ImportTemplates(ctx, request); err != nil || res.Tally.Skipped != 1 {
		t.Errorf("import over an edited one = %+v, %v", res, err)
	}
	if book, err = f.lorebooks.GetBook(ctx, book.ID); err != nil {
		t.Fatal(err)
	}
	src, err := f.service.ResetToSource(ctx, bundle.KindLorebook, book.ID, book.Revision)
	if err != nil || src.Edited || src.Origin != catalog.OriginShipped {
		t.Fatalf("reset = %+v, %v", src, err)
	}
	if entries, err := f.lorebooks.ListEntries(ctx, book.ID); err != nil || len(entries) != 1 {
		t.Errorf("entries after the reset = %+v, %v", entries, err)
	}
}
