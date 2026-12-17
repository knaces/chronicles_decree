package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLintDocsCatchesBudgetsAndPhrases(t *testing.T) {
	root := t.TempDir()
	write := func(rel, content string) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("server/AGENTS.md", strings.Repeat("line\n", 41))
	write("server/docs/big.md", strings.Repeat("line\n", 131))
	write("server/docs/note.md", "In order to do things\n")
	write("docs/plans/PLAN.md", strings.Repeat("- item\n", 13))
	write("docs/plans/topic.md", strings.Repeat("line\n", 120))
	write("docs/archive/old.md", "TODO old archive exempt\n")
	write("server/docs/ok.md", "ok ascii\n")
	write("server/docs/over.md", strings.Repeat("line\n", 91))
	write("ui/AGENTS.md", strings.Repeat("line\n", 26))

	err := lintDocs(root)
	if err == nil {
		t.Fatal("expected lint problems")
	}
	for _, want := range []string{
		"server/AGENTS.md",
		"server/docs/big.md",
		"server/docs/note.md",
		"docs/plans/PLAN.md",
		"banned phrase",
	} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("lint error missing %q:\n%s", want, err)
		}
	}
	for _, unwanted := range []string{"docs/plans/topic.md", "docs/archive/old.md", "server/docs/ok.md", "server/docs/over.md", "ui/AGENTS.md"} {
		if strings.Contains(err.Error(), unwanted) {
			t.Fatalf("lint error unexpectedly includes %q:\n%s", unwanted, err)
		}
	}
}

func TestLintDocsASCII(t *testing.T) {
	root := t.TempDir()
	p := filepath.Join(root, "docs", "bad.md")
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("bad \xc3\xa9\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := lintDocs(root); err == nil || !strings.Contains(err.Error(), "non-ASCII") {
		t.Fatalf("expected non-ASCII problem, got %v", err)
	}
}
