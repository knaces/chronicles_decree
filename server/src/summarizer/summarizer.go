// Package summarizer owns the <preplan> system anchor (spec §4B): the
// primary LLM emits a telegraphic state block at generation start; the
// system extracts it as an old-history summary and strips it from the
// displayed text.
package summarizer

import (
	"regexp"
	"strings"
)

// PreplanTag is the block marker the primary LLM emits.
const PreplanTag = "preplan"

var preplanRe = regexp.MustCompile(`(?is)<preplan>(.*?)</preplan>`)

// ExtractPreplans returns the <preplan> block contents found in text
// and the text with those blocks stripped.
func ExtractPreplans(text string) (blocks []string, stripped string) {
	matches := preplanRe.FindAllStringSubmatch(text, -1)
	if len(matches) == 0 {
		return nil, strings.TrimSpace(text)
	}
	for _, m := range matches {
		if b := strings.TrimSpace(m[1]); b != "" {
			blocks = append(blocks, b)
		}
	}
	stripped = preplanRe.ReplaceAllString(text, "")
	return blocks, strings.TrimSpace(stripped)
}

// Extract is the reply-path convenience: joined summary + visible text.
func Extract(text string) (summary, stripped string) {
	blocks, stripped := ExtractPreplans(text)
	return strings.Join(blocks, "\n"), stripped
}
