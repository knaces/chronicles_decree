package sillytavern_test

import (
	"bytes"
	"compress/zlib"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"hash/crc32"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/sillytavern"
)

type pngChunk struct {
	typ  string
	data []byte
}

func chunkBytes(typ string, data []byte) []byte {
	out := make([]byte, 0, 12+len(data))
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(data)))
	out = append(out, lenBuf[:]...)
	out = append(out, typ...)
	out = append(out, data...)
	crc := crc32.NewIEEE()
	_, _ = crc.Write([]byte(typ))
	_, _ = crc.Write(data)
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc.Sum32())
	out = append(out, crcBuf[:]...)
	return out
}

func pngBytes(t *testing.T, chunks ...pngChunk) []byte {
	t.Helper()
	out := append([]byte(nil), '\x89', 'P', 'N', 'G', '\r', '\n', 0x1a, '\n')
	out = append(out, chunkBytes("IHDR", []byte{0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0})...)
	for _, ch := range chunks {
		out = append(out, chunkBytes(ch.typ, ch.data)...)
	}
	out = append(out, chunkBytes("IEND", nil)...)
	return out
}

func textChunk(keyword, text string) pngChunk {
	data := append([]byte(keyword), 0)
	data = append(data, []byte(text)...)
	return pngChunk{typ: "tEXt", data: data}
}

