package chat

import (
	"encoding/json"

	"chronicles-decree/server/src/storage"
)

// Variant is one swipe candidate for a reply.
type Variant struct {
	Text    string `json:"text"`
	Summary string `json:"summary,omitempty"`
}

func encodeVariants(variants []Variant) string {
	b, err := json.Marshal(variants)
	if err != nil {
		return "[]"
	}
	return string(b)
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
	if meta.OwnerKind == "universe" && meta.TargetKind != "" && meta.TargetKind != "user" {
		return false
	}
	return true
}

func draftCanRegenerate(meta storage.TurnMeta) bool {
	return canRegenerateMeta(meta)
}
