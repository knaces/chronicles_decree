// Frontend route extraction for docs/generated/routes.md (D-009).
//
// The window kinds come from the `WindowKind` union; the elements each kind
// renders come from the shell-window switch; the tab catalogs come from the
// shared tab arrays. Component-internal routing stays curated prose.
package main

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// windowEntry is one child window kind and the element it renders.
type windowEntry struct {
	Kind    string
	Element string
}

// tabEntry is one tab id and label.
type tabEntry struct {
	ID    string
	Label string
	Admin bool
}

var (
	windowCaseRe = regexp.MustCompile(`case\s+"([^"]+)"\s*:`)
	htmlTagRe    = regexp.MustCompile("`?<([a-z][a-z0-9-]+)")
	tabRe        = regexp.MustCompile(`\{\s*id:\s*"([^"]+)",\s*label:\s*"([^"]+)"(?:,\s*admin:\s*true)?\s*\}`)
	adminTabRe   = regexp.MustCompile(`\{\s*id:\s*"[^"]+",\s*label:\s*"[^"]+",\s*admin:\s*true\s*\}`)
)

// readDirSorted lists one directory in name order.
func readDirSorted(dir string) ([]os.DirEntry, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
	return entries, nil
}

// frontendWindows maps each `?window=` kind to the element it renders.
func frontendWindows(root string) []windowEntry {
	path := filepath.Join(root, "webui", "app", "src", "components", "app-shell-windows.ts")
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	text := string(data)
	matches := windowCaseRe.FindAllStringSubmatchIndex(text, -1)
	var out []windowEntry
	for i, match := range matches {
		kind := text[match[2]:match[3]]
		end := len(text)
		if i+1 < len(matches) {
			end = matches[i+1][0]
		}
		chunk := text[match[1]:end]
		if tag := firstRenderedTag(chunk); tag != "" {
			out = append(out, windowEntry{Kind: kind, Element: tag})
		}
	}
	return out
}

// firstRenderedTag finds the element inside a window case (skipping the
// layout wrapper div/span).
func firstRenderedTag(chunk string) string {
	for _, match := range htmlTagRe.FindAllStringSubmatch(chunk, -1) {
		tag := match[1]
		if tag == "div" || tag == "span" || tag == "p" {
			continue
		}
		return tag
	}
	return ""
}

// tabCatalog reads a `{ id, label[, admin] }` array from one source file.
func tabCatalog(root, file string) []tabEntry {
	data, err := os.ReadFile(filepath.Join(root, "webui", "app", "src", file))
	if err != nil {
		return nil
	}
	text := string(data)
	var out []tabEntry
	for _, match := range tabRe.FindAllStringSubmatchIndex(text, -1) {
		entry := tabEntry{ID: text[match[2]:match[3]], Label: text[match[4]:match[5]]}
		entry.Admin = len(adminTabRe.FindStringSubmatch(text[match[0]:match[1]])) > 0
		out = append(out, entry)
	}
	return out
}

// writeFrontendDocs appends child windows and tab catalogs to the routes doc.
func writeFrontendDocs(b *strings.Builder, root string) {
	windows := frontendWindows(root)
	b.WriteString("\n## Frontend child windows\n\n")
	if len(windows) == 0 {
		b.WriteString("_No child windows found._\n")
	} else {
		b.WriteString("`?window=` kinds from `app-shell-windows.ts` (element rendered):\n\n")
		b.WriteString("| Kind | Element |\n|---|---|\n")
		for _, w := range windows {
			b.WriteString("| `" + w.Kind + "` | `" + w.Element + "` |\n")
		}
	}

	for _, catalog := range []struct {
		title  string
		source string
		file   string
	}{
		{"Settings tabs", "`settings-tabs.ts` (`?window=settings&tab=`)", "components/settings-tabs.ts"},
		{"Chat settings tabs", "`chat-settings.ts` (`?window=chat-settings&tab=`)", "components/chat-settings.ts"},
	} {
		tabs := tabCatalog(root, catalog.file)
		b.WriteString("\n## " + catalog.title + "\n\n")
		if len(tabs) == 0 {
			b.WriteString("_No tabs found._\n")
			continue
		}
		b.WriteString("From " + catalog.source + ":\n\n")
		for _, tab := range tabs {
			suffix := ""
			if tab.Admin {
				suffix = " (admin)"
			}
			b.WriteString("- `" + tab.ID + "` — " + md(tab.Label) + suffix + "\n")
		}
	}
}
