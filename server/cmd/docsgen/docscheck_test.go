package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func subsystemPage(owners string) string {
	return "# Test\n\n## Status\n\ncurrent\n\n## Scope\n\nScope.\n\n## Owners\n\n" + owners +
		"\n\n## Overview\n\nOverview.\n\n## Precedence\n\nPrecedence.\n\n## Ownership\n\n" +
		"| Concern | Owner | Contract |\n|---|---|---|\n| a | b | c |\n\n## Invariants\n\n- one\n\n" +
		"## Interface\n\n- one\n\n## Failure modes\n\n- one\n"
}

func failuresContain(failures []docsFailure, sub string) bool {
	for _, failure := range failures {
		if strings.Contains(failure.String(), sub) {
			return true
		}
	}
	return false
}

func TestCheckArchitectureLines(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	arch := filepath.Join(root, "docs", "ARCHITECTURE.md")
	writeFile(t, arch, strings.Repeat("# filler\n", maxArchitectureLines))
	if failures := checkArchitectureLines(root); len(failures) != 0 {
		t.Fatalf("80 lines: %v", failures)
	}
	writeFile(t, arch, strings.Repeat("# filler\n", maxArchitectureLines+1))
	failures := checkArchitectureLines(root)
	if len(failures) != 1 || !strings.Contains(failures[0].String(), "81 lines") {
		t.Fatalf("81 lines: %v", failures)
	}
}

func TestCheckSubsystems(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		content string
		want    string
	}{
		{"valid", subsystemPage("`alpha` (test)"), ""},
		{"over cap", subsystemPage("`alpha` (test)") + strings.Repeat("- filler\n", 60), "max 80"},
		{"bad status", strings.Replace(subsystemPage("`alpha`"), "current", "partly verified", 1), "current|unverified"},
		{"reordered", strings.Replace(subsystemPage("`alpha`"),
			"## Precedence\n\nPrecedence.\n\n## Ownership\n\n", "## Ownership\n\nPrecedence.\n\n## Precedence\n\n", 1), "headings out of order"},
		{"missing heading", strings.Replace(subsystemPage("`alpha`"),
			"## Interface\n\n- one\n\n", "", 1), "headings out of order"},
		{"overview misplaced", strings.Replace(
			strings.Replace(subsystemPage("`alpha`"), "## Overview\n\nOverview.\n\n", "", 1),
			"## Scope\n\nScope.\n\n", "## Overview\n\nOverview.\n\n## Scope\n\nScope.\n\n", 1), "Overview must be"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			writeFile(t, filepath.Join(root, "docs", "subsystems", "alpha.md"), tt.content)
			failures := checkSubsystems(root)
			if tt.want == "" {
				if len(failures) != 0 {
					t.Fatalf("unexpected failures: %v", failures)
				}
				return
			}
			if !failuresContain(failures, tt.want) {
				t.Fatalf("failures = %v, want %q", failures, tt.want)
			}
		})
	}
}

func TestCheckTripwires(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "server", "src", "ok", "AGENTS.md"), strings.Repeat("- rule\n", maxTripwireLines))
	writeFile(t, filepath.Join(root, "server", "src", "bad", "AGENTS.md"), strings.Repeat("- rule\n", maxTripwireLines+1))
	writeFile(t, filepath.Join(root, "webui", "app", "src", "ui", "AGENTS.md"), "# tripwire\n")
	// Root AGENTS.md is control-plane and outside R3.
	writeFile(t, filepath.Join(root, "AGENTS.md"), strings.Repeat("- rule\n", 40))
	failures := checkTripwires(root)
	if len(failures) != 1 || !strings.Contains(failures[0].String(), "server/src/bad/AGENTS.md") {
		t.Fatalf("failures = %v", failures)
	}
}

func TestCheckASCII(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "docs", "ARCHITECTURE.md"), "# Arch\n")
	writeFile(t, filepath.Join(root, "docs", "plans", "bad.md"), "caf\xc3\xa9\n")
	writeFile(t, filepath.Join(root, "docs", "changelog", "2026-11-30.md"), "caf\xc3\xa9\n")
	writeFile(t, filepath.Join(root, "docs", "archive", "old.md"), "caf\xc3\xa9\n")
	writeFile(t, filepath.Join(root, "AGENTS.md"), "# AGENTS \xe2\x80\x94 control plane\n")
	failures := checkASCII(root)
	if len(failures) != 2 {
		t.Fatalf("failures = %v", failures)
	}
	if !failuresContain(failures, "docs/plans/bad.md") || !failuresContain(failures, "docs/changelog/2026-11-30.md") {
		t.Fatalf("failures = %v", failures)
	}
}

