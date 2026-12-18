// Package sillytavern parses and maps SillyTavern character cards (PNG
// tEXt/iTXt/zTXt V1/V2/V3 or raw JSON) and standalone world-info JSON to
// universe card and user lorebook inputs. It is pure: no storage or HTTP
// dependencies beyond typed validation errors.
package sillytavern

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/universe"
)

// MaxInputBytes is the hard raw input cap for SillyTavern uploads (16 MiB).
const MaxInputBytes = 16 << 20

// LorebookTarget selects where a card character_book is imported.
type LorebookTarget string

const (
	LorebookEmbedded LorebookTarget = "embedded"
	LorebookUser     LorebookTarget = "user"
	LorebookNone     LorebookTarget = "none"
)

// Options carries caller choices for parsing/mapping.
type Options struct {
	// Lorebook is the requested placement for a card character_book. Empty
	// resolves to embedded for character cards and user for world-info.
	Lorebook LorebookTarget
	// NameHint is the optional fallback lorebook name for standalone
	// world-info (trimmed; ignored when blank).
	NameHint string
}

// Source describes the parsed input shape.
type Source struct {
	Format string `json:"format"` // png|json
	Spec   string `json:"spec"`   // v1|v2|v3|world_info
	Kind   string `json:"kind"`   // character_card|world_info
}

// Parsed is the mapped result of one SillyTavern input.
type Parsed struct {
	Source      Source
	DisplayName string
	Universe    *universe.CardInput
	Lorebook    *lorebook.BundleItem
	Warnings    []string
}

// ParseLorebookTarget validates an optional lorebook query value. Empty input
// returns empty so the mapper can apply the kind-specific default.
func ParseLorebookTarget(raw string) (LorebookTarget, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "":
		return "", nil
	case string(LorebookEmbedded):
		return LorebookEmbedded, nil
	case string(LorebookUser):
		return LorebookUser, nil
	case string(LorebookNone):
		return LorebookNone, nil
	default:
		return "", apperr.Validation("invalid lorebook target", fmt.Sprintf("lorebook %q must be embedded, user, or none", raw))
	}
}

func resolveLorebookTarget(target LorebookTarget, kind string) LorebookTarget {
	if kind == "world_info" {
		return LorebookUser
	}
	if target == "" {
		return LorebookEmbedded
	}
	return target
}

// Parse validates raw as a PNG character card or a JSON card/world-info object
// and maps it to universe/lorebook inputs plus explicit loss warnings.
func Parse(raw []byte, opts Options) (Parsed, error) {
	if len(raw) == 0 {
		return Parsed{}, apperr.Validation("SillyTavern input is required", "request body is empty")
	}
	if len(raw) > MaxInputBytes {
		return Parsed{}, apperr.Validation("SillyTavern input is too large", fmt.Sprintf("input exceeds %d bytes", MaxInputBytes))
	}
	requested, err := ParseLorebookTarget(string(opts.Lorebook))
	if err != nil {
		return Parsed{}, err
	}
	format := "json"
	jsonRaw := raw
	label := "request body"
	if isPNG(raw) {
		data, err := extractPNGCharacterJSON(raw)
		if err != nil {
			return Parsed{}, err
		}
		jsonRaw = data
		format = "png"
		label = "PNG character data"
	}
	doc, err := decodeJSONObject(jsonRaw, label)
	if err != nil {
		return Parsed{}, err
	}
	warn := newWarningLog()
	source, effective, err := classify(doc, format)
	if err != nil {
		return Parsed{}, err
	}
	target := resolveLorebookTarget(requested, source.Kind)
	if source.Kind == "world_info" {
		return mapWorldInfo(doc, source, opts, warn)
	}
	return mapCard(effective, source, target, warn)
}

func classify(doc jsonObject, format string) (Source, jsonObject, error) {
	if raw, ok := doc["spec"]; ok && !isNullRaw(raw) {
		var spec string
		if err := json.Unmarshal(raw, &spec); err != nil {
			return Source{}, nil, apperr.Validation("invalid SillyTavern card spec", "spec must be a string")
		}
		spec = strings.TrimSpace(spec)
		if spec != "" {
			switch spec {
			case "chara_card_v2", "chara_card_v3":
				dataRaw, ok := doc["data"]
				if !ok || isNullRaw(dataRaw) {
					return Source{}, nil, apperr.Validation("invalid SillyTavern card", "data object is required for "+spec)
				}
				dataObj, err := decodeJSONObject(dataRaw, "card data")
				if err != nil {
					return Source{}, nil, err
				}
				combined := make(jsonObject, len(doc)+len(dataObj))
				for k, v := range doc {
					combined[k] = v
				}
				for k, v := range dataObj {
					if isNullRaw(v) {
						continue
					}
					combined[k] = v
				}
				specCode := "v2"
				if spec == "chara_card_v3" {
					specCode = "v3"
				}
				return Source{Format: format, Spec: specCode, Kind: "character_card"}, combined, nil
			default:
				return Source{}, nil, apperr.Validation("unsupported SillyTavern card spec",
					fmt.Sprintf("spec %q is not supported", spec))
			}
		}
	}
	if worldInfoShape(doc) {
		return Source{Format: format, Spec: "world_info", Kind: "world_info"}, doc, nil
	}
	if looksLikeCard(doc) {
		return Source{Format: format, Spec: "v1", Kind: "character_card"}, doc, nil
	}
	return Source{}, nil, apperr.Validation("unrecognized SillyTavern JSON", "expected a character card or world-info object")
}

