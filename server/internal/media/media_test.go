package media_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/media"
)

var (
	testPNG  = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01")
	testJPEG = []byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01}
	testGIF  = []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;")
	testWEBP = []byte("RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00\x00\x00\x00\x00")
)

func TestDetectImageMIMEAndExt(t *testing.T) {
	t.Parallel()
	cases := []struct {
		data []byte
		mime string
		ext  string
	}{
		{testPNG, "image/png", "png"},
		{testJPEG, "image/jpeg", "jpg"},
		{testGIF, "image/gif", "gif"},
		{testWEBP, "image/webp", "webp"},
	}
	for _, tc := range cases {
		mime, ok := media.DetectImageMIME(tc.data)
		if !ok || mime != tc.mime {
			t.Fatalf("DetectImageMIME(%s) = %q, %v", tc.ext, mime, ok)
		}
		ext, ok := media.MIMEExt(tc.mime)
		if !ok || ext != tc.ext {
			t.Fatalf("MIMEExt(%q) = %q, %v", tc.mime, ext, ok)
		}
	}
	if ext, ok := media.MIMEExt("IMAGE/PNG"); !ok || ext != "png" {
		t.Fatalf("MIMEExt case-insensitive = %q, %v", ext, ok)
	}
	if mime, ok := media.DetectImageMIME([]byte("hello world")); ok || mime != "" {
		t.Fatalf("DetectImageMIME text = %q, %v", mime, ok)
	}
	if mime, ok := media.DetectImageMIME(nil); ok || mime != "" {
		t.Fatalf("DetectImageMIME empty = %q, %v", mime, ok)
	}
	if ext, ok := media.MIMEExt("text/plain"); ok || ext != "" {
		t.Fatalf("MIMEExt unsupported = %q, %v", ext, ok)
	}
}

func TestPathBuilders(t *testing.T) {
	t.Parallel()
	got, err := media.ChatImageRelPath("chat1", "img1", "png")
	if err != nil || got != "images/chat1/img1.png" {
		t.Fatalf("ChatImageRelPath = %q, %v", got, err)
	}
	got, err = media.GalleryAssetRelPath("character", "ent1", "asset1", "jpg")
	if err != nil || got != "gallery/character/ent1/asset1.jpg" {
		t.Fatalf("GalleryAssetRelPath = %q, %v", got, err)
	}
	badChat := [][3]string{
		{"", "img1", "png"},
		{"../chat", "img1", "png"},
		{"chat1", "a/b", "png"},
		{"chat1", "img1", ""},
		{"chat1", "img1", "bmp"},
		{"chat1", "img1", ".png"},
		{"chat1", "img1", "jpeg"},
		{"..", "img1", "png"},
		{"chat 1", "img1", "png"},
	}
	for _, tc := range badChat {
		if _, err := media.ChatImageRelPath(tc[0], tc[1], tc[2]); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("ChatImageRelPath(%q,%q,%q) = %v", tc[0], tc[1], tc[2], err)
		}
	}
	badGallery := [][4]string{
		{"", "ent1", "asset1", "png"},
		{"../kind", "ent1", "asset1", "png"},
		{"character", "a/b", "asset1", "png"},
		{"character", "ent1", "", "png"},
		{"character", "ent1", "asset1", "jpeg"},
		{"character", "ent1", "asset1", ".png"},
	}
	for _, tc := range badGallery {
		if _, err := media.GalleryAssetRelPath(tc[0], tc[1], tc[2], tc[3]); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("GalleryAssetRelPath(%q,%q,%q,%q) = %v", tc[0], tc[1], tc[2], tc[3], err)
		}
	}
}

