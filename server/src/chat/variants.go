package chat

import (
	"strings"

	"chronicles-decree/server/src/storage"
)

// Variant is one swipe candidate for a reply.
type Variant struct {
	Text      string              `json:"text"`
	Summary   string              `json:"summary,omitempty"`
	Reasoning string              `json:"reasoning,omitempty"`
	Prompt    *storage.PromptMeta `json:"prompt,omitempty"`
}

// withReasoning stores provider "thinking" in the turn metadata. It rides in
// Extra (no schema change) and never contributes to prompt text. An empty
// reasoning removes a stale value (e.g. when a regenerated variant had none).
func withReasoning(meta storage.TurnMeta, reasoning string) storage.TurnMeta {
	reasoning = strings.TrimSpace(reasoning)
	if reasoning == "" && meta.Extra == nil {
		return meta
	}
	extra := make(map[string]any, len(meta.Extra)+1)
	for k, v := range meta.Extra {
		extra[k] = v
	}
	if reasoning == "" {
		delete(extra, "reasoning")
	} else {
		extra["reasoning"] = reasoning
	}
	if len(extra) == 0 {
		meta.Extra = nil
	} else {
		meta.Extra = extra
	}
	return meta
}
