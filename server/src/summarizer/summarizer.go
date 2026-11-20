// Package summarizer owns the <preplan> system anchor (spec A4B): the
// primary LLM emits a telegraphic state block at generation start; the
// system extracts it as an old-history summary and strips it from the
// displayed text.
package summarizer

import (
	"strings"

	"chronicles-decree/server/src/action"
)

// PreplanTag is the block marker the primary LLM emits.
const PreplanTag = "preplan"

// ExtractPreplans returns the <preplan> block contents found in text
// and the text with those blocks stripped.
func ExtractPreplans(text string) (blocks []string, stripped string) {
	blocks, rest := action.Extract(text, PreplanTag)
	return blocks, strings.TrimSpace(rest)
}

// Extract is the reply-path convenience: joined summary + visible text.
func Extract(text string) (summary, stripped string) {
	blocks, stripped := ExtractPreplans(text)
	return strings.Join(blocks, "\n"), stripped
}