func TestStoreContainment(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store := media.NewStore(filepath.Join(t.TempDir(), "media"))
	bad := []string{
		"",
		".",
		"..",
		"../escape.png",
		"images/../../escape.png",
		"images/../escape.png",
		"/abs.png",
		"C:/abs.png",
		"C:relative.png",
		`images\escape.png`,
		"images/a\x00.png",
		"./images/a.png",
		"images/./a.png",
		"images//a.png",
		"images/a/",
		"images/.hidden/a.png",
		"images/a./b.png",
		" images/a.png",
		"images/a b.png",
	}
	for _, rel := range bad {
		if err := store.Write(ctx, rel, testPNG); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Write(%q) = %v", rel, err)
		}
		if _, err := store.Read(ctx, rel); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Read(%q) = %v", rel, err)
		}
		if _, _, err := store.Open(ctx, rel); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Open(%q) = %v", rel, err)
		}
		if err := store.Delete(ctx, rel); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Delete(%q) = %v", rel, err)
		}
		if err := store.Copy(ctx, rel, "images/ok/ok.png"); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Copy src(%q) = %v", rel, err)
		}
	}
	good, err := media.ChatImageRelPath("chat1", "img1", "png")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Write(ctx, good, testPNG); err != nil {
		t.Fatalf("write good: %v", err)
	}
	for _, rel := range bad {
		if err := store.Copy(ctx, good, rel); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Copy dst(%q) = %v", rel, err)
		}
	}
}

func TestStoreSymlinkEscape(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	root := filepath.Join(t.TempDir(), "media")
	store := media.NewStore(root)
	if err := os.MkdirAll(filepath.Join(root, "images"), 0o755); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	link := filepath.Join(root, "images", "escape")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("symlinks unavailable on this platform: %v", err)
	}
	if _, err := store.Read(ctx, "images/escape/a.png"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Read through symlink = %v", err)
	}
	if err := store.Write(ctx, "images/escape/a.png", testPNG); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Write through symlink = %v", err)
	}
	if _, _, err := store.Open(ctx, "images/escape/a.png"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Open through symlink = %v", err)
	}
	if err := store.Delete(ctx, "images/escape/a.png"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Delete through symlink = %v", err)
	}
	if err := store.DeleteChatOwner(ctx, "escape"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("DeleteChatOwner through symlink = %v", err)
	}

	targetFile := filepath.Join(outside, "target.png")
	if err := os.WriteFile(targetFile, testPNG, 0o644); err != nil {
		t.Fatal(err)
	}
	fileLink := filepath.Join(root, "images", "linked.png")
	if err := os.Symlink(targetFile, fileLink); err != nil {
		t.Skipf("file symlinks unavailable on this platform: %v", err)
	}
	if _, err := store.Read(ctx, "images/linked.png"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Read file symlink = %v", err)
	}

	rootLink := filepath.Join(t.TempDir(), "media-link")
	if err := os.Symlink(outside, rootLink); err != nil {
		t.Skipf("root symlinks unavailable on this platform: %v", err)
	}
	linkedStore := media.NewStore(rootLink)
	if _, err := linkedStore.Read(ctx, "images/a.png"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Read through symlinked root = %v", err)
	}
}

func TestStoreWriteReadOpenCopyDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	root := filepath.Join(t.TempDir(), "media")
	store := media.NewStore(root)

	rel, err := media.ChatImageRelPath("chat1", "img1", "png")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Write(ctx, rel, testPNG); err != nil {
		t.Fatalf("Write: %v", err)
	}
	onDisk := filepath.Join(root, filepath.FromSlash(rel))
	if info, err := os.Stat(onDisk); err != nil || info.Size() != int64(len(testPNG)) {
		t.Fatalf("stored file stat = %v, %v", info, err)
	}
	data, err := store.Read(ctx, rel)
	if err != nil || !bytes.Equal(data, testPNG) {
		t.Fatalf("Read = %d bytes, %v", len(data), err)
	}
	f, size, err := store.Open(ctx, rel)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if size != int64(len(testPNG)) {
		t.Fatalf("Open size = %d", size)
	}
	opened, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil || !bytes.Equal(opened, testPNG) {
		t.Fatalf("Open content = %d bytes, %v", len(opened), err)
	}

	// Overwrite replaces bytes atomically.
	if err := store.Write(ctx, rel, testJPEG); err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	if data, _ := store.Read(ctx, rel); !bytes.Equal(data, testJPEG) {
		t.Fatalf("overwrite content mismatch")
	}

	galleryRel, err := media.GalleryAssetRelPath("character", "ent1", "asset1", "jpg")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Copy(ctx, rel, galleryRel); err != nil {
		t.Fatalf("Copy: %v", err)
	}
	if data, err := store.Read(ctx, galleryRel); err != nil || !bytes.Equal(data, testJPEG) {
		t.Fatalf("copied content = %d bytes, %v", len(data), err)
	}
	if err := store.Copy(ctx, rel, rel); err != nil {
		t.Fatalf("self copy: %v", err)
	}

	if err := store.Delete(ctx, rel); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := store.Read(ctx, rel); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Read deleted = %v", err)
	}
	if err := store.Delete(ctx, rel); err != nil {
		t.Fatalf("Delete idempotent = %v", err)
	}
	if _, err := store.Read(ctx, "images/chat1/missing.png"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Read missing = %v", err)
	}
	if _, _, err := store.Open(ctx, "images/chat1/missing.png"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Open missing = %v", err)
	}
	if data, err := store.Read(ctx, galleryRel); err != nil || !bytes.Equal(data, testJPEG) {
		t.Fatalf("gallery asset affected by chat delete")
	}

	// Owner cleanup: chat images.
	a1, _ := media.ChatImageRelPath("chat1", "a", "png")
	a2, _ := media.ChatImageRelPath("chat1", "b", "webp")
	otherChat, _ := media.ChatImageRelPath("chat2", "a", "gif")
	for _, item := range []struct {
		rel  string
		data []byte
	}{{a1, testPNG}, {a2, testWEBP}, {otherChat, testGIF}} {
		if err := store.Write(ctx, item.rel, item.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.DeleteChatOwner(ctx, "chat1"); err != nil {
		t.Fatalf("DeleteChatOwner: %v", err)
	}
	for _, rel := range []string{a1, a2} {
		if _, err := store.Read(ctx, rel); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("chat1 asset remained %s: %v", rel, err)
		}
	}
	if _, err := store.Read(ctx, otherChat); err != nil {
		t.Fatalf("chat2 asset removed: %v", err)
	}
	if err := store.DeleteChatOwner(ctx, "chat1"); err != nil {
		t.Fatalf("DeleteChatOwner idempotent = %v", err)
	}

	// Owner cleanup: gallery assets.
	ce1, _ := media.GalleryAssetRelPath("character", "ent1", "one", "png")
	ce2, _ := media.GalleryAssetRelPath("character", "other", "two", "gif")
	ue1, _ := media.GalleryAssetRelPath("universe", "ent1", "three", "webp")
	for _, item := range []struct {
		rel  string
		data []byte
	}{{ce1, testPNG}, {ce2, testGIF}, {ue1, testWEBP}} {
		if err := store.Write(ctx, item.rel, item.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.DeleteGalleryOwner(ctx, "character", "ent1"); err != nil {
		t.Fatalf("DeleteGalleryOwner: %v", err)
	}
	if _, err := store.Read(ctx, ce1); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("character ent1 asset remained: %v", err)
	}
	if _, err := store.Read(ctx, ce2); err != nil {
		t.Fatalf("character other asset removed: %v", err)
	}
	if _, err := store.Read(ctx, ue1); err != nil {
		t.Fatalf("universe ent1 asset removed: %v", err)
	}
	if err := store.DeleteGalleryOwner(ctx, "character", "ent1"); err != nil {
		t.Fatalf("DeleteGalleryOwner idempotent = %v", err)
	}
	if _, err := media.ChatImageRelPath("../x", "a", "png"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad owner id = %v", err)
	}
	if err := store.DeleteChatOwner(ctx, "../x"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("DeleteChatOwner bad id = %v", err)
	}
}

func TestStoreContextCancellation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store := media.NewStore(filepath.Join(t.TempDir(), "media"))
	rel, err := media.ChatImageRelPath("chat1", "img1", "png")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Write(ctx, rel, testPNG); err != nil {
		t.Fatal(err)
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := store.Write(canceled, rel, testPNG); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled Write = %v", err)
	}
	if _, err := store.Read(canceled, rel); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled Read = %v", err)
	}
	if _, _, err := store.Open(canceled, rel); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled Open = %v", err)
	}
	if err := store.Copy(canceled, rel, rel); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled Copy = %v", err)
	}
	if err := store.Delete(canceled, rel); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled Delete = %v", err)
	}
	if err := store.DeleteChatOwner(canceled, "chat1"); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled DeleteChatOwner = %v", err)
	}
	if err := store.DeleteGalleryOwner(canceled, "character", "ent1"); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled DeleteGalleryOwner = %v", err)
	}
}