func ztxtChunk(t *testing.T, keyword, text string) pngChunk {
	t.Helper()
	var buf bytes.Buffer
	zw := zlib.NewWriter(&buf)
	if _, err := zw.Write([]byte(text)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	data := append([]byte(keyword), 0, 0)
	data = append(data, buf.Bytes()...)
	return pngChunk{typ: "zTXt", data: data}
}

func itxtChunk(t *testing.T, keyword, text string, compressed bool) pngChunk {
	t.Helper()
	payload := []byte(text)
	flag := byte(0)
	if compressed {
		flag = 1
		var buf bytes.Buffer
		zw := zlib.NewWriter(&buf)
		if _, err := zw.Write([]byte(text)); err != nil {
			t.Fatal(err)
		}
		if err := zw.Close(); err != nil {
			t.Fatal(err)
		}
		payload = buf.Bytes()
	}
	data := append([]byte(keyword), 0, flag, 0)
	data = append(data, 0) // empty language tag
	data = append(data, 0) // empty translated keyword
	data = append(data, payload...)
	return pngChunk{typ: "iTXt", data: data}
}

func cardPNG(t *testing.T, keyword string, card any, useITXt, compressed bool) []byte {
	t.Helper()
	raw, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	encoded := base64.StdEncoding.EncodeToString(raw)
	if useITXt {
		return pngBytes(t, itxtChunk(t, keyword, encoded, compressed))
	}
	if compressed {
		return pngBytes(t, ztxtChunk(t, keyword, encoded))
	}
	return pngBytes(t, textChunk(keyword, encoded))
}

func v2Card() map[string]any {
	return map[string]any{
		"spec":         "chara_card_v2",
		"spec_version": "2.0",
		"name":         "Mira",
		"data": map[string]any{
			"name":                      "Mira",
			"description":               "A scout.",
			"personality":               "Steady.",
			"scenario":                  "At camp.",
			"first_mes":                 "Hello.",
			"mes_example":               "<START> example",
			"creator_notes":             "notes",
			"system_prompt":             "Stay in character.",
			"post_history_instructions": "Keep it short.",
			"alternate_greetings":       []any{"Alt one", "  ", "Alt two"},
			"group_only_greetings":      []any{"Group hi"},
			"creator":                   "Alice",
			"character_version":         "1.2",
			"tags":                      []any{"scout", " ", 5, "field"},
		},
	}
}

func parseCard(t *testing.T, raw []byte, opts sillytavern.Options) sillytavern.Parsed {
	t.Helper()
	parsed, err := sillytavern.Parse(raw, opts)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	return parsed
}

func decodeSpec(t *testing.T, raw json.RawMessage) lore.Spec {
	t.Helper()
	var spec lore.Spec
	if err := json.Unmarshal(raw, &spec); err != nil {
		t.Fatalf("decode lore spec %s: %v", string(raw), err)
	}
	if _, err := lore.NormalizeSpecJSON("test", raw); err != nil {
		t.Fatalf("lore.NormalizeSpecJSON(%s): %v", string(raw), err)
	}
	return spec
}

func hasWarning(warnings []string, sub string) bool {
	for _, warning := range warnings {
		if strings.Contains(warning, sub) {
			return true
		}
	}
	return false
}

func countWarning(warnings []string, sub string) int {
	count := 0
	for _, warning := range warnings {
		if strings.Contains(warning, sub) {
			count++
		}
	}
	return count
}

func TestParsePNGTextITXtZTXtPreference(t *testing.T) {
	v2 := v2Card()
	raw := cardPNG(t, "chara", v2, false, false)
	parsed := parseCard(t, raw, sillytavern.Options{})
	if parsed.Source.Format != "png" || parsed.Source.Spec != "v2" || parsed.Source.Kind != "character_card" {
		t.Fatalf("source = %+v", parsed.Source)
	}
	if parsed.Lorebook != nil || parsed.Universe == nil || parsed.Universe.Name != "Mira" {
		t.Fatalf("parsed = %+v", parsed)
	}

	// iTXt compressed ccv3 is preferred over tEXt chara.
	v3 := map[string]any{
		"spec": "chara_card_v3", "spec_version": "3.0",
		"data": map[string]any{
			"name": "Vesper", "description": "V3 desc",
			"creation_date": 1700000000, "assets": []any{map[string]any{"type": "icon"}},
			"extensions": map[string]any{"talkativeness": 0.5},
		},
	}
	rawBoth := pngBytes(t,
		textChunk("chara", base64.StdEncoding.EncodeToString(mustJSON(t, v2))),
		itxtChunk(t, "ccv3", base64.StdEncoding.EncodeToString(mustJSON(t, v3)), true),
	)
	parsed = parseCard(t, rawBoth, sillytavern.Options{})
	if parsed.Source.Spec != "v3" || parsed.Universe == nil || parsed.Universe.Name != "Vesper" {
		t.Fatalf("ccv3 preference parsed = %+v", parsed)
	}
	for _, want := range []string{"creation_date", "assets", "extensions"} {
		if !hasWarning(parsed.Warnings, want) {
			t.Fatalf("v3 warnings %v missing %q", parsed.Warnings, want)
		}
	}

	// zTXt chara V1.
	v1 := map[string]any{"name": "Zed", "description": "V1 ztxt"}
	rawZ := cardPNG(t, "chara", v1, false, true)
	parsed = parseCard(t, rawZ, sillytavern.Options{})
	if parsed.Source.Format != "png" || parsed.Source.Spec != "v1" || parsed.Universe.Name != "Zed" {
		t.Fatalf("ztxt parsed = %+v", parsed)
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestParsePNGMalformed(t *testing.T) {
	v2 := v2Card()
	raw := cardPNG(t, "chara", v2, false, false)

	// Put corruption in the text chunk CRC explicitly.
	textData := chunkBytes("tEXt", append([]byte("chara"), append([]byte{0}, []byte("e30=")...)...))
	badCRC := []byte("\x89PNG\r\n\x1a\n")
	badChunk := append([]byte(nil), textData...)
	badChunk[len(badChunk)-1] ^= 0xff
	badCRC = append(badCRC, badChunk...)
	badCRC = append(badCRC, chunkBytes("IEND", nil)...)

	cases := map[string][]byte{
		"bad CRC":          badCRC,
		"truncated":        raw[:len(raw)-6],
		"missing IEND":     raw[:len(raw)-12],
		"no text":          pngBytes(t),
		"no keyword":       pngBytes(t, textChunk("other", "abc")),
		"bad base64":       pngBytes(t, textChunk("chara", "!!!notbase64!!!")),
		"bad text keyword": pngBytes(t, pngChunk{typ: "tEXt", data: []byte("chara")}),
		"truncated header": append([]byte("\x89PNG\r\n\x1a\n"), 0, 0),
	}
	for name, body := range cases {
		if _, err := sillytavern.Parse(body, sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", name, err)
		}
	}
	// Oversized chunk declared length with valid signature.
	over := []byte("\x89PNG\r\n\x1a\n")
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(1<<30))
	over = append(over, lenBuf[:]...)
	over = append(over, "tEXt"...)
	if _, err := sillytavern.Parse(over, sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("oversized chunk err = %v", err)
	}
	// Trailing data after IEND.
	trailing := append(append([]byte(nil), raw...), 'x')
	if _, err := sillytavern.Parse(trailing, sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("trailing err = %v", err)
	}
	// Oversized overall input.
	huge := make([]byte, sillytavern.MaxInputBytes+1)
	copy(huge, raw)
	if _, err := sillytavern.Parse(huge, sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("oversized input err = %v", err)
	}
	// Invalid iTXt compression flag/method and corrupt zlib.
	badFlag := append([]byte("chara"), 0, 2, 0, 0, 0)
	badFlag = append(badFlag, []byte("e30=")...)
	if _, err := sillytavern.Parse(pngBytes(t, pngChunk{typ: "iTXt", data: badFlag}), sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad iTXt flag err = %v", err)
	}
	badZ := pngBytes(t, pngChunk{typ: "zTXt", data: append([]byte("chara"), 0, 0, 'b', 'a', 'd')})
	if _, err := sillytavern.Parse(badZ, sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad zTXt err = %v", err)
	}
}

func TestParseJSONV1V2V3Mapping(t *testing.T) {
	v1 := map[string]any{
		"name": "Vee", "description": "Desc", "personality": "Warm",
		"scenario": "Quest", "first_mes": "First", "alternate_greetings": []any{"Alt"},
		"group_only_greetings": []any{"Group"}, "mes_example": "Ex", "creator_notes": "Note",
		"system_prompt": "Sys", "post_history_instructions": "Post",
		"creator": "Bob", "character_version": "2.5", "tags": []any{"a", ""},
	}
	parsed := parseCard(t, mustJSON(t, v1), sillytavern.Options{})
	if parsed.Source.Format != "json" || parsed.Source.Spec != "v1" || parsed.Source.Kind != "character_card" {
		t.Fatalf("source = %+v", parsed.Source)
	}
	u := parsed.Universe
	if u.Name != "Vee" || u.CreatedBy != "Bob" || u.Version != "2.5" || len(u.Tags) != 1 || u.Tags[0] != "a" {
		t.Fatalf("universe metadata = %+v", u)
	}
	if u.Data.Note != "Note" || u.Data.Example != "Ex" {
		t.Fatalf("universe data = %+v", u.Data)
	}
	if len(u.Data.Instructions) != 2 {
		t.Fatalf("instructions = %+v", u.Data.Instructions)
	}
	character := u.Data.Instructions[0]
	if character.Name != "character" || character.Instructions != "Desc\n\nWarm" || !character.DefaultToggle || !character.Required {
		t.Fatalf("character set = %+v", character)
	}
	system := u.Data.Instructions[1]
	if system.Name != "system_prompt" || system.Instructions != "Sys" || !system.DefaultToggle || system.Required {
		t.Fatalf("system set = %+v", system)
	}
	if len(u.Data.PostInstructions) != 1 || u.Data.PostInstructions[0].Name != "post_history" ||
		u.Data.PostInstructions[0].Instructions != "Post" || !u.Data.PostInstructions[0].DefaultToggle {
		t.Fatalf("post sets = %+v", u.Data.PostInstructions)
	}
	if len(u.Data.Scenarios) != 1 {
		t.Fatalf("scenarios = %+v", u.Data.Scenarios)
	}
	sc := u.Data.Scenarios[0]
	if sc.Name != "default" || sc.Instruction != "Quest" || len(sc.Greetings) != 3 ||
		sc.Greetings[0] != "First" || sc.Greetings[1] != "Alt" || sc.Greetings[2] != "Group" {
		t.Fatalf("scenario = %+v", sc)
	}
	if !hasWarning(parsed.Warnings, "group_only_greetings") || !hasWarning(parsed.Warnings, "blank tag") {
		t.Fatalf("warnings = %v", parsed.Warnings)
	}

	// V2 data overrides top-level; missing data fields fall back to top-level.
	v2 := map[string]any{
		"spec": "chara_card_v2", "name": "TopName", "creator": "TopCreator",
		"character_version": "bad-version",
		"data": map[string]any{
			"name": "DataName", "description": "Only desc",
			"tags": []any{true, "ok"},
			"character_book": map[string]any{
				"name": "Book",
				"entries": []any{
					map[string]any{"comment": "K", "keys": []any{"kw"}, "content": "Lore text"},
				},
			},
		},
	}
	parsed = parseCard(t, mustJSON(t, v2), sillytavern.Options{})
	if parsed.Source.Spec != "v2" || parsed.Universe.Name != "DataName" || parsed.Universe.CreatedBy != "TopCreator" {
		t.Fatalf("v2 fallback = %+v", parsed)
	}
	if parsed.Universe.Version != "1.0" || !hasWarning(parsed.Warnings, "character_version") || !hasWarning(parsed.Warnings, "non-string tag") {
		t.Fatalf("v2 version/tags warnings = %v version=%q", parsed.Warnings, parsed.Universe.Version)
	}
	if parsed.Universe.Data.Instructions[0].Instructions != "Only desc" || !parsed.Universe.Data.Instructions[0].Required {
		t.Fatalf("v2 character set = %+v", parsed.Universe.Data.Instructions)
	}
	if len(parsed.Universe.Data.Lorebook) != 1 || parsed.Universe.Data.Lorebook[0].Key != "K" {
		t.Fatalf("v2 embedded lore = %+v", parsed.Universe.Data.Lorebook)
	}

	// V3 warnings and requirement for data.
	v3 := map[string]any{"spec": "chara_card_v3", "data": map[string]any{"name": "Three", "creation_date": 1, "assets": []any{1}}}
	parsed = parseCard(t, mustJSON(t, v3), sillytavern.Options{})
	if parsed.Source.Spec != "v3" || !hasWarning(parsed.Warnings, "creation_date") || !hasWarning(parsed.Warnings, "assets") {
		t.Fatalf("v3 = %+v warnings=%v", parsed, parsed.Warnings)
	}
	if _, err := sillytavern.Parse([]byte(`{"spec":"chara_card_v2","data":"nope"}`), sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("non-object data err = %v", err)
	}
	if _, err := sillytavern.Parse([]byte(`{"spec":"chara_card_v2","name":"NoData"}`), sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing data err = %v", err)
	}
}

func TestParseInvalidJSON(t *testing.T) {
	cases := [][]byte{
		nil,
		[]byte("   "),
		[]byte("not json"),
		[]byte(`[]`),
		[]byte(`{"spec":"unknown","data":{}}`),
		[]byte(`{"spec":"chara_card_v2","data":{"description":"x"}}`),
		[]byte(`{"foo":"bar"}`),
		[]byte(`{"name":"X"} trailing`),
		[]byte(`{"name":"X"`),
	}
	for _, body := range cases {
		if _, err := sillytavern.Parse(body, sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("Parse(%s) = %v, want validation", string(body), err)
		}
	}
	// Minimal V1 card with only a name is accepted.
	parsed := parseCard(t, []byte(`{"name":"Solo"}`), sillytavern.Options{})
	if parsed.Universe == nil || parsed.Universe.Name != "Solo" || parsed.Source.Spec != "v1" {
		t.Fatalf("minimal V1 = %+v", parsed)
	}
	// Name is required for cards, including V2 with fallback to top-level name.
	if _, err := sillytavern.Parse([]byte(`{"spec":"chara_card_v2","data":{"description":"x"}}`), sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing card name err = %v", err)
	}
}

func TestParseLorebookTargetHelpers(t *testing.T) {
	for raw, want := range map[string]sillytavern.LorebookTarget{
		"": "", " ": "", "embedded": sillytavern.LorebookEmbedded,
		" USER ": sillytavern.LorebookUser, "none": sillytavern.LorebookNone,
	} {
		got, err := sillytavern.ParseLorebookTarget(raw)
		if err != nil || got != want {
			t.Fatalf("ParseLorebookTarget(%q) = %q, %v; want %q", raw, got, err, want)
		}
	}
	if _, err := sillytavern.ParseLorebookTarget("bogus"); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid target err = %v", err)
	}
	if _, err := sillytavern.Parse([]byte(`{"name":"X"}`), sillytavern.Options{Lorebook: "bogus"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Parse invalid target err = %v", err)
	}
}

// Only an entry that loses its second keyword list is named.
func TestSecondKeywordListWarning(t *testing.T) {
	entry := func(name string, extra map[string]any) map[string]any {
		out := map[string]any{"comment": name, "keys": []any{"k"}, "content": "text"}
		for key, value := range extra {
			out[key] = value
		}
		return out
	}
	card := map[string]any{"name": "Mira", "character_book": map[string]any{"entries": []any{
		entry("Filtered", map[string]any{"selective": true, "secondary_keys": []any{"night"}}),
		entry("Also filtered", map[string]any{"keysecondary": []any{"rain"}}),
		entry("Empty list", map[string]any{"selective": true, "secondary_keys": []any{" "}}),
		entry("No list", map[string]any{"selective": true}),
		entry("Not selective", map[string]any{"selective": false, "secondary_keys": []any{"night"}}),
		entry("Constant", map[string]any{"constant": true, "selective": true, "secondary_keys": []any{"night"}}),
	}}}
	parsed := parseCard(t, mustJSON(t, card), sillytavern.Options{Lorebook: sillytavern.LorebookUser})
	if n := countWarning(parsed.Warnings, "second keyword list"); n != 2 ||
		!hasWarning(parsed.Warnings, `"Filtered"`) || !hasWarning(parsed.Warnings, `"Also filtered"`) {
		t.Fatalf("second list warnings = %v", parsed.Warnings)
	}
	if hasWarning(parsed.Warnings, "selective ignored") {
		t.Fatalf("selective alone loses nothing: %v", parsed.Warnings)
	}
}

func TestLoreEntryMapping(t *testing.T) {
	card := map[string]any{
		"name": "Mira",
		"character_book": map[string]any{
			"name": "Mira Lore",
			"entries": []any{
				map[string]any{
					"comment": "Late", "keys": []any{"late", "  "}, "content": "Late content",
					"insertion_order": 20, "enabled": true,
				},
				map[string]any{
					"comment": "Early", "keys": []any{"early"}, "content": "Early content",
					"insertion_order": 10, "disable": true,
					"ignoreBudget": true, "probability": 150,
					"secondary_keys": []any{"sec"}, "selective": true,
					"position": "after_char", "case_sensitive": true, "matchWholeWords": true,
					"use_regex": true, "exclude_recursion": true, "sticky": 5,
					"group": "G", "group_weight": 50, "vectorized": true,
				},
				map[string]any{
					"comment": "Const", "keys": []any{"drop"}, "content": "Constant content",
					"constant": true, "probability": 50, "useProbability": false,
				},
				map[string]any{"comment": "Blank", "keys": []any{"k"}, "content": "   "},
				map[string]any{"comment": "NoKeys", "content": "no key content"},
				map[string]any{"comment": "Late", "keys": []any{"dup"}, "content": "Duplicate label",
					"priority": 5,
				},
				map[string]any{
					"id": 7, "keys": []any{"idkey"}, "content": "ID label content",
				},
			},
		},
	}
	parsed := parseCard(t, mustJSON(t, card), sillytavern.Options{Lorebook: sillytavern.LorebookUser})
	if parsed.Lorebook == nil {
		t.Fatal("expected user lorebook")
	}
	if parsed.Lorebook.Name != "Mira Lore" {
		t.Fatalf("lorebook name = %q", parsed.Lorebook.Name)
	}
	// 5 entries survive: Const(index 2), Late duplicate(priority 5),
	// ID 7(index 6), Early(insertion_order 10), Late(insertion_order 20).
	entries := parsed.Lorebook.Entries
	wantKeys := []string{"Const", "Late (2)", "7", "Early", "Late"}
	if len(entries) != len(wantKeys) {
		t.Fatalf("entries = %d: %+v", len(entries), entries)
	}
	for i, entry := range entries {
		if entry.Key != wantKeys[i] {
			t.Fatalf("entry[%d].Key = %q, want %q; all=%+v", i, entry.Key, wantKeys[i], entries)
		}
		if entry.Position == nil || *entry.Position != i {
			t.Fatalf("entry[%d].Position = %v, want %d", i, entry.Position, i)
		}
		spec := decodeSpec(t, entry.Spec)
		if spec.Description == "" {
			t.Fatalf("entry[%d] blank description", i)
		}
	}
	// Early spec assertions (index 3).
	early := decodeSpec(t, entries[3].Spec)
	if early.Enabled == nil || *early.Enabled || early.IgnoreBudget == nil || !*early.IgnoreBudget {
		t.Fatalf("early enabled/ignoreBudget = %+v", early)
	}
	if early.Probability != nil {
		t.Fatalf("early probability = %v, want omitted at 100", *early.Probability)
	}
	if early.Match == nil || early.Match.Keyword == nil || len(early.Match.Keyword.List) != 1 || early.Match.Keyword.List[0] != "early" {
		t.Fatalf("early keys = %+v", early.Match)
	}
	late := decodeSpec(t, entries[1].Spec)
	if late.Match == nil || len(late.Match.Keyword.List) != 1 || late.Match.Keyword.List[0] != "dup" {
		t.Fatalf("late keys = %+v", late.Match)
	}
	constant := decodeSpec(t, entries[0].Spec)
	if constant.Match != nil {
		t.Fatalf("constant match = %+v, want nil", constant.Match)
	}
	if constant.Probability != nil {
		t.Fatalf("constant probability = %v, want nil (useProbability false)", *constant.Probability)
	}
	if !hasWarning(parsed.Warnings, "duplicate lore entry key") ||
		!hasWarning(parsed.Warnings, "blank content") ||
		!hasWarning(parsed.Warnings, "no keys") ||
		!hasWarning(parsed.Warnings, "constant lore entry keys ignored") ||
		!hasWarning(parsed.Warnings, `lore entry "Early": its second keyword list`) ||
		!hasWarning(parsed.Warnings, "probability clamped") {
		t.Fatalf("warnings missing expected: %v", parsed.Warnings)
	}
	for _, knob := range []string{"position", "case_sensitive", "matchWholeWords", "use_regex", "exclude_recursion", "sticky", "group", "group_weight", "vectorized"} {
		if !hasWarning(parsed.Warnings, knob) {
			t.Fatalf("warnings missing knob %q: %v", knob, parsed.Warnings)
		}
	}
	if countWarning(parsed.Warnings, `ignored lore entry field`) == 0 {
		t.Fatalf("no ignored field warnings: %v", parsed.Warnings)
	}
}

func TestLoreProbabilityImportsAsGate(t *testing.T) {
	entry := func(name string, constant bool, probability int) map[string]any {
		return map[string]any{
			"comment": name, "keys": []any{"gate"}, "content": name + " text",
			"constant": constant, "probability": probability, "useProbability": true, "sticky": 2, "cooldown": 3,
		}
	}
	parsed := parseCard(t, mustJSON(t, map[string]any{
		"name": "Odds",
		"character_book": map[string]any{"entries": []any{
			entry("full", false, 100), entry("half", false, 50), entry("never", false, 0),
			entry("always", true, 100), entry("chance", true, 50),
		}},
	}), sillytavern.Options{})
	specs := map[string]lore.Spec{}
	for _, e := range parsed.Universe.Data.Lorebook {
		specs[e.Key] = decodeSpec(t, e.Spec)
	}
	for _, name := range []string{"full", "never", "always"} {
		if specs[name].Probability != nil {
			t.Fatalf("%s probability = %v, want omitted", name, *specs[name].Probability)
		}
	}
	if never := specs["never"]; never.Enabled == nil || *never.Enabled {
		t.Fatalf("probability 0 entry stays enabled: %+v", never)
	}
	for _, name := range []string{"half", "chance"} {
		spec := specs[name]
		if spec.Probability == nil || *spec.Probability != 50 || spec.ProbabilityGate == nil || !*spec.ProbabilityGate ||
			(spec.Match == nil) != (name == "chance") {
			t.Fatalf("%s entry = %+v, want a 50%% gate", name, spec)
		}
	}
	if half := specs["half"]; half.Sticky == nil || *half.Sticky != 1 {
		t.Fatalf("sticky of 2 messages = %v, want 1 turn", half.Sticky)
	}
	if hasWarning(parsed.Warnings, `"half": sticky`) || !hasWarning(parsed.Warnings, `"full": sticky`) {
		t.Fatalf("only the entry without a chance ignores them: %v", parsed.Warnings)
	}
	if full := specs["full"]; full.Cooldown == nil || *full.Cooldown != 2 {
		t.Fatalf("cooldown of 3 messages = %v, want 2 turns", full.Cooldown)
	}
	if !hasWarning(parsed.Warnings, "probability 0 never triggers") {
		t.Fatalf("warnings = %v", parsed.Warnings)
	}
	// The imported keyword entry stays silent without its keyword.
	normalized, err := lore.Normalize("full", specs["full"])
	if err != nil {
		t.Fatal(err)
	}
	for text, want := range map[string]int{"a quiet road": 0, "the gate opens": 1} {
		ctx := lore.Context{Chat: []lore.Turn{{Text: text, Role: "user", Tokens: 5}}}
		if got := len(lore.Evaluate([]lore.Entry{normalized}, ctx, func() float64 { return 0 })); got != want {
			t.Fatalf("matches on %q = %d, want %d", text, got, want)
		}
	}
}

func TestMacroMapping(t *testing.T) {
	card := mustJSON(t, map[string]any{
		"name": "Mira", "description": "{{Char}} knows {{USER}}. {{random:a,b}}",
		"system_prompt": "{{original}}\nPlay {{char}}.",
		"scenario":      "{{char}} waits.", "mes_example": "{{char}}: hi",
		"first_mes": "{{char}} greets {{user}}.", "alternate_greetings": []any{"{{CHAR}} nods."},
		"character_book": map[string]any{"entries": []any{
			map[string]any{"comment": "e", "keys": []any{"{{char}}", "{{user}}", "gate"}, "content": "{{char}} text"},
		}},
	})
	parsed := parseCard(t, card, sillytavern.Options{})
	data := parsed.Universe.Data
	if got := data.Instructions[0].Instructions; got != "{{self}} knows {{user}}. {{random:a,b}}" {
		t.Fatalf("character = %q", got)
	}
	if got := data.Instructions[1].Instructions; got != "Play {{self}}." {
		t.Fatalf("system prompt = %q", got)
	}
	if data.Example != "{{self}}: hi" || data.Scenarios[0].Instruction != "{{self}} waits." {
		t.Fatalf("example=%q scenario=%q", data.Example, data.Scenarios[0].Instruction)
	}
	if g := data.Scenarios[0].Greetings; g[0] != "{{universe}} greets {{user}}." || g[1] != "{{universe}} nods." {
		t.Fatalf("greetings = %q", g)
	}
	spec := decodeSpec(t, data.Lorebook[0].Spec)
	if spec.Description != "{{self}} text" || strings.Join(spec.Match.Keyword.List, "|") != "{{self}}|gate" {
		t.Fatalf("embedded lore = %+v %v", spec, spec.Match.Keyword)
	}
	for _, want := range []string{"macro {{random}} is not supported", "{{original}} removed", "keywords cannot expand"} {
		if !hasWarning(parsed.Warnings, want) {
			t.Fatalf("missing warning %q in %v", want, parsed.Warnings)
		}
	}

	// A user lorebook has no owning card: text uses the active universe and
	// keywords the card's name.
	parsed = parseCard(t, card, sillytavern.Options{Lorebook: sillytavern.LorebookUser})
	spec = decodeSpec(t, parsed.Lorebook.Entries[0].Spec)
	if spec.Description != "{{universe}} text" || strings.Join(spec.Match.Keyword.List, "|") != "Mira|gate" {
		t.Fatalf("user lore = %+v %v", spec, spec.Match.Keyword)
	}
}

func TestLegacyMacrosExampleAndCharacterNote(t *testing.T) {
	parsed := parseCard(t, mustJSON(t, map[string]any{
		"name": "Mira", "description": "<BOT> guides <USER>.", "first_mes": "Hi <user>.",
		"mes_example": "<START>\n{{user}}: a\n{{char}}: b\n<start>\n<USER>: c",
		"extensions": map[string]any{
			"depth_prompt": map[string]any{"prompt": "{{char}} stays calm.", "depth": 4, "role": "system"},
			"fav":          true,
		},
	}), sillytavern.Options{})
	data := parsed.Universe.Data
	if got := data.Instructions[0].Instructions; got != "{{self}} guides {{user}}." {
		t.Fatalf("description = %q", got)
	}
	if got := data.Scenarios[0].Greetings[0]; got != "Hi {{user}}." {
		t.Fatalf("greeting = %q", got)
	}
	if want := "{{user}}: a\n{{self}}: b\n\n---\n\n{{user}}: c"; data.Example != want {
		t.Fatalf("example = %q, want %q", data.Example, want)
	}
	note := data.PostInstructions[len(data.PostInstructions)-1]
	if note.Name != "character_note" || note.Instructions != "{{self}} stays calm." || !note.DefaultToggle {
		t.Fatalf("character note = %+v", note)
	}
	if !hasWarning(parsed.Warnings, "extensions other than depth_prompt not mapped") {
		t.Fatalf("warnings = %v", parsed.Warnings)
	}
}

func TestLoreKnobWarningsDedupe(t *testing.T) {
	card := map[string]any{
		"name": "Dedupe",
		"character_book": map[string]any{
			"entries": []any{
				map[string]any{"keys": []any{"a"}, "content": "one", "position": 1, "case_sensitive": true},
				map[string]any{"keys": []any{"b"}, "content": "two", "position": 2, "case_sensitive": true},
			},
		},
	}
	parsed := parseCard(t, mustJSON(t, card), sillytavern.Options{})
	if countWarning(parsed.Warnings, `ignored lore entry field "position"`) != 1 ||
		countWarning(parsed.Warnings, `ignored lore entry field "case_sensitive"`) != 1 {
		t.Fatalf("warnings not deduped: %v", parsed.Warnings)
	}
	if len(parsed.Universe.Data.Lorebook) != 2 {
		t.Fatalf("embedded entries = %+v", parsed.Universe.Data.Lorebook)
	}
}

type mappedEntryView struct {
	Key  string
	Pos  int
	Spec lore.Spec
}

func decodeMappedEntries(t *testing.T, entries []lorebook.EntryInput) []mappedEntryView {
	t.Helper()
	out := make([]mappedEntryView, len(entries))
	for i, entry := range entries {
		pos := 0
		if entry.Position != nil {
			pos = *entry.Position
		}
		out[i] = mappedEntryView{Key: entry.Key, Pos: pos, Spec: decodeSpec(t, entry.Spec)}
	}
	return out
}

func TestWorldInfoMappingShapesAndNames(t *testing.T) {
	world := map[string]any{
		"entries": map[string]any{
			"10": map[string]any{
				"comment": "Second", "key": []any{"beta"}, "content": "Second content",
				"order": 200, "disable": true, "ignore_budget": true,
			},
			"2": map[string]any{
				"comment": "First", "key": []any{"alpha"}, "content": "First content",
				"order": 100, "enabled": true,
			},
			"3": map[string]any{
				"key": []any{"gamma"}, "content": "Map key label", "order": 150,
			},
		},
	}
	parsed := parseCard(t, mustJSON(t, world), sillytavern.Options{NameHint: "  Hinted  "})
	if parsed.Source.Spec != "world_info" || parsed.Source.Kind != "world_info" || parsed.Source.Format != "json" {
		t.Fatalf("source = %+v", parsed.Source)
	}
	if parsed.Universe != nil || parsed.Lorebook == nil || parsed.Lorebook.Name != "Hinted" {
		t.Fatalf("parsed = %+v", parsed)
	}
	views := decodeMappedEntries(t, parsed.Lorebook.Entries)
	if len(views) != 3 {
		t.Fatalf("entries = %+v", views)
	}
	if views[0].Key != "First" || views[1].Key != "3" || views[2].Key != "Second" {
		t.Fatalf("order/keys = %+v", views)
	}
	for i, view := range views {
		if view.Pos != i {
			t.Fatalf("view[%d] pos = %d", i, view.Pos)
		}
	}
	if views[2].Spec.Enabled == nil || *views[2].Spec.Enabled {
		t.Fatalf("disable mapping = %+v", views[2].Spec)
	}
	if views[2].Spec.IgnoreBudget == nil || !*views[2].Spec.IgnoreBudget {
		t.Fatalf("ignore_budget mapping = %+v", views[2].Spec)
	}

	// Name precedence: top-level name > originalData.name > query > fallback.
	withOriginal := map[string]any{
		"originalData": map[string]any{
			"name": "Original Name",
			"entries": []any{
				map[string]any{"name": "EntryName", "keys": []any{"x"}, "content": "body"},
			},
		},
	}
	parsed = parseCard(t, mustJSON(t, withOriginal), sillytavern.Options{NameHint: "Hint"})
	if parsed.Lorebook == nil || parsed.Lorebook.Name != "Original Name" {
		t.Fatalf("originalData name = %+v", parsed.Lorebook)
	}
	if len(parsed.Lorebook.Entries) != 1 || parsed.Lorebook.Entries[0].Key != "EntryName" {
		t.Fatalf("originalData entries = %+v", parsed.Lorebook.Entries)
	}
	parsed = parseCard(t, mustJSON(t, map[string]any{
		"name": "Top", "originalData": map[string]any{"name": "Orig", "entries": []any{}},
		"entries": []any{map[string]any{"keys": []any{"x"}, "content": "body"}},
	}), sillytavern.Options{NameHint: "Hint"})
	if parsed.Lorebook == nil || parsed.Lorebook.Name != "Top" {
		t.Fatalf("top-level name = %+v", parsed.Lorebook)
	}
	parsed = parseCard(t, mustJSON(t, map[string]any{
		"entries": []any{map[string]any{"keys": []any{"x"}, "content": "body"}},
	}), sillytavern.Options{})
	if parsed.Lorebook == nil || parsed.Lorebook.Name != "Imported Lorebook" {
		t.Fatalf("fallback name = %+v", parsed.Lorebook)
	}
	// World-info is always a user lorebook even when embedded is requested.
	for _, target := range []sillytavern.LorebookTarget{sillytavern.LorebookEmbedded, sillytavern.LorebookNone} {
		parsed = parseCard(t, mustJSON(t, world), sillytavern.Options{Lorebook: target, NameHint: "W"})
		if parsed.Lorebook == nil || parsed.Universe != nil {
			t.Fatalf("world-info target %q parsed = %+v", target, parsed)
		}
	}
	// Array entries with name field.
	arrayForm := map[string]any{
		"name": "Arr",
		"entries": []any{
			map[string]any{"comment": "A", "keys": []any{"k"}, "content": "C", "insertion_order": 0},
			map[string]any{"comment": "B", "keys": []any{"k2"}, "content": "C2", "insertion_order": 0},
		},
	}
	parsed = parseCard(t, mustJSON(t, arrayForm), sillytavern.Options{})
	if parsed.Lorebook == nil || parsed.Lorebook.Name != "Arr" || len(parsed.Lorebook.Entries) != 2 {
		t.Fatalf("array form = %+v", parsed.Lorebook)
	}
}

func TestLorebookTargetsAndEmptyLore(t *testing.T) {
	card := map[string]any{
		"name": "Mira",
		"character_book": map[string]any{
			"entries": []any{
				map[string]any{"keys": []any{"k"}, "content": "Entry body", "comment": "Label"},
			},
		},
	}
	parsed := parseCard(t, mustJSON(t, card), sillytavern.Options{})
	if parsed.Lorebook != nil || len(parsed.Universe.Data.Lorebook) != 1 || parsed.Universe.Data.Lorebook[0].Key != "Label" {
		t.Fatalf("embedded default = %+v", parsed)
	}
	parsed = parseCard(t, mustJSON(t, card), sillytavern.Options{Lorebook: sillytavern.LorebookUser})
	if parsed.Lorebook == nil || parsed.Lorebook.Name != "Mira Lorebook" || len(parsed.Universe.Data.Lorebook) != 0 {
		t.Fatalf("user target = %+v", parsed)
	}
	parsed = parseCard(t, mustJSON(t, card), sillytavern.Options{Lorebook: sillytavern.LorebookNone})
	if parsed.Lorebook != nil || len(parsed.Universe.Data.Lorebook) != 0 || !hasWarning(parsed.Warnings, "none") {
		t.Fatalf("none target = %+v warnings=%v", parsed, parsed.Warnings)
	}
	// Custom book name.
	custom := map[string]any{
		"name": "Mira",
		"character_book": map[string]any{
			"name":    "Custom Book",
			"entries": []any{map[string]any{"keys": []any{"k"}, "content": "body"}},
		},
	}
	parsed = parseCard(t, mustJSON(t, custom), sillytavern.Options{Lorebook: sillytavern.LorebookUser})
	if parsed.Lorebook == nil || parsed.Lorebook.Name != "Custom Book" {
		t.Fatalf("custom book name = %+v", parsed.Lorebook)
	}
	// Empty and all-skipped lore yields no entries plus warning.
	for _, book := range []map[string]any{
		{"entries": []any{}},
		{"entries": []any{map[string]any{"keys": []any{"k"}, "content": "  "}}},
		{"entries": []any{map[string]any{"content": "no keys"}}},
	} {
		cardEmpty := map[string]any{"name": "Empty", "character_book": book}
		parsed = parseCard(t, mustJSON(t, cardEmpty), sillytavern.Options{})
		if parsed.Lorebook != nil || len(parsed.Universe.Data.Lorebook) != 0 || !hasWarning(parsed.Warnings, "no importable entries") {
			t.Fatalf("empty lore = %+v warnings=%v", parsed, parsed.Warnings)
		}
	}
	emptyWorld := map[string]any{"name": "EmptyWorld", "entries": map[string]any{}}
	parsed = parseCard(t, mustJSON(t, emptyWorld), sillytavern.Options{})
	if parsed.Lorebook != nil || !hasWarning(parsed.Warnings, "no importable entries") {
		t.Fatalf("empty world = %+v warnings=%v", parsed, parsed.Warnings)
	}
}

func TestLoreEntryUnrepresentableExtensionsAndKeyAliases(t *testing.T) {
	card := map[string]any{
		"name": "Ext",
		"character_book": map[string]any{
			"entries": []any{
				map[string]any{
					"name":    "ExtEntry",
					"key":     "single-key",
					"content": "content",
					"extensions": map[string]any{
						"position": 4, "case_sensitive": true, "use_regex": true,
						"match_whole_words": true, "prevent_recursion": true,
						"delay_until_recursion": true, "cooldown": 2, "delay": 1,
						"group_override": true, "useGroupScoring": true,
						"probability": 120, "useProbability": true,
						"ignoreBudget": true,
					},
				},
			},
		},
	}
	parsed := parseCard(t, mustJSON(t, card), sillytavern.Options{})
	if len(parsed.Universe.Data.Lorebook) != 1 {
		t.Fatalf("entries = %+v", parsed.Universe.Data.Lorebook)
	}
	spec := decodeSpec(t, parsed.Universe.Data.Lorebook[0].Spec)
	if spec.Match == nil || len(spec.Match.Keyword.List) != 1 || spec.Match.Keyword.List[0] != "single-key" {
		t.Fatalf("keys = %+v", spec.Match)
	}
	if spec.Probability != nil {
		t.Fatalf("probability = %v, want omitted at 100", *spec.Probability)
	}
	if spec.IgnoreBudget == nil || !*spec.IgnoreBudget {
		t.Fatalf("ignore budget = %+v", spec.IgnoreBudget)
	}
	if !hasWarning(parsed.Warnings, `"ExtEntry": sticky and cooldown are kept but not used`) {
		t.Fatalf("no word about the unused cooldown: %v", parsed.Warnings)
	}
	if spec.Cooldown == nil || *spec.Cooldown != 1 {
		t.Fatalf("cooldown of 2 messages = %v, want 1 turn", spec.Cooldown)
	}
	for _, knob := range []string{"position", "case_sensitive", "use_regex", "matchWholeWords", "prevent_recursion", "delay_until_recursion", "delay", "group_override", "use_group_scoring"} {
		if !hasWarning(parsed.Warnings, knob) {
			t.Fatalf("extensions warning missing %q: %v", knob, parsed.Warnings)
		}
	}
}

func TestParsePNGEmbeddedWorldInfoAndCompressedTooLarge(t *testing.T) {
	// PNG containing a world-info object still reports png format.
	world := map[string]any{"name": "W", "entries": []any{map[string]any{"keys": []any{"k"}, "content": "c"}}}
	parsed := parseCard(t, cardPNG(t, "chara", world, false, false), sillytavern.Options{})
	if parsed.Source.Format != "png" || parsed.Source.Kind != "world_info" || parsed.Lorebook == nil {
		t.Fatalf("png world info = %+v", parsed)
	}
	// A compressed text chunk exceeding MaxInputBytes after inflation is rejected.
	var buf bytes.Buffer
	zw := zlib.NewWriter(&buf)
	_, _ = zw.Write(bytes.Repeat([]byte("a"), sillytavern.MaxInputBytes+1))
	_ = zw.Close()
	data := append([]byte("chara"), 0, 0)
	data = append(data, buf.Bytes()...)
	raw := pngBytes(t, pngChunk{typ: "zTXt", data: data})
	if _, err := sillytavern.Parse(raw, sillytavern.Options{}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("oversize inflated text err = %v", err)
	}
}

func TestRegexLoreKeysAreSkipped(t *testing.T) {
	t.Parallel()
	raw := []byte(`{"name":"W","entries":[
		{"comment":"Only","key":["/dragons?/i"],"content":"a"},
		{"comment":"Mixed","key":["/wyrm/","drake"],"content":"b"}]}`)
	parsed, err := sillytavern.Parse(raw, sillytavern.Options{})
	if err != nil {
		t.Fatal(err)
	}
	entries := parsed.Lorebook.Entries
	only, mixed := string(entries[0].Spec), string(entries[1].Spec)
	if !strings.Contains(only, `"enabled":false`) || strings.Contains(only, "dragons") {
		t.Fatalf("regex-only spec = %s", only)
	}
	if strings.Contains(mixed, "wyrm") || !strings.Contains(mixed, "drake") || strings.Contains(mixed, `"enabled":false`) {
		t.Fatalf("mixed spec = %s", mixed)
	}
	if !strings.Contains(strings.Join(parsed.Warnings, "\n"), "regex key") {
		t.Fatalf("warnings = %v", parsed.Warnings)
	}
}
