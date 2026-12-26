package extensions_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/storage"
)

func mustDefinition(t *testing.T, raw string) extensions.Definition {
	t.Helper()
	def, err := extensions.ValidateDefinition(json.RawMessage(raw))
	if err != nil {
		t.Fatalf("ValidateDefinition: %v", err)
	}
	return def
}

func TestDefaultCapsAndDefinitionEnvelope(t *testing.T) {
	caps := extensions.DefaultCaps()
	if caps.RowBytes != 65536 || caps.ExtRows != 512 || caps.ExtBytes != 1048576 ||
		caps.ChatRows != 4096 || caps.ChatBytes != 4194304 {
		t.Fatalf("default caps = %+v", caps)
	}

	raw := `{
		"ext_uid": "demo.stats",
		"name": "Demo Stats",
		"title": "Demo Title",
		"description": "Tracked party stats",
		"namespaces": [
			{
				"name": "stats",
				"label": "Stats",
				"description": "Current party stats",
				"section": "party",
				"fields": [
					{"name": "hp", "type": "number", "label": "HP", "description": "Hit points", "default": 10},
					{"name": "mood", "type": "string"}
				],
				"schema": {
					"type": "object",
					"properties": {
						"hp": {"type": "number", "minimum": 0},
						"mood": {"type": "string", "enum": ["calm", "angry"]}
					},
					"required": ["hp"],
					"additionalProperties": false
				}
			}
		],
		"displays": [
			{"name": "people", "data": "stats", "label": "People", "show": false, "view": "cards", "fields": ["hp", "mood"],
				"actions": [{"label": "Rest", "text": "{entry} rests."}]},
			{"name": "short", "data": "stats"}
		],
		"commands": [{"name": "hp", "target": "stats", "description": "Store", "args_schema": {"type": "object"}}],
		"init": {"stats": {"hero": {"hp": 10, "mood": "calm"}}},
		"surfaces": ["universe", "user"],
		"prompt": {"enabled": false, "order": 10}
	}`
	def := mustDefinition(t, raw)
	if def.ExtUID != "demo.stats" || def.Name != "Demo Stats" || def.Title != "Demo Title" ||
		def.Enabled || def.Prompt.Enabled == nil || *def.Prompt.Enabled ||
		def.Prompt.Order != 10 {
		t.Fatalf("definition = %+v", def)
	}
	if len(def.Namespaces) != 1 || def.Namespaces[0].Name != "stats" || def.Namespaces[0].Label != "Stats" ||
		len(def.Namespaces[0].Fields) != 2 || len(def.Displays) == 0 {
		t.Fatalf("namespaces = %+v", def.Namespaces)
	}
	if got := def.Surfaces; len(got) != 2 || got[0] != promptscope.User || got[1] != promptscope.Universe {
		t.Fatalf("surfaces = %v", got)
	}
	if got := string(def.Init["stats"]["hero"]); got != `{"hp":10,"mood":"calm"}` {
		t.Fatalf("canonical init = %q", got)
	}
	if len(def.Raw) == 0 || len(def.Commands) != 1 || def.Commands[0].Target != "stats" {
		t.Fatalf("def raw/commands = %+v", def.Commands)
	}
	if def.Prompt.Enabled == nil || *def.Prompt.Enabled {
		t.Fatalf("prompt enabled pointer = %v", def.Prompt.Enabled)
	}

	// Default enabled/surfaces when prompt/surfaces are absent.
	plain := mustDefinition(t, `{"ext_uid":"plain"}`)
	if !plain.Enabled || len(plain.Surfaces) != 3 || !plain.Surfaces.Includes(promptscope.User) ||
		!plain.Surfaces.Includes(promptscope.Party) || !plain.Surfaces.Includes(promptscope.Universe) {
		t.Fatalf("plain definition defaults = %+v", plain)
	}
}

