// UI component catalog generation. Every component module under
// webui/app/src/components/ui is named ui-*.ts and listed in
// docs/generated/ui-components.md so the discovery index cannot drift from
// the source tree.
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// uiCatalogFiles lists the component modules the catalog describes.
// Tests, the token/style layer, and the demo page are not components.
func uiCatalogFiles(root string) ([]string, error) {
	dir := filepath.Join(root, "webui", "app", "src", "components", "ui")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".ts") || strings.HasSuffix(name, ".test.ts") {
			continue
		}
		if name == "styles.ts" || name == "ui-kit.ts" {
			continue
		}
		if !strings.HasPrefix(name, "ui-") {
			return nil, fmt.Errorf("component module %q must be named ui-*.ts", name)
		}
		out = append(out, name)
	}
	sort.Strings(out)
	return out, nil
}

var uiElementRe = regexp.MustCompile(`customElements\.define\("([^"]+)"`)

type uiCatalogEntry struct {
	File    string
	Element string
	Test    bool
}

// uiCatalogEntries reads the element tag and test-file presence for each
// component module.
func uiCatalogEntries(root string) ([]uiCatalogEntry, error) {
	files, err := uiCatalogFiles(root)
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(root, "webui", "app", "src", "components", "ui")
	out := make([]uiCatalogEntry, 0, len(files))
	for _, name := range files {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return nil, err
		}
		element := ""
		if match := uiElementRe.FindSubmatch(data); len(match) == 2 {
			element = string(match[1])
		}
		test := false
		testPath := filepath.Join(dir, strings.TrimSuffix(name, ".ts")+".test.ts")
		if info, err := os.Stat(testPath); err == nil && !info.IsDir() {
			test = true
		}
		out = append(out, uiCatalogEntry{File: name, Element: element, Test: test})
	}
	return out, nil
}

// buildUICatalogDoc renders the generated component catalog.
func buildUICatalogDoc(root string) (string, error) {
	entries, err := uiCatalogEntries(root)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("# UI components\n\n")
	b.WriteString("Generated from `webui/app/src/components/ui/*.ts`. Every module except `styles.ts`, `ui-kit.ts`, and tests is listed; component modules must be named `ui-*.ts`; the source files are the authority.\n\n")
	b.WriteString("| Component | Element | Test |\n")
	b.WriteString("|---|---|---|\n")
	for _, entry := range entries {
		name := strings.TrimSuffix(entry.File, ".ts")
		element := entry.Element
		if element == "" {
			element = "-"
		} else {
			element = "`" + element + "`"
		}
		test := "no"
		if entry.Test {
			test = "yes"
		}
		fmt.Fprintf(&b, "| `%s` | %s | %s |\n", name, element, test)
	}
	return b.String(), nil
}
