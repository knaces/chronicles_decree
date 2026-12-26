package bundle

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/defaults"
)

// JSONFormat and JSONVersion identify the JSON bundle envelope.
const (
	JSONFormat  = "chronicles-decree"
	JSONVersion = 1
)

// JSON bundle kinds.
const (
	KindUniverse   = "universe"
	KindCharacter  = "character"
	KindPromptbook = "promptbook"
	KindLorebook   = "lorebook"
	KindQuickReply = "quick_reply"
	KindConnection = "connection"
)

// KindChat is the tar.zst archive kind for one chat.
const KindChat = "chat"

// JSONBundle is the portable JSON envelope for entity items.
type JSONBundle struct {
	Format  string            `json:"format"`
	Version int               `json:"version"`
	Kind    string            `json:"kind"`
	Items   []json.RawMessage `json:"items"`
}

// EncodeJSON builds a validated JSON bundle envelope for kind and items.
func EncodeJSON(kind string, items []json.RawMessage) (JSONBundle, error) {
	if !KnownJSONKind(kind) {
		return JSONBundle{}, apperr.Validation("invalid bundle kind", fmt.Sprintf("kind %q must be universe|character|promptbook|lorebook|quick_reply|connection", kind))
	}
	if len(items) == 0 {
		return JSONBundle{}, apperr.Validation("bundle has no items", "items")
	}
	outItems := make([]json.RawMessage, len(items))
	for i, raw := range items {
		if err := ValidateItemJSON(raw); err != nil {
			return JSONBundle{}, apperr.Validation("invalid bundle item", fmt.Sprintf("items[%d]: %v", i, err))
		}
		outItems[i] = append(json.RawMessage(nil), bytes.TrimSpace(raw)...)
	}
	return JSONBundle{Format: JSONFormat, Version: JSONVersion, Kind: kind, Items: outItems}, nil
}

// DecodeJSON strictly decodes and validates a JSON bundle envelope. When
// expectKind is non-empty the bundle kind must match.
func DecodeJSON(raw []byte, expectKind string) (JSONBundle, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return JSONBundle{}, apperr.Validation("invalid JSON bundle", "empty document")
	}
	if trimmed[0] != '{' {
		return JSONBundle{}, apperr.Validation("invalid JSON bundle", "value must be a JSON object")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	var b JSONBundle
	if err := dec.Decode(&b); err != nil {
		return JSONBundle{}, apperr.Validation("invalid JSON bundle", err.Error())
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return JSONBundle{}, apperr.Validation("invalid JSON bundle", "unexpected trailing data")
	}
	if err := Validate(b, expectKind); err != nil {
		return JSONBundle{}, err
	}
	return b, nil
}

// DecodeFile decodes a bundle file as a person wrote it: plain JSON exactly
// like DecodeJSON, and anything else as JSON with comments, trailing commas,
// and <<< >>> text blocks.
func DecodeFile(raw []byte) (JSONBundle, error) {
	if json.Valid(raw) {
		return DecodeJSON(raw, "")
	}
	value, err := defaults.ParseJSONC(raw)
	if err != nil {
		return JSONBundle{}, apperr.Validation("invalid JSON bundle", err.Error())
	}
	plain, err := json.Marshal(value)
	if err != nil {
		return JSONBundle{}, apperr.Validation("invalid JSON bundle", err.Error())
	}
	return DecodeJSON(plain, "")
}

// Validate checks a decoded envelope without re-serializing it.
func Validate(b JSONBundle, expectKind string) error {
	if b.Format != JSONFormat {
		return apperr.Validation("invalid JSON bundle", fmt.Sprintf("format must be %q", JSONFormat))
	}
	if b.Version != JSONVersion {
		return apperr.Validation("invalid JSON bundle", fmt.Sprintf("unsupported version %d", b.Version))
	}
	if !KnownJSONKind(b.Kind) {
		return apperr.Validation("invalid bundle kind", fmt.Sprintf("kind %q must be universe|character|promptbook|lorebook|quick_reply|connection", b.Kind))
	}
	if expectKind != "" && b.Kind != expectKind {
		return apperr.Validation("invalid bundle kind", fmt.Sprintf("expected kind %q, got %q", expectKind, b.Kind))
	}
	if len(b.Items) == 0 {
		return apperr.Validation("bundle has no items", "items")
	}
	for i, raw := range b.Items {
		if err := ValidateItemJSON(raw); err != nil {
			return apperr.Validation("invalid bundle item", fmt.Sprintf("items[%d]: %v", i, err))
		}
	}
	return nil
}

// KnownJSONKind reports whether kind is a JSON bundle entity kind.
func KnownJSONKind(kind string) bool {
	switch kind {
	case KindUniverse, KindCharacter, KindPromptbook, KindLorebook, KindQuickReply, KindConnection:
		return true
	default:
		return false
	}
}

// ValidateItemJSON requires one item to be a non-null JSON object.
func ValidateItemJSON(raw json.RawMessage) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return fmt.Errorf("empty item")
	}
	if trimmed[0] != '{' {
		return fmt.Errorf("item must be a JSON object")
	}
	if !json.Valid(trimmed) {
		return fmt.Errorf("item is not valid JSON")
	}
	return nil
}
