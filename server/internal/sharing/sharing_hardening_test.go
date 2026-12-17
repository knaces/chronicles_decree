package sharing

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestValidateNameWindowsUnsafeForms(t *testing.T) {
	bad := []string{
		"", ".", "..", "../x", "a/b", `a\b`, "notes.md:ads", "trail.", "trail ", " lead.md",
		"CON", "con.txt", "PRN.md", "aux.json", "NUL.txt", "COM1.md", "com9.txt", "LPT1.txt",
		"lpt9.md", "a\x00b.md", "tab\tname.md",
	}
	for _, name := range bad {
		if err := ValidateName(name); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("ValidateName(%q) = %v, want validation", name, err)
		}
	}
	for _, name := range []string{"notes.md", "card.json", "archive.tar.zst", "console.md", "com10.txt", "a-b_c.txt"} {
		if err := ValidateName(name); err != nil {
			t.Errorf("ValidateName(%q) = %v, want nil", name, err)
		}
	}
}

func TestRootSymlinkRejected(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "notes.md"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(dataDir, "shared")
	if err := os.Symlink(outside, root); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	m := New(dataDir, "acct1")
	if _, err := m.List(ctx, RootPublic); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("List through symlinked root = %v, want validation", err)
	}
	if _, err := m.Read(ctx, RootPublic, "notes.md"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Read through symlinked root = %v, want validation", err)
	}
}

func TestReadRejectsLstatOpenSwap(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	root := filepath.Join(dataDir, "shared")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "notes.md")
	if err := os.WriteFile(path, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := New(dataDir, "acct1")
	swapped := false
	afterLstatHook = func() {
		if swapped {
			return
		}
		swapped = true
		_ = os.Rename(path, path+".old")
		_ = os.WriteFile(path, []byte("swapped-and-different-length"), 0o644)
	}
	t.Cleanup(func() { afterLstatHook = nil })
	if _, err := m.Read(ctx, RootPublic, "notes.md"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Lstat-open swap read = %v, want validation", err)
	}
}
