package main

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

var skipDocDirs = map[string]bool{
	".venv":          true,
	".git":           true,
	".claude":        true, // worktrees of other sessions
	"node_modules":   true,
	".worktrees":     true, // other checkouts
	".gotmp":         true,
	"dist":           true,
	"build":          true,
	"docs/archive":   true,
	"docs/changelog": true,
	"docs/generated": true,
	"archive":        true,
}

var designDocFiles = map[string]bool{
	"docs/ARCHITECTURE.md": true,
	"docs/DESIGN.md":       true,
	"docs/glossary.md":     true,
	"docs/layout.md":       true,
	"docs/verification.md": true,
	"docs/dropped.md":      true,
}

var bannedDocPhrases = []string{
	"in order to",
	"this handles",
	"note that",
	"pass 1",
	"pass 2",
	"legacy oracle",
	"restored from legacy",
	"todo",
	"tbd",
}

// soft/hard doc budgets: docs/AGENTS.md targets are hygiene guidance (warn),
// hard limits only catch runaway appending.
const (
	folderAgentsTarget = 25
	folderAgentsHard   = 40
	designPageTarget   = 90
	designPageHard     = 130
)

// lintDocs enforces the documentation standards in docs/AGENTS.md so they do
// not depend on manual review: ASCII markdown, banned filler/history phrases,
// a small living index in docs/plans/PLAN.md, and bloat tripwires (warnings at
// the style targets, failures only on runaway appends).
func lintDocs(root string) error {
	var problems []string
	var warnings []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if rel != "." && (skipDocDirs[rel] || skipDocDirs[d.Name()]) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(rel, ".md") {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for i, b := range data {
			if b > 0x7f {
				line := 1 + strings.Count(string(data[:i]), "\n")
				problems = append(problems, fmt.Sprintf("%s:%d: non-ASCII byte 0x%02x (docs must be 7-bit ASCII)", rel, line, b))
				break
			}
		}
		lines := strings.Count(string(data), "\n")
		if len(data) > 0 && !strings.HasSuffix(string(data), "\n") {
			lines++
		}
		name := filepath.Base(rel)
		if name == "AGENTS.md" && rel != "AGENTS.md" {
			switch {
			case lines > folderAgentsHard:
				problems = append(problems, fmt.Sprintf("%s: %d lines exceeds hard folder AGENTS limit (%d); prune or split by owner", rel, lines, folderAgentsHard))
			case lines > folderAgentsTarget:
				warnings = append(warnings, fmt.Sprintf("%s: %d lines over folder AGENTS target (%d); prune if not load-bearing", rel, lines, folderAgentsTarget))
			}
		}
		if isDesignDoc(rel) {
			switch {
			case lines > designPageHard:
				problems = append(problems, fmt.Sprintf("%s: %d lines exceeds hard design page limit (%d); prune or split by aspect", rel, lines, designPageHard))
			case lines > designPageTarget:
				warnings = append(warnings, fmt.Sprintf("%s: %d lines over design page target (%d); prune or split by aspect", rel, lines, designPageTarget))
			}
		}
		if rel == "docs/plans/PLAN.md" {
			nonEmpty := 0
			for _, ln := range strings.Split(string(data), "\n") {
				if strings.TrimSpace(ln) != "" {
					nonEmpty++
				}
			}
			if nonEmpty > 12 {
				problems = append(problems, fmt.Sprintf("%s: %d non-empty lines exceeds living index budget (12); keep 1-2 line summaries", rel, nonEmpty))
			}
		}
		if isPresentDoc(rel) {
			lower := strings.ToLower(string(data))
			for _, phrase := range bannedDocPhrases {
				if idx := strings.Index(lower, phrase); idx >= 0 {
					line := 1 + strings.Count(lower[:idx], "\n")
					problems = append(problems, fmt.Sprintf("%s:%d: banned phrase %q in present-tense doc", rel, line, phrase))
				}
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("docs lint: %w", err)
	}
	if len(problems) > 0 {
		return fmt.Errorf("docs lint: %d problem(s):\n  %s", len(problems), strings.Join(problems, "\n  "))
	}
	for _, w := range warnings {
		fmt.Fprintf(os.Stderr, "docs lint warning: %s\n", w)
	}
	return nil
}

func isDesignDoc(rel string) bool {
	if designDocFiles[rel] {
		return true
	}
	if strings.HasPrefix(rel, "server/docs/") || strings.HasPrefix(rel, "companion/docs/") {
		return strings.HasSuffix(rel, ".md") && filepath.Base(rel) != "AGENTS.md"
	}
	if strings.HasPrefix(rel, "ui/") && strings.Contains(rel, "/docs/") {
		return strings.HasSuffix(rel, ".md") && filepath.Base(rel) != "AGENTS.md"
	}
	return false
}

func isPresentDoc(rel string) bool {
	if rel == "docs/AGENTS.md" {
		return false
	}
	if strings.HasPrefix(rel, "docs/plans/") {
		return false
	}
	return true
}
