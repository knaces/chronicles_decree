package sharing_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/sharing"
)

func TestListAndRead(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	publicDir := filepath.Join(dataDir, "shared")
	profileDir := filepath.Join(dataDir, "users", "acct1", "shared")
	if err := os.MkdirAll(publicDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(profileDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(publicDir, "notes.md"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(publicDir, "card.json"), []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(publicDir, "skip.exe"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profileDir, "mine.txt"), []byte("mine"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := sharing.New(dataDir, "acct1")
	ctx := context.Background()

	pub, err := m.List(ctx, sharing.RootPublic)
	if err != nil {
		t.Fatalf("List public: %v", err)
	}
	if len(pub) != 2 || pub[0].Name != "card.json" || pub[1].Name != "notes.md" {
		t.Fatalf("public list = %+v", pub)
	}
	prof, err := m.List(ctx, sharing.RootProfile)
	if err != nil {
		t.Fatalf("List profile: %v", err)
	}
	if len(prof) != 1 || prof[0].Name != "mine.txt" {
		t.Fatalf("profile list = %+v", prof)
	}
	// Roots are isolated: profile file is not visible via public.
	if _, err := m.Read(ctx, sharing.RootPublic, "mine.txt"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("cross-root read = %v", err)
	}
	data, err := m.Read(ctx, sharing.RootPublic, "notes.md")
	if err != nil || string(data) != "hello" {
		t.Fatalf("read = %q, %v", data, err)
	}
	if _, err := m.Read(ctx, sharing.RootPublic, "skip.exe"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("disallowed ext = %v", err)
	}
	if _, err := m.List(ctx, "other"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad root = %v", err)
	}
	if _, err := m.Read(ctx, sharing.RootPublic, "../shared/notes.md"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("traversal = %v", err)
	}
}

func TestSizeCapAndSymlink(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	publicDir := filepath.Join(dataDir, "shared")
	if err := os.MkdirAll(publicDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(publicDir, "big.txt"), []byte("12345678"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := sharing.New(dataDir, "acct1")
	m.SetMaxBytes(4)
	ctx := context.Background()
	if _, err := m.Read(ctx, sharing.RootPublic, "big.txt"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("oversize read = %v", err)
	}
	list, err := m.List(ctx, sharing.RootPublic)
	if err != nil || len(list) != 0 {
		t.Fatalf("oversize list = %+v, %v", list, err)
	}
	// Symlink rejection (skip when the platform cannot create symlinks).
	target := filepath.Join(dataDir, "target.txt")
	if err := os.WriteFile(target, []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(publicDir, "link.txt")
	if err := os.Symlink(target, link); err == nil {
		if _, err := m.Read(ctx, sharing.RootPublic, "link.txt"); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("symlink read = %v", err)
		}
	}
	if _, err := m.List(ctx, sharing.RootPublic); err != nil {
		t.Fatalf("missing dir list: %v", err)
	}
	m2 := sharing.New(filepath.Join(dataDir, "absent"), "acct1")
	if list, err := m2.List(ctx, sharing.RootPublic); err != nil || len(list) != 0 {
		t.Fatalf("absent list = %+v, %v", list, err)
	}
}
