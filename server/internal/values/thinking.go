package values

import (
	"regexp"
	"strings"
)

var leadingThinking = regexp.MustCompile(`(?s)^\s*<think(?:ing)?>.*?</think(?:ing)?>`)

// StripThinking removes the thinking block a local model may write before its
// answer, and the space around the answer.
func StripThinking(answer string) string {
	return strings.TrimSpace(leadingThinking.ReplaceAllString(answer, ""))
}
