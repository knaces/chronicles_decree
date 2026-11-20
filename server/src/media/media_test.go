package media_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/media"
)

func TestWriteReadDelete(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store := media.New(root)

	rel, err := store.Write("images", 7, "42", ".png", []byte("png-bytes"))
	if err != nil {
		t.Fatalf("Write: %v", err)
	}
	if rel != "images/7/42.png" {
		t.Fatalf("rel = %q", rel)
	}
	abs, err := store.Abs(rel)
	if err != nil {
		t.Fatalf("Abs: %v", err)
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(data) != "png-bytes" {
		t.Fatalf("data = %q", data)
	}
	if _, err := os.Stat(filepath.Join(root, "images", "7")); err != nil {
		t.Fatalf("chat dir: %v", err)
	}

	if err := store.Delete(rel); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := os.Stat(abs); !os.IsNotExist(err) {
		t.Fatalf("asset still present: %v", err)
	}
	// Deleting a missing asset is not an error.
	if err := store.Delete(rel); err != nil {
		t.Fatalf("second Delete: %v", err)
	}
}

func TestAbsRejectsEscapes(t *testing.T) {
	t.Parallel()
	store := media.New(t.TempDir())
	for _, rel := range []string{"../outside.png", "images/../../outside.png", ""} {
		if _, err := store.Abs(rel); err == nil {
			t.Fatalf("Abs(%q) should fail", rel)
		}
	}
}

func TestDeleteChatRemovesTree(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	store := media.New(root)
	if _, err := store.Write("images", 3, "1", ".png", []byte("a")); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := store.DeleteChat("images", 3); err != nil {
		t.Fatalf("DeleteChat: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "images", "3")); !os.IsNotExist(err) {
		t.Fatalf("chat dir still present: %v", err)
	}
}

func TestExtensionForMIME(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp",
		"image/gif": ".gif", "audio/mpeg": ".mp3", "audio/wav": ".wav",
		"": "", "application/octet-stream": "",
	}
	for mime, want := range cases {
		if got := media.ExtensionForMIME(mime); got != want {
			t.Fatalf("ExtensionForMIME(%q) = %q, want %q", mime, got, want)
		}
	}
	if ext := media.ExtensionForMIME("IMAGE/PNG"); !strings.EqualFold(ext, ".png") {
		t.Fatalf("case-insensitive mime = %q", ext)
	}
}

func TestExtensionForMIMEOr(t *testing.T) {
	t.Parallel()
	if got := media.ExtensionForMIMEOr("image/webp", ".png"); got != ".webp" {
		t.Fatalf("known mime = %q, want .webp", got)
	}
	for _, mime := range []string{"", "application/octet-stream"} {
		if got := media.ExtensionForMIMEOr(mime, ".png"); got != ".png" {
			t.Fatalf("ExtensionForMIMEOr(%q) = %q, want .png", mime, got)
		}
	}
}
