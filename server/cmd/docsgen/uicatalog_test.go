package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBuildUICatalogDoc(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	uiDir := filepath.Join(root, "webui", "app", "src", "components", "ui")
	if err := os.MkdirAll(uiDir, 0o755); err != nil {
		t.Fatalf("mkdir ui: %v", err)
	}
	files := map[string]string{
		"ui-thing.ts":      `customElements.define("ui-thing", UiThing);` + "\n",
		"ui-helper.ts":     "export const helper = 1;\n",
		"ui-thing.test.ts": "",
		"styles.ts":        "",
		"ui-kit.ts":        "",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(uiDir, name), []byte(body), 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}

	doc, err := buildUICatalogDoc(root)
	if err != nil {
		t.Fatalf("catalog: %v", err)
	}
	for _, want := range []string{
		"| Component | Element | Test |",
		"| `ui-thing` | `ui-thing` | yes |",
		"| `ui-helper` | - | no |",
	} {
		if !strings.Contains(doc, want) {
			t.Fatalf("catalog missing %q:\n%s", want, doc)
		}
	}
	for _, excluded := range []string{"| `styles` |", "| `ui-kit` |", "| `ui-thing.test` |"} {
		if strings.Contains(doc, excluded) {
			t.Fatalf("catalog leaked %q:\n%s", excluded, doc)
		}
	}
}

func TestBuildUICatalogDocMissingDir(t *testing.T) {
	t.Parallel()
	if _, err := buildUICatalogDoc(t.TempDir()); err == nil {
		t.Fatal("expected an error when the UI directory is missing")
	}
}

func TestBuildUICatalogDocRejectsUnprefixedModule(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	uiDir := filepath.Join(root, "webui", "app", "src", "components", "ui")
	if err := os.MkdirAll(uiDir, 0o755); err != nil {
		t.Fatalf("mkdir ui: %v", err)
	}
	if err := os.WriteFile(filepath.Join(uiDir, "bad-name.ts"), []byte("export {};\n"), 0o644); err != nil {
		t.Fatalf("write bad-name: %v", err)
	}
	if _, err := buildUICatalogDoc(root); err == nil || !strings.Contains(err.Error(), "must be named ui-*.ts") {
		t.Fatalf("expected naming error, got %v", err)
	}
}
