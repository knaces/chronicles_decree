package scroll

import (
	"testing"
)

func block(source Source, text string) Block {
	return Block{Section: SectionStatic, Source: source, Text: text}
}

func texts(blocks []Block) []string {
	out := make([]string, len(blocks))
	for i, b := range blocks {
		out[i] = b.Text
	}
	return out
}

func TestWrapRuns(t *testing.T) {
	t.Parallel()
	blocks := []Block{
		block(SourceGrouping, "pre"),
		block(SourceCardInstruction, "a"),
		block(SourceUserSupplement, "b"),
		block(SourceChatDefine, "define"),
		block(SourceCardInstruction, "c"),
		block(SourceGrouping, "post"),
	}
	sources := map[Source]bool{SourceCardInstruction: true, SourceUserSupplement: true}
	got := texts(wrapRuns(blocks, sources, SectionStatic, "instructions",
		"<instructions>", "</instructions>", nil))
	want := []string{
		"pre",
		"<instructions>", "a", "b", "</instructions>",
		"define",
		"<instructions>", "c", "</instructions>",
		"post",
	}
	if len(got) != len(want) {
		t.Fatalf("texts = %q, want %q", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("texts = %q, want %q", got, want)
		}
	}
	if blocks[1].Text != "a" || len(blocks) != 6 {
		t.Fatal("wrapRuns mutated its input")
	}
}

func TestWrapRunsOneSidedAndEmpty(t *testing.T) {
	t.Parallel()
	blocks := []Block{block(SourceScenarioInstruction, "scene")}
	sources := map[Source]bool{SourceScenarioInstruction: true}

	// Header only: no footer block.
	got := texts(wrapRuns(blocks, sources, SectionStatic, "scenario", "<scenario>", "", nil))
	if len(got) != 2 || got[0] != "<scenario>" || got[1] != "scene" {
		t.Fatalf("header-only = %q", got)
	}

	// Footer only: no header block.
	got = texts(wrapRuns(blocks, sources, SectionStatic, "scenario", "", "</scenario>", nil))
	if len(got) != 2 || got[0] != "scene" || got[1] != "</scenario>" {
		t.Fatalf("footer-only = %q", got)
	}

	// Both empty: identity (same slice).
	same := wrapRuns(blocks, sources, SectionStatic, "scenario", "", "", nil)
	if len(same) != 1 || same[0].Text != "scene" {
		t.Fatalf("empty config = %q", texts(same))
	}

	// Empty group: no delimiters.
	if got := wrapRuns([]Block{block(SourceChatDefine, "x")}, sources,
		SectionStatic, "scenario", "<s>", "</s>", nil); len(got) != 1 || got[0].Text != "x" {
		t.Fatalf("empty group = %q", texts(got))
	}
}
