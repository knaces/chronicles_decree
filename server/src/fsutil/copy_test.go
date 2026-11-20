package fsutil_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/fsutil"
)

func writeFile(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestCopyTree(t *testing.T) {
	t.Parallel()
	src := t.TempDir()
	dst := filepath.Join(t.TempDir(), "copy")
	writeFile(t, filepath.Join(src, "a.txt"), "alpha")
	writeFile(t, filepath.Join(src, "sub", "b.bin"), "beta")

	copied, err := fsutil.CopyTree(src, dst, fsutil.DefaultLimits())
	if err != nil {
		t.Fatalf("CopyTree: %v", err)
	}
	if len(copied) != 2 || copied[0] != "a.txt" || copied[1] != "sub/b.bin" {
		t.Fatalf("copied = %v", copied)
	}
	for _, rel := range copied {
		raw, err := os.ReadFile(filepath.Join(dst, filepath.FromSlash(rel)))
		if err != nil {
			t.Fatalf("read %s: %v", rel, err)
		}
		if rel == "a.txt" && string(raw) != "alpha" {
			t.Fatalf("a.txt = %q", raw)
		}
		if rel == "sub/b.bin" && string(raw) != "beta" {
			t.Fatalf("b.bin = %q", raw)
		}
	}
}

func TestCopyTreeLimits(t *testing.T) {
	t.Parallel()
	src := t.TempDir()
	writeFile(t, filepath.Join(src, "a.txt"), "alpha")
	writeFile(t, filepath.Join(src, "sub", "b.txt"), "beta")

	limits := fsutil.DefaultLimits()
	limits.MaxFiles = 1
	if _, err := fsutil.CopyTree(src, t.TempDir(), limits); err == nil {
		t.Fatal("file-count limit should fail")
	}

	limits = fsutil.DefaultLimits()
	limits.MaxFileBytes = 2
	if _, err := fsutil.CopyTree(src, t.TempDir(), limits); err == nil {
		t.Fatal("per-file limit should fail")
	}

	limits = fsutil.DefaultLimits()
	limits.MaxTotalBytes = 4
	if _, err := fsutil.CopyTree(src, t.TempDir(), limits); err == nil {
		t.Fatal("total-size limit should fail")
	}

	limits = fsutil.DefaultLimits()
	limits.MaxPathLen = 2
	if _, err := fsutil.CopyTree(src, t.TempDir(), limits); err == nil {
		t.Fatal("path-length limit should fail")
	}
}

func TestCopyFile(t *testing.T) {
	t.Parallel()
	src := filepath.Join(t.TempDir(), "a.txt")
	writeFile(t, src, "alpha")
	dst := filepath.Join(t.TempDir(), "nested", "a.txt")
	if err := fsutil.CopyFile(src, dst, fsutil.DefaultLimits()); err != nil {
		t.Fatalf("CopyFile: %v", err)
	}
	raw, err := os.ReadFile(dst)
	if err != nil || string(raw) != "alpha" {
		t.Fatalf("copy = %q, %v", raw, err)
	}
	limits := fsutil.DefaultLimits()
	limits.MaxFileBytes = 2
	if err := fsutil.CopyFile(src, filepath.Join(t.TempDir(), "b.txt"), limits); err == nil {
		t.Fatal("file limit should fail")
	}
}

func TestCopyTreeMissingSource(t *testing.T) {
	t.Parallel()
	if _, err := fsutil.CopyTree(filepath.Join(t.TempDir(), "missing"), t.TempDir(), fsutil.DefaultLimits()); err == nil {
		t.Fatal("missing source should fail")
	}
}

func TestCopyTreeSkipsSymlinks(t *testing.T) {
	t.Parallel()
	src := t.TempDir()
	outside := t.TempDir()
	writeFile(t, filepath.Join(outside, "secret.txt"), "secret")
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(src, "link.txt")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	writeFile(t, filepath.Join(src, "real.txt"), "real")
	dst := filepath.Join(t.TempDir(), "copy")
	copied, err := fsutil.CopyTree(src, dst, fsutil.DefaultLimits())
	if err != nil {
		t.Fatalf("CopyTree: %v", err)
	}
	if len(copied) != 1 || copied[0] != "real.txt" {
		t.Fatalf("copied = %v", copied)
	}
	if _, err := os.Stat(filepath.Join(dst, "link.txt")); !os.IsNotExist(err) {
		t.Fatalf("symlink was copied: %v", err)
	}
}

func TestCopyTreeRejectsFilePath(t *testing.T) {
	t.Parallel()
	src := filepath.Join(t.TempDir(), "file.txt")
	writeFile(t, src, "x")
	if _, err := fsutil.CopyTree(src, t.TempDir(), fsutil.DefaultLimits()); err == nil ||
		!strings.Contains(err.Error(), "not a directory") {
		t.Fatalf("file source = %v", err)
	}
}