func worldInfoShape(doc jsonObject) bool {
	if raw, ok := doc["entries"]; ok && !isNullRaw(raw) {
		return true
	}
	if raw, ok := doc["originalData"]; ok && !isNullRaw(raw) {
		if obj, err := decodeJSONObject(raw, "originalData"); err == nil {
			if entries, ok := obj["entries"]; ok && !isNullRaw(entries) {
				return true
			}
		}
	}
	return false
}

var cardKeys = []string{
	"name", "description", "personality", "scenario", "first_mes", "mes_example",
	"creator_notes", "system_prompt", "post_history_instructions",
	"alternate_greetings", "group_only_greetings", "creator",
	"character_version", "tags", "character_book",
}

func looksLikeCard(doc jsonObject) bool {
	for _, key := range cardKeys {
		if _, ok := doc[key]; ok {
			return true
		}
	}
	return false
}

type warningLog struct {
	seen map[string]bool
	list []string
}

func newWarningLog() *warningLog {
	return &warningLog{seen: map[string]bool{}, list: []string{}}
}

func (w *warningLog) add(msg string) {
	msg = strings.TrimSpace(msg)
	if msg == "" || w.seen[msg] {
		return
	}
	w.seen[msg] = true
	w.list = append(w.list, msg)
}

func (w *warningLog) slice() []string {
	out := make([]string, len(w.list))
	copy(out, w.list)
	return out
}

type jsonObject map[string]json.RawMessage

func isNullRaw(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null"))
}

func decodeJSONObject(raw []byte, label string) (jsonObject, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, apperr.Validation("invalid SillyTavern JSON", label+": empty document")
	}
	if trimmed[0] != '{' {
		return nil, apperr.Validation("invalid SillyTavern JSON", label+": expected a JSON object")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	var obj jsonObject
	if err := dec.Decode(&obj); err != nil {
		return nil, apperr.Validation("invalid SillyTavern JSON", label+": "+err.Error())
	}
	var trailing json.RawMessage
	if err := dec.Decode(&trailing); err != io.EOF {
		return nil, apperr.Validation("invalid SillyTavern JSON", label+": unexpected trailing data")
	}
	if obj == nil {
		obj = jsonObject{}
	}
	return obj, nil
}

type orderedEntry struct {
	key string
	raw json.RawMessage
}

func decodeObjectOrdered(raw json.RawMessage) ([]orderedEntry, error) {
	dec := json.NewDecoder(bytes.NewReader(bytes.TrimSpace(raw)))
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	if delim, ok := tok.(json.Delim); !ok || delim != '{' {
		return nil, fmt.Errorf("expected object")
	}
	var out []orderedEntry
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, err
		}
		key, ok := keyTok.(string)
		if !ok {
			return nil, fmt.Errorf("invalid object key")
		}
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			return nil, err
		}
		out = append(out, orderedEntry{key: key, raw: val})
	}
	if _, err := dec.Token(); err != nil {
		return nil, err
	}
	var trailing json.RawMessage
	if err := dec.Decode(&trailing); err != io.EOF {
		return nil, fmt.Errorf("unexpected trailing data")
	}
	return out, nil
}

func parseStringRaw(raw json.RawMessage) (string, bool) {
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", false
	}
	return s, true
}

func parseBoolRaw(raw json.RawMessage) (bool, bool) {
	var v bool
	if err := json.Unmarshal(raw, &v); err != nil {
		return false, false
	}
	return v, true
}

func parseNumberRaw(raw json.RawMessage) (float64, bool) {
	dec := json.NewDecoder(bytes.NewReader(bytes.TrimSpace(raw)))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return 0, false
	}
	num, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	f, err := num.Float64()
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	return f, true
}

func stringField(m jsonObject, key string) (string, bool, bool) {
	raw, ok := m[key]
	if !ok || isNullRaw(raw) {
		return "", false, false
	}
	s, valid := parseStringRaw(raw)
	if !valid {
		return "", true, false
	}
	return s, true, true
}

func boolField(m jsonObject, key string) (bool, bool, bool) {
	raw, ok := m[key]
	if !ok || isNullRaw(raw) {
		return false, false, false
	}
	v, valid := parseBoolRaw(raw)
	if !valid {
		return false, true, false
	}
	return v, true, true
}

func numberField(m jsonObject, key string) (float64, bool, bool) {
	raw, ok := m[key]
	if !ok || isNullRaw(raw) {
		return 0, false, false
	}
	f, valid := parseNumberRaw(raw)
	if !valid {
		return 0, true, false
	}
	return f, true, true
}

func scalarStringField(m jsonObject, key string) (string, bool) {
	raw, ok := m[key]
	if !ok || isNullRaw(raw) {
		return "", false
	}
	trimmed := bytes.TrimSpace(raw)
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return "", false
		}
		s = strings.TrimSpace(s)
		return s, s != ""
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return "", false
	}
	num, ok := v.(json.Number)
	if !ok {
		return "", false
	}
	s := strings.TrimSpace(num.String())
	return s, s != ""
}

func decodeStringSlice(raw json.RawMessage) (vals []string, nonStrings int, malformed bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil, 0, false
	}
	if trimmed[0] == '[' {
		var items []json.RawMessage
		if err := json.Unmarshal(trimmed, &items); err != nil {
			return nil, 0, true
		}
		for _, item := range items {
			if isNullRaw(item) {
				nonStrings++
				continue
			}
			var s string
			if err := json.Unmarshal(item, &s); err != nil {
				nonStrings++
				continue
			}
			vals = append(vals, s)
		}
		return vals, nonStrings, false
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return nil, 0, true
		}
		return []string{s}, 0, false
	}
	return nil, 0, true
}

func rawHasContent(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return false
	}
	if bytes.Equal(trimmed, []byte("{}")) || bytes.Equal(trimmed, []byte("[]")) {
		return false
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err == nil {
			return strings.TrimSpace(s) != ""
		}
	}
	return true
}