func TestCheckSubsystemIndex(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	arch := filepath.Join(root, "docs", "ARCHITECTURE.md")
	writeFile(t, arch, "# Arch\n\n## Subsystem index\n\n| Page | Owns |\n|---|---|\n| [a.md](subsystems/a.md) (+ [b](subsystems/b.md)) | x |\n")
	writeFile(t, filepath.Join(root, "docs", "subsystems", "a.md"), "# A\n")
	writeFile(t, filepath.Join(root, "docs", "subsystems", "b.md"), "# B\n")
	if failures := checkSubsystemIndex(root); len(failures) != 0 {
		t.Fatalf("split page index: %v", failures)
	}

	writeFile(t, arch, "# Arch\n\n## Subsystem index\n\n| Page | Owns |\n|---|---|\n| [a.md](subsystems/a.md) | x |\n")
	failures := checkSubsystemIndex(root)
	if len(failures) != 1 || !failuresContain(failures, "missing from the ARCHITECTURE") {
		t.Fatalf("missing page: %v", failures)
	}

	writeFile(t, arch, "# Arch\n\n## Subsystem index\n\n| Page | Owns |\n|---|---|\n| [a.md](subsystems/a.md) | x |\n| [c.md](subsystems/c.md) | y |\n")
	failures = checkSubsystemIndex(root)
	if len(failures) != 2 || !failuresContain(failures, "no such page") {
		t.Fatalf("stale index: %v", failures)
	}
}

func TestCheckRelativeLinks(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "docs", "a.md"), "# A\n")
	writeFile(t, filepath.Join(root, "readme.md"),
		"# Readme\n\n[ok](docs/a.md)\n[web](https://example.com/x)\n[anchor](#top)\n[dir](docs/)\n")
	if failures := checkRelativeLinks(root); len(failures) != 0 {
		t.Fatalf("valid links: %v", failures)
	}

	writeFile(t, filepath.Join(root, "readme.md"), "# Readme\n\n[missing](docs/missing.md)\n")
	failures := checkRelativeLinks(root)
	if len(failures) != 1 || !failuresContain(failures, "target does not exist") {
		t.Fatalf("missing link: %v", failures)
	}

	writeFile(t, filepath.Join(root, "readme.md"), "# Readme\n\n[case](docs/A.md)\n")
	failures = checkRelativeLinks(root)
	if len(failures) != 1 || !failuresContain(failures, "exact case") {
		t.Fatalf("case mismatch: %v", failures)
	}

	writeFile(t, filepath.Join(root, "readme.md"), "# Readme\n\n[escape](../outside.md)\n")
	failures = checkRelativeLinks(root)
	if len(failures) != 1 || !failuresContain(failures, "escapes the repository") {
		t.Fatalf("escape: %v", failures)
	}
}

func TestCheckPastLinks(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "docs", "ARCHITECTURE.md"), "# Arch\n")
	writeFile(t, filepath.Join(root, "docs", "archive", "old.md"), "# Old\n")
	writeFile(t, filepath.Join(root, "docs", "changelog", "2026-11-30.md"), "# Log\n")
	writeFile(t, filepath.Join(root, "readme.md"), "# Readme\n\n[old](docs/archive/old.md)\n[log](docs/changelog/2026-11-30.md)\n")
	failures := checkPastLinks(root)
	if len(failures) != 2 || !failuresContain(failures, "docs/archive/old.md") || !failuresContain(failures, "docs/changelog/2026-11-30.md") {
		t.Fatalf("failures = %v", failures)
	}

	writeFile(t, filepath.Join(root, "readme.md"), "# Readme\n\n[arch](docs/ARCHITECTURE.md)\n")
	if failures := checkPastLinks(root); len(failures) != 0 {
		t.Fatalf("present link: %v", failures)
	}
}

func TestCheckPlanShape(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	plan := filepath.Join(root, "docs", "plans", "PLAN.md")
	valid := "# Plan\n\n## Active\n\n- one\n\n## Deferred\n\n- two\n"
	writeFile(t, plan, valid)
	if failures := checkPlanShape(root); len(failures) != 0 {
		t.Fatalf("valid plan: %v", failures)
	}
	tests := []struct {
		name string
		text string
		want string
	}{
		{"extra section", valid + "\n## Done\n\n- three\n", "sections must be"},
		{"checked box", valid + "\n- [x] done\n", "completed checkbox"},
		{"date", valid + "\n- closed 2026-11-30\n", "date in PLAN.md"},
		{"status log", valid + "\nStatus: closed\n", "status log"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			writeFile(t, filepath.Join(root, "docs", "plans", "PLAN.md"), tt.text)
			failures := checkPlanShape(root)
			if !failuresContain(failures, tt.want) {
				t.Fatalf("failures = %v, want %q", failures, tt.want)
			}
		})
	}
}

func TestCheckPlanCheckboxes(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "docs", "plans")
	writeFile(t, filepath.Join(dir, "open.md"), "- [ ] pending\n")
	if failures := checkPlanCheckboxes(root); len(failures) != 0 {
		t.Fatalf("unchecked box: %v", failures)
	}
	writeFile(t, filepath.Join(dir, "closed.md"), "- [X] done\n")
	failures := checkPlanCheckboxes(root)
	if len(failures) != 1 || !failuresContain(failures, "docs/plans/closed.md:1") {
		t.Fatalf("checked box: %v", failures)
	}
}

