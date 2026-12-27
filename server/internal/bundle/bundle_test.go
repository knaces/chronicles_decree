package bundle_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/bundle"
)

var packedAt = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func cardFile(t *testing.T) bundle.File {
	t.Helper()
	file, err := bundle.CardFile(bundle.KindUniverse, map[string]any{"name": "CYOA", "note": "<b> & co"})
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func pack(t *testing.T, files ...bundle.File) []byte {
	t.Helper()
	raw, err := bundle.WriteArchive(files, packedAt)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// packRaw writes entries as they are, also those that WriteArchive refuses.
func packRaw(t *testing.T, headers ...zip.FileHeader) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	card, err := zw.Create("universe.json")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := card.Write(cardFile(t).Data); err != nil {
		t.Fatal(err)
	}
	for _, header := range headers {
		w, err := zw.CreateHeader(&header)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasSuffix(header.Name, "/") {
			if _, err := w.Write([]byte("x")); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestArchiveRoundTrip(t *testing.T) {
	card, picture := cardFile(t), bundle.File{Path: "media/joy-1.png", Data: []byte("png")}
	if !strings.Contains(string(card.Data), "\n  \"kind\"") || !strings.Contains(string(card.Data), "<b> & co") {
		t.Errorf("the card is not set out for reading: %s", card.Data)
	}
	if b, err := bundle.DecodeFile(card.Data); err != nil || b.Kind != bundle.KindUniverse {
		t.Errorf("the card is no file of its own: %v", err)
	}
	raw := pack(t, card, picture)
	if again := pack(t, picture, card); !bytes.Equal(raw, again) || !bundle.IsArchive(raw) {
		t.Error("the bytes depend on the order")
	}
	got, err := bundle.ReadArchive(raw, bundle.DefaultLimits())
	if err != nil || got.Kind != bundle.KindUniverse || !strings.Contains(string(got.Item), "CYOA") ||
		len(got.Files) != 1 || got.Files[0].Path != picture.Path || string(got.Files[0].Data) != "png" {
		t.Fatalf("read = %+v, %v", got, err)
	}
	for _, files := range [][]bundle.File{{card, card}, {{Path: "../x"}}} {
		if _, err := bundle.WriteArchive(files, packedAt); !errors.Is(err, bundle.ErrInvalidArchive) {
			t.Errorf("wrote %v", files)
		}
	}
}

// What a person packs with the tools of their system.
func TestArchiveByHand(t *testing.T) {
	card := bundle.File{Path: "My Card/anything.jsonc", Data: []byte(`{
		// a comment
		"format": "chronicles-decree", "version": 1, "kind": "character",
		"items": [{ "name": "Mara", }],
	}`)}
	got, err := bundle.ReadArchive(pack(t, card,
		bundle.File{Path: "My Card/media/harbor, night.png", Data: []byte("a")},
		bundle.File{Path: "My Card/media/Thumbs.db"},
		bundle.File{Path: "My Card/.DS_Store"},
		bundle.File{Path: "My Card/read me.txt"},
		bundle.File{Path: "__MACOSX/My Card/._anything.jsonc"},
	), bundle.DefaultLimits())
	if err != nil || got.Kind != bundle.KindCharacter || len(got.Files) != 1 || got.Files[0].Path != "media/harbor, night.png" {
		t.Fatalf("read = %+v, %v", got, err)
	}
	raw := packRaw(t, zip.FileHeader{Name: "media/"}, zip.FileHeader{Name: `media\calm.png`})
	if got, err = bundle.ReadArchive(raw, bundle.DefaultLimits()); err != nil || len(got.Files) != 1 || got.Files[0].Path != "media/calm.png" {
		t.Fatalf("folders and backslashes = %+v, %v", got, err)
	}
}

func TestArchiveRefuses(t *testing.T) {
	link := zip.FileHeader{Name: "media/link.png"}
	link.SetMode(fs.ModeSymlink | 0o777)
	card := cardFile(t)
	two := bundle.File{Path: "b.json", Data: bytes.Replace(card.Data, []byte(`"items": [`), []byte(`"items": [{},`), 1)}
	for name, raw := range map[string][]byte{
		"no zip":    []byte("not a zip"),
		"no card":   pack(t, bundle.File{Path: "media/a.png"}),
		"two cards": pack(t, card, bundle.File{Path: "other.json", Data: card.Data}),
		"two items": pack(t, two),
		"traversal": packRaw(t, zip.FileHeader{Name: "../x"}),
		"absolute":  packRaw(t, zip.FileHeader{Name: "/etc/passwd"}),
		"drive":     packRaw(t, zip.FileHeader{Name: `C:\x`}),
		"repeated":  packRaw(t, zip.FileHeader{Name: "media/a.png"}, zip.FileHeader{Name: "media/a.png"}),
		"link":      packRaw(t, link),
	} {
		if _, err := bundle.ReadArchive(raw, bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
			t.Errorf("%s: %v", name, err)
		}
	}
	damaged := pack(t, card, bundle.File{Path: "media/a.png", Data: []byte("picture")})
	damaged = bytes.Replace(damaged, []byte("picture"), []byte("PICTURE"), 1)
	if _, err := bundle.ReadArchive(damaged, bundle.DefaultLimits()); !errors.Is(err, bundle.ErrInvalidArchive) {
		t.Errorf("damaged: %v", err)
	}
}

// What CheckLimits lets through, ReadArchive takes back, and a small file that
// unpacks to a large one is stopped.
func TestArchiveLimits(t *testing.T) {
	limits := bundle.Limits{MaxEntries: 4, MaxTotalBytes: 5000, MaxFileBytes: 1500}
	card := cardFile(t)
	for _, tc := range []struct {
		count, size int
		ok          bool
	}{{3, 100, true}, {4, 100, false}, {1, 1501, false}, {3, 1400, false}} {
		set := []bundle.File{card}
		for i := range tc.count {
			set = append(set, bundle.File{Path: fmt.Sprintf("a/%d.bin", i), Data: make([]byte, tc.size)})
		}
		if err := bundle.CheckLimits(set, limits); (err == nil) != tc.ok {
			t.Errorf("%d files of %d bytes: %v", tc.count, tc.size, err)
		}
		if _, err := bundle.ReadArchive(pack(t, set...), limits); tc.ok && err != nil {
			t.Errorf("read back: %v", err)
		} else if !tc.ok && tc.size != 1400 && !errors.Is(err, bundle.ErrInvalidArchive) {
			t.Errorf("%d files of %d bytes were read: %v", tc.count, tc.size, err)
		}
	}
	bomb := pack(t, card, bundle.File{Path: "media/manifest.json", Data: make([]byte, 1<<20)})
	if len(bomb) > 1<<14 {
		t.Fatalf("not packed: %d", len(bomb))
	}
	for _, limits := range []bundle.Limits{{MaxEntries: 4, MaxTotalBytes: 5000, MaxFileBytes: 1 << 30}, {MaxEntries: 4, MaxTotalBytes: 1 << 30, MaxFileBytes: 5000}} {
		if _, err := bundle.ReadArchive(bomb, limits); !errors.Is(err, bundle.ErrInvalidArchive) {
			t.Errorf("bomb: %v", err)
		}
	}
}

func TestJSONBundleRoundTrip(t *testing.T) {
	t.Parallel()
	item := json.RawMessage(`{"name":"7L7_Mira","data":{"instructions":[]}}`)
	b, err := bundle.EncodeJSON(bundle.KindUniverse, []json.RawMessage{item})
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	if b.Format != bundle.JSONFormat || b.Version != bundle.JSONVersion || b.Kind != bundle.KindUniverse || len(b.Items) != 1 {
		t.Fatalf("bundle = %+v", b)
	}
	raw, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := bundle.DecodeJSON(raw, bundle.KindUniverse)
	if err != nil || len(decoded.Items) != 1 {
		t.Fatalf("decode = %+v, %v", decoded, err)
	}
	if _, err := bundle.EncodeJSON("bad", []json.RawMessage{item}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad kind encode = %v", err)
	}
	if _, err := bundle.EncodeJSON(bundle.KindUniverse, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty items = %v", err)
	}
	if _, err := bundle.EncodeJSON(bundle.KindUniverse, []json.RawMessage{json.RawMessage(`[]`)}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("array item = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":1,"kind":"universe","items":[{}],"extra":1}`), bundle.KindUniverse); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown envelope field = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":1,"kind":"character","items":[{}]}`), bundle.KindUniverse); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("kind mismatch = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":2,"kind":"universe","items":[{}]}`), ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad version = %v", err)
	}
	if _, err := bundle.DecodeJSON([]byte(`{"format":"chronicles-decree","version":1,"kind":"universe","items":[]}`), ""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty items decode = %v", err)
	}
	valid := `{"format":"chronicles-decree","version":1,"kind":"universe","items":[{}]}`
	if _, err := bundle.DecodeJSON([]byte(valid+" \n\t"), bundle.KindUniverse); err != nil {
		t.Fatalf("valid trailing whitespace rejected: %v", err)
	}
	for _, trailing := range []string{
		valid + " trailing",
		valid + "{}",
		valid + "]",
		valid + "{\"x\":",
	} {
		if _, err := bundle.DecodeJSON([]byte(trailing), bundle.KindUniverse); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("malformed trailing %q err = %v, want validation", trailing[len(valid):], err)
		}
	}
}
