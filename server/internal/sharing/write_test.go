package sharing

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestWrite(t *testing.T) {
	ctx := context.Background()
	m := New(t.TempDir(), "acct")
	for _, root := range []string{RootPublic, RootProfile} {
		info, err := m.Write(ctx, root, "a.json", []byte("one"), false)
		if err != nil || info.Name != "a.json" || info.Size != 3 {
			t.Fatalf("%s write = %+v, %v", root, info, err)
		}
		if _, err := m.Write(ctx, root, "a.json", []byte("two"), false); err == nil {
			t.Fatalf("%s: existing file replaced without overwrite", root)
		}
		if _, err := m.Write(ctx, root, "a.json", []byte("three"), true); err != nil {
			t.Fatalf("%s overwrite: %v", root, err)
		}
		data, err := m.Read(ctx, root, "a.json")
		if err != nil || string(data) != "three" {
			t.Fatalf("%s read = %q, %v", root, data, err)
		}
		files, err := m.List(ctx, root)
		if err != nil || len(files) != 1 {
			t.Fatalf("%s list = %+v, %v", root, files, err)
		}
	}
	for _, name := range []string{"", "..", "../a.json", `..\a.json`, "a.exe", "CON.json", "a.json:x"} {
		if _, err := m.Write(ctx, RootPublic, name, []byte("x"), true); err == nil {
			t.Errorf("name %q accepted", name)
		}
	}
	if err := os.Mkdir(filepath.Join(m.PublicDir(), "dir.json"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Write(ctx, RootPublic, "dir.json", []byte("x"), true); err == nil {
		t.Error("directory target replaced")
	}
	m.maxBytes = 2
	if _, err := m.Write(ctx, RootPublic, "big.json", []byte("xyz"), false); err == nil {
		t.Error("oversize write accepted")
	}
	leftovers, _ := filepath.Glob(filepath.Join(m.PublicDir(), ".write-*"))
	if len(leftovers) != 0 {
		t.Errorf("temporary files left: %v", leftovers)
	}
}