func TestCheckDocsRoot(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "docs", "ARCHITECTURE.md"), "# Arch\n")
	writeFile(t, filepath.Join(root, "docs", "AGENTS.md"), "# Docs standards\n")
	if failures := checkDocsRoot(root); len(failures) != 0 {
		t.Fatalf("allowed root files: %v", failures)
	}

	stray := t.TempDir()
	writeFile(t, filepath.Join(stray, "docs", "ARCHITECTURE.md"), "# Arch\n")
	writeFile(t, filepath.Join(stray, "docs", "AGENTS.md"), "# Docs standards\n")
	writeFile(t, filepath.Join(stray, "docs", "NOTES.md"), "# Notes\n")
	failures := checkDocsRoot(stray)
	if len(failures) != 1 || !failuresContain(failures, "docs/NOTES.md") ||
		!failuresContain(failures, "only ARCHITECTURE.md and AGENTS.md") {
		t.Fatalf("stray file: %v", failures)
	}
	writeFile(t, filepath.Join(stray, "docs", "legacy", "verification.md"), "# Ledger\n")
	failures = checkDocsRoot(stray)
	if len(failures) != 2 || !failuresContain(failures, "docs/NOTES.md") || !failuresContain(failures, "docs/legacy") {
		t.Fatalf("legacy tier: %v", failures)
	}
}

func TestCheckPackageOwners(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	for _, pkg := range []string{"alpha", "beta", "notify"} {
		writeFile(t, filepath.Join(root, "server", "src", pkg, "a.go"), "package "+pkg+"\n")
	}
	writeFile(t, filepath.Join(root, "server", "src", "main.go"), "package main\n")
	writeFile(t, filepath.Join(root, "docs", "subsystems", "a.md"), subsystemPage("`alpha` (test)"))
	writeFile(t, filepath.Join(root, "docs", "subsystems", "b.md"), subsystemPage("`beta` (test)"))
	writeFile(t, filepath.Join(root, "docs", "subsystems", "c.md"),
		subsystemPage("No additional package; the real owner is `alpha` (owner: [a.md](a.md))."))
	if failures := checkPackageOwners(root); len(failures) != 0 {
		t.Fatalf("owned packages: %v", failures)
	}

	writeFile(t, filepath.Join(root, "docs", "subsystems", "b.md"), subsystemPage("`gamma` (test)"))
	failures := checkPackageOwners(root)
	if len(failures) != 1 || !failuresContain(failures, "server/src/beta") {
		t.Fatalf("missing owner: %v", failures)
	}

	writeFile(t, filepath.Join(root, "docs", "subsystems", "b.md"), subsystemPage("`alpha`, `beta` (test)"))
	failures = checkPackageOwners(root)
	if !failuresContain(failures, "multiple pages") {
		t.Fatalf("duplicate owner: %v", failures)
	}
}

func TestCheckDocsUnexpectedFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	docs := map[string]string{"x.md": "wanted\n"}
	writeFile(t, filepath.Join(dir, "x.md"), "wanted\n")
	writeFile(t, filepath.Join(dir, "extra.md"), "extra\n")
	var out strings.Builder
	if err := checkDocs(dir, docs, &out); err == nil {
		t.Fatal("expected unexpected file error")
	}
	if !strings.Contains(out.String(), "unexpected docs/generated/extra.md") {
		t.Fatalf("output = %q", out.String())
	}
}

func TestCheckCuratedDocs(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "server", "src", "alpha", "a.go"), "package alpha\n")
	writeFile(t, filepath.Join(root, "server", "src", "main.go"), "package main\n")
	writeFile(t, filepath.Join(root, "docs", "ARCHITECTURE.md"),
		"# Arch\n\n## Subsystem index\n\n| Page | Owns |\n|---|---|\n| [alpha.md](subsystems/alpha.md) | alpha |\n")
	writeFile(t, filepath.Join(root, "docs", "subsystems", "alpha.md"), subsystemPage("`alpha` (test)"))
	writeFile(t, filepath.Join(root, "docs", "plans", "PLAN.md"), "# Plan\n\n## Active\n\n- one\n\n## Deferred\n\n- two\n")
	writeFile(t, filepath.Join(root, "docs", "changelog", "2026-11-30.md"), "[2026-11-30] [IMPLEMENTED] test\n")
	var out strings.Builder
	if err := checkCuratedDocs(root, &out); err != nil {
		t.Fatalf("valid tree: %v\n%s", err, out.String())
	}
	if !strings.Contains(out.String(), "curated checks passed") {
		t.Fatalf("output = %q", out.String())
	}

	writeFile(t, filepath.Join(root, "docs", "subsystems", "alpha.md"), subsystemPage("nothing"))
	out.Reset()
	if err := checkCuratedDocs(root, &out); err == nil {
		t.Fatal("expected owner failure")
	}
	if !strings.Contains(out.String(), "R11") {
		t.Fatalf("output = %q", out.String())
	}
}

func TestPresentLinkFilesSkipsMissing(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	if files := presentLinkFiles(root); len(files) != 0 {
		t.Fatalf("files = %v", files)
	}
	if _, err := os.Stat(filepath.Join(root, "docs")); !os.IsNotExist(err) {
		t.Fatal("fixture unexpectedly created docs/")
	}
}