func TestDefinitionValidationRejectsInvalidShapes(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{"missing uid", `{}`},
		{"bad uid", `{"ext_uid":"bad uid"}`},
		{"uid too long", `{"ext_uid":"` + strings.Repeat("a", 65) + `"}`},
		{"unknown top field", `{"ext_uid":"ok","extra":1}`},
		{"namespace bad name", `{"ext_uid":"ok","namespaces":[{"name":"Stats"}]}`},
		{"duplicate namespace", `{"ext_uid":"ok","namespaces":[{"name":"stats"},{"name":"stats"}]}`},
		{"namespace unknown field", `{"ext_uid":"ok","namespaces":[{"name":"stats","bogus":1}]}`},
		{"field missing name", `{"ext_uid":"ok","namespaces":[{"name":"stats","fields":[{"type":"string"}]}]}`},
		{"duplicate field", `{"ext_uid":"ok","namespaces":[{"name":"stats","fields":[{"name":"hp"},{"name":"hp"}]}]}`},
		{"bad field type", `{"ext_uid":"ok","namespaces":[{"name":"stats","fields":[{"name":"hp","type":"date"}]}]}`},
		{"displays not a list", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":{}}`},
		{"display on a namespace", `{"ext_uid":"ok","namespaces":[{"name":"stats","display":{}}]}`},
		{"display without name", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"data":"stats"}]}`},
		{"display names twice", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats"},{"name":"a","data":"stats"}]}`},
		{"display of unknown data", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"bag"}]}`},
		{"display show not a switch", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats","show":"yes"}]}`},
		{"display unknown field", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats","fields":["hp"]}]}`},
		{"schema unknown keyword", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"type":"object","pattern":"x"}}]}`},
		{"schema bad type", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"type":"date"}}]}`},
		{"schema empty type array", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"type":[]}}]}`},
		{"schema bad required", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"required":[1]}}]}`},
		{"schema duplicate required", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"required":["a","a"]}}]}`},
		{"schema bad minLength", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"minLength":-1}}]}`},
		{"schema bad minimum", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"minimum":"low"}}]}`},
		{"command missing name", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"commands":[{"target":"stats"}]}`},
		{"command blank name", `{"ext_uid":"ok","commands":[{"name":"  "}]}`},
		{"command unknown target", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"commands":[{"name":"hp","target":"missing"}]}`},
		{"command args_schema not object", `{"ext_uid":"ok","commands":[{"name":"hp","args_schema":[]}]}`},
		{"command args_schema keyword", `{"ext_uid":"ok","commands":[{"name":"hp","args_schema":{"pattern":"x"}}]}`},
		{"command reserved name", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"commands":[{"name":"IMG","target":"stats"}]}`},
		{"command unusable name", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"commands":[{"name":"set hp","target":"stats"}]}`},
		{"command duplicate name", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"commands":[{"name":"hp","target":"stats"},{"name":"HP","target":"stats"}]}`},
		{"init unknown namespace", `{"ext_uid":"ok","init":{"stats":{}}}`},
		{"init empty entry", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"init":{"stats":{" ":1}}}`},
		{"init duplicate trimmed entry", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"init":{"stats":{"hero":1," hero ":2}}}`},
		{"init schema invalid", `{"ext_uid":"ok","namespaces":[{"name":"stats","schema":{"type":"object","required":["hp"],"properties":{"hp":{"type":"number"}}}}],"init":{"stats":{"hero":{}}}}`},
		{"surfaces unknown", `{"ext_uid":"ok","surfaces":["nope"]}`},
		{"prompt unknown field", `{"ext_uid":"ok","prompt":{"enabled":true,"extra":1}}`},
		{"prompt removed section", `{"ext_uid":"ok","prompt":{"section":"volatile_tail"}}`},
		{"prompt enabled wrong", `{"ext_uid":"ok","prompt":{"enabled":"yes"}}`},
		{"prompt order wrong", `{"ext_uid":"ok","prompt":{"order":1.5}}`},
		{"display unknown key", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats","html":"<b>"}]}`},
		{"display unknown view", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats","view":"script"}]}`},
		{"bound on a text", `{"ext_uid":"ok","namespaces":[{"name":"stats","fields":[{"name":"mood","type":"string","max":5}]}]}`},
		{"bound names no field", `{"ext_uid":"ok","namespaces":[{"name":"stats","fields":[{"name":"hp","max":"top"}]}]}`},
		{"bound names itself", `{"ext_uid":"ok","namespaces":[{"name":"stats","fields":[{"name":"hp","max":"hp"}]}]}`},
		{"bound of another kind", `{"ext_uid":"ok","namespaces":[{"name":"stats","fields":[{"name":"hp","min":true}]}]}`},
		{"action without text", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats","actions":[{"label":"Go"}]}]}`},
		{"action label too long", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats","actions":[{"label":"` + strings.Repeat("x", 41) + `","text":"a"}]}]}`},
		{"too many actions", `{"ext_uid":"ok","namespaces":[{"name":"stats"}],"displays":[{"name":"a","data":"stats","actions":[` + strings.Repeat(`{"label":"a","text":"b"},`, 6) + `{"label":"a","text":"b"}]}]}`},
		{"non-object top", `[]`},
	}
	for _, tc := range cases {
		if _, err := extensions.ValidateDefinition(json.RawMessage(tc.raw)); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%s = %v; want validation", tc.name, err)
		}
	}

	// Duplicate ext_uid across definitions rejects.
	if _, err := extensions.ValidateDefinitions([]json.RawMessage{
		json.RawMessage(`{"ext_uid":"dup"}`),
		json.RawMessage(`{"ext_uid":"dup"}`),
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate ext_uid definitions = %v; want validation", err)
	}

	// Init row bytes cap rejects with extension_too_large.
	huge := `{"ext_uid":"huge","namespaces":[{"name":"stats"}],"init":{"stats":{"x":"` +
		strings.Repeat("a", extensions.DefaultCaps().RowBytes) + `"}}}`
	if _, err := extensions.ValidateDefinition(json.RawMessage(huge)); !apperr.Is(err, apperr.CodeExtensionTooLarge) {
		t.Fatalf("huge init = %v; want extension_too_large", err)
	}
}

func TestCapAwareDefinitionValidationAndSharedCaps(t *testing.T) {
	ctx := context.Background()
	caps := extensions.Caps{RowBytes: 10, ExtRows: 2, ExtBytes: 100, ChatRows: 10, ChatBytes: 1000}
	small := json.RawMessage(`{"ext_uid":"small","namespaces":[{"name":"stats"}],"init":{"stats":{"a":"1234"}}}`)
	huge := json.RawMessage(`{"ext_uid":"huge","namespaces":[{"name":"stats"}],"init":{"stats":{"a":"` + strings.Repeat("a", 10) + `"}}}`)

	// Explicit caps reject an oversized init row while DefaultCaps accepts it.
	if _, err := extensions.ValidateDefinitionWithCaps(huge, caps); !apperr.Is(err, apperr.CodeExtensionTooLarge) {
		t.Fatalf("ValidateDefinitionWithCaps(huge) = %v; want extension_too_large", err)
	}
	assertTooLarge(t, func() error {
		_, err := extensions.ValidateDefinitionWithCaps(huge, caps)
		return err
	}(), "row_bytes", 10)
	if _, err := extensions.ValidateDefinition(huge); err != nil {
		t.Fatalf("ValidateDefinition(huge default caps) = %v; want nil", err)
	}
	if _, err := extensions.ValidateDefinitionWithCaps(small, caps); err != nil {
		t.Fatalf("ValidateDefinitionWithCaps(small) = %v", err)
	}

	// Manager validation methods honor SetCaps instead of DefaultCaps.
	mgr := extensions.NewManager(nil)
	mgr.SetCaps(caps)
	if _, err := mgr.ValidateDefinition(huge); !apperr.Is(err, apperr.CodeExtensionTooLarge) {
		t.Fatalf("manager.ValidateDefinition(huge) = %v; want extension_too_large", err)
	}
	kept := mgr.ValidDefinitions([]json.RawMessage{huge, small})
	if len(kept) != 1 || kept[0].ExtUID != "small" {
		t.Fatalf("manager.ValidDefinitions over-cap = %+v; want only small", kept)
	}

	// Chat-wide init caps apply to manager.ValidateDefinitions.
	mgr.SetCaps(extensions.Caps{ChatRows: 1, ChatBytes: 1000})
	twoDefs := []json.RawMessage{
		json.RawMessage(`{"ext_uid":"a","namespaces":[{"name":"ns"}],"init":{"ns":{"x":1}}}`),
		json.RawMessage(`{"ext_uid":"b","namespaces":[{"name":"ns"}],"init":{"ns":{"x":1}}}`),
	}
	_, err := mgr.ValidateDefinitions(twoDefs)
	assertTooLarge(t, err, "chat_rows", 1)
	if defs := mgr.ValidDefinitions(twoDefs); len(defs) != 2 {
		t.Fatalf("manager.ValidDefinitions per-definition valid = %d defs; want 2", len(defs))
	}

	// InitTx uses the same manager caps arithmetic as validation and Set.
	db := openChatDB(t)
	initMgr := extensions.NewManager(nil)
	defs := parseDefs(t, `{"ext_uid":"a","namespaces":[{"name":"ns"}],"init":{"ns":{"x":"12"}}}`)
	initMgr.SetCaps(extensions.Caps{RowBytes: 3})
	err = writeDB(t, db, func(tx storage.Tx) error {
		return initMgr.InitTx(ctx, tx, defs)
	})
	assertTooLarge(t, err, "row_bytes", 3)
}

func TestValidDefinitionsSkipsMalformedAndDuplicates(t *testing.T) {
	raws := []json.RawMessage{
		json.RawMessage(`{"ext_uid":"first","name":"First"}`),
		json.RawMessage(`null`),
		json.RawMessage(`123`),
		json.RawMessage(`{"ext_uid":"broken","extra":1}`),
		json.RawMessage(`{"ext_uid":"first","name":"Duplicate"}`),
		json.RawMessage(`{"ext_uid":"second"}`),
	}
	defs := extensions.ValidDefinitions(raws)
	if len(defs) != 2 || defs[0].ExtUID != "first" || defs[0].Name != "First" || defs[1].ExtUID != "second" {
		t.Fatalf("ValidDefinitions = %+v", defs)
	}
	if len(defs[0].Raw) == 0 || len(defs[1].Raw) == 0 {
		t.Fatal("valid definitions lost raw envelopes")
	}
}

// Every level is read again by the one above it, so nesting is bounded.
func TestSchemaNestingIsBounded(t *testing.T) {
	define := func(levels int) error {
		schema := strings.Repeat(`{"items":`, levels-1) + `{}` + strings.Repeat(`}`, levels-1)
		_, err := extensions.ValidateDefinition(json.RawMessage(`{"ext_uid":"d","namespaces":[{"name":"s","schema":` + schema + `}]}`))
		return err
	}
	if err := define(64); err != nil {
		t.Fatalf("deepest allowed schema: %v", err)
	}
	if err := define(65); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("deeper schema = %v, want a validation error", err)
	}
}
