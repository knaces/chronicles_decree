package lore

import (
	"encoding/json"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
)

// CompressionCandidate is one stored lorebook entry waiting for compressed text.
type CompressionCandidate struct {
	BookID  string
	EntryID string
	Text    string
}

// CompressionText returns the text of a stored spec that still needs
// compressed text. Disabled, short, and already compressed entries need none.
// Text with macros is left out, because a compression model can drop part of a
// macro.
func CompressionText(raw json.RawMessage, minChars int) (string, bool) {
	var spec Spec
	if json.Unmarshal(raw, &spec) != nil || !boolValue(spec.Enabled, true) || hasCompressed(spec) {
		return "", false
	}
	text := strings.TrimSpace(spec.Description)
	if text == "" || utf8.RuneCountInString(text) < minChars || strings.Contains(text, "{{") {
		return "", false
	}
	return text, true
}

// SetCompressed stores model output on a spec. It reports false, changing
// nothing, when the description is no longer source or the entry already has
// compressed text.
func SetCompressed(raw json.RawMessage, source, text, model string, at int64) (json.RawMessage, bool, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, false, apperr.Validation("compressed text is required", "text")
	}
	var spec Spec
	if err := json.Unmarshal(raw, &spec); err != nil {
		return nil, false, apperr.Internal(err)
	}
	if hasCompressed(spec) || strings.TrimSpace(spec.Description) != source {
		return raw, false, nil
	}
	spec.Compressed, spec.CompressedAt, spec.CompressedModel = text, at, model
	out, err := encodeSpec(spec)
	return out, err == nil, err
}

// CarryCompressed settles compressed text on an entry edit: next keeps what
// prev has while the description is the same, and has none once it changed. The
// values a client sends are ignored, so an editor opened before the text
// arrived cannot erase it.
func CarryCompressed(prev, next json.RawMessage) (json.RawMessage, error) {
	var old, spec Spec
	if json.Unmarshal(prev, &old) != nil || json.Unmarshal(next, &spec) != nil {
		return next, nil
	}
	if strings.TrimSpace(old.Description) != strings.TrimSpace(spec.Description) {
		old = Spec{}
	}
	if spec.Compressed == old.Compressed && spec.CompressedAt == old.CompressedAt && spec.CompressedModel == old.CompressedModel {
		return next, nil
	}
	spec.Compressed, spec.CompressedAt, spec.CompressedModel = old.Compressed, old.CompressedAt, old.CompressedModel
	return encodeSpec(spec)
}

// WithoutCompressed drops the derived text, so two copies of an entry compare
// equal whether or not one of them was compressed.
func WithoutCompressed(raw json.RawMessage) json.RawMessage {
	var spec Spec
	if json.Unmarshal(raw, &spec) != nil || (!hasCompressed(spec) && spec.CompressedAt == 0 && spec.CompressedModel == "") {
		return raw
	}
	spec.Compressed, spec.CompressedAt, spec.CompressedModel = "", 0, ""
	out, err := encodeSpec(spec)
	if err != nil {
		return raw
	}
	return out
}

func hasCompressed(spec Spec) bool { return strings.TrimSpace(spec.Compressed) != "" }

func encodeSpec(spec Spec) (json.RawMessage, error) {
	out, err := json.Marshal(spec)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return out, nil
}
