package chat

import (
	"encoding/json"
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

func encodeVariants(variants []Variant) string {
	b, err := json.Marshal(variants)
	if err != nil {
		return "[]"
	}
	return string(b)
}

// stalePromptMeta copies a prompt record with Stale set. A nil or already
// stale record is returned unchanged so callers can detect a real change.
func stalePromptMeta(prompt *storage.PromptMeta) *storage.PromptMeta {
	if prompt == nil || prompt.Stale {
		return prompt
	}
	stale := *prompt
	stale.Stale = true
	return &stale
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

func decodeVariants(raw string) []Variant {
	var out []Variant
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return out
}

func canRegenerateMeta(meta storage.TurnMeta) bool {
	if meta.System || meta.Source == "injected" {
		return false
	}
	if meta.OwnerKind == "greeting" {
		return false
	}
	// Universe reactions to the party (single or grouped) have their own
	// regeneration branch; other universe-owned targets do not.
	if meta.OwnerKind == "universe" && meta.TargetKind != "" &&
		meta.TargetKind != "user" && meta.TargetKind != "party" && meta.TargetKind != "party_group" {
		return false
	}
	return true
}

func draftCanRegenerate(meta storage.TurnMeta) bool {
	return canRegenerateMeta(meta)
}
