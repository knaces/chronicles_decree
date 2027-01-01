package statichost

import (
	"net/url"
	"path/filepath"
	"reflect"
	"testing"
)

func TestThemesListsFoldersWithAnEntryPage(t *testing.T) {
	root := t.TempDir()
	for path, text := range map[string]string{
		"main/index.html":       `<link rel="icon" href="/main/favicon.svg"><script src="/main/assets/a.js"></script>`,
		"copied/index.html":     `<script type="module" src="/main/assets/a.js"></script>`,
		"relative/index.html":   `<script src="./a.js"></script><a href="//example.org/">x</a>`,
		"no-page/readme.txt":    "x",
		"with space/index.html": "x",
		"file.txt":              "x",
	} {
		writeFile(t, filepath.Join(root, filepath.FromSlash(path)), text)
	}
	h := New(Config{Root: root, Default: "main"})
	got, err := h.Themes()
	if err != nil {
		t.Fatal(err)
	}
	want := []Theme{{ID: "copied", WrongAddress: true}, {ID: "main"}, {ID: "relative"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Themes() = %+v, want %+v", got, want)
	}
	for path, want := range map[string]bool{"/main": false, "/main/chat/1": false, "/": true, "/chat/1": true, "/file.txt": true, "/../main/": false} {
		if got := h.OutsideThemes(&url.URL{Path: path}); got != want {
			t.Errorf("OutsideThemes(%s) = %v, want %v", path, got, want)
		}
	}
}

// A server without the folder has no interface to offer, which is no error.
func TestThemesWithoutTheFolder(t *testing.T) {
	h := &Host{cfg: Config{Root: filepath.Join(t.TempDir(), "gone")}}
	if themes, err := h.Themes(); err != nil || len(themes) != 0 {
		t.Errorf("themes = %v, %v", themes, err)
	}
}
