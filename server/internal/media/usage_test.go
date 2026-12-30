package media_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
)

func limited(store *media.Store, limit int64) {
	store.SetLimit(func(context.Context) (int64, error) { return limit, nil })
}

// checkCount compares the kept count with what is on the disk.
func checkCount(t *testing.T, store *media.Store, want int64) media.Usage {
	t.Helper()
	used, err := store.Usage(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	disk, err := media.Measure(t.Context(), store.Root())
	if err != nil {
		t.Fatal(err)
	}
	if used.Total() != want || disk.Total() != want {
		t.Fatalf("count = %d, on disk = %d, want %d", used.Total(), disk.Total(), want)
	}
	return used
}

func TestStoreCountsEveryChange(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := media.NewStore(filepath.Join(t.TempDir(), "media"))
	checkCount(t, store, 0)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(store.Write(ctx, "images/a/1.png", make([]byte, 100)))
	must(store.Write(ctx, "images/a/1.png", make([]byte, 40))) // replaced
	must(store.Write(ctx, "audio/a/1.mp3", make([]byte, 7)))
	must(store.Write(ctx, "gallery/universe/u/1.png", make([]byte, 50)))
	must(store.Write(ctx, "gallery/universe/u.guard/1.png", make([]byte, 60)))
	must(store.Copy(ctx, "images/a/1.png", "images/b/1.png"))
	used := checkCount(t, store, 197)
	if top := used.Largest(2); len(top) != 2 || top[0].Kind != "gallery/universe" || top[0].ID != "u" || top[0].Bytes != 110 {
		t.Fatalf("largest = %+v", top)
	}
	must(store.Delete(ctx, "gallery/universe/u/1.png"))
	must(store.Delete(ctx, "gallery/universe/u/1.png")) // gone already
	checkCount(t, store, 147)
	must(store.DeleteChatOwner(ctx, "a"))
	checkCount(t, store, 100)
}

func TestStoreMediaLimit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := media.NewStore(filepath.Join(t.TempDir(), "media"))
	if err := store.Write(ctx, "images/a/1.png", make([]byte, 90)); err != nil {
		t.Fatal(err)
	}
	limited(store, 100)
	refused := func(err error) {
		t.Helper()
		if e, ok := apperr.From(err); !ok || e.Code != apperr.CodeMediaLimit || e.Details["limit_bytes"] != int64(100) {
			t.Fatalf("err = %v, want the media limit", err)
		}
	}
	refused(store.Write(ctx, "images/a/2.png", make([]byte, 11)))
	if _, err := os.Stat(filepath.Join(store.Root(), "images", "a", "2.png")); !os.IsNotExist(err) {
		t.Fatalf("a refused file is there: %v", err)
	}
	// The file it replaces makes room, and exactly full is not too much.
	if err := store.Write(ctx, "images/a/1.png", make([]byte, 95)); err != nil {
		t.Fatal(err)
	}
	if err := store.Room(ctx); err != nil {
		t.Fatal(err)
	}
	// What was begun with room is kept, and a branch goes on.
	if err := store.WriteAdmitted(ctx, "images/a/3.png", make([]byte, 20)); err != nil {
		t.Fatal(err)
	}
	refused(store.Room(ctx))
	if err := store.Copy(ctx, "images/a/3.png", "images/b/3.png"); err != nil {
		t.Fatal(err)
	}
	checkCount(t, store, 135)
	if err := store.DeleteChatOwner(ctx, "a"); err != nil {
		t.Fatal(err)
	}
	if err := store.Room(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestGalleryImportAtTheMediaLimit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	f := newGalleryFixture(t)
	picture := func(size int) []byte { return []byte(string(testPNG) + strings.Repeat("x", size-len(testPNG))) }
	load := func(id string, size int) error {
		return f.db.Write(ctx, func(tx storage.Tx) error {
			return f.mgr.ImportAssetsTx(ctx, tx, "character", id, []bundle.File{{Path: "media/a.png", Data: picture(size)}})
		})
	}
	limited(f.store, 1000)
	if err := load("c1", 900); err != nil {
		t.Fatal(err)
	}
	if err := load("c2", 200); !apperr.Is(err, apperr.CodeMediaLimit) {
		t.Fatalf("a second card = %v", err)
	}
	checkCount(t, f.store, 900)
	// The gallery it replaces makes room.
	if err := load("c1", 950); err != nil {
		t.Fatal(err)
	}
	checkCount(t, f.store, 950)
	// Above a lowered limit a card may still shrink.
	limited(f.store, 100)
	if err := load("c1", 500); err != nil {
		t.Fatal(err)
	}
	checkCount(t, f.store, 500)
}
