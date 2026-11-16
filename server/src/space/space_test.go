package space

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

func writeUniverse(t *testing.T, root, name, note string) {
	t.Helper()
	dir := filepath.Join(root, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"name":"` + name + `","note":"` + note + `","instructions":[]}`
	if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestSpacesAreIsolated(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	templates := filepath.Join(t.TempDir(), "templates")
	writeUniverse(t, templates, "Template", "read only")

	mgr := NewManager(data, templates, defaults.Defaults{}, api.NewClient())
	defer mgr.Close(context.Background())
	ctx := context.Background()

	one, err := mgr.Get(ctx, 1)
	if err != nil {
		t.Fatalf("space 1: %v", err)
	}
	two, err := mgr.Get(ctx, 2)
	if err != nil {
		t.Fatalf("space 2: %v", err)
	}
	if _, err := os.Stat(filepath.Join(one.Dir, storage.ProfileFile)); err != nil {
		t.Fatalf("profile.db missing: %v", err)
	}
	if one.Dir == two.Dir {
		t.Fatal("spaces share a directory")
	}

	card, ok := one.Universes.Get("Template")
	if !ok || card.Note != "read only" || one.Universes.Source("Template") != "template" {
		t.Fatalf("template universe = %+v, %v", card, ok)
	}
	if _, err := one.Universes.Save(universe.Universe{Name: "Private", Note: "one"}, false); err != nil {
		t.Fatalf("save private: %v", err)
	}
	privateName := ""
	for _, name := range one.Universes.Names() {
		if identity.DisplayName(name) == "Private" {
			privateName = name
			break
		}
	}
	if privateName == "" {
		t.Fatalf("private universe missing in user 1: %v", one.Universes.Names())
	}
	if _, ok := one.Universes.Get(privateName); !ok {
		t.Fatalf("private universe %q not loadable", privateName)
	}
	if _, ok := two.Universes.Get(privateName); ok {
		t.Fatal("private universe leaked to user 2")
	}
	if _, ok := two.Universes.Get("Template"); !ok {
		t.Fatal("template universe missing in user 2")
	}

	id1, err := one.Store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("chat 1: %v", err)
	}
	id2, err := two.Store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("chat 2: %v", err)
	}
	if id1 != 1 || id2 != 1 {
		t.Fatalf("chat ids = %d, %d; want per-space 1", id1, id2)
	}
	if one.Store.DataDir() == two.Store.DataDir() {
		t.Fatal("chat stores share a directory")
	}
}
